import { memo, useEffect, useState } from 'react';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { api } from '@/shared/api';

type FilePreviewPanelProps = {
  projectId: string;
  relativePath: string;
  onClose?: () => void;
  showOpenInNewWindow?: boolean;
};

type PreviewState =
  | { kind: 'loading' | 'unsupported' }
  | { kind: 'error'; status: number }
  | { kind: 'sandboxed' | 'markdown' | 'code'; text: string }
  | { kind: 'pdf' | 'image'; url: string };

// Markup that can run script. Only ever rendered through srcDoc inside an
// allow-scripts-only sandbox, i.e. an opaque origin with no access to the app.
const SANDBOXED_MEDIA_TYPES = new Set(['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml']);

// Non-text/* media types that are still safe to show as plain source text.
const CODE_MEDIA_TYPES = new Set([
  'application/json', 'application/javascript', 'application/x-javascript', 'application/typescript',
  'application/x-typescript', 'application/x-sh', 'application/yaml', 'application/x-yaml', 'application/sql',
]);

const ERROR_MESSAGES: Record<number, string> = {
  403: '呢個檔案唔可以預覽',
  404: '搵唔到檔案',
  413: '檔案超過 20MB，只可以下載',
};

const BUTTON_CLASS =
  'rounded-md border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-zinc-800';
const FRAME_CLASS = 'block h-full w-full border-0 bg-white';

// Rendering follows the response media type; the file extension alone never decides it.
const getMediaType = (response: Response) =>
  (response.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();

const isMarkdown = (mediaType: string, fileName: string) =>
  mediaType === 'text/markdown' || (mediaType === 'text/plain' && /\.(md|markdown)$/i.test(fileName));

const isPlainText = (mediaType: string) =>
  mediaType.startsWith('text/') || CODE_MEDIA_TYPES.has(mediaType) || mediaType.endsWith('+json');

function FilePreviewPanelRenderer({ projectId, relativePath, onClose, showOpenInNewWindow = true }: FilePreviewPanelProps) {
  const fileName = relativePath.split(/[\\/]/).pop() || relativePath;
  // What the body shows for the current file: load progress, an error, or the decoded content.
  const [preview, setPreview] = useState<PreviewState>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    // Object URL created by this load; revoked on cleanup or when the load lost the race.
    let objectUrl: string | null = null;
    setPreview({ kind: 'loading' });

    const load = async (): Promise<PreviewState> => {
      const response = await api.previewFile(projectId, relativePath, { signal: controller.signal });
      if (!response.ok) return { kind: 'error', status: response.status };
      const mediaType = getMediaType(response);
      // Checked before text/* so text/html and text/xml never reach an unsandboxed path.
      if (SANDBOXED_MEDIA_TYPES.has(mediaType) || mediaType.endsWith('+xml')) {
        return { kind: 'sandboxed', text: await response.text() };
      }
      if (mediaType === 'application/pdf' || mediaType.startsWith('image/')) {
        const isPdf = mediaType === 'application/pdf';
        const buffer = await response.arrayBuffer();
        // The PDF frame cannot be sandboxed (Chrome refuses), so its blob type is
        // pinned to application/pdf and can never be parsed as HTML.
        objectUrl = URL.createObjectURL(new Blob([buffer], { type: isPdf ? 'application/pdf' : mediaType }));
        return { kind: isPdf ? 'pdf' : 'image', url: objectUrl };
      }
      if (isMarkdown(mediaType, fileName)) return { kind: 'markdown', text: await response.text() };
      if (isPlainText(mediaType)) return { kind: 'code', text: await response.text() };
      return { kind: 'unsupported' };
    };

    load()
      .then((next) => {
        if (controller.signal.aborted) {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        } else {
          setPreview(next);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.error(`Failed to preview "${relativePath}":`, error);
        setPreview({ kind: 'error', status: 0 });
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, relativePath, fileName]);

  const downloadFile = async () => {
    try {
      const response = await api.downloadProjectFile(projectId, relativePath);
      if (!response.ok) return;
      const blobUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = fileName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    } catch (error) {
      console.error(`Failed to download "${relativePath}":`, error);
    }
  };

  // Opens the app's own shell page, which re-fetches with auth. Never hand a
  // file URL, API URL or token to a new browsing context.
  const openInNewWindow = () => {
    const url = `/preview?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(relativePath)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const notice = (message: string, offerDownload: boolean) => (
    <div role="alert" className="flex flex-col items-start gap-3 p-4 text-sm text-muted-foreground">
      <p>{message}</p>
      {offerDownload && (
        <button type="button" aria-label="下載檔案" onClick={() => void downloadFile()} className={BUTTON_CLASS}>下載檔案</button>
      )}
    </div>
  );

  const renderBody = () => {
    switch (preview.kind) {
      case 'loading':
        return <p role="status" className="p-4 text-sm text-muted-foreground">載入中…</p>;
      case 'error':
        return notice(ERROR_MESSAGES[preview.status] ?? '預覽失敗', preview.status === 413);
      case 'sandboxed':
        // Exactly "allow-scripts": no same-origin, popups, forms or top navigation.
        return <iframe title="預覽" sandbox="allow-scripts" srcDoc={preview.text} referrerPolicy="no-referrer" className={FRAME_CLASS} />;
      case 'pdf':
        return <iframe title="預覽" src={preview.url} className={FRAME_CLASS} />;
      case 'image':
        return <img src={preview.url} alt={fileName} className="mx-auto max-h-full max-w-full object-contain p-4" />;
      case 'markdown':
        return <Markdown className="prose prose-sm max-w-none p-4 dark:prose-invert">{preview.text}</Markdown>;
      case 'code':
        return <pre className="m-0 min-h-full whitespace-pre bg-muted/50 p-4 font-mono text-xs text-foreground dark:bg-zinc-900"><code>{preview.text}</code></pre>;
      default:
        return notice('呢種檔案唔支援預覽', true);
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-col bg-background text-foreground" aria-label={`預覽 ${fileName}`}>
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={relativePath}>{fileName}</span>
        {showOpenInNewWindow && <button type="button" aria-label="喺新視窗開啟預覽" onClick={openInNewWindow} className={BUTTON_CLASS}>⧉ 新視窗</button>}
        <button type="button" aria-label={`下載 ${fileName}`} onClick={() => void downloadFile()} className={BUTTON_CLASS}>下載</button>
        {onClose && <button type="button" aria-label="關閉預覽" onClick={onClose} className={BUTTON_CLASS}>關閉</button>}
      </header>
      <div className="relative min-h-0 flex-1 overflow-auto">{renderBody()}</div>
    </section>
  );
}

/**
 * Used by the chat module's file preview surfaces (side panel and the /preview
 * shell page) to show a project file without letting it run in the app origin.
 */
export default memo(FilePreviewPanelRenderer);
