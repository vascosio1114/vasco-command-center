import path from 'node:path';

import { AppError } from '@/shared/utils.js';

/**
 * Largest file, in bytes, the preview feature may serve. Consumed by the File
 * Tree preview service (upcoming ticket) to refuse oversized files.
 */
export const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;

// Longest client-supplied relative path accepted before normalization.
const MAX_PREVIEW_PATH_LENGTH = 1024;

/**
 * Deny rules for preview paths. Comparisons are case-insensitive and run
 * against every segment of the path. Extend these lists to block more
 * secret-bearing locations; no other code needs to change.
 */
const PREVIEW_DENY_RULES = {
  // Directory or file names denied anywhere in the path.
  deniedSegments: ['.git', '.ssh', '.vasco-os', '.env'],
  // Segment prefixes denied anywhere in the path (e.g. `.env.local`).
  deniedSegmentPrefixes: ['.env.'],
  // Final file name patterns for keys and credential blobs (tested lowercased).
  deniedFileNamePatterns: [/\.dpapi$/, /\.pem$/, /\.key$/, /^id_/],
  // Inside a `.vasco-os` folder, also deny file names containing these words.
  // Kept explicit so it still applies if `.vasco-os` leaves `deniedSegments`.
  vascoOsFolder: '.vasco-os',
  vascoOsSensitiveFileNameWords: ['ledger', 'token'],
} as const;

// Content types a browser may execute; previews of these get a sandbox CSP.
// Plain XML is included: an XHTML-namespaced element inside it runs scripts.
const ACTIVE_CONTENT_TYPES = ['image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/xml'];

function invalidPreviewPath(message: string): AppError {
  return new AppError(message, { statusCode: 400, code: 'INVALID_PREVIEW_PATH' });
}

/**
 * Validates a client-supplied preview path and returns it as a normalized POSIX
 * relative path (`.` and empty segments collapsed, joined with `/`). Throws a
 * 400 `INVALID_PREVIEW_PATH` AppError for anything that could escape the
 * project. Consumed by the File Tree preview route (upcoming ticket).
 */
export function normalizePreviewPath(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw invalidPreviewPath('Preview path is required.');
  }
  if (input.length > MAX_PREVIEW_PATH_LENGTH) {
    throw invalidPreviewPath('Preview path is too long.');
  }
  if (Array.from(input).some((char) => char < ' ' || char === '\u007f')) {
    throw invalidPreviewPath('Preview path contains control characters.');
  }
  // A leading separator covers POSIX roots, `\x` drive-relative roots and UNC.
  if (input.startsWith('/') || input.startsWith('\\')) {
    throw invalidPreviewPath('Preview path must be relative.');
  }
  // Any colon is refused: drive letters (`C:`) and NTFS alternate data streams.
  if (input.includes(':')) {
    throw invalidPreviewPath('Preview path must not contain a drive or ":".');
  }
  const rawSegments = input.split(/[\\/]/);
  // Windows drops trailing dots and spaces, so `...` and `.. ` act like `..`.
  if (rawSegments.some((segment) => /^\.\.[. ]*$/.test(segment))) {
    throw invalidPreviewPath('Preview path must not contain "..".');
  }
  const segments = rawSegments.filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0) {
    throw invalidPreviewPath('Preview path is empty.');
  }
  return segments.join('/');
}

/**
 * Returns true when a relative path points at a secret-bearing location per
 * `PREVIEW_DENY_RULES`. Case-insensitive; accepts `/` or `\` separators.
 * Consumed by the File Tree preview service (upcoming ticket) and by
 * `assertResolvedInsideRoot` to re-check symlink targets.
 */
