import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ToolFileCard, { toProjectRelativePath } from '@/modules/chat/tools/ToolFileCard';
import type { Project } from '@/shared/types';

const downloadProjectFile = vi.fn();
vi.mock('@/shared/api', () => ({
  api: { downloadProjectFile: (...args: unknown[]) => downloadProjectFile(...args) },
}));

vi.mock('@/modules/chat/preview/FilePreviewPanel', () => ({
  default: ({ projectId, relativePath, onClose }: { projectId: string; relativePath: string; onClose?: () => void }) => (
    <div data-testid="preview-stub" data-project-id={projectId} data-relative-path={relativePath}>
      <button type="button" onClick={onClose}>關閉</button>
    </div>
  ),
}));

const PROJECT: Project = { projectId: 'proj-1', displayName: 'App', fullPath: '/work/app' };
const OBJECT_URL = 'blob:mock-download';
const createObjectURL = vi.fn((_blob: Blob) => OBJECT_URL);
const revokeObjectURL = vi.fn((_url: string) => undefined);

beforeEach(() => {
  downloadProjectFile.mockReset();
  createObjectURL.mockReset().mockReturnValue(OBJECT_URL);
  revokeObjectURL.mockReset();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

describe('toProjectRelativePath', () => {
  it.each<[string, string | null | undefined, string | null]>([
    ['/work/app/src/a.ts', '/work/app', 'src/a.ts'],
    ['/other/a.ts', '/work/app', null],
    ['/work/app2/x', '/work/app', null],
    ['C:\\Work\\App\\src\\a.ts', 'c:/work/app', 'src/a.ts'],
    ['src/a.ts', '/work/app', 'src/a.ts'],
    ['../x', '/work/app', null],
    ['/work/app', '/work/app', null],
    ['/work/app/src/../secret', '/work/app', null],
    ['/work/app/', '/work/app', null],
  ])('normalises %s against %s -> %s', (filePath, root, expected) => {
    expect(toProjectRelativePath(filePath, root)).toBe(expected);
  });
});

describe('ToolFileCard', () => {
  it('renders nothing for Read tool, running status, or missing project', () => {
    const cases = [
      <ToolFileCard key="read" toolName="Read" filePath="/work/app/a.ts" selectedProject={PROJECT} status="completed" />,
      <ToolFileCard key="run" toolName="Write" filePath="/work/app/a.ts" selectedProject={PROJECT} status="running" />,
      <ToolFileCard key="proj" toolName="Write" filePath="/work/app/a.ts" selectedProject={null} status="completed" />,
    ];
    for (const element of cases) {
      const { container, unmount } = render(element);
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  it('renders Write with 新 badge and UTF-8 byte size', () => {
    render(<ToolFileCard toolName="Write" filePath="/work/app/note.txt" writtenContent="你好" selectedProject={PROJECT} status="completed" />);
    expect(screen.getByText('note.txt')).toBeTruthy();
    expect(screen.getByText('新')).toBeTruthy();
    expect(screen.getByText('6 B')).toBeTruthy();
  });

  it('renders Edit with 已改 badge and hides size', () => {
    render(<ToolFileCard toolName="Edit" filePath="/work/app/src/a.ts" writtenContent="ignored" selectedProject={PROJECT} status="completed" />);
    expect(screen.getByText('a.ts')).toBeTruthy();
    expect(screen.getByText('已改')).toBeTruthy();
    expect(screen.queryByText(/\b(B|KB|MB)\b/)).toBeNull();
  });

  it('shows outside-project note without preview or download buttons', () => {
    render(<ToolFileCard toolName="Write" filePath="/other/out.txt" selectedProject={PROJECT} status="completed" />);
    expect(screen.getByText('喺專案外，唔可以預覽')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '預覽 out.txt' })).toBeNull();
    expect(screen.queryByRole('button', { name: '下載 out.txt' })).toBeNull();
  });

  it('opens preview dialog with FilePreviewPanel props and closes on Escape and backdrop click', () => {
    render(<ToolFileCard toolName="Write" filePath="/work/app/src/a.ts" selectedProject={PROJECT} status="completed" />);
    const previewBtn = screen.getByRole('button', { name: '預覽 a.ts' });
    previewBtn.focus();
    fireEvent.click(previewBtn);

    const dialog = screen.getByRole('dialog', { name: '預覽 a.ts' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    const stub = screen.getByTestId('preview-stub');
    expect(stub.getAttribute('data-project-id')).toBe('proj-1');
    expect(stub.getAttribute('data-relative-path')).toBe('src/a.ts');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(previewBtn);

    fireEvent.click(previewBtn);
    fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('downloads via api.downloadProjectFile and shows inline error on failure', async () => {
    let downloadedAs = '';
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedAs = this.download;
    });
    downloadProjectFile.mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['hi']) });
    render(<ToolFileCard toolName="Edit" filePath="/work/app/src/a.ts" selectedProject={PROJECT} status="completed" />);

    fireEvent.click(screen.getByRole('button', { name: '下載 a.ts' }));
    await waitFor(() => expect(downloadProjectFile).toHaveBeenCalledWith('proj-1', 'src/a.ts'));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(downloadedAs).toBe('a.ts');
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith(OBJECT_URL));

    downloadProjectFile.mockResolvedValueOnce({ ok: false });
    fireEvent.click(screen.getByRole('button', { name: '下載 a.ts' }));
    expect(await screen.findByText('下載失敗')).toBeTruthy();
  });
});
