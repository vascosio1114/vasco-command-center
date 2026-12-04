import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { createMetricsService } from '@/modules/command-center/metrics.service.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const CLAUDE_FIELDS = { input: 'input_tokens', output: 'output_tokens', cacheCreation: 'cache_creation_input_tokens', cacheRead: 'cache_read_input_tokens' };
const CODEX_FIELDS = { input: 'input_tokens', cachedInput: 'cached_input_tokens', output: 'output_tokens', reasoningOutput: 'reasoning_output_tokens', total: 'total_tokens' };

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

/** Used by command-center routes and tests; only aggregated counters leave this service. */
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
    const claude = { today: totals(CLAUDE_FIELDS), last7Days: totals(CLAUDE_FIELDS), last5Hours: totals(CLAUDE_FIELDS) };
    const codex = { today: totals(CODEX_FIELDS), last7Days: totals(CODEX_FIELDS) };
    const seen = new Set<string>();
    for (const provider of ['claude', 'codex'] as const) {
      const dir = path.join(home, provider === 'claude' ? '.claude/projects' : '.codex/sessions');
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