export function isDeniedPreviewPath(relativePath: string): boolean {
  const segments = relativePath
    .split(/[\\/]/)
    .filter((segment) => segment !== '' && segment !== '.')
    // Windows ignores trailing dots and spaces, so `.git.` must match `.git`.
    .map((segment) => segment.toLowerCase().replace(/[. ]+$/, ''));
  const fileName = segments[segments.length - 1];
  if (fileName === undefined) {
    return false;
  }
  const deniedSegment = segments.some((segment) =>
    PREVIEW_DENY_RULES.deniedSegments.some((denied) => denied === segment)
    || PREVIEW_DENY_RULES.deniedSegmentPrefixes.some((prefix) => segment.startsWith(prefix)));
  const deniedFileName = PREVIEW_DENY_RULES.deniedFileNamePatterns.some((pattern) => pattern.test(fileName));
  const deniedVascoOsFile = segments.includes(PREVIEW_DENY_RULES.vascoOsFolder)
    && PREVIEW_DENY_RULES.vascoOsSensitiveFileNameWords.some((word) => fileName.includes(word));
  return deniedSegment || deniedFileName || deniedVascoOsFile;
}

/**
 * Asserts that `realTarget` lies strictly inside `realRoot` (both already
 * realpath'ed by the caller) and that the path between them is not denied,
 * which catches symlinks into `.git` and similar. Throws 403
 * `PATH_OUTSIDE_PROJECT` or `PREVIEW_PATH_DENIED`. `pathModule` lets tests pin
 * POSIX or win32 semantics. Consumed by the File Tree preview service.
 */
export function assertResolvedInsideRoot(
  realRoot: string,
  realTarget: string,
  pathModule: typeof path = path,
): void {
  // win32 paths are case-insensitive; lowercase both so casing cannot slip through.
  const caseInsensitive = pathModule.sep === '\\';
  const root = caseInsensitive ? realRoot.toLowerCase() : realRoot;
  const target = caseInsensitive ? realTarget.toLowerCase() : realTarget;
  const relativePath = pathModule.relative(root, target);
  if (relativePath === '' || relativePath.startsWith('..') || pathModule.isAbsolute(relativePath)) {
    throw new AppError('Preview path is outside the project.', { statusCode: 403, code: 'PATH_OUTSIDE_PROJECT' });
  }
  if (isDeniedPreviewPath(relativePath)) {
    throw new AppError('Preview path is not allowed.', { statusCode: 403, code: 'PREVIEW_PATH_DENIED' });
  }
}

// RFC 6266 / RFC 5987 Content-Disposition with a quote-safe ASCII fallback.
function buildContentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  // Lone surrogates would make encodeURIComponent throw; replace them first.
  const safeName = fileName
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/[\r\n\\/]/g, '');
  const asciiFallback = safeName.replace(/"/g, '').replace(/[^\x20-\x7e]/g, '_') || 'download';
  // encodeURIComponent leaves `'()*` alone, but RFC 5987 requires them encoded.
  const encodedName = encodeURIComponent(safeName)
    .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;
}

/**
 * True for content types a browser can execute script from (HTML, XHTML, SVG,
 * XML). Used by every route that serves raw project files, so a file opened
 * directly runs only in an opaque sandboxed origin.
 */
export function isActiveContentType(contentType: string): boolean {
  const normalizedType = contentType.toLowerCase();
  const mediaType = normalizedType.split(';')[0]?.trim() ?? '';
  return normalizedType.startsWith('text/html') || ACTIVE_CONTENT_TYPES.includes(mediaType);
}

/**
 * Builds the security headers for a preview response: nosniff, no caching, a
 * sandbox CSP for executable content types, and an RFC 6266 Content-Disposition.
 * Consumed by the File Tree preview route (upcoming ticket).
 */
export function previewResponseHeaders(
  contentType: string,
  disposition: 'inline' | 'attachment',
  fileName: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Type': contentType,
  };
  if (isActiveContentType(contentType)) {
    headers['Content-Security-Policy'] = 'sandbox allow-scripts';
  }
  headers['Content-Disposition'] = buildContentDisposition(disposition, fileName);
  return headers;
}
