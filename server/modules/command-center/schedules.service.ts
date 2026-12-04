import { open, readdir, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseFrontMatter } from '@/shared/index.js';

const HEADERS = ['任務', 'agent', '頻率', '輸出路徑', '審核者'];
const STATUSES = new Set(['ok', 'warning', 'error', 'running']);

async function readBounded(file: string) {
  const handle = await open(file, 'r');
  try {
    if ((await handle.stat()).size > 1024 * 1024) return '';
    const buffer = Buffer.alloc(1024 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await handle.close(); }
}

function inside(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Used by command-center routes and tests to inspect schedule metadata without running tasks. */
export function createSchedulesService({ dir = process.env.VASCO_OS_DIR || path.join(os.homedir(), 'vasco-os') }: { dir?: string } = {}) {
  async function report(agent: string) {
    const empty = { lastRunAt: null as string | null, status: 'no-report', pendingReview: false };
    if (!/^[A-Za-z0-9._-]+$/.test(agent)) return empty;
    const root = path.resolve(dir, 'inbox', 'agents');
    const folder = path.resolve(root, agent);
    if (!inside(root, folder)) return empty;
    try {
      // Resolve symlinks/junctions too: a syntactically valid agent must not escape the inbox.
      const realRoot = await realpath(root);
      const realFolder = await realpath(folder);
      if (!inside(realRoot, realFolder)) return empty;
      const candidates = [];
      for (const entry of await readdir(realFolder, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(md|json|txt)$/i.test(entry.name)) continue;
        const file = path.join(realFolder, entry.name);
        const resolved = await realpath(file);
        if (!inside(realRoot, resolved)) continue;
        const metadata = await stat(resolved);
        candidates.push({ file: resolved, time: metadata.mtimeMs });
      }
      candidates.sort((a, b) => b.time - a.time || a.file.localeCompare(b.file));
      if (!candidates[0]) return empty;
      const newest = candidates[0];
      const result = { ...empty, lastRunAt: new Date(newest.time).toISOString(), status: 'unknown' };
      try {
        const text = await readBounded(newest.file);
        const data = text.trimStart().startsWith('{') ? JSON.parse(text) : parseFrontMatter(text).data;
        result.status = STATUSES.has(data?.status) ? data.status : 'unknown';
        result.pendingReview = data?.review === 'pending' || data?.reviewed === false;
      } catch { /* Malformed report metadata stays unknown; contents never leave the service. */ }
      return result;
    } catch { return empty; }
  }

  return {
    async getSchedules() {
      let text: string;
      try { text = await readBounded(path.join(dir, 'schedules.md')); }
      catch { return { configured: false, tasks: [] }; }
      const lines = text.split(/\r?\n/);
      const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const start = lines.findIndex((line) => line.includes('|') && HEADERS.every((header) => cells(line).includes(header)));
      const tasks = [];
      if (start >= 0) {
        const headers = cells(lines[start]);
        for (const line of lines.slice(start + 1)) {
          if (!line.trim() || !line.includes('|')) break;
          const values = cells(line);
          if (values.every((value) => /^:?-{3,}:?$/.test(value))) continue;
          if (values.length !== headers.length) continue;
          const [task, agent, frequency, outputPath, reviewer] = HEADERS.map((header) => values[headers.indexOf(header)]);
          if (!/^[A-Za-z0-9._-]+$/.test(agent) || agent === '.' || agent === '..') continue;
          tasks.push({ task, agent, frequency, outputPath, reviewer, ...await report(agent) });
        }
      }
      return { configured: true, tasks };
    },
  };
}
