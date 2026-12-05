import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openOpsStore } from '../store.js';
import { createOpsService } from '../ops.service.js';
test('ops service synchronizes only discovered projects and persists validated order', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-service-'));
    const db = openOpsStore(path.join(dir, 'ops.db'));
    t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
    const cloud: Awaited<ReturnType<Parameters<typeof createOpsService>[0]>> = [];
    for (const id of ['aa', 'bb']) {
        const root = path.join(dir, id);
        await mkdir(path.join(root, '.vasco'), { recursive: true });
        await writeFile(path.join(root, '.vasco', 'project.yaml'), JSON.stringify({ version: 2, id, name: id, owners: ['role_operator'], queries: { metric: 'SELECT value FROM scoped_metric_points' }, dashboard: { widgets: [{ type: 'metric', title: 'Metric', query: 'metric' }] } }));
        cloud.push({ projectId: `cloud-${id}`, displayName: id, fullPath: root });
    }
    const service = createOpsService(async () => cloud, db);
    const projects = await service.projects();
    assert.deepEqual(projects.map(p => p.id), ['aa', 'bb']);
    assert.ok(!JSON.stringify(projects).includes(dir));
    assert.equal(projects[0].usage, null);
    assert.equal(projects[0].running, 0);
    await service.reorder(['bb', 'aa']);
    assert.deepEqual((await service.projects()).map(p => p.id), ['bb', 'aa']);
    await assert.rejects(service.reorder(['aa', 'aa']));
    await assert.rejects(service.widgets('unknown', 'dashboard'));
    assert.deepEqual((await service.widgets('aa', 'dashboard')).widgets[0].rows, []);
    db.prepare("INSERT INTO metric_points(project_id,metric,occurred_at,value) VALUES ('bb','metric',?,99)").run(Date.now());
    assert.deepEqual((await service.widgets('aa', 'dashboard')).widgets[0].rows, []);
    assert.equal((await service.projects()).find(p => p.id === 'bb')!.activeToday, true);
    await writeFile(path.join(dir, 'aa', '.vasco', 'project.yaml'), 'version: 2\nunknown: true');
    const invalid = (await service.projects()).find(p => p.id === 'aa')!;
    assert.match(invalid.error!, /Invalid configuration/);
    assert.ok(!invalid.error!.includes(dir));
    cloud.pop();
    assert.deepEqual((await service.projects()).map(p => p.id), ['aa']);
    await assert.rejects(service.runs('bb', 'check'));
});
