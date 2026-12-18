import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { OPS_SCHEMA, OPS_DISPATCH_SCHEMA } from '../schema.js';
import { openOpsStore } from '../store.js';
import { parseAutomationConfig, parseProjectConfig } from '../config.service.js';
import { nextOpsRun } from '../schedule.service.js';
import { createOpsService } from '../ops.service.js';

const automation = {
    version: 2, id: 'weekly-health', name: 'Health', enabled: true, owner: 'role_operator',
    trigger: { type: 'cron', cron: '0 9 * * 1' }, catch_up: { policy: 'run_once', max_age_hours: 72 },
    limits: { timeout_seconds: 3600 },
    steps: [{ id: 'collect', type: 'script', script: 'health_check', args: { days: 7, verbose: true }, timeout_seconds: 300, retries: 1 }],
};
const approval = { action: 'Review', reason: 'Review result', amount_minor: 0, currency: 'USD' };
const project = { version: 2, id: 'test-project', name: 'Test', owners: ['role_operator'] };

test('v2 automation validation and defaults', () => {
    const parse = (value: unknown) => parseAutomationConfig(JSON.stringify(value), 'weekly-health.yaml');
    const valid = parse(automation);
    assert.equal(valid.timezone, 'America/Toronto');
    assert.equal(valid.trigger.day_match, 'any');
    assert.equal(valid.steps[0].backoff_seconds, 60);
    assert.ok(parse({ ...automation, trigger: { type: 'cron', cron: '0 0 29 2 *', day_match: 'all' } }));
    assert.ok(parse({ ...automation, steps: [{ ...automation.steps[0], args: { label: '', days: -1, date: '{{run.scheduled_date}}' }, requires_approval: approval }] }));
    assert.ok(parse({ ...automation, outputs: { feeds: [{ id: 'workspace_health', schema: { type: 'object' }, retention_days: 30 }] } }));
    const dispatch = { id: 'research', type: 'dispatch', worker: 'agy_neon', category: 'web_research',
        effort: 'medium', exam: false, ticket: 'GOAL: {{steps.collect.summary}} {{run.scheduled_date}}',
        timeout_seconds: 1200, retries: 1, requires_approval: approval };
    assert.equal(parse({ ...automation, steps: [...automation.steps, dispatch] }).steps[1].requires_approval.expiry_seconds, 86400);
    assert.equal(parse({ ...automation, trigger: { type: 'manual' }, catch_up: undefined }).trigger.type, 'manual');
    for (const extra of [
        { catch_up: undefined }, { timezone: 'bad/zone' }, { id: 'different' },
        { trigger: { type: 'cron', cron: '60 * * * *' } },
        { trigger: { type: 'cron', cron: '0 9 * *' } },
        { trigger: { type: 'manual', cron: '0 9 * * *' } },
        { trigger: { type: 'cron', cron: '* * * * *', day_match: 'either' } },
        { catch_up: { policy: 'run_once', max_age_hours: 721 } },
        { limits: { timeout_seconds: 86401 } }, { steps: [] }, { steps: Array(21).fill(automation.steps[0]) },
        { steps: [automation.steps[0], automation.steps[0]] },
        ...[
            { ...dispatch, worker: 'agy_claude' }, { ...dispatch, type: 'shell' },
            { ...dispatch, script: 'health_check' }, { ...dispatch, ticket: '{{steps.future.output}}' },
            { ...automation.steps[0], script: '../health.py' }, { ...automation.steps[0], args: { days: 1.5 } },
            { ...automation.steps[0], args: { days: [] } }, { ...automation.steps[0], retries: 6 },
            { ...automation.steps[0], worker: 'agy_neon' },
            { ...automation.steps[0], args: { days: '{{steps.collect.summary}}' } },
            { ...automation.steps[0], args: { days: '{{run.scheduled_date}' } },
            ...[59, 86401].map(expiry_seconds => ({ ...automation.steps[0], requires_approval: { ...approval, expiry_seconds } })),
            { ...automation.steps[0], requires_approval: { ...approval, action: 'x'.repeat(201) } },
        ].map(step => ({ steps: [step] })),
    ]) assert.throws(() => parse({ ...automation, ...extra }), /Invalid configuration/);
    for (const expiry_seconds of [60, 86400])
        assert.equal(parse({ ...automation, steps: [{ ...automation.steps[0], requires_approval: { ...approval, expiry_seconds } }] }).steps[0].requires_approval.expiry_seconds, expiry_seconds);
    assert.equal(parseProjectConfig(JSON.stringify({ ...project, approvals: { expiry_seconds: 604800 } })).approvals.expiry_seconds, 604800);
    assert.throws(() => parseProjectConfig(JSON.stringify({ ...project, approvals: { expiry_seconds: 604801 } })));
});

