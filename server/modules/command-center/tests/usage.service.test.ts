import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createUsageService } from '@/modules/command-center/usage.service.js';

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
    assert.deepEqual(codex, { today: expected, last7Days: expected });
  });
}

test('missing local logs yield zero aggregates', async () => {
  const service = createUsageService({ home: path.join(os.tmpdir(), 'nonexistent-usage-test-home'), healthUrl: '' });
  assert.equal((await service.getUsage()).codex.today.total, 0);
});
