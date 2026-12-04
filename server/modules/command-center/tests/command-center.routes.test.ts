import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import express from 'express';

import { createCommandCenterRouter } from '@/modules/command-center/command-center.routes.js';
import { createUsageService } from '@/modules/command-center/usage.service.js';
import { createSchedulesService } from '@/modules/command-center/schedules.service.js';

test('usage and schedules are read-only routes with no-store responses', async (context) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'command-routes-test-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const app = express();
  const usageService = createUsageService({ home: dir, healthUrl: '' });
  app.use('/command-center', createCommandCenterRouter({
    usageService,
    schedulesService: createSchedulesService({ dir }),
  }));
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/command-center`;
  for (const route of ['usage', 'schedules']) {
    const response = await fetch(`${base}/${route}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.ok(!JSON.stringify(body).includes(dir));
    if (route === 'schedules') assert.deepEqual(body, { configured: false, tasks: [] });
    else assert.deepEqual(body, await usageService.getUsage());
    assert.equal((await fetch(`${base}/${route}`, { method: 'POST' })).status, 404);
  }
});
