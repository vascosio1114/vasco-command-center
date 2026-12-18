import path from 'node:path';
import type { Readable } from 'node:stream';

import {
  MAX_PREVIEW_BYTES,
  assertResolvedInsideRoot,
  isDeniedPreviewPath,
  normalizePreviewPath,
  previewResponseHeaders,
} from '@/modules/file-tree/preview-policy.js';
import type { FileTreeFileSystem, FileTreeProjectGateway, FileTreeStats } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type FilePreviewServiceDependencies = {
  fileSystem: Pick<FileTreeFileSystem, 'realpath' | 'stat' | 'createReadStream'>;
  projects: FileTreeProjectGateway;
  resolveMimeType(filePath: string): string;
  // Preview size cap in bytes (default MAX_PREVIEW_BYTES); downloads are never capped.
  maxPreviewBytes?: number;
};

type FilePreviewService = {
  openFile(projectId: string, rawPath: unknown, mode: 'preview' | 'download'): Promise<{
    stream: Readable;
    size: number;
    headers: Record<string, string>;
  }>;
};

function previewPathDenied(): AppError {
  return new AppError('Preview path is not allowed.', { statusCode: 403, code: 'PREVIEW_PATH_DENIED' });
}

// Filesystem failures map to fixed messages so neither the OS error text nor
// any absolute path reaches the client.
function mapFileSystemError(error: unknown): AppError {
  const errorCode = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : null;
  if (errorCode === 'ENOENT' || errorCode === 'ENOTDIR') {
    return new AppError('File not found.', { statusCode: 404, code: 'FILE_NOT_FOUND' });
  }
  return previewPathDenied();
}

// Text types are served as UTF-8 unless the MIME resolver already chose a charset.
function withTextCharset(contentType: string): string {
  return /^text\//i.test(contentType) && !/;\s*charset=/i.test(contentType)
    ? `${contentType}; charset=utf-8`
    : contentType;
}

/**
 * Creates the File Tree preview/download workflow. Consumed by the File Tree
 * module composition root (preview routes, upcoming ticket) to open a project
 * file: every `preview-policy.ts` check runs before a stream is opened, the
 * stream reads the symlink-resolved path rather than the client path, and
 * errors are AppErrors that never contain absolute paths or OS error text.
 */
export function createFilePreviewService(dependencies: FilePreviewServiceDependencies): FilePreviewService {
  const { fileSystem, projects } = dependencies;
  const maxPreviewBytes = dependencies.maxPreviewBytes ?? MAX_PREVIEW_BYTES;

  return {
    async openFile(projectId, rawPath, mode) {
      // Validate and deny-check the client path before touching the disk.
      const normalizedPath = normalizePreviewPath(rawPath);
      if (isDeniedPreviewPath(normalizedPath)) {
        throw previewPathDenied();
      }
      const projectRoot = await projects.getProjectPathById(projectId);
      if (!projectRoot) {
        throw new AppError('Project not found.', { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
      }

      let realRoot: string;
      let realTarget: string;
      try {
        realRoot = await fileSystem.realpath(projectRoot);
        realTarget = await fileSystem.realpath(path.join(realRoot, normalizedPath));
      } catch (error) {
        throw mapFileSystemError(error);
      }
      // realpath follows symlinks, so containment and deny rules are re-checked on the result.
      assertResolvedInsideRoot(realRoot, realTarget);

      let stats: FileTreeStats;
      try {
        stats = await fileSystem.stat(realTarget);
      } catch (error) {
        throw mapFileSystemError(error);
      }
      if (stats.isDirectory()) {
        throw new AppError('Path is a directory, not a file.', { statusCode: 400, code: 'NOT_A_FILE' });
      }
      if (mode === 'preview' && stats.size > maxPreviewBytes) {
        throw new AppError('File is too large to preview; download it instead.', {
          statusCode: 413,
          code: 'PREVIEW_TOO_LARGE',
        });
      }

      const contentType = withTextCharset(dependencies.resolveMimeType(realTarget) || 'application/octet-stream');
      const disposition = mode === 'download' ? 'attachment' : 'inline';
      const headers = previewResponseHeaders(contentType, disposition, path.basename(normalizedPath));
      headers['Content-Length'] = String(stats.size);

      // Opened last, on the resolved path, so no check above can be bypassed.
      return { stream: fileSystem.createReadStream(realTarget), size: stats.size, headers };
    },
  };
}
