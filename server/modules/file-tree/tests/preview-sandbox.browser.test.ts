import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs, { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import express from 'express';
import mime from 'mime-types';

import { createFileTreeRouter } from '@/modules/file-tree/file-tree.routes.js';
import { createFilePreviewRouter } from '@/modules/file-tree/preview.routes.js';
import { createFilePreviewService } from '@/modules/file-tree/preview.service.js';
import type { FileTreeLogger } from '@/shared/types.js';

const execFileAsync = promisify(execFile);

const BROWSER_TIMEOUT_MS = 30_000;
const SECRET_COOKIE = 'SECRET_COOKIE';
const SECRET_TOKEN = 'SECRET_TOKEN';

const DEFAULT_BROWSER_PATHS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

type ProbeResult = {
  cookie: string;
  token: string | null;
  sessionStorage: string | null;
  search: string;
  origin: string;
};

const SEED_HTML = `<!doctype html>
<html>
<body>
<p id="status"></p>
<script>
localStorage.setItem('auth-token', '${SECRET_TOKEN}');
document.getElementById('status').textContent = 'seeded';
</script>
</body>
</html>`;

// Identical probe script used by both control.html (unsandboxed) and evil.html (previewed).
// Wrapping document.cookie avoids aborting the script when Chromium throws SecurityError on
// an opaque-origin sandboxed document, while control.html proves the same call reads cookies.
const PROBE_HTML = `<!doctype html>
<html>
<body>
<pre id="out"></pre>
<script>
function readSafely(read) {
  try {
    return read();
  } catch (error) {
    const name = error && typeof error.name === 'string' ? error.name : 'Error';
    return 'BLOCKED:' + name;
  }
}
const result = {
  cookie: readSafely(() => document.cookie),
  token: readSafely(() => localStorage.getItem('auth-token')),
  sessionStorage: readSafely(() => sessionStorage.getItem('auth-token')),
  search: location.search,
  origin: window.origin,
};
document.getElementById('out').textContent = JSON.stringify(result);
</script>
</body>
</html>`;

function findChromiumBrowser(): string | null {
  const configured = process.env.CHROME_PATH?.trim();
  const candidates = configured ? [configured] : DEFAULT_BROWSER_PATHS;
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function removeTempDir(dirPath: string): Promise<void> {
  try {
    await fsPromises.rm(dirPath, { recursive: true, force: true });
  } catch {
    // On Windows, headless Chromium may release profile locks slightly after exit.
    await delay(500);
    try {
      await fsPromises.rm(dirPath, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup; avoid printing temp or profile paths.
    }
  }
}

async function withSandboxServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const projectDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'preview-sandbox-project-'));
  try {
    await fsPromises.writeFile(path.join(projectDir, 'evil.html'), PROBE_HTML, 'utf8');
    await fsPromises.writeFile(path.join(projectDir, 'control.html'), PROBE_HTML, 'utf8');

    const previewService = createFilePreviewService({
      fileSystem: {
        realpath: (candidatePath) => fsPromises.realpath(candidatePath),
        stat: (candidatePath) => fsPromises.stat(candidatePath),
        createReadStream: (filePath) => fs.createReadStream(filePath),
      },
      projects: {
        getProjectPathById: () => projectDir,
      },
      resolveMimeType: (filePath) => mime.lookup(filePath) || 'application/octet-stream',
    });
    const logger: FileTreeLogger = { error: () => undefined };

    const app = express();
    app.get('/seed', (_request, response) => {
      response.setHeader('Set-Cookie', `session=${SECRET_COOKIE}; Path=/; Max-Age=600; SameSite=Lax`);
      response.type('text/html; charset=utf-8').send(SEED_HTML);
    });
    app.get('/control.html', async (_request, response, next) => {
      try {
        const html = await fsPromises.readFile(path.join(projectDir, 'control.html'), 'utf8');
        response.type('text/html; charset=utf-8').send(html);
      } catch (error) {
        next(error);
      }
    });
    // Intentionally mounted without auth middleware to model the worst case where HTML is served.
    app.use('/api/file-tree', createFilePreviewRouter(previewService, logger));
    // The older raw-content route, backed by a fake service that streams the real file.
    const unexpected = async (): Promise<never> => { throw new Error('unexpected call'); };
    app.use('/api/file-tree', createFileTreeRouter({
      browseWorkspace: unexpected, createWorkspaceFolder: unexpected, readTextFile: unexpected,
      saveTextFile: unexpected, listProjectFiles: unexpected, createEntry: unexpected,
      renameEntry: unexpected, deleteEntry: unexpected, storeUploadedFiles: unexpected,
      openFile: async (_projectId, filePath) => ({
        contentType: mime.lookup(filePath) || 'application/octet-stream',
        stream: fs.createReadStream(path.join(projectDir, path.basename(filePath))),
      }),
    }, (_request, _response, next) => next(), { maximumFileSizeMegabytes: 1, maximumFileCount: 1 }, logger));

    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected TCP server address');
      }
      await run(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    }
  } finally {
    await removeTempDir(projectDir);
  }
}

