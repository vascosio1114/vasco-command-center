import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createUsageService } from '@/modules/command-center/usage.service.js';

test('Claude status line snapshots are bounded, validated and whitelisted', async (context) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'claude-snapshot-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, '.vasco-os');
  await mkdir(dir);
  const file = path.join(dir, 'claude-ratelimits.json');
  const now = Date.parse('2026-12-04T12:00:00Z');
  const observedAt = new Date(now).toISOString();
  const future = now / 1000 + 100;
  const raw = { used_percentage: 12.5, resets_at: future, extra: 'PRIVATE' };
  const expected = { usedPercent: 12.5, resetsAt: new Date(future * 1000).toISOString(), stale: false };
  const snapshot = { five_hour: raw, seven_day: raw, written_at: observedAt, session_id: 'PRIVATE', cwd: 'PRIVATE' };
  const read = async () => (await createUsageService({ home, now: () => now, healthUrl: '' }).getUsage()).claude.rateLimits;
  assert.deepEqual(await read(), { state: 'missing' });
  for (const [name, input, output] of [
    ['both windows / no extra keys', snapshot, { state: 'available', fiveHour: expected, weekly: expected, observedAt }],
    ['one null', { ...snapshot, five_hour: null }, { state: 'available', fiveHour: null, weekly: expected, observedAt }],
    ['one stale / clamp', { ...snapshot, five_hour: { used_percentage: 120, resets_at: now / 1000 } },
      { state: 'available', fiveHour: { usedPercent: 100, resetsAt: observedAt, stale: true }, weekly: expected, observedAt }],
    ['clamp negative', { ...snapshot, five_hour: { ...raw, used_percentage: -10 } },
      { state: 'available', fiveHour: { ...expected, usedPercent: 0 }, weekly: expected, observedAt }],
    ['all stale', { ...snapshot, five_hour: { ...raw, resets_at: 1 }, seven_day: null }, { state: 'stale', observedAt }],
    ['both null', { ...snapshot, five_hour: null, seven_day: null }, { state: 'stale', observedAt }],
    ['future timestamp', { ...snapshot, written_at: new Date(now + 300001).toISOString() }, { state: 'invalid' }],
    ['invalid calendar date', { ...snapshot, written_at: '2026-02-30T12:00:00Z' }, { state: 'invalid' }],
    ['numeric string', { ...snapshot, five_hour: { ...raw, used_percentage: '12' } }, { state: 'invalid' }],
    ['nonpositive reset', { ...snapshot, five_hour: { ...raw, resets_at: 0 } }, { state: 'invalid' }],
    ['unrepresentable reset', { ...snapshot, five_hour: { ...raw, resets_at: 1e100 } }, { state: 'invalid' }],
    ['malformed', '{', { state: 'invalid' }],
    ['oversized', ' '.repeat(4097), { state: 'invalid' }],
    ['overflow', '{"five_hour":{"used_percentage":1e400,"resets_at":1},"seven_day":null,"written_at":"2026-12-04T12:00:00Z"}', { state: 'invalid' }],
  ] as const) {
    await writeFile(file, typeof input === 'string' ? input : JSON.stringify(input));
    assert.deepEqual(await read(), output, name);
  }
  await rm(file);
  await mkdir(file);
  assert.deepEqual(await read(), { state: 'invalid' }, 'unreadable as a file');
});

