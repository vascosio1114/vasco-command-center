import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { createClaudeStatusService } from '@/modules/command-center/claude-status.service.js';

function fakeProcess() {
  const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; kill: (signal: string) => boolean };
  child.stdout = new PassThrough();
  child.kill = () => true;
  return child;
}

test('fixed argv, no shell, discarded stderr; concurrent callers share a 30-second result', async () => {
  let time = 0;
  let calls = 0;
  const children: ReturnType<typeof fakeProcess>[] = [];
  const spawnProcess = ((command: string, args?: readonly string[], options?: SpawnOptions) => {
    calls++;
    assert.equal(command, process.env.CLAUDE_CLI_PATH?.trim() || 'claude');
    assert.deepEqual(args, ['auth', 'status', '--json']);
    assert.equal(options?.shell, false);
    assert.deepEqual(options?.stdio, ['ignore', 'pipe', 'ignore']);
    const child = fakeProcess();
    children.push(child);
    return child;
  }) as unknown as typeof spawn;
  const service = createClaudeStatusService({ spawnProcess, now: () => time });
  const first = service.getStatus();
  const second = service.getStatus();
  await Promise.resolve();
  assert.equal(calls, 1);
  children[0].stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'private@example.test', apiKey: 'never-return-this' }));
  children[0].emit('close', 0);
  const result = await first;
  assert.equal(result.state, 'signed-in');
  assert.deepEqual(await second, result);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(JSON.stringify(result).includes('never-return-this'), false);
  time = 29_999;
  await service.getStatus();
  assert.equal(calls, 1);
  time = 30_000;
  const third = service.getStatus();
  await Promise.resolve();
  assert.equal(calls, 2);
  children[1].stdout.write(JSON.stringify({ loggedIn: false, authMethod: 'none' }));
  children[1].emit('close', 1);
  assert.equal((await third).state, 'signed-out');
});

test('malformed, contradictory and unknown method output cannot leak raw content', async () => {
  for (const [output, code, state] of [
    ['secret-not-json', 0, 'unknown'],
    ['null', 0, 'unknown'],
    [JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }), 1, 'unknown'],
    [JSON.stringify({ loggedIn: true, authMethod: 'secret-method' }), 0, 'signed-in'],
  ] as const) {
    const child = fakeProcess();
    const service = createClaudeStatusService({ spawnProcess: (() => child) as unknown as typeof spawn });
    const pending = service.getStatus();
    await Promise.resolve();
    child.stdout.write(output);
    child.emit('close', code);
    const result = await pending;
    assert.equal(result.state, state);
    assert.equal(result.method, null);
    assert.equal(JSON.stringify(result).includes('secret'), false);
  }
});

test('timeout kills the process and retains single-flight until close, then caches the failure', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let killed: string | null = null;
  const child = fakeProcess();
  child.kill = (signal) => { killed = signal; return true; };
  const service = createClaudeStatusService({ spawnProcess: (() => { calls++; return child; }) as unknown as typeof spawn });
  const first = service.getStatus();
  await Promise.resolve();
  context.mock.timers.tick(5_000);
  assert.equal(killed, 'SIGKILL');
  const second = service.getStatus();
  await Promise.resolve();
  assert.equal(calls, 1);
  child.emit('close', null);
  assert.equal((await first).reason, 'timeout');
  assert.deepEqual(await first, await second);
  assert.deepEqual(await service.getStatus(), await first);
  assert.equal(calls, 1);
});

test('oversized stdout is terminated and spawn failures are sanitized', async () => {
  const child = fakeProcess();
  let killed = false;
  child.kill = () => { killed = true; return true; };
  const service = createClaudeStatusService({ spawnProcess: (() => child) as unknown as typeof spawn });
  const pending = service.getStatus();
  await Promise.resolve();
  child.stdout.write('s'.repeat(16_385));
  assert.equal(killed, true);
  child.emit('close', null);
  assert.equal((await pending).reason, 'invalid-output');
  const missing = createClaudeStatusService({ spawnProcess: (() => { throw new Error('sensitive path or error'); }) as unknown as typeof spawn });
  assert.equal((await missing.getStatus()).reason, 'unavailable');
});

test('deadline terminates a real child process before another check can start', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let processSignal: NodeJS.Signals | null = null;
  let childPid: number | undefined;
  const service = createClaudeStatusService({ spawnProcess: ((_command: string, _args?: readonly string[], options?: SpawnOptions) => {
    // This test launches a harmless idle Node process, never Claude or any AI request.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options!);
    childPid = child.pid;
    child.once('close', (_code, signal) => { processSignal = signal; });
    return child;
  }) as typeof spawn });
  const pending = service.getStatus();
  await Promise.resolve();
  assert.ok(childPid);
  context.mock.timers.tick(5_000);
  assert.equal((await pending).reason, 'timeout');
  assert.equal(processSignal, 'SIGKILL');
  assert.throws(() => process.kill(childPid!, 0), /ESRCH/);
});