async function dumpDom(browserPath: string, profileDir: string, url: string): Promise<string> {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profileDir}`,
    '--dump-dom',
    url,
  ];
  try {
    const { stdout } = await execFileAsync(browserPath, args, {
      encoding: 'utf8',
      timeout: BROWSER_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'unknown';
    throw new Error(`Chromium --dump-dom failed for ${url} (code: ${code})`);
  }
}

function parseProbeOutput(dom: string): ProbeResult {
  const match = /<pre\s+id="out"[^>]*>([\s\S]*?)<\/pre>/i.exec(dom);
  assert.ok(match, 'expected <pre id="out"> element in dumped DOM');
  const decoded = (match[1] ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  assert.ok(decoded.length > 0, 'expected probe script to write JSON into #out');
  const parsed = JSON.parse(decoded) as Partial<ProbeResult>;
  assert.equal(typeof parsed.cookie, 'string', 'expected probe cookie to be a string');
  assert.ok(parsed.token === null || typeof parsed.token === 'string', 'expected probe token to be string or null');
  assert.ok(
    parsed.sessionStorage === null || typeof parsed.sessionStorage === 'string',
    'expected probe sessionStorage to be string or null',
  );
  assert.equal(typeof parsed.search, 'string', 'expected probe search to be a string');
  assert.equal(typeof parsed.origin, 'string', 'expected probe origin to be a string');
  return parsed as ProbeResult;
}

test('previewed HTML cannot read app cookies, localStorage, or sessionStorage in Chromium', async (t) => {
  const browserPath = findChromiumBrowser();
  if (!browserPath) {
    t.skip('No Chromium browser found in CHROME_PATH or standard install locations');
    return;
  }

  const profileDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'preview-sandbox-profile-'));
  try {
    await withSandboxServer(async (baseUrl) => {
      const seedDom = await dumpDom(browserPath, profileDir, `${baseUrl}/seed`);
      assert.ok(seedDom.includes('seeded'), 'expected /seed page to confirm seeding');

      const controlDom = await dumpDom(browserPath, profileDir, `${baseUrl}/control.html`);
      const control = parseProbeOutput(controlDom);
      assert.ok(control.cookie.includes(SECRET_COOKIE), 'control page must see the seeded cookie');
      assert.equal(control.token, SECRET_TOKEN, 'control page must see the seeded auth token');

      for (const previewUrl of [
        `${baseUrl}/api/file-tree/projects/p1/preview?path=evil.html`,
        `${baseUrl}/api/file-tree/projects/p1/files/content?path=evil.html`,
      ]) {
      const previewDom = await dumpDom(browserPath, profileDir, previewUrl);
      const preview = parseProbeOutput(previewDom);

      assert.ok(
        preview.cookie === '' || preview.cookie.startsWith('BLOCKED:'),
        `expected sandboxed cookie access to be empty or blocked, got: ${JSON.stringify(preview.cookie)}`,
      );
      assert.equal(preview.cookie.includes(SECRET_COOKIE), false);
      assert.ok(
        preview.token === null || preview.token.startsWith('BLOCKED:'),
        `expected sandboxed localStorage access to be blocked or null, got: ${JSON.stringify(preview.token)}`,
      );
      assert.notEqual(preview.token, SECRET_TOKEN);
      assert.ok(
        preview.sessionStorage === null || preview.sessionStorage.startsWith('BLOCKED:'),
        `expected sandboxed sessionStorage access to be blocked or null, got: ${JSON.stringify(preview.sessionStorage)}`,
      );
      assert.notEqual(preview.sessionStorage, SECRET_TOKEN);
      assert.equal(preview.origin, 'null');
      assert.equal(previewDom.includes(SECRET_COOKIE), false);
      assert.equal(previewDom.includes(SECRET_TOKEN), false);
      }
    });
  } finally {
    await removeTempDir(profileDir);
  }
});

test('preview HTTP responses send sandbox CSP, nosniff, and reject query tokens', async () => {
  await withSandboxServer(async (baseUrl) => {
    const previewResponse = await fetch(`${baseUrl}/api/file-tree/projects/p1/preview?path=evil.html`);
    assert.equal(previewResponse.status, 200);
    assert.equal(previewResponse.headers.get('content-security-policy'), 'sandbox allow-scripts');
    assert.equal(previewResponse.headers.get('x-content-type-options'), 'nosniff');
    await previewResponse.text();

    const tokenResponse = await fetch(
      `${baseUrl}/api/file-tree/projects/p1/preview?path=evil.html&token=${SECRET_TOKEN}`,
    );
    assert.equal(tokenResponse.status, 400);
    const tokenBody = await tokenResponse.text();
    assert.equal(tokenBody.includes(SECRET_TOKEN), false);

    // The raw-content route: same headers for HTML, nosniff for everything, no token in URLs.
    const contentResponse = await fetch(`${baseUrl}/api/file-tree/projects/p1/files/content?path=evil.html`);
    assert.equal(contentResponse.status, 200);
    assert.equal(contentResponse.headers.get('content-security-policy'), 'sandbox allow-scripts');
    assert.equal(contentResponse.headers.get('x-content-type-options'), 'nosniff');
    await contentResponse.text();
    const contentTokenResponse = await fetch(
      `${baseUrl}/api/file-tree/projects/p1/files/content?path=evil.html&token=${SECRET_TOKEN}`,
    );
    assert.equal(contentTokenResponse.status, 400);
    assert.equal((await contentTokenResponse.text()).includes(SECRET_TOKEN), false);
  });
});