test('local windows, Claude dedupe, Codex event usage, malformed lines and old files', async (context) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'usage-test-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  let now = new Date(2026, 10, 20, 12).getTime();
  const week = 7 * 86400000;
  const claudeDir = path.join(home, '.claude/projects/synthetic');
  const codexDir = path.join(home, '.codex/sessions/nested');
  await mkdir(claudeDir, { recursive: true });
  await mkdir(codexDir, { recursive: true });
  const claude = (id: string, time: number, requestId = 'request') => ({ type: 'assistant', timestamp: new Date(time).toISOString(), requestId,
    message: { id, content: 'PRIVATE-PROMPT', usage: { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } } });
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const entries = [claude('a', now), claude('a', now), claude('a', now, 'other'), claude('b', midnight.getTime()), claude('c', midnight.getTime() - 1), claude('d', now - week), claude('e', now - week - 1), claude('future', now + 1)];
  const log = path.join(claudeDir, 'log.jsonl');
  await writeFile(log, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\ninvalid\nnull\n');
  const old = path.join(claudeDir, 'old.jsonl');
  await writeFile(old, JSON.stringify(claude('old-file', now)));
  await utimes(old, new Date(now - week - 1), new Date(now - week - 1));
  const event = (time: number) => ({ timestamp: new Date(time).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: {
    last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 },
    total_token_usage: { input_tokens: 999999 },
  } } });
  await writeFile(path.join(codexDir, 'log.jsonl'), [event(now), event(now - 86400000), { timestamp: new Date(now).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: null } }].map((entry) => JSON.stringify(entry)).join('\n'));
  const service = createUsageService({ home, now: () => now, healthUrl: '' });
  const [result, concurrent] = await Promise.all([service.getUsage(), service.getUsage()]);
  assert.deepEqual(result, concurrent);
  assert.deepEqual(result.claude.today, { input: 30, output: 6, cacheCreation: 9, cacheRead: 12 });
  assert.equal(result.claude.last5Hours.input, 20);
  assert.equal(result.claude.last7Days.input, 50);
  assert.deepEqual(result.codex.today, { input: 100, cachedInput: 40, output: 20, reasoningOutput: 5, total: 120 });
  assert.equal(result.codex.last7Days.total, 240);
  assert.deepEqual(result.gemini, { state: 'no-data' });
  assert.deepEqual(result.grok, { state: 'no-data' });
  assert.equal(result.gx10.configured, false);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.ok(!JSON.stringify(result).includes(home));
  await writeFile(log, '');
  now += 59999;
  assert.deepEqual((await service.getUsage()).claude, result.claude);
  now += 1;
  assert.equal((await service.getUsage()).claude.today.input, 0);
});

for (const { name, files, countedUnits } of [
  { name: 'counts an identical cumulative total once', files: [[[300, 3], [300, 3]]], countedUnits: 3 },
  { name: 'counts each last usage when cumulative totals increase', files: [[[100, 1], [300, 2], [600, 3]]], countedUnits: 6 },
  { name: 'counts a reset and skips its following duplicate', files: [[[300, 3], [50, 1], [50, 1]]], countedUnits: 4 },
  { name: 'keeps dedupe state local to each file', files: [[[300, 3]], [[300, 2]]], countedUnits: 5 },
]) {
  test(`Codex ${name}`, async (context) => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'usage-codex-test-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const now = new Date(2026, 10, 20, 12).getTime();
    const dir = path.join(home, '.codex/sessions');
    await mkdir(dir, { recursive: true });
    for (const [index, events] of files.entries()) {
      const entries = events.map(([total, units]) => ({
        timestamp: new Date(now).toISOString(), type: 'event_msg',
        payload: { type: 'token_count', info: {
          total_token_usage: { total_tokens: total },
          last_token_usage: { input_tokens: 10 * units, cached_input_tokens: 4 * units,
            output_tokens: 2 * units, reasoning_output_tokens: units, total_tokens: 12 * units },
        } },
      }));
      const file = path.join(dir, `${index}.jsonl`);
      await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join('\n'));
      await utimes(file, new Date(now), new Date(now));
    }
    const { codex } = await createUsageService({ home, now: () => now, healthUrl: '' }).getUsage();
    const expected = { input: 10 * countedUnits, cachedInput: 4 * countedUnits,
      output: 2 * countedUnits, reasoningOutput: countedUnits, total: 12 * countedUnits };
    assert.deepEqual(codex, { today: expected, last7Days: expected, rateLimits: null });
  });
}

test('missing local logs yield zero aggregates', async () => {
  const service = createUsageService({ home: path.join(os.tmpdir(), 'nonexistent-usage-test-home'), healthUrl: '' });
  assert.equal((await service.getUsage()).codex.today.total, 0);
  assert.equal((await service.getUsage()).codex.rateLimits, null);
});

