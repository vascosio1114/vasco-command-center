import assert from 'node:assert/strict';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { MAX_PREVIEW_BYTES } from '@/modules/file-tree/preview-policy.js';
import { createFilePreviewService } from '@/modules/file-tree/preview.service.js';
import type { FileTreeFileSystem, FileTreeStats } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

// path.resolve keeps fake keys aligned with the service's path.join on any platform.
const PROJECT_ROOT = path.resolve('/work/app');
const OUTSIDE_FILE = path.resolve('/work/other/notes.txt');
const PROJECT_ID = 'project-1';
const MIME_TYPES: Record<string, string> = { '.html': 'text/html', '.png': 'image/png', '.txt': 'text/plain' };

type FakeEntry = { size: number; directory?: boolean };

type FakeOptions = {
  entries?: Record<string, FakeEntry>; // absolute path -> metadata
  links?: Record<string, string>; // absolute symlink path -> absolute resolved target
};

function inProject(relativePath: string): string {
  return path.join(PROJECT_ROOT, relativePath);
}

// Fake errors embed the absolute path, like Node's, so leak checks are meaningful.
function missingPathError(candidatePath: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory, '${candidatePath}'`), { code: 'ENOENT' });
}

function createHarness(options: FakeOptions = {}) {
  const entries = new Map<string, FakeEntry>(Object.entries(options.entries ?? {}));
  entries.set(PROJECT_ROOT, { size: 0, directory: true });
  const links = new Map(Object.entries(options.links ?? {}));
  const realpathCalls: string[] = [];
  const streamedPaths: string[] = [];
  const fileSystem: Pick<FileTreeFileSystem, 'realpath' | 'stat' | 'createReadStream'> = {
    realpath: async (candidatePath) => {
      realpathCalls.push(candidatePath);
      const target = links.get(candidatePath) ?? candidatePath;
      if (!entries.has(target)) throw missingPathError(candidatePath);
      return target;
    },
    stat: async (candidatePath): Promise<FileTreeStats> => {
      const entry = entries.get(candidatePath);
      if (!entry) throw missingPathError(candidatePath);
      return {
        size: entry.size,
        mtime: new Date(0),
        mode: 0o644,
        isDirectory: () => entry.directory === true,
        isSymbolicLink: () => false,
      };
    },
    createReadStream: (candidatePath) => {
      streamedPaths.push(candidatePath);
      return Readable.from(['x']);
    },
  };
  const service = createFilePreviewService({
    fileSystem,
    projects: { getProjectPathById: async (projectId) => (projectId === PROJECT_ID ? PROJECT_ROOT : null) },
    resolveMimeType: (filePath) => MIME_TYPES[path.extname(filePath)] ?? '',
  });
  return { service, realpathCalls, streamedPaths };
}

// Asserts the AppError status and code, and that the message leaks no absolute path.
async function assertRejects(promise: Promise<unknown>, statusCode: number, code: string): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof AppError, 'expected an AppError');
  assert.equal(caught.statusCode, statusCode);
  assert.equal(caught.code, code);
  assert.equal(caught.message.includes(PROJECT_ROOT), false);
  assert.doesNotMatch(caught.message, /[\\/]work[\\/]|ENOENT/);
  return caught;
}

test('preview of an HTML file is inline, sandboxed and sized', async () => {
  const harness = createHarness({ entries: { [inProject('site/index.html')]: { size: 10 } } });
  const result = await harness.service.openFile(PROJECT_ID, 'site/index.html', 'preview');

  assert.equal(result.size, 10);
  assert.equal(result.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(result.headers['Content-Security-Policy'], 'sandbox allow-scripts');
  assert.equal(result.headers['X-Content-Type-Options'], 'nosniff');
  assert.match(result.headers['Content-Disposition'] ?? '', /^inline; filename="index\.html"/);
  assert.equal(result.headers['Content-Length'], '10');
  assert.deepEqual(harness.streamedPaths, [inProject('site/index.html')]);
  assert.equal(Object.values(result.headers).some((value) => value.includes(PROJECT_ROOT)), false);
});

test('preview of a PNG has no CSP and text types get a charset', async () => {
  const harness = createHarness({
    entries: { [inProject('logo.png')]: { size: 4 }, [inProject('notes.txt')]: { size: 2 } },
  });

  const image = await harness.service.openFile(PROJECT_ID, 'logo.png', 'preview');
  assert.equal(image.headers['Content-Type'], 'image/png');
  assert.equal(image.headers['Content-Security-Policy'], undefined);
  const text = await harness.service.openFile(PROJECT_ID, 'notes.txt', 'preview');
  assert.equal(text.headers['Content-Type'], 'text/plain; charset=utf-8');
});

test('preview caps size at MAX_PREVIEW_BYTES while download is uncapped', async () => {
  const harness = createHarness({
    entries: {
      [inProject('exact.bin')]: { size: MAX_PREVIEW_BYTES },
      [inProject('large.bin')]: { size: MAX_PREVIEW_BYTES + 1 },
    },
  });

  const exact = await harness.service.openFile(PROJECT_ID, 'exact.bin', 'preview');
  assert.equal(exact.headers['Content-Length'], String(MAX_PREVIEW_BYTES));
  const tooLarge = await assertRejects(harness.service.openFile(PROJECT_ID, 'large.bin', 'preview'), 413, 'PREVIEW_TOO_LARGE');
  assert.match(tooLarge.message, /download/i);
  assert.deepEqual(harness.streamedPaths, [inProject('exact.bin')]);
  const download = await harness.service.openFile(PROJECT_ID, 'large.bin', 'download');
  assert.equal(download.size, MAX_PREVIEW_BYTES + 1);
  assert.equal(download.headers['Content-Type'], 'application/octet-stream');
  assert.match(download.headers['Content-Disposition'] ?? '', /^attachment; filename="large\.bin"/);
});

test('invalid and denied paths are rejected before any realpath call', async () => {
  const harness = createHarness();
  for (const rawPath of ['../outside.txt', '/etc/hosts', 42]) {
    await assertRejects(harness.service.openFile(PROJECT_ID, rawPath, 'preview'), 400, 'INVALID_PREVIEW_PATH');
  }
  for (const rawPath of ['.env', '.git/config', 'keys/server.pem']) {
    await assertRejects(harness.service.openFile(PROJECT_ID, rawPath, 'preview'), 403, 'PREVIEW_PATH_DENIED');
  }
  assert.deepEqual(harness.realpathCalls, []);
});

test('unknown project is rejected with 404', async () => {
  const harness = createHarness();
  await assertRejects(harness.service.openFile('missing-project', 'notes.txt', 'preview'), 404, 'PROJECT_NOT_FOUND');
});

test('missing file is rejected with 404 without leaking the filesystem error', async () => {
  const harness = createHarness();
  await assertRejects(harness.service.openFile(PROJECT_ID, 'docs/missing.txt', 'preview'), 404, 'FILE_NOT_FOUND');
  assert.deepEqual(harness.streamedPaths, []);
});

test('symlink resolving outside the project root is rejected with 403', async () => {
  const harness = createHarness({
    entries: { [OUTSIDE_FILE]: { size: 5 } },
    links: { [inProject('link.txt')]: OUTSIDE_FILE },
  });
  await assertRejects(harness.service.openFile(PROJECT_ID, 'link.txt', 'download'), 403, 'PATH_OUTSIDE_PROJECT');
  assert.deepEqual(harness.streamedPaths, []);
});

test('symlink resolving into .git is rejected with 403', async () => {
  const harness = createHarness({
    entries: { [inProject('.git/config')]: { size: 5 } },
    links: { [inProject('docs/config')]: inProject('.git/config') },
  });
  await assertRejects(harness.service.openFile(PROJECT_ID, 'docs/config', 'preview'), 403, 'PREVIEW_PATH_DENIED');
  assert.deepEqual(harness.streamedPaths, []);
});

test('directories are rejected with 400', async () => {
  const harness = createHarness({ entries: { [inProject('src')]: { size: 0, directory: true } } });
  await assertRejects(harness.service.openFile(PROJECT_ID, 'src', 'download'), 400, 'NOT_A_FILE');
  assert.deepEqual(harness.streamedPaths, []);
});

test('createReadStream receives the resolved path while headers use the requested name', async () => {
  const harness = createHarness({
    entries: { [inProject('real/notes.txt')]: { size: 7 } },
    links: { [inProject('alias.txt')]: inProject('real/notes.txt') },
  });
  const result = await harness.service.openFile(PROJECT_ID, 'alias.txt', 'preview');
  assert.deepEqual(harness.streamedPaths, [inProject('real/notes.txt')]);
  assert.match(result.headers['Content-Disposition'] ?? '', /filename="alias\.txt"/);
});
