import { DownloadIcon, EyeIcon, FileIcon } from 'lucide-react';
import { memo } from 'react';

import { cn } from '@/shared/utils';

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

type ChatFileCardProps = {
  fileName: string;
  relativePath: string | null;
  sizeBytes?: number | null;
  kind: 'new' | 'edited';
  onPreview?: () => void;
  onDownload?: () => void;
};

const ACTION_BUTTON_CLASS =
  'inline-flex min-h-11 shrink-0 touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-border/80 dark:bg-card dark:hover:bg-accent/80';

/** Formats a byte count into B, KB, or MB (one decimal place for KB and MB). */
export function formatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_KB) {
    return `${bytes} B`;
  }
  if (bytes < BYTES_PER_MB) {
    return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
  }
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}

/**
 * Compact card displaying a file created or edited by the agent.
 * Intended for the chat module's transcript components to show file metadata
 * and optional preview or download actions.
 */
export const ChatFileCard = memo(function ChatFileCard({
  fileName,
  relativePath,
  sizeBytes,
  kind,
  onPreview,
  onDownload,
}: ChatFileCardProps) {
  const canAccessFile = relativePath !== null;
  const formattedSize = typeof sizeBytes === 'number' ? formatFileSize(sizeBytes) : null;
  const isNew = kind === 'new';
  const showActions = canAccessFile && Boolean(onPreview || onDownload);

  return (
    <div className="flex max-w-full flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-2.5 text-left shadow-sm dark:border-border/80">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary dark:bg-primary/15">
        <FileIcon className="h-5 w-5" aria-hidden />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p
            className="truncate text-sm font-medium text-foreground"
            title={relativePath ?? fileName}
          >
            {fileName}
          </p>
          <span
            className={cn(
              'inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-xs font-medium',
              isNew
                ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
                : 'bg-amber-500/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
            )}
          >
            {isNew ? '新' : '已改'}
          </span>
        </div>

        {formattedSize !== null && (
          <p className="mt-0.5 text-xs text-muted-foreground">{formattedSize}</p>
        )}

        {!canAccessFile && (
          <p className="mt-0.5 text-xs text-muted-foreground">喺專案外，唔可以預覽</p>
        )}
      </div>

      {showActions && (
        <div className="flex shrink-0 items-center gap-1.5">
          {onPreview && (
            <button
              type="button"
              onClick={onPreview}
              aria-label={`預覽 ${fileName}`}
              className={ACTION_BUTTON_CLASS}
            >
              <EyeIcon className="h-4 w-4 shrink-0" aria-hidden />
              <span>預覽</span>
            </button>
          )}
          {onDownload && (
            <button
              type="button"
              onClick={onDownload}
              aria-label={`下載 ${fileName}`}
              className={ACTION_BUTTON_CLASS}
            >
              <DownloadIcon className="h-4 w-4 shrink-0" aria-hidden />
              <span>下載</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});

ChatFileCard.displayName = 'ChatFileCard';