test('Codex newest quota event wins across files, ignoring nulls and token deduplication', async (context) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'usage-limits-test-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const now = Date.parse('2026-12-04T12:00:00Z');
  const dir = path.join(home, '.codex/sessions/nested');
  await mkdir(dir, { recursive: true });
  const event = (offset: number, rateLimits?: unknown) => ({
    timestamp: new Date(now + offset).toISOString(), type: 'event_msg',
    payload: { type: 'token_count', rate_limits: rateLimits, info: {
      total_token_usage: { total_tokens: 100 }, last_token_usage: { total_tokens: 10 },
    } },
  });
  const weekly = { primary: { used_percent: 13, window_minutes: 10080, resets_at: 1796888304 }, secondary: null,
    plan_type: 'plus', credits: { balance: 'SECRET-BALANCE' }, limit_id: 'codex', extra: 'PRIVATE' };
  const older = { primary: { used_percent: 90, window_minutes: 300, resets_at: 1796888304 } };
  for (const [file, entries] of [
    ['a.jsonl', [event(-3000, older), event(-1000, weekly), event(0, null), event(0)]],
    ['b.jsonl', [event(-2000, older), { ...event(0, older), type: 'other' }, { ...event(0, older), timestamp: 'invalid' }]],
  ] as const) {
    await writeFile(path.join(dir, file), entries.map((entry) => JSON.stringify(entry)).join('\n'));
  }
  const { codex } = await createUsageService({ home, now: () => now, healthUrl: '' }).getUsage();
  assert.deepEqual(codex.rateLimits, {
    fiveHour: null, weekly: { usedPercent: 13, windowMinutes: 10080, resetsAt: '2026-12-10T07:38:24.000Z' },
    observedAt: new Date(now - 1000).toISOString(), planType: 'plus',
  });
  assert.ok(!JSON.stringify(codex).includes('credits'));
  assert.ok(!JSON.stringify(codex).includes('SECRET'));
  assert.ok(!JSON.stringify(codex).includes('PRIVATE'));
});

for (const [name, primary, secondary, expected] of [
  ['both windows with clamped percentages',
    { used_percent: 120, window_minutes: 10080, resets_at: 1 },
    { used_percent: -5, window_minutes: 300, resets_at: 2 },
    { fiveHour: { usedPercent: 0, windowMinutes: 300, resetsAt: '1970-01-01T00:00:02.000Z' },
      weekly: { usedPercent: 100, windowMinutes: 10080, resetsAt: '1970-01-01T00:00:01.000Z' } }],
  ['invalid numbers', { used_percent: '13', window_minutes: 300, resets_at: 1 },
    { used_percent: 13, window_minutes: 10080, resets_at: 1e100 }, { fiveHour: null, weekly: null }],
  ['nonfinite numbers', { used_percent: Infinity, window_minutes: 300, resets_at: 1 },
    { used_percent: 13, window_minutes: 10080, resets_at: Infinity }, { fiveHour: null, weekly: null }],
  ['unknown durations', { used_percent: 13, window_minutes: 60, resets_at: 1 }, null, { fiveHour: null, weekly: null }],
] as const) {
  test(`Codex ${name}, with a 3-day-old observation and no token info`, async (context) => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'usage-limits-test-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const dir = path.join(home, '.codex/sessions');
    await mkdir(dir, { recursive: true });
    const observedAt = '2026-12-01T12:00:00.000Z';
    const file = path.join(dir, 'old.jsonl');
    // JSON numeric overflow parses as Infinity, unlike JSON.stringify(Infinity), which emits null.
    const line = JSON.stringify({ timestamp: observedAt, type: 'event_msg', payload: {
      type: 'token_count', rate_limits: { primary, secondary, plan_type: 123 },
    } }, (_key, value) => value === Infinity ? 'OVERFLOW' : value).replaceAll('"OVERFLOW"', '1e400');
    await writeFile(file, line);
    await utimes(file, new Date(observedAt), new Date(observedAt));
    const { codex } = await createUsageService({ home, now: () => Date.parse('2026-12-04T12:00:00Z'), healthUrl: '' }).getUsage();
    assert.deepEqual(codex.rateLimits, { ...expected, observedAt });
    assert.equal(codex.last7Days.total, 0);
  });
}

test('Codex quota observations older than 7 days are ignored', async (context) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'usage-limits-test-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, '.codex/sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'stale.jsonl');
  // Recent mtime but an 8-day-old event: the event timestamp alone must exclude it.
  await writeFile(file, JSON.stringify({ timestamp: '2026-11-26T12:00:00.000Z', type: 'event_msg', payload: {
    type: 'token_count', rate_limits: { primary: { used_percent: 50, window_minutes: 10080, resets_at: 1 } } } }));
  const { codex } = await createUsageService({ home, now: () => Date.parse('2026-12-04T12:00:00Z'), healthUrl: '' }).getUsage();
  assert.equal(codex.rateLimits, null);
});
