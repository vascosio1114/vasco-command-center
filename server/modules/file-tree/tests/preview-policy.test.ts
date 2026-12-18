import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  MAX_PREVIEW_BYTES,
  assertResolvedInsideRoot,
  isDeniedPreviewPath,
  normalizePreviewPath,
  previewResponseHeaders,
} from '@/modules/file-tree/preview-policy.js';
import { AppError } from '@/shared/utils.js';

function assertAppError(run: () => unknown, statusCode: number, code: string): void {
  assert.throws(run, (error: unknown) =>
    error instanceof AppError && error.statusCode === statusCode && error.code === code);
}

test('MAX_PREVIEW_BYTES is 20 MiB', () => {
  assert.equal(MAX_PREVIEW_BYTES, 20 * 1024 * 1024);
});

const invalidPathCases: Array<[string, unknown]> = [
  ['a non-string', 42],
  ['an empty string', ''],
  ['a path with only dots and slashes', './/.'],
  ['an over-long path', 'a'.repeat(1025)],
  ['a NUL byte', 'a\u0000b'],
  ['a control character', 'a\u001fb'],
  ['a leading slash', '/etc/passwd'],
  ['a leading backslash', '\\x\\y'],
  ['a UNC path', '\\\\server\\share\\x'],
  ['a drive letter', 'C:/x'],
  ['a drive-relative path', 'c:x'],
  ['a backslash parent segment', '..\\x'],
  ['a nested parent segment', 'a/../../b'],
  ['a Windows-trimmed parent segment', 'a/.. /b'],
  ['an alternate data stream', 'file.txt:stream'],
];

for (const [label, input] of invalidPathCases) {
  test(`normalizePreviewPath rejects ${label}`, () => {
    assertAppError(() => normalizePreviewPath(input), 400, 'INVALID_PREVIEW_PATH');
  });
}

const normalizedPathCases: Array<[string, string]> = [
  ['src/a.ts', 'src/a.ts'],
  ['./docs//report.html', 'docs/report.html'],
  ['img\\logo.png', 'img/logo.png'],
  ['a/./b/', 'a/b'],
];

for (const [input, expected] of normalizedPathCases) {
  test(`normalizePreviewPath normalizes ${input}`, () => {
    assert.equal(normalizePreviewPath(input), expected);
  });
}

const deniedPaths = [
  '.git/config', '.GIT/config', 'sub/.git/HEAD', '.git./config', 'a\\.git\\config',
  '.ssh/known_hosts', '.vasco-os/settings.json', '.env', 'a/.Env.local', '.env.production',
  'Keys/ID_RSA', 'id_ed25519.pub', 'certs/server.pem', 'notes/server.KEY', 'secrets/blob.dpapi',
  '.vasco-os/dispatch-ledger.jsonl', '.vasco-os/cache/api-TOKEN.txt',
];

const allowedPaths = [
  'docs/report.html', 'src/a.ts', 'img/logo.png', 'env-notes.md', 'keyboard.md',
  '.gitignore', 'docs/ledger.md', 'docs/my.env.txt', 'id-card.png',
];

for (const [relativePath, expected] of [
  ...deniedPaths.map((entry) => [entry, true] as const),
  ...allowedPaths.map((entry) => [entry, false] as const),
]) {
  test(`isDeniedPreviewPath ${expected ? 'denies' : 'allows'} ${relativePath}`, () => {
    assert.equal(isDeniedPreviewPath(relativePath), expected);
  });
}

test('assertResolvedInsideRoot accepts targets inside the root', () => {
  assert.doesNotThrow(() => assertResolvedInsideRoot('/work/app', '/work/app/src/a.ts', path.posix));
  assert.doesNotThrow(() => assertResolvedInsideRoot('C:\\Work\\App', 'c:\\work\\app\\a.ts', path.win32));
});

const rootRejectionCases: Array<[string, string, string, typeof path, string]> = [
  ['the root itself', '/work/app', '/work/app', path.posix, 'PATH_OUTSIDE_PROJECT'],
  ['a sibling sharing the prefix', '/work/app', '/work/app2/x', path.posix, 'PATH_OUTSIDE_PROJECT'],
  ['the parent directory', '/work/app', '/work', path.posix, 'PATH_OUTSIDE_PROJECT'],
  ['an unrelated path', '/work/app', '/etc/passwd', path.posix, 'PATH_OUTSIDE_PROJECT'],
  ['another win32 drive', 'C:\\Work\\App', 'D:\\Work\\App\\a.ts', path.win32, 'PATH_OUTSIDE_PROJECT'],
  ['a symlink into .git', '/work/app', '/work/app/.git/config', path.posix, 'PREVIEW_PATH_DENIED'],
];

for (const [label, root, target, pathModule, code] of rootRejectionCases) {
  test(`assertResolvedInsideRoot rejects ${label}`, () => {
    assertAppError(() => assertResolvedInsideRoot(root, target, pathModule), 403, code);
  });
}

test('previewResponseHeaders sandboxes executable content types', () => {
  for (const contentType of ['text/html; charset=utf-8', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/xml; charset=utf-8']) {
    const headers = previewResponseHeaders(contentType, 'inline', 'page.html');
    assert.equal(headers['Content-Security-Policy'], 'sandbox allow-scripts');
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  }
});

test('previewResponseHeaders omits the CSP for images', () => {
  assert.deepEqual(previewResponseHeaders('image/png', 'inline', 'logo.png'), {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Type': 'image/png',
    'Content-Disposition': `inline; filename="logo.png"; filename*=UTF-8''logo.png`,
  });
});

const dispositionCases: Array<[string, string]> = [
  ['a"b\r\nc/d\\\u00e9.txt', `attachment; filename="abcd_.txt"; filename*=UTF-8''a%22bcd%C3%A9.txt`],
  ["it's (1).txt", `attachment; filename="it's (1).txt"; filename*=UTF-8''it%27s%20%281%29.txt`],
  ['\uD800.txt', `attachment; filename="_.txt"; filename*=UTF-8''%EF%BF%BD.txt`],
  ['', `attachment; filename="download"; filename*=UTF-8''`],
];

for (const [fileName, expected] of dispositionCases) {
  test(`previewResponseHeaders encodes ${JSON.stringify(fileName)} safely`, () => {
    const headers = previewResponseHeaders('application/octet-stream', 'attachment', fileName);
    assert.equal(headers['Content-Disposition'], expected);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.doesNotMatch(headers['Content-Disposition'] ?? '', /[\r\n]/);
  });
}