test('Toronto cron slots follow DST and day_match regardless of process timezone', () => {
    const original = process.env.TZ;
    try {
        for (const zone of ['UTC', 'Asia/Macau']) {
            process.env.TZ = zone;
            const check = (cron: string, now: string, expected: string, day_match: 'any' | 'all' = 'any') =>
                assert.equal(nextOpsRun({ type: 'cron', cron, day_match }, 'America/Toronto', Date.parse(now)), Date.parse(expected));
            check('0 9 * * 1', '2026-03-02T14:00:00Z', '2026-03-09T13:00:00Z');
            check('0 9 * * 1', '2026-10-26T13:00:00Z', '2026-11-02T14:00:00Z');
            check('30 2 * * *', '2026-03-08T05:00:00Z', '2026-03-08T07:00:00Z');
            check('30 2 * * *', '2026-03-08T07:00:00Z', '2026-03-09T06:30:00Z');
            check('30 1 * * *', '2026-11-01T04:00:00Z', '2026-11-01T05:30:00Z');
            check('30 1 * * *', '2026-11-01T05:30:00Z', '2026-11-02T06:30:00Z');
            check('30 1 * * *', '2026-11-01T06:00:00Z', '2026-11-02T06:30:00Z');
            check('0 10 1-7 * 1', '2026-12-14T16:00:00Z', '2027-01-04T15:00:00Z', 'all');
            check('0 10 1-7 * 1', '2026-12-14T16:00:00Z', '2026-12-21T15:00:00Z');
        }
    }
    finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
});

test('cron handles half-hour DST transitions using the configured zone', () => {
    const next = (cron: string, now: string) => nextOpsRun({ type: 'cron', cron }, 'Australia/Lord_Howe', Date.parse(now));
    assert.equal(next('15 2 * * *', '2026-10-03T14:00:00Z'), Date.parse('2026-10-03T15:30:00Z'));
    assert.equal(next('45 1 * * *', '2026-04-04T14:00:00Z'), Date.parse('2026-04-04T14:45:00Z'));
    assert.equal(next('45 1 * * *', '2026-04-04T14:45:00Z'), Date.parse('2026-04-05T15:15:00Z'));
});

test('v2 to v3 migration preserves rows, indexes and foreign keys and applies new checks', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-v3-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'ops.db');
    const old = new Database(file);
    old.exec(OPS_SCHEMA + OPS_DISPATCH_SCHEMA);
    old.pragma('user_version = 2');
    old.exec(`
        INSERT INTO projects(id,name,owners_json,workspace_ref,config_json,created_at,updated_at) VALUES ('pp','Project','[]','','{}',0,0);
        INSERT INTO automations(project_id,id,name,owner_ref,trigger_type,timezone,config_json,created_at,updated_at) VALUES ('pp','aa','Auto','role_operator','manual','UTC','{}',0,0);
        INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,created_at) VALUES ('rr','pp','aa','queued','manual','{}',0);
        INSERT INTO run_steps(id,project_id,run_id,step_key,position,type,status) VALUES ('ss','pp','rr','collect',0,'action','pending');
        INSERT INTO run_logs(project_id,run_id,sequence,level,message,occurred_at) VALUES ('pp','rr',0,'info','preserved',0);
        INSERT INTO approvals(id,project_id,run_id,action,action_snapshot_json,reason,currency,requested_by_ref,approver_refs_json,requested_at,expires_at) VALUES ('ap','pp','rr','Approve','{}','reason','USD','role_operator','[]',0,1);
        INSERT INTO feed_items(id,project_id,feed_id,run_id,source_key,payload_json,observed_at,expires_at) VALUES ('ff','pp','feed','rr','key','{}',0,1);
        INSERT INTO usage_events(id,project_id,dedupe_key,run_id,kind,cost_minor,occurred_at) VALUES ('uu','pp','key','rr','tool',0,0);
    `);
    const tables = ['projects', 'automations', 'runs', 'run_steps', 'run_logs', 'approvals', 'feed_items', 'usage_events', 'dispatches'];
    const rows = tables.map(table => old.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]);
    const indexes = old.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all();
    old.close();
    const db = openOpsStore(file);
    try {
        assert.equal(db.pragma('user_version', { simple: true }), 4);
        assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
        assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
        assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
        for (const [i, table] of tables.entries())
            for (const [j, row] of rows[i].entries()) {
                const actual = db.prepare(`SELECT * FROM ${table}`).all()[j] as Record<string, unknown>;
                for (const key of Object.keys(row)) assert.deepEqual(actual[key], row[key]);
            }
        assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all(), indexes);
        assert.deepEqual(db.pragma('foreign_key_check'), []);
        assert.equal((db.prepare("SELECT kind FROM approvals WHERE id='ap'").get() as { kind: string }).kind, 'step');
        db.exec("UPDATE runs SET status='skipped' WHERE id='rr'");
        db.exec("UPDATE runs SET ended_at=1 WHERE id='rr'");
        assert.throws(() => db.exec("UPDATE runs SET ended_at=-1 WHERE id='rr'"), /CHECK/);
        for (const type of ['script', 'dispatch'])
            for (const status of ['timed_out', 'cancelled'])
                db.prepare("UPDATE run_steps SET type=?,status=?,exit_code=1,error_code='timeout',dispatch_id='dispatch' WHERE id='ss'").run(type, status);
        const insert = db.prepare(`INSERT INTO approvals(id,project_id,run_id,kind,ref,action,action_snapshot_json,reason,currency,requested_by_ref,approver_refs_json,requested_at,expires_at) VALUES (?,'pp',?,?,?,'Review','{}','reason','USD','role_operator','[]',0,1)`);
        insert.run('proposal', null, 'routing_proposal', 'routing-proposals/test.yaml');
        assert.throws(() => insert.run('no-run', null, 'step', null), /CHECK/);
        assert.throws(() => insert.run('no-ref', null, 'routing_proposal', null), /CHECK/);
        assert.throws(() => insert.run('bad-run', 'missing', 'step', null), /FOREIGN KEY/);
        assert.throws(() => insert.run('bad-kind', 'rr', 'unknown', null), /CHECK/);
        db.exec("INSERT INTO automation_state VALUES ('pp','aa',123); INSERT INTO runner_lease VALUES (1,'runner',123)");
        assert.throws(() => db.exec("INSERT INTO runner_lease VALUES (2,'runner',123)"), /CHECK/);
    }
    finally { db.close(); }
    const reopened = openOpsStore(file);
    try { assert.equal(reopened.pragma('user_version', { simple: true }), 4); }
    finally { reopened.close(); }
});

