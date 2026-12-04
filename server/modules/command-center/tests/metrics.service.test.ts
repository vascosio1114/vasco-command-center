import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMetricsService } from '@/modules/command-center/metrics.service.js';

test('metrics use validated origin, sum labels, dedupe and cache for 30 seconds', async () => {
  let time = 0;
  let calls = 0;
  let complete!: (response: Response) => void;
  const request: typeof fetch = async (url, options) => {
    calls++;
    assert.equal(String(url), 'https://example.test:444/metrics');
    assert.deepEqual(options?.headers, { Accept: 'text/plain' });
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.redirect, 'error');
    assert.ok(options?.signal instanceof AbortSignal);
    return new Promise((resolve) => { complete = resolve; });
  };
  const service = createMetricsService({ healthUrl: 'https://example.test:444/health/', request, now: () => time });
  const a = service.getMetrics(); const b = service.getMetrics();
  assert.equal(calls, 1);
  complete(new Response('# private metadata\nvllm:prompt_tokens_total{model="private"} 100\nvllm:prompt_tokens_total{model="other"} 2e2\nvllm:generation_tokens_total 50\nvllm:generation_tokens_total{worker="2"} 10\n'));
  assert.deepEqual(await a, { configured: true, state: 'available', prompt: 300, generation: 60 });
  assert.deepEqual(await a, await b);
  time = 29999; await service.getMetrics(); assert.equal(calls, 1);
  time = 30000;
  const c = service.getMetrics(); assert.equal(calls, 2);
  complete(new Response('private-error', { status: 500 }));
  assert.equal((await c).state, 'unavailable');
  assert.deepEqual(await service.getMetrics(), await c);
  assert.equal(calls, 2);
});

test('invalid URLs and unconfigured metrics never fetch or disclose configuration', async () => {
  for (const healthUrl of ['', 'file:///health', 'https://user:secret@example.test/health', 'https://example.test/health?key=secret', 'https://example.test/health#secret', 'https://example.test/other']) {
    const service = createMetricsService({ healthUrl, request: async () => { assert.fail('must not fetch'); } });
    assert.deepEqual(await service.getMetrics(), { configured: Boolean(healthUrl), state: 'unknown', prompt: 0, generation: 0 });
  }
});

test('malformed, missing, oversized and failed metrics produce no upstream details', async () => {
  for (const body of ['secret', 'vllm:prompt_tokens_total NaN\nvllm:generation_tokens_total -1', 'x'.repeat(2 * 1024 * 1024 + 1)]) {
    const service = createMetricsService({ healthUrl: 'https://example.test/health', request: async () => new Response(body) });
    assert.deepEqual(await service.getMetrics(), { configured: true, state: 'unavailable', prompt: 0, generation: 0 });
  }
});

test('metrics request aborts at five seconds and caches failure', async (context) => {
  const controller = new AbortController();
  context.mock.method(AbortSignal, 'timeout', (milliseconds: number) => { assert.equal(milliseconds, 5000); return controller.signal; });
  let calls = 0;
  const service = createMetricsService({ healthUrl: 'https://example.test/health', request: async (_url, options) => {
    calls++;
    return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('secret'))));
  } });
  const pending = service.getMetrics(); controller.abort();
  assert.equal((await pending).state, 'unavailable');
  await service.getMetrics(); assert.equal(calls, 1);
});
