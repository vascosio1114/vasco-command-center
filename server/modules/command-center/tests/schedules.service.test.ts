import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createSchedulesService } from '@/modules/command-center/schedules.service.js';

test('first matching table, reordered columns, newest reports and safe metadata', async (context) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'schedules-test-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const service = createSchedulesService({ dir });
  assert.deepEqual(await service.getSchedules(), { configured: false, tasks: [] });
  await writeFile(path.join(dir, 'schedules.md'), `# Schedules
| agent | 任務 | 審核者 | 輸出路徑 | 頻率 |
| --- | --- | --- | --- | --- |
| alpha | Task A | Reviewer | inbox/result | daily |
| beta | Task B | Reviewer | inbox/result | weekly |
| empty | Task C | Reviewer | inbox/result | daily |
| ../escape | Invalid | X | X | X |
| .. | Invalid | X | X | X |
| link | Linked | X | X | X |

| 任務 | agent | 頻率 | 輸出路徑 | 審核者 |
| --- | --- | --- | --- | --- |
| Ignored | other | daily | output | reviewer |
`);
  for (const agent of ['alpha', 'beta']) await mkdir(path.join(dir, 'inbox/agents', agent), { recursive: true });
  const alpha = path.join(dir, 'inbox/agents/alpha');
  await writeFile(path.join(alpha, 'old.md'), '---\nstatus: error\n---\nPRIVATE-CONTENTS');
  await utimes(path.join(alpha, 'old.md'), new Date(0), new Date(0));
  await writeFile(path.join(alpha, 'new.txt'), '---\nstatus: ok\nreview: pending\n---\nPRIVATE-CONTENTS');
  await writeFile(path.join(alpha, 'ignored.log'), 'not a report');
  await writeFile(path.join(dir, 'inbox/agents/beta/report.json'), JSON.stringify({ status: 'secret-status', reviewed: false, content: 'PRIVATE-CONTENTS' }));
  const outside = path.join(dir, 'outside');
  await mkdir(outside); await writeFile(path.join(outside, 'report.md'), '---\nstatus: ok\n---');
  await symlink(outside, path.join(dir, 'inbox/agents/link'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = await service.getSchedules();
  assert.equal(result.configured, true);
  assert.equal(result.tasks.length, 4);
  assert.equal(result.tasks[0].task, 'Task A');
  assert.equal(result.tasks[0].status, 'ok');
  assert.equal(result.tasks[0].pendingReview, true);
  assert.ok(result.tasks[0].lastRunAt);
  assert.equal(result.tasks[1].status, 'unknown');
  assert.equal(result.tasks[1].pendingReview, true);
  assert.equal(result.tasks[2].status, 'no-report');
  assert.equal(result.tasks[3].status, 'no-report');
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.ok(!JSON.stringify(result).includes(dir));
  await writeFile(path.join(alpha, 'new.txt'), '{malformed');
  const malformed = await service.getSchedules();
  assert.equal(malformed.tasks[0].status, 'unknown');
  assert.equal(malformed.tasks[0].pendingReview, false);
  // Alternate executable frontmatter must be ignored by the existing safe parser.
  await writeFile(path.join(alpha, 'new.txt'), '---javascript\n({ status: "ok", reviewed: false })\n---\n');
  const executable = await service.getSchedules();
  assert.equal(executable.tasks[0].status, 'unknown');
  assert.equal(executable.tasks[0].pendingReview, false);
});
