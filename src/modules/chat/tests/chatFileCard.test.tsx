import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ChatFileCard, formatFileSize } from '@/modules/chat/transcript/ChatFileCard';

describe('formatFileSize', () => {
  it('formats bytes, kilobytes, and megabytes with one decimal for KB/MB', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1023)).toBe('1023 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(20 * 1024 * 1024)).toBe('20.0 MB');
  });
});

describe('ChatFileCard', () => {
  it('renders file name, new badge, formatted size, and relativePath title', () => {
    render(
      <ChatFileCard
        fileName="notes.md"
        relativePath="docs/notes.md"
        sizeBytes={1536}
        kind="new"
      />,
    );

    const name = screen.getByText('notes.md');
    expect(name.getAttribute('title')).toBe('docs/notes.md');
    expect(screen.getByText('新')).toBeTruthy();
    expect(screen.getByText('1.5 KB')).toBeTruthy();
    expect(screen.queryByText('喺專案外，唔可以預覽')).toBeNull();
  });

  it('renders edited badge and omits size when sizeBytes is not a number', () => {
    render(
      <ChatFileCard
        fileName="app.ts"
        relativePath="src/app.ts"
        sizeBytes={null}
        kind="edited"
      />,
    );

    expect(screen.getByText('app.ts')).toBeTruthy();
    expect(screen.getByText('已改')).toBeTruthy();
    expect(screen.queryByText(/\b(B|KB|MB)\b/)).toBeNull();
  });

  it('calls onPreview and onDownload when their buttons are clicked and sets aria-labels', () => {
    const onPreview = vi.fn();
    const onDownload = vi.fn();

    render(
      <ChatFileCard
        fileName="report.pdf"
        relativePath="out/report.pdf"
        sizeBytes={2048}
        kind="new"
        onPreview={onPreview}
        onDownload={onDownload}
      />,
    );

    const previewButton = screen.getByRole('button', { name: '預覽 report.pdf' });
    const downloadButton = screen.getByRole('button', { name: '下載 report.pdf' });

    expect(previewButton.getAttribute('type')).toBe('button');
    expect(downloadButton.getAttribute('type')).toBe('button');

    fireEvent.click(previewButton);
    fireEvent.click(downloadButton);

    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it('hides action buttons when their handlers are omitted', () => {
    const onPreview = vi.fn();
    const { rerender } = render(
      <ChatFileCard
        fileName="data.json"
        relativePath="data.json"
        kind="edited"
      />,
    );

    expect(screen.queryByRole('button', { name: '預覽 data.json' })).toBeNull();
    expect(screen.queryByRole('button', { name: '下載 data.json' })).toBeNull();

    rerender(
      <ChatFileCard
        fileName="data.json"
        relativePath="data.json"
        kind="edited"
        onPreview={onPreview}
      />,
    );

    expect(screen.getByRole('button', { name: '預覽 data.json' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '下載 data.json' })).toBeNull();
  });

  it('hides both buttons, falls back to fileName title, and shows note when relativePath is null', () => {
    render(
      <ChatFileCard
        fileName="external.txt"
        relativePath={null}
        sizeBytes={512}
        kind="new"
        onPreview={vi.fn()}
        onDownload={vi.fn()}
      />,
    );

    expect(screen.getByText('external.txt').getAttribute('title')).toBe('external.txt');
    expect(screen.queryByRole('button', { name: '預覽 external.txt' })).toBeNull();
    expect(screen.queryByRole('button', { name: '下載 external.txt' })).toBeNull();
    expect(screen.getByText('喺專案外，唔可以預覽')).toBeTruthy();
  });
});
