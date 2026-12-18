import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { OPS_SCHEMA, OPS_DISPATCH_SCHEMA, OPS_RUNNER_SCHEMA, OPS_RUNNER_STATE_SCHEMA } from '../schema.js';
import { openOpsStore } from '../store.js';

function createV3Database(file: string) {
    const db = new Database(file);
    try {
        db.pragma('foreign_keys = OFF');
        db.transaction(() => {
            db.exec(OPS_SCHEMA);
            db.exec(OPS_DISPATCH_SCHEMA);
            db.exec(OPS_RUNNER_SCHEMA);
            for (const table of ['runs', 'run_steps', 'approvals']) {
                const columns = (db.pragma('table_info(' + table + ')') as Array<{ name: string }>).map(c => c.name).join(',');
                const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table) as Array<{ sql: string }>;
                db.exec('INSERT INTO ' + table + '_v3 (' + columns + ') SELECT ' + columns + ' FROM ' + table + '; DROP TABLE ' + table + '; ALTER TABLE ' + table + '_v3 RENAME TO ' + table + ';');
                for (const index of indexes) db.exec(index.sql);
            }
            db.exec(OPS_RUNNER_STATE_SCHEMA);
            db.pragma('user_version = 3');
        }).immediate();
        db.pragma('foreign_keys = ON');
        return db;
    } catch (error) {
        db.close();
        throw error;
    }
}

test('v3 database migrates to v4 preserving rows and indexes and enforcing alert constraints', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-v4-migration-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'ops.db');
    const v3 = createV3Database(file);
    let beforeRows: unknown[];
    let beforeIndexes: Array<{ name: string; sql: string }>;
    try {
        v3.exec(`INSERT INTO projects(id,name,owners_json,workspace_ref,config_json,created_at,updated_at)
            VALUES('proj-1','Project One','[]','ws-1','{}',1000,1000)`);
        v3.exec(`INSERT INTO automations(project_id,id,name,owner_ref,trigger_type,timezone,config_json,created_at,updated_at)
            VALUES('proj-1','auto-1','Check','role_operator','manual','UTC','{}',1000,1000)`);
        v3.exec(`INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,created_at)
            VALUES('run-1','proj-1','auto-1','queued','manual','{}',1000)`);
        v3.exec(`INSERT INTO approvals(id,project_id,run_id,kind,ref,action,action_snapshot_json,reason,currency,
            requested_by_ref,approver_refs_json,requested_at,expires_at)
            VALUES('step-1','proj-1','run-1','step','collect','Run step','{}','Needs review','USD',
            'runner','["role_operator"]',1000,2000)`);
        v3.exec(`INSERT INTO approvals(id,project_id,run_id,kind,ref,ref_sha256,action,action_snapshot_json,reason,currency,
            requested_by_ref,approver_refs_json,requested_at,expires_at)
            VALUES('prop-1','proj-1',NULL,'routing_proposal','routing-proposals/sample.yaml','abc123','Change routing','{}','Update route','USD',
            'runner','["role_operator"]',1000,2000)`);
        beforeRows = v3.prepare('SELECT * FROM approvals ORDER BY id').all();
        beforeIndexes = v3.prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' AND tbl_name='approvals' AND sql IS NOT NULL ORDER BY name").all() as Array<{ name: string; sql: string }>;
        assert.deepEqual(beforeIndexes.map(index => index.name), ['approvals_queue', 'approvals_retention', 'approvals_run']);
    } finally {
        v3.close();
    }

    const db = openOpsStore(file);
    try {
        assert.equal(db.pragma('user_version', { simple: true }), 4);
        assert.deepEqual(db.prepare('SELECT * FROM approvals ORDER BY id').all(), beforeRows);
        assert.deepEqual(
            db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' AND tbl_name='approvals' AND sql IS NOT NULL ORDER BY name").all(),
            beforeIndexes,
        );

        const insertAlert = db.prepare(`INSERT INTO approvals(id,project_id,run_id,kind,ref,action,action_snapshot_json,reason,currency,
            requested_by_ref,approver_refs_json,requested_at,expires_at)
            VALUES(?,'proj-1',?,'alert',?,'Quota alert','{}','Approaching limit','USD','runner','["role_operator"]',1000,2000)`);
        insertAlert.run('alert-1', null, 'alerts/quota-warning');
        const inserted = db.prepare("SELECT id,kind,ref,run_id FROM approvals WHERE id='alert-1'").get();
        assert.deepEqual(inserted, { id: 'alert-1', kind: 'alert', ref: 'alerts/quota-warning', run_id: null });

        assert.throws(() => insertAlert.run('alert-no-ref', null, null), /CHECK/);
        assert.throws(() => insertAlert.run('alert-with-run', 'run-1', 'alerts/invalid'), /CHECK/);
    } finally {
        db.close();
    }
});

test('fresh store opens at user_version 4 and version 5 is rejected', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-v4-version-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const freshFile = path.join(dir, 'fresh.db');
    const fresh = openOpsStore(freshFile);
    try {
        assert.equal(fresh.pragma('user_version', { simple: true }), 4);
    } finally {
        fresh.close();
    }
    const reopened = openOpsStore(freshFile);
    try {
        assert.equal(reopened.pragma('user_version', { simple: true }), 4);
    } finally {
        reopened.close();
    }

    const v5File = path.join(dir, 'v5.db');
    const future = new Database(v5File);
    future.pragma('user_version = 5');
    future.close();
    assert.throws(() => openOpsStore(v5File), /Unsupported ops schema version/);
});
