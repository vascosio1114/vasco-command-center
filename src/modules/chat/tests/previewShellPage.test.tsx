import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { test, vi } from 'vitest';

import PreviewShellPage from '@/modules/chat/preview/PreviewShellPage';

type FilePreviewPanelStubProps = {
  projectId: string;
  relativePath: string;
  onClose?: () => void;
  showOpenInNewWindow?: boolean;
};

vi.mock('@/modules/chat/preview/FilePreviewPanel', () => ({
  default: (props: FilePreviewPanelStubProps) => (
    <div data-testid="file-preview-panel-stub">{JSON.stringify(props)}</div>
  ),
}));

const renderPreviewPage = (entry: string) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/preview" element={<PreviewShellPage />} />
      </Routes>
    </MemoryRouter>,
  );

test('renders FilePreviewPanel with validated props and showOpenInNewWindow=false', () => {
  const view = renderPreviewPage('/preview?projectId=project-1&path=docs%2Freport.html');
  const stub = view.getByTestId('file-preview-panel-stub');
  assert.deepEqual(JSON.parse(stub.textContent ?? ''), {
    projectId: 'project-1',
    relativePath: 'docs/report.html',
    showOpenInNewWindow: false,
  });
  assert.equal(view.queryByText('預覽連結無效'), null);
});

const INVALID_CASES: ReadonlyArray<readonly [string, string]> = [
  ['missing projectId', '/preview?path=docs%2Freport.html'],
  ['missing path', '/preview?projectId=project-1'],
  ['missing both params', '/preview'],
  ['empty path', '/preview?projectId=project-1&path='],
  ['absolute slash path', '/preview?projectId=project-1&path=%2Fetc%2Fpasswd'],
  ['absolute backslash path', '/preview?projectId=project-1&path=%5Cserver%5Cshare'],
  ['drive-letter path C:/x', '/preview?projectId=project-1&path=C%3A%2Fx'],
  ['parent traversal ../x', '/preview?projectId=project-1&path=..%2Fx'],
  ['nested traversal a/../../b', '/preview?projectId=project-1&path=a%2F..%2F..%2Fb'],
  ['path over 1024 characters', `/preview?projectId=project-1&path=${'a'.repeat(1025)}`],
  ['bad projectId characters', '/preview?projectId=bad%2Fid&path=docs%2Freport.html'],
  ['projectId over 128 characters', `/preview?projectId=${'p'.repeat(129)}&path=docs%2Freport.html`],
];

for (const [label, entry] of INVALID_CASES) {
  test(`shows invalid notice and hides panel for ${label}`, () => {
    const view = renderPreviewPage(entry);
    assert.equal(view.getByRole('alert').textContent, '預覽連結無效');
    assert.equal(view.queryByTestId('file-preview-panel-stub'), null);
  });
}

test('sets document.title to the file basename while mounted and restores it on unmount', () => {
  document.title = 'Original Title';
  const view = renderPreviewPage('/preview?projectId=project-1&path=docs%2Fsub%2Freport.html');
  assert.equal(document.title, '預覽 · report.html');
  view.unmount();
  assert.equal(document.title, 'Original Title');
});

test('leaves document.title unchanged when preview params are invalid', () => {
  document.title = 'Original Title';
  const view = renderPreviewPage('/preview?projectId=project-1&path=..%2Fx');
  assert.equal(document.title, 'Original Title');
  view.unmount();
  assert.equal(document.title, 'Original Title');
});
