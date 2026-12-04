import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { createMetricsService } from '@/modules/command-center/metrics.service.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const CLAUDE_FIELDS = { input: 'input_tokens', output: 'output_tokens', cacheCreation: 'cache_creation_input_tokens', cacheRead: 'cache_read_input_tokens' };
const CODEX_FIELDS = { input: 'input_tokens', cachedInput: 'cached_input_tokens', output: 'output_tokens', reasoningOutput: 'reasoning_output_tokens', total: 'total_tokens' };

type RateLimitWindow = { usedPercent: number; resetsAt: string; windowMinutes: number };
type CodexRateLimits = { fiveHour: RateLimitWindow | null; weekly: RateLimitWindow | null; observedAt: string; planType?: string };
type ClaudeWindow = { usedPercent: number; resetsAt: string; stale: boolean };
type ClaudeRateLimits = { state: 'available'; fiveHour: ClaudeWindow | null; weekly: ClaudeWindow | null; observedAt: string }
  | { state: 'missing' | 'invalid' } | { state: 'stale'; observedAt: string };

async function readClaudeRateLimits(home: string, now: number): Promise<ClaudeRateLimits> {
  try {
    const file = await open(path.join(home, '.vasco-os/claude-ratelimits.json'), 'r');
    let value;
    try {
      // Read at most one byte beyond the limit, even if the file grows during the read.
      const buffer = Buffer.alloc(4097);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > 4096) return { state: 'invalid' };
      value = JSON.parse(buffer.subarray(0, size).toString('utf8'));
    } finally { await file.close(); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { state: 'invalid' };
    const stamp = value.written_at;
    // Require an ISO UTC timestamp, including a real calendar date (Date.parse normalizes invalid days).
    if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(stamp)) return { state: 'invalid' };
    const time = Date.parse(stamp);
    if (!Number.isFinite(time) || time > now + 5 * 60_000 || new Date(time).toISOString().slice(0, 19) !== stamp.slice(0, 19)) return { state: 'invalid' };
    const observedAt = new Date(time).toISOString();
    function window(raw: unknown): ClaudeWindow | null {
      if (raw === null) return null;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid window');
      const { used_percentage: percent, resets_at: reset } = raw as Record<string, unknown>;
      if (typeof percent !== 'number' || !Number.isFinite(percent) || typeof reset !== 'number' || !Number.isFinite(reset) || reset <= 0) throw new Error('Invalid numbers');
      const date = new Date(reset * 1000);
      if (!Number.isFinite(date.getTime())) throw new Error('Invalid reset');
      return { usedPercent: Math.min(100, Math.max(0, percent)), resetsAt: date.toISOString(), stale: date.getTime() <= now };
    }
    const fiveHour = window(value.five_hour);
    const weekly = window(value.seven_day);
    if ((!fiveHour || fiveHour.stale) && (!weekly || weekly.stale)) return { state: 'stale', observedAt };
    return { state: 'available', fiveHour, weekly, observedAt };
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' };
  }
}

function parseRateLimits(value: Record<string, unknown>, timestamp: number): CodexRateLimits {
  const result: CodexRateLimits = { fiveHour: null, weekly: null, observedAt: new Date(timestamp).toISOString() };
  if (typeof value.plan_type === 'string') result.planType = value.plan_type;
  for (const raw of [value.primary, value.secondary]) {
    if (!raw || typeof raw !== 'object') continue;
    const window = raw as Record<string, unknown>;
    const { used_percent: percent, resets_at: reset, window_minutes: minutes } = window;
    // Slot names do not imply duration. Ignore unknown window durations.
    if (minutes !== 300 && minutes !== 10080) continue;
    if (typeof percent !== 'number' || !Number.isFinite(percent) || typeof reset !== 'number' || !Number.isFinite(reset)) continue;
    const resetsAt = new Date(reset * 1000);
    if (!Number.isFinite(resetsAt.getTime())) continue;
    result[minutes === 300 ? 'fiveHour' : 'weekly'] = {
      usedPercent: Math.min(100, Math.max(0, percent)), resetsAt: resetsAt.toISOString(), windowMinutes: minutes,
    };
  }
  return result;
}

function totals<T extends Record<string, string>>(fields: T): Record<keyof T, number> {
  return Object.fromEntries(Object.keys(fields).map((key) => [key, 0])) as Record<keyof T, number>;
}

async function* recentFiles(dir: string, since: number): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* recentFiles(file, since);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      const metadata = await stat(file).catch(() => null);
      if (metadata && metadata.mtimeMs >= since) yield file;
    }
  }
}

