import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

import FilePreviewPanel from '@/modules/chat/preview/FilePreviewPanel';

const PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_RELATIVE_PATH_LENGTH = 1024;
const INVALID_LINK_MESSAGE = '預覽連結無效';

type ValidatedPreviewParams = {
  projectId: string;
  relativePath: string;
  basename: string;
};

function isValidRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > MAX_RELATIVE_PATH_LENGTH) {
    return false;
  }
  if (value.startsWith('/') || value.startsWith('\\') || value.includes(':') || value.includes('\0')) {
    return false;
  }
  return !value.split(/[\\/]/).some((segment) => segment === '..');
}

function getBasename(relativePath: string): string {
  return relativePath.split(/[\\/]/).filter(Boolean).pop() || relativePath;
}

function parsePreviewParams(searchParams: URLSearchParams): ValidatedPreviewParams | null {
  const projectId = searchParams.get('projectId');
  const relativePath = searchParams.get('path');
  if (projectId === null || relativePath === null) {
    return null;
  }
  if (!PROJECT_ID_PATTERN.test(projectId) || !isValidRelativePath(relativePath)) {
    return null;
  }
  return {
    projectId,
    relativePath,
    basename: getBasename(relativePath),
  };
}

/**
 * Used by App's /preview route to show a project file inside the sandboxed
 * preview panel in a standalone browser window opened from FilePreviewPanel.
 */
export default function PreviewShellPage() {
  const [searchParams] = useSearchParams();
  const params = parsePreviewParams(searchParams);
  const basename = params?.basename ?? null;

  useEffect(() => {
    if (basename === null) {
      return;
    }
    const previousTitle = document.title;
    document.title = `預覽 · ${basename}`;
    return () => {
      document.title = previousTitle;
    };
  }, [basename]);

  if (!params) {
    return (
      <main className="flex h-dvh items-center justify-center bg-background p-4 text-foreground">
        <p role="alert" className="text-sm text-muted-foreground">
          {INVALID_LINK_MESSAGE}
        </p>
      </main>
    );
  }

  return (
    <main className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      <FilePreviewPanel
        projectId={params.projectId}
        relativePath={params.relativePath}
        showOpenInNewWindow={false}
      />
    </main>
  );
}
