import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { openOpsStore } from '../store.js';
import { queryOps, opsQueryRuntimeError } from '../query.service.js';
test('dashboard isolation, readonly execution and bounded work', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-isolation-'));
    const file = path.join(dir, 'ops.db');
    const db = openOpsStore(file);
    t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
    for (const id of ['aa', 'bb']) {
        db.prepare("INSERT INTO projects(id,name,owners_json,workspace_ref,config_json,created_at,updated_at) VALUES (?,?,'[]','','{}',0,0)").run(id, id);
        db.prepare("INSERT INTO metric_points(project_id,metric,occurred_at,value) VALUES (?,'test',1,?)").run(id, id === 'aa' ? 11 : 99);
    }
    db.pragma('wal_checkpoint(TRUNCATE)');
    const before = await readFile(file);
    const good = await queryOps(file, 'aa', 'SELECT value FROM scoped_metric_points');
    assert.deepEqual(good, { rows: [{ value: 11 }] });
    assert.deepEqual(await queryOps(file, 'aa', 'SELECT value FROM temp.scoped_metric_points'), good);
    const attacks = [
        'SELECT * FROM metric_points', 'SELECT * FROM main.metric_points', 'SELECT * FROM temp.metric_points',
        'SELECT * FROM main.scoped_metric_points', 'SELECT value FROM metric_points AS scoped_metric_points',
        'SELECT (SELECT value FROM metric_points WHERE project_id=\'bb\')',
        'SELECT value FROM scoped_metric_points UNION SELECT value FROM metric_points',
        'WITH scoped_metric_points AS (SELECT * FROM metric_points) SELECT * FROM scoped_metric_points',
        'SELECT * FROM sqlite_schema', 'SELECT * FROM main.sqlite_master', 'SELECT * FROM temp.sqlite_master',
        "SELECT * FROM pragma_table_info('metric_points')", "ATTACH DATABASE ':memory:' AS other",
        'SELECT 1; SELECT 2', 'DELETE FROM metric_points', 'DROP TABLE metric_points',
        "SELECT load_extension('x')", 'SELECT current_project_id()',
        'WITH RECURSIVE x(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM x) SELECT sum(n) FROM x',
    ];
    for (const sql of attacks)
        await t.test(sql, async () => assert.ok((await queryOps(file, 'aa', sql)).error));
    assert.ok((await queryOps(file, 'aa', 'SELECT :project_id', { ':project_id': 'bb' })).error);
    assert.ok((await queryOps(file, 'aa', 'SELECT ?', {})).error);
    assert.deepEqual(await queryOps(file, 'aa', 'SELECT :threshold AS value', { ':threshold': 3 }), { rows: [{ value: 3 }] });
    db.transaction(() => { for (let i = 2; i < 300; i++)
        db.prepare("INSERT INTO metric_points(project_id,metric,occurred_at,value) VALUES ('aa','test',?,1)").run(i); })();
    assert.equal((await queryOps(file, 'aa', 'SELECT value FROM scoped_metric_points')).rows?.length, 200);
    assert.equal((await queryOps(file, 'aa', 'SELECT sum(a.value*b.value*c.value*d.value) FROM scoped_metric_points a, scoped_metric_points b, scoped_metric_points c, scoped_metric_points d')).error, 'Query timeout');
    // Only the writer has pending WAL changes; dashboard requests have not altered the main file.
    assert.deepEqual(await readFile(file), before);
});
test('missing authorizer is detected before any query is accepted', () => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const original = DatabaseSync.prototype.setAuthorizer;
    try {
        DatabaseSync.prototype.setAuthorizer = undefined;
        assert.match(opsQueryRuntimeError()!, /Unsupported runtime/);
    }
    finally {
        DatabaseSync.prototype.setAuthorizer = original;
    }
});
test('migrations are repeatable and composite foreign keys reject cross-project parents', async (t) => {
    assert.throws(() => openOpsStore(path.join(process.cwd(), 'forbidden.db')), /outside the application/);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-schema-'));
    const file = path.join(dir, 'ops.db');
    let db = openOpsStore(file);
    db.close();
    db = openOpsStore(file);
    t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
    assert.equal(db.pragma('user_version', { simple: true }), 1);
    for (const id of ['aa', 'bb'])
        db.prepare("INSERT INTO projects(id,name,owners_json,workspace_ref,config_json,created_at,updated_at) VALUES (?,?,'[]','','{}',0,0)").run(id, id);
    db.exec("INSERT INTO automations(project_id,id,name,owner_ref,trigger_type,timezone,config_json,created_at,updated_at) VALUES ('aa','check','Check','role_operator','manual','UTC','{}',0,0)");
    assert.throws(() => db.exec("INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,created_at) VALUES ('run','bb','check','queued','manual','{}',0)"), /FOREIGN KEY/);
    db.exec("INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,created_at) VALUES ('run','aa','check','queued','manual','{}',0)");
    assert.throws(() => db.exec("INSERT INTO run_logs(project_id,run_id,sequence,level,message,occurred_at) VALUES ('bb','run',0,'info','test',0)"), /FOREIGN KEY/);
    assert.throws(() => db.exec("INSERT INTO usage_events(id,project_id,dedupe_key,run_id,kind,cost_minor,occurred_at) VALUES ('usage','bb','one','run','model',0,0)"), /FOREIGN KEY/);
});
