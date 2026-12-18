import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import test from 'node:test';

import express from 'express';

import { createFilePreviewRouter } from '@/modules/file-tree/preview.routes.js';
import type { createFilePreviewService } from '@/modules/file-tree/preview.service.js';
import type { FileTreeLogger } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type PreviewService = ReturnType<typeof createFilePreviewService>;
type OpenFileCall = Parameters<PreviewService['openFile']>;
type FetchResponse = Awaited<ReturnType<typeof fetch>>;

async function withPreviewServer(
  preview: PreviewService,
  run: (baseUrl: string) => Promise<void>,
  logger: FileTreeLogger = { error: () => undefined },
): Promise<void> {
  const app = express();
  app.use('/api/file-tree', createFilePreviewRouter(preview, logger));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function assertErrorHeaders(response: FetchResponse): void {
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-security-policy'), 'sandbox');
}

test('preview route returns html body, exact fake headers, preview mode, and supports HEAD', async () => {
  const body = '<!doctype html><h1>Hello</h1>';
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': 'sandbox allow-scripts',
    'Content-Disposition': 'inline; filename="index.html"; filename*=UTF-8\'\'index.html',
    'Content-Length': String(Buffer.byteLength(body)),
  };
  const calls: OpenFileCall[] = [];
  const preview: PreviewService = {
    openFile: async (...args) => {
      calls.push(args);
      return { stream: Readable.from([body]), size: Buffer.byteLength(body), headers };
    },
  };

  await withPreviewServer(preview, async (baseUrl) => {
    const url = `${baseUrl}/api/file-tree/projects/project-42/preview?path=site%2Findex.html`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    for (const [name, value] of Object.entries(headers)) {
      assert.equal(response.headers.get(name.toLowerCase()), value);
    }

    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('content-length'), headers['Content-Length']);
  });

  assert.deepEqual(calls, [
    ['project-42', 'site/index.html', 'preview'],
    ['project-42', 'site/index.html', 'preview'],
  ]);
});

test('download route passes download mode and returns attachment Content-Disposition', async () => {
  const body = 'report-bytes';
  const disposition = 'attachment; filename="q1 report.pdf"; filename*=UTF-8\'\'q1%20report.pdf';
  const calls: OpenFileCall[] = [];
  const preview: PreviewService = {
    openFile: async (...args) => {
      calls.push(args);
      return {
        stream: Readable.from([body]),
        size: Buffer.byteLength(body),
        headers: {
          'X-Content-Type-Options': 'nosniff',
          'Content-Type': 'application/pdf',
          'Content-Disposition': disposition,
          'Content-Length': String(Buffer.byteLength(body)),
        },
      };
    },
  };

  await withPreviewServer(preview, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/file-tree/projects/proj_99/download?path=reports%2Fq1%20report.pdf`,
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get('content-disposition'), disposition);
  });

  assert.deepEqual(calls, [['proj_99', 'reports/q1 report.pdf', 'download']]);
});

test('rejects ?token query param and repeated path param with 400 before calling service', async () => {
  let called = false;
  const preview: PreviewService = {
    openFile: async () => {
      called = true;
      throw new Error('service should not run');
    },
  };

  await withPreviewServer(preview, async (baseUrl) => {
    const tokenRes = await fetch(`${baseUrl}/api/file-tree/projects/project-1/preview?path=a.txt&token=abc`);
    assert.equal(tokenRes.status, 400);
    assertErrorHeaders(tokenRes);
    assert.deepEqual(await tokenRes.json(), { error: 'Send the token in the Authorization header' });

    const repeatRes = await fetch(`${baseUrl}/api/file-tree/projects/project-1/preview?path=a.txt&path=b.txt`);
    const repeatBody = await repeatRes.text();
    assert.equal(repeatRes.status, 400);
    assertErrorHeaders(repeatRes);
    assert.equal(repeatBody.includes('a.txt') || repeatBody.includes('b.txt'), false);
  });

  assert.equal(called, false);
});

test('maps AppError 403, 404, and 413 with JSON error and nosniff + sandbox headers', async () => {
  const cases = [
    { statusCode: 403, message: 'Preview path is not allowed.' },
    { statusCode: 404, message: 'File not found.' },
    { statusCode: 413, message: 'File is too large to preview; download it instead.' },
  ];
  for (const { statusCode, message } of cases) {
    const preview: PreviewService = {
      openFile: async () => {
        throw new AppError(message, { statusCode });
      },
    };
    await withPreviewServer(preview, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/preview?path=a.txt`);
      assert.equal(response.status, statusCode);
      assertErrorHeaders(response);
      assert.deepEqual(await response.json(), { error: message });
    });
  }
});

test('returns generic 500 without leaking paths on unexpected error and logs via logger', async () => {
  const logged: unknown[] = [];
  const preview: PreviewService = {
    openFile: async () => {
      throw new Error('boom at /secret/path');
    },
  };

  await withPreviewServer(
    preview,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/preview?path=notes.txt`);
      const rawBody = await response.text();
      assert.equal(response.status, 500);
      assertErrorHeaders(response);
      assert.equal(rawBody.includes('/secret'), false);
      assert.equal(rawBody.includes('notes.txt'), false);
      assert.equal(typeof (JSON.parse(rawBody) as { error: string }).error, 'string');
    },
    { error: (_message, error) => logged.push(error) },
  );

  assert.equal(logged.length, 1);
  assert.ok(logged[0] instanceof Error);
});
