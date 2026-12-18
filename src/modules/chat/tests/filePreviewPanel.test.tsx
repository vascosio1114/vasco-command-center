import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import FilePreviewPanel from '@/modules/chat/preview/FilePreviewPanel';

const previewFile = vi.fn();
const downloadProjectFile = vi.fn();
vi.mock('@/shared/api', () => ({
  api: {
    previewFile: (...args: unknown[]) => previewFile(...args),
    downloadProjectFile: (...args: unknown[]) => downloadProjectFile(...args),
  },
}));

// jsdom has no object URLs; stubbed for the whole file because unmount cleanup
// (which revokes them) runs from the setup file's afterEach.
const OBJECT_URL = 'blob:mock-preview';
const createObjectURL = vi.fn((_blob: Blob) => OBJECT_URL);
const revokeObjectURL = vi.fn((_url: string) => undefined);
URL.createObjectURL = createObjectURL;
URL.revokeObjectURL = revokeObjectURL;

const fakeResponse = (status: number, contentType = '', body = '') => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers({ 'Content-Type': contentType }),
  text: async () => body,
  arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  blob: async () => new Blob([body], { type: contentType }),
});

beforeEach(() => {
  previewFile.mockReset();
  downloadProjectFile.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
});

const renderPanel = (relativePath: string, response?: ReturnType<typeof fakeResponse>) => {
  previewFile.mockReturnValue(response ? Promise.resolve(response) : new Promise(() => {}));
  return render(<FilePreviewPanel projectId="project-1" relativePath={relativePath} />);
};

const assertSandboxedFrame = async (path: string, type: string, markup: string) => {
  const view = renderPanel(path, fakeResponse(200, type, markup));
  const frame = await view.findByTitle('預覽');
  assert.equal(frame.tagName, 'IFRAME');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame.getAttribute('srcdoc'), markup);
  assert.equal(frame.hasAttribute('src'), false);
  assert.equal(createObjectURL.mock.calls.length, 0);
  return view;
};

test('renders HTML only as srcdoc inside an allow-scripts sandbox', async () => {
  await assertSandboxedFrame('site/index.html', 'text/html; charset=utf-8', '<h1>Hi</h1><script>window.answer = 42</script>');
});

test('renders SVG in the sandboxed frame, never as an <img>', async () => {
  const view = await assertSandboxedFrame('logo.svg', 'image/svg+xml', '<svg><circle r="1"/></svg>');
  assert.equal(view.container.querySelector('img'), null);
});

test('renders a PDF from a blob URL typed application/pdf', async () => {
  const frame = await renderPanel('docs/report.pdf', fakeResponse(200, 'application/pdf', '%PDF-1.4')).findByTitle('預覽');
  assert.equal(frame.getAttribute('src'), OBJECT_URL);
  assert.equal(createObjectURL.mock.calls[0][0].type, 'application/pdf');
});

test('renders a PNG as an <img> with a blob src', async () => {
  const image = await renderPanel('pic.png', fakeResponse(200, 'image/png', 'png')).findByRole('img', { name: 'pic.png' });
  assert.equal(image.getAttribute('src'), OBJECT_URL);
});

test('renders markdown through the shared renderer', async () => {
  await renderPanel('README.md', fakeResponse(200, 'text/markdown', '# Hello preview')).findByRole('heading', { name: 'Hello preview' });
});

test('renders TypeScript and JSON as plain text, never as markup', async () => {
  const source = 'const answer: number = 42;';
  const ts = renderPanel('src/main.ts', fakeResponse(200, 'application/x-typescript', source));
  assert.ok((await ts.findByText(source)).closest('pre'));
  ts.unmount();
  const json = '{"html":"<script>alert(1)</script>"}';
  const view = renderPanel('data.json', fakeResponse(200, 'application/json', json));
  assert.ok((await view.findByText(json)).closest('pre'));
  assert.equal(view.container.querySelector('script'), null);
});

test('offers only a download over 20 MB', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  downloadProjectFile.mockResolvedValue(fakeResponse(200, 'application/zip', 'zip'));
  const view = renderPanel('big.zip', fakeResponse(413));
  await view.findByText('檔案超過 20MB，只可以下載');
  fireEvent.click(view.getByRole('button', { name: '下載檔案' }));
  await waitFor(() => assert.equal(downloadProjectFile.mock.calls[0]?.[1], 'big.zip'));
});

test('shows the denied and missing messages', async () => {
  const denied = renderPanel('.env', fakeResponse(403));
  await denied.findByText('呢個檔案唔可以預覽');
  denied.unmount();
  await renderPanel('gone.txt', fakeResponse(404)).findByText('搵唔到檔案');
});

test('opens the app preview page in a new window without tokens or API URLs', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  fireEvent.click(renderPanel('docs/a b.html').getByRole('button', { name: '喺新視窗開啟預覽' }));
  const [url, target, features] = open.mock.calls[0];
  assert.equal(url, '/preview?projectId=project-1&path=docs%2Fa%20b.html');
  assert.equal(target, '_blank');
  assert.equal(features, 'noopener,noreferrer');
  assert.ok(!String(url).includes('token') && !String(url).includes('/api/'));
});

test('unmount aborts the request and revokes the blob URL', async () => {
  const view = renderPanel('pic.png', fakeResponse(200, 'image/png', 'png'));
  await view.findByRole('img', { name: 'pic.png' });
  const { signal } = previewFile.mock.calls[0][2] as { signal: AbortSignal };
  assert.equal(signal.aborted, false);
  view.unmount();
  assert.equal(signal.aborted, true);
  assert.ok(revokeObjectURL.mock.calls.some(([url]) => url === OBJECT_URL));
});
