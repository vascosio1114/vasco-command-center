import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseProjectConfig, parseAutomationConfig, readOpsYaml } from '../config.service.js';
import { nextOpsRun, opsDayWindow } from '../schedule.service.js';
const base = { version: 2, id: 'test-project', name: 'Test', owners: ['role_operator'], queries: { sample: 'SELECT value FROM scoped_metric_points' } };
test('strict project YAML, today and query references', () => {
    assert.equal(parseProjectConfig(JSON.stringify(base)).id, 'test-project');
    for (const extra of [
        { unknown: true }, { owners: [] }, { color: 'red' }, { paths: { workspace: '../private' } }, { automations: ['../task.yaml'] },
        { today: { show_when_idle: true } }, { today: { widgets: Array(3).fill({ type: 'metric', title: 'X', query: 'sample' }) } },
        { today: { widgets: [{ type: 'mini-table', title: 'X', query: 'sample', columns: Array(5).fill({ key: 'x', label: 'X' }) }] } },
        { dashboard: { widgets: [{ type: 'metric', title: 'X', query: 'missing' }] } },
        { dashboard: { widgets: [{ type: 'metric', title: 'X', query: 'sample', sql: 'SELECT 1' }] } },
        { dashboard: { widgets: [{ type: 'metric', title: 'X', query: 'sample', params: { project_id: 'other' } }] } },
        { dashboard: { widgets: [{ type: 'metric', title: 'X', query: 'sample', params: { threshold: 10001 } }] } },
    ])
        assert.throws(() => parseProjectConfig(JSON.stringify({ ...base, ...extra })), /Invalid configuration/);
    for (const source of ['version: 2\nversion: 2', 'x: &anchor hi\ny: *anchor', 'x: !!str text', 'x: !custom text', 'x: ' + 'x'.repeat(131072)])
        assert.throws(() => parseProjectConfig(source));
});
test('examples are configuration only and validate', async () => {
    for (const id of ['vasco-os', 'weishanlee-research']) {
        const root = path.join('docs', 'ops', 'examples', id);
        const config = parseProjectConfig(await readFile(path.join(root, '.vasco', 'project.yaml'), 'utf8'));
        assert.equal(config.id, id);
        for (const ref of config.automations || [])
            assert.ok(parseAutomationConfig(await readFile(path.join(root, ref), 'utf8')));
    }
});
test('bounded YAML loading and missing config', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ops-config-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    assert.equal(await readOpsYaml(root, '.vasco/project.yaml'), null);
    await mkdir(path.join(root, '.vasco'));
    await writeFile(path.join(root, '.vasco/project.yaml'), 'x'.repeat(131073));
    await assert.rejects(readOpsYaml(root, '.vasco/project.yaml'), /128 KiB/);
});
test('cron, interval, timezone boundaries and DST', () => {
    const now = Date.parse('2026-12-05T00:00:00Z');
    assert.equal(nextOpsRun({ type: 'cron', cron: '0 9 * * 1' }, 'Asia/Hong_Kong', now), Date.parse('2026-12-07T01:00:00Z'));
    assert.equal(nextOpsRun({ type: 'interval', interval_seconds: 60 }, 'UTC', 100000, 0), 120000);
    assert.equal(nextOpsRun({ type: 'manual' }, 'UTC', now), null);
    for (const cron of ['* * *', '60 * * * *', '*/0 * * * *', '0 25 * * *'])
        assert.throws(() => nextOpsRun({ type: 'cron', cron }, 'UTC', now));
    const hk = opsDayWindow(now, 'Asia/Hong_Kong');
    assert.equal(hk.end - hk.start, 86400000);
    assert.equal(hk.start, Date.parse('2026-12-04T16:00:00Z'));
    const spring = opsDayWindow(Date.parse('2026-03-08T16:00:00Z'), 'America/New_York');
    assert.equal(spring.end - spring.start, 23 * 3600000);
    const fall = opsDayWindow(Date.parse('2026-11-01T16:00:00Z'), 'America/New_York');
    assert.equal(fall.end - fall.start, 25 * 3600000);
});