/** Used by command-center routes and tests; exposes counters and whitelisted plan usage only. */
export function createUsageService({ home = os.homedir(), now = Date.now, healthUrl = process.env.VASCO_GX10_HEALTH_URL, request = fetch }: {
  home?: string; now?: () => number; healthUrl?: string; request?: typeof fetch;
} = {}) {
  const metrics = createMetricsService({ healthUrl, request, now });
  let pending: ReturnType<typeof aggregate> | null = null;
  let cached: Awaited<ReturnType<typeof aggregate>> | null = null;
  let expires = 0;

  async function aggregate() {
    const end = now();
    const start = new Date(end);
    start.setHours(0, 0, 0, 0);
    const claude = { today: totals(CLAUDE_FIELDS), last7Days: totals(CLAUDE_FIELDS), last5Hours: totals(CLAUDE_FIELDS), rateLimits: await readClaudeRateLimits(home, end) };
    const codex = { today: totals(CODEX_FIELDS), last7Days: totals(CODEX_FIELDS), rateLimits: null as CodexRateLimits | null };
    let latestRateLimitsAt = -Infinity;
    const seen = new Set<string>();
    for (const provider of ['claude', 'codex'] as const) {
      const dir = path.join(home, provider === 'claude' ? '.claude/projects' : '.codex/sessions');
      // Quota observations older than a week are past the weekly reset, so the 7-day scan bound also applies to them.
      for await (const file of recentFiles(dir, end - WEEK)) {
        const input = createReadStream(file);
        const lines = createInterface({ input, crlfDelay: Infinity });
        // Codex may repeat a token_count event without new usage; skip unchanged cumulative totals.
        let previousCodexTotal: number | null = null;
        try {
          for await (const line of lines) {
            try {
              const entry = JSON.parse(line);
              const timestamp = typeof entry?.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
              if (!Number.isFinite(timestamp) || timestamp < end - WEEK || timestamp > end) continue;
              if (provider === 'codex' && entry.type === 'event_msg' && entry.payload?.type === 'token_count') {
                const rateLimits = entry.payload.rate_limits;
                if (rateLimits && typeof rateLimits === 'object' && !Array.isArray(rateLimits) && timestamp > latestRateLimitsAt) {
                  codex.rateLimits = parseRateLimits(rateLimits, timestamp);
                  latestRateLimitsAt = timestamp;
                }
              }
              const usage = provider === 'claude' ? entry.message?.usage : entry.payload?.info?.last_token_usage;
              if (!usage || typeof usage !== 'object') continue;
              if (provider === 'claude') {
                if (entry.type !== 'assistant' || typeof entry.message?.id !== 'string') continue;
                const key = JSON.stringify([entry.message.id, entry.requestId ?? null]);
                if (seen.has(key)) continue;
                seen.add(key);
              } else {
                if (entry.type !== 'event_msg' || entry.payload?.type !== 'token_count') continue;
                const cumulative = entry.payload.info?.total_token_usage?.total_tokens;
                if (typeof cumulative === 'number' && cumulative === previousCodexTotal) continue;
                if (typeof cumulative === 'number') previousCodexTotal = cumulative;
              }
              const fields = provider === 'claude' ? CLAUDE_FIELDS : CODEX_FIELDS;
              const windows: Array<[number, Record<string, number>]> = provider === 'claude'
                ? [[end - WEEK, claude.last7Days], [start.getTime(), claude.today], [end - 5 * 60 * 60 * 1000, claude.last5Hours]]
                : [[end - WEEK, codex.last7Days], [start.getTime(), codex.today]];
              for (const [boundary, bucket] of windows) {
                if (timestamp < boundary) continue;
                for (const [key, field] of Object.entries(fields)) {
                  const value = usage[field];
                  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) bucket[key] += value;
                }
              }
            } catch { /* Malformed or partially written lines are ignored. */ }
          }
        } catch { /* Logs may disappear or become unreadable while scanning. */ }
        finally { lines.close(); input.destroy(); }
      }
    }
    return { claude, codex, gemini: { state: 'no-data' as const }, grok: { state: 'no-data' as const } };
  }

  return {
    async getUsage() {
      if (!pending && (!cached || now() >= expires)) {
        pending = aggregate().then((result) => { cached = result; return result; }).finally(() => {
          expires = now() + 60_000;
          pending = null;
        });
      }
      const [local, gx10] = await Promise.all([pending ?? cached!, metrics.getMetrics()]);
      return { ...local, gx10 };
    },
  };
}
