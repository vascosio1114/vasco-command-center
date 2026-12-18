import express, { type Request, type RequestHandler, type Response } from 'express';

import type { createFilePreviewService } from '@/modules/file-tree/preview.service.js';
import type { FileTreeLogger } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type FilePreviewService = ReturnType<typeof createFilePreviewService>;
type PreviewMode = 'preview' | 'download';

// Every error response carries nosniff and a strict sandbox CSP so a browser
// cannot sniff or execute an error payload if loaded in a preview frame.
function sendError(response: Response, statusCode: number, message: string): void {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', 'sandbox');
  response.status(statusCode).json({ error: message });
}

function parsePreviewInputs(request: Request): { projectId: string; requestedPath: string } {
  // A token in the URL is readable via location inside a previewed document.
  if (Object.hasOwn(request.query, 'token')) {
    throw new AppError('Send the token in the Authorization header', { statusCode: 400, code: 'TOKEN_IN_QUERY' });
  }
  const projectId = request.params.projectId;
  if (typeof projectId !== 'string' || projectId.length === 0) {
    throw new AppError('Project id is required.', { statusCode: 400, code: 'INVALID_PROJECT_ID' });
  }
  const rawPath = request.query.path;
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new AppError('A single path query parameter is required.', { statusCode: 400, code: 'INVALID_PREVIEW_PATH' });
  }
  return { projectId, requestedPath: rawPath };
}

function createPreviewHandler(
  preview: FilePreviewService,
  mode: PreviewMode,
  logger: FileTreeLogger,
): RequestHandler {
  return async (request, response) => {
    try {
      const { projectId, requestedPath } = parsePreviewInputs(request);
      const file = await preview.openFile(projectId, requestedPath, mode);

      for (const [headerName, headerValue] of Object.entries(file.headers)) {
        response.setHeader(headerName, headerValue);
      }
      response.status(200);

      file.stream.on('error', (error) => {
        logger.error('Error streaming File Tree preview', error);
        if (!response.destroyed) {
          response.destroy();
        }
      });

      // Express routes HEAD to GET handlers; end cleanly without streaming a body.
      if (request.method === 'HEAD') {
        file.stream.destroy();
        response.end();
        return;
      }

      response.on('close', () => {
        if (!response.writableEnded && !file.stream.destroyed) {
          file.stream.destroy();
        }
      });

      file.stream.pipe(response);
    } catch (error) {
      if (response.headersSent) {
        logger.error('File Tree preview API error after headers sent', error);
        if (!response.destroyed) {
          response.destroy();
        }
        return;
      }
      if (error instanceof AppError) {
        sendError(response, error.statusCode, error.message);
        return;
      }
      logger.error('File Tree preview API error', error);
      sendError(response, 500, 'Unable to serve file.');
    }
  };
}

/**
 * Builds the File Tree preview and download HTTP router for the File Tree
 * module composition root and route tests. Rejects query-string tokens and
 * non-string paths, applies sandbox and nosniff headers to every error
 * response, and streams files opened by the preview service without echoing
 * requested or filesystem paths.
 */
export function createFilePreviewRouter(
  preview: FilePreviewService,
  logger: FileTreeLogger,
): express.Router {
  const router = express.Router();
  router.get('/projects/:projectId/preview', createPreviewHandler(preview, 'preview', logger));
  router.get('/projects/:projectId/download', createPreviewHandler(preview, 'download', logger));
  return router;
}
