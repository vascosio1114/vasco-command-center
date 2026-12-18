import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import FilePreviewPanel from '@/modules/chat/preview/FilePreviewPanel';
import { ChatFileCard } from '@/modules/chat/transcript/ChatFileCard';
import { api } from '@/shared/api';
import type { Project, ToolStatus } from '@/shared/types';

type ToolFileCardProps = {
  toolName: string;
  filePath?: string | null;
  writtenContent?: string | null;
  selectedProject?: Project | null;
  status?: ToolStatus;
};

const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const PREVIEW_BUTTON_SELECTOR = 'button[aria-label^="預覽 "]';

const isSafeRelativePath = (candidate: string): boolean =>
  candidate.length > 0 && !candidate.split('/').includes('..');

/**
 * Normalises a tool file path to a forward-slash path relative to `projectRoot`,
 * returning null when it is empty, contains `..` segments, or lies outside the root.
 */
export function toProjectRelativePath(
  filePath: string,
  projectRoot: string | undefined | null,
): string | null {
  if (!filePath) return null;
  const isUnc = filePath.startsWith('\\\\');
  const normalizedFile = filePath.replace(/\\/g, '/');
  const isAbsolute = isUnc || normalizedFile.startsWith('/') || WINDOWS_DRIVE_RE.test(normalizedFile);
  if (!isAbsolute) return isSafeRelativePath(normalizedFile) ? normalizedFile : null;

  const normalizedRoot = projectRoot ? projectRoot.replace(/\\/g, '/').replace(/\/+$/, '') : '';
  if (!normalizedRoot) return null;

  const prefix = `${normalizedRoot}/`;
  const caseInsensitive = WINDOWS_DRIVE_RE.test(normalizedFile) || WINDOWS_DRIVE_RE.test(normalizedRoot);
  const fileComparable = caseInsensitive ? normalizedFile.toLowerCase() : normalizedFile;
  const prefixComparable = caseInsensitive ? prefix.toLowerCase() : prefix;
  if (!fileComparable.startsWith(prefixComparable)) return null;

  const relative = normalizedFile.slice(prefix.length);
  return isSafeRelativePath(relative) ? relative : null;
}

/**
 * Used by the chat module's ToolRenderer under completed Write and Edit tool
 * calls to show a file card with modal preview and authenticated download.
 */
export default memo(function ToolFileCard({
  toolName, filePath, writtenContent, selectedProject, status,
}: ToolFileCardProps) {
  // Tracks whether the portaled file preview modal dialog is currently open.
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  // Tracks whether the latest download failed so an inline error note can be shown.
  const [downloadFailed, setDownloadFailed] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewTriggerRef = useRef<HTMLElement | null>(null);
  const wasPreviewOpenRef = useRef(false);
  const isDownloadingRef = useRef(false);

  const projectId = selectedProject?.projectId ?? '';
  const validFilePath = typeof filePath === 'string' && filePath.trim().length > 0 ? filePath : '';
  const shouldRender = (toolName === 'Write' || toolName === 'Edit')
    && status === 'completed' && validFilePath.length > 0 && projectId.length > 0;

  const fileName = validFilePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || validFilePath;
  const relativePath = shouldRender
    ? toProjectRelativePath(validFilePath, selectedProject?.fullPath || selectedProject?.path)
    : null;
  const sizeBytes = shouldRender && toolName === 'Write' && typeof writtenContent === 'string'
    ? new TextEncoder().encode(writtenContent).length
    : null;

  const handleClosePreview = useCallback(() => setIsPreviewOpen(false), []);

  const handleOpenPreview = useCallback(() => {
    const active = document.activeElement;
    previewTriggerRef.current = active instanceof HTMLElement && containerRef.current?.contains(active)
      ? active
      : containerRef.current?.querySelector<HTMLButtonElement>(PREVIEW_BUTTON_SELECTOR) ?? null;
    setIsPreviewOpen(true);
  }, []);

  const handleDownload = useCallback(() => {
    if (!projectId || relativePath === null || isDownloadingRef.current) return;
    isDownloadingRef.current = true;
    setDownloadFailed(false);
    void (async () => {
      try {
        const response = await api.downloadProjectFile(projectId, relativePath);
        if (!response.ok) {
          setDownloadFailed(true);
          return;
        }
        const blobUrl = URL.createObjectURL(await response.blob());
        const anchor = document.createElement('a');
        anchor.href = blobUrl;
        anchor.download = fileName;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
      } catch {
        setDownloadFailed(true);
      } finally {
        isDownloadingRef.current = false;
      }
    })();
  }, [fileName, projectId, relativePath]);

  useEffect(() => {
    if (isPreviewOpen && shouldRender && relativePath !== null) {
      wasPreviewOpenRef.current = true;
      dialogRef.current?.focus();
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setIsPreviewOpen(false);
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
    if (wasPreviewOpenRef.current) {
      wasPreviewOpenRef.current = false;
      const target = previewTriggerRef.current
        ?? containerRef.current?.querySelector<HTMLButtonElement>(PREVIEW_BUTTON_SELECTOR);
      previewTriggerRef.current = null;
      target?.focus();
    }
  }, [isPreviewOpen, relativePath, shouldRender]);

  if (!shouldRender) return null;

  return (
    <div ref={containerRef} className="mt-2">
      <ChatFileCard
        fileName={fileName}
        relativePath={relativePath}
        sizeBytes={sizeBytes}
        kind={toolName === 'Write' ? 'new' : 'edited'}
        onPreview={relativePath !== null ? handleOpenPreview : undefined}
        onDownload={relativePath !== null ? handleDownload : undefined}
      />
      {downloadFailed && <p role="alert" className="mt-1 text-xs text-destructive">下載失敗</p>}
      {isPreviewOpen && relativePath !== null && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) setIsPreviewOpen(false);
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`預覽 ${fileName}`}
            tabIndex={-1}
            className="flex h-[85vh] w-[90vw] max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl focus:outline-none"
          >
            <FilePreviewPanel projectId={projectId} relativePath={relativePath} onClose={handleClosePreview} />
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
});
