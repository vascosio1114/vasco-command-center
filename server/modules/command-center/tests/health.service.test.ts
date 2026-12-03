import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createHealthService } from '@/modules/command-center/health.service.js';

test('unset URL hides GX10 and makes no request', async () => {
  const service = createHealthService({ healthUrl: '', request: async () => { throw new Error('must not fetch'); } });
  assert.deepEqual(await service.getHealth(), { configured: false, state: 'unknown', checkedAt: null });
});

test('rejects credential-bearing or non-health URLs without fetching or leaking them', async () => {
  for (const healthUrl of ['http://user:secret@example.test/health', 'http://example.test/health?key=secret', 'file:///health', 'http://example.test/other', 'http://example.test/health#secret']) {
    let calls = 0;
    const service = createHealthService({ healthUrl, request: async () => { calls++; throw new Error('secret'); } });
    const result = await service.getHealth();
    assert.equal(calls, 0);
    assert.deepEqual(result, { configured: true, state: 'unknown', checkedAt: null });
    assert.equal(JSON.stringify(result).includes('secret'), false);
  }
});

test('coalesces simultaneous clients, sends no credentials, and enforces one check per 30 seconds', async () => {
  let time = 0;
  let calls = 0;
  let complete!: (response: Response) => void;
  const request: typeof fetch = async (_url, options) => {
    calls++;
    assert.deepEqual(options?.headers, { Accept: 'application/json' });
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.redirect, 'error');
    assert.ok(options?.signal instanceof AbortSignal);
    return new Promise((resolve) => { complete = resolve; });
  };
  const service = createHealthService({ healthUrl: 'http://example.test/health', request, now: () => time });
  const first = service.getHealth();
  const second = service.getHealth();
  assert.equal(calls, 1);
  complete(new Response('{"api_key":"secret"}', { status: 200 }));
  assert.equal((await first).state, 'online');
  assert.deepEqual(await first, await second);
  time = 29_999;
  assert.equal((await service.getHealth()).state, 'online');
  assert.equal(calls, 1);
  time = 30_000;
  const third = service.getHealth();
  assert.equal(calls, 2);
  complete(new Response(null, { status: 503 }));
  assert.equal((await third).state, 'offline');
  assert.equal(JSON.stringify(await first).includes('secret'), false);
});

test('network/timeout errors are sanitized and cached, including failures', async () => {
  let calls = 0;
  const service = createHealthService({ healthUrl: 'http://example.test/health', request: async () => { calls++; throw new Error('private URL and secret key'); } });
  const result = await service.getHealth();
  assert.equal(result.state, 'offline');
  assert.ok(result.checkedAt);
  assert.deepEqual(await service.getHealth(), result);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('a stalled health request is aborted at the configured deadline', async (context) => {
  const controller = new AbortController();
  context.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    assert.equal(milliseconds, 5_000);
    return controller.signal;
  });
  const service = createHealthService({ healthUrl: 'http://example.test/health', request: async (_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('private timeout detail')));
  }) });
  const pending = service.getHealth();
  controller.abort();
  assert.equal((await pending).state, 'offline');
});