test('ops display loads v2 with the default timezone and updates stored schedule metadata', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-display-v2-'));
    const db = openOpsStore(path.join(dir, 'ops.db'));
    t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
    const root = path.join(dir, 'project');
    await mkdir(path.join(root, '.vasco'), { recursive: true });
    await mkdir(path.join(root, 'automations'));
    await writeFile(path.join(root, '.vasco/project.yaml'), JSON.stringify({ ...project, automations: ['automations/weekly-health.yaml'] }));
    const file = path.join(root, 'automations/weekly-health.yaml');
    await writeFile(file, JSON.stringify(automation));
    const service = createOpsService(async () => [{ projectId: 'cloud', displayName: 'Test', fullPath: root }], db);
    const result = await service.projects();
    assert.equal(result[0].automations[0].error, undefined);
    assert.equal(result[0].automations[0].name, 'Health');
    assert.ok(result[0].automations[0].nextRun);
    assert.equal((db.prepare('SELECT timezone FROM automations').get() as { timezone: string }).timezone, 'America/Toronto');
    await writeFile(file, JSON.stringify({ ...automation, timezone: 'UTC', trigger: { type: 'manual' } }));
    assert.equal((await service.projects())[0].automations[0].nextRun, null);
    assert.deepEqual(db.prepare('SELECT timezone,trigger_type FROM automations').get(), { timezone: 'UTC', trigger_type: 'manual' });
    const legacy = { version: 1, id: automation.id, name: 'Legacy', owner: 'role_operator', enabled: true,
        timezone: 'Asia/Hong_Kong', trigger: { type: 'manual' }, ai: { agent: 'agent', model: 'model' },
        steps: [{ id: 'collect', type: 'action' }], approval: { required: false },
        limits: { max_cost_per_run_minor: 1, max_cost_per_day_minor: 1, max_runs_per_day: 1 } };
    await writeFile(file, JSON.stringify(legacy));
    const legacyResult = (await service.projects())[0].automations[0];
    assert.equal(legacyResult.name, 'Legacy');
    assert.equal(legacyResult.error, undefined);
    assert.throws(() => parseAutomationConfig(JSON.stringify(legacy), 'wrong-name'), /filename/);
});

test('failed v3 migration rolls back schema, rows and version together', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-v3-rollback-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'ops.db');
    const old = new Database(file);
    old.exec(OPS_SCHEMA + OPS_DISPATCH_SCHEMA);
    old.pragma('user_version = 2');
    old.pragma('foreign_keys = OFF');
    old.exec("INSERT INTO run_steps(id,project_id,run_id,step_key,position,type,status) VALUES ('orphan','missing','missing','collect',0,'action','pending')");
    const before = old.prepare('SELECT * FROM sqlite_schema ORDER BY name').all();
    old.close();
    assert.throws(() => openOpsStore(file), /foreign key check failed/);
    const after = new Database(file);
    try {
        assert.equal(after.pragma('user_version', { simple: true }), 2);
        assert.deepEqual(after.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(), before);
        assert.equal((after.prepare('SELECT id FROM run_steps').get() as { id: string }).id, 'orphan');
    }
    finally { after.close(); }
});
