import { spawn } from 'node:child_process';
import os from 'node:os';

const CHECK_INTERVAL_MS = 30_000;
const CHECK_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 16_384;
const AUTH_METHODS = new Set(['none', 'claude.ai', 'oauth_token', 'api_key', 'api_key_helper', 'third_party']);

type CheckReason = 'timeout' | 'unavailable' | 'invalid-output' | 'check-failed' | null;
type ClaudeStatus = {
  state: 'signed-in' | 'signed-out' | 'unknown';
  method: string | null;
  reason: CheckReason;
  checkedAt: string | null;
};
type CheckOptions = {
  spawnProcess?: typeof spawn;
  now?: () => number;
};

/** Used by the command-center router; asks the native CLI for metadata without reading credential stores. */
export function createClaudeStatusService({ spawnProcess = spawn, now = () => performance.now() }: CheckOptions = {}) {
  let cached: ClaudeStatus = { state: 'unknown', method: null, reason: null, checkedAt: null };
  let nextCheckAt = -Infinity;
  let pending: Promise<ClaudeStatus> | null = null;

  function probe(): Promise<ClaudeStatus> {
    return new Promise((resolve) => {
      let output = '';
      let bytes = 0;
      let failure: CheckReason = null;
      const unknown = (reason: CheckReason): ClaudeStatus => ({
        state: 'unknown', method: null, reason, checkedAt: new Date().toISOString(),
      });
      let child: ReturnType<typeof spawn>;
      try {
        // No request input can change the executable or arguments. Never invoke a shell.
        child = spawnProcess(process.env.CLAUDE_CLI_PATH?.trim() || 'claude', ['auth', 'status', '--json'], {
          shell: false,
          cwd: os.tmpdir(),
          env: process.env,
          stdio: ['ignore', 'pipe', 'ignore'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
      } catch {
        resolve(unknown('unavailable'));
        return;
      }

      const terminate = () => {
        try {
          // Include native helpers in the deadline on macOS/Linux; no interactive Keychain prompt can linger.
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
        }
      };
      const timer = setTimeout(() => { failure = 'timeout'; terminate(); }, CHECK_TIMEOUT_MS);
      child.stdout?.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT_BYTES) {
          output = '';
          failure = 'invalid-output';
          terminate();
        } else if (!failure) output += chunk.toString('utf8');
      });
      child.once('error', () => { failure = 'unavailable'; });
      child.once('close', (exitCode) => {
        clearTimeout(timer);
        if (failure) { resolve(unknown(failure)); return; }
        try {
          const data = JSON.parse(output);
          // Accept only consistent CLI metadata. Never relay email, account IDs, raw output or stderr.
          if ((exitCode !== 0 || data.loggedIn !== true) && (exitCode !== 1 || data.loggedIn !== false)) {
            resolve(unknown('check-failed'));
            return;
          }
          resolve({
            state: data.loggedIn ? 'signed-in' : 'signed-out',
            method: AUTH_METHODS.has(data.authMethod) ? data.authMethod : null,
            reason: null,
            checkedAt: new Date().toISOString(),
          });
        } catch {
          resolve(unknown('invalid-output'));
        }
      });
    });
  }

  return {
    async getStatus(): Promise<ClaudeStatus> {
      if (pending) return pending;
      if (now() < nextCheckAt) return cached;
      // Reserve the slot before invoking anything. Wait for process close, even after a timeout,
      // before releasing the single-flight lock and starting the cooldown for all clients.
      pending = Promise.resolve().then(probe).then((result) => {
        cached = result;
        return result;
      }).finally(() => {
        nextCheckAt = now() + CHECK_INTERVAL_MS;
        pending = null;
      });
      return pending;
    },
  };
}
