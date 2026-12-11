import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { openOpsStore } from '../store.js';
import { OPS_SCHEMA } from '../schema.js';
import { createDispatchIngestHook, ingestDispatchLedgers } from '../dispatch-ingest.service.js';
import { createOpsService } from '../ops.service.js';

const run = {
    schema: 1, type: 'run', id: 'a'.repeat(32), worker: 'worker', agent: 'agent', category: 'code',
    host: 'host', repo: null, started_at: 100, ended_at: 200, duration_ms: 100, exit_status: 'ok',
    error_code: null, cost_usd_micro: null, cost_source: 'unknown', escalated_from: null,
    ticket_sha256: 'b'.repeat(64), is_exam: false, output_path: '/must/not/read',
};
const review = { schema: 1, type: 'review', id: run.id, accepted: true, score: 5, note: null, reviewed_at: 300, host: 'mac' };
function fixture(t: { after: (fn: () => void) => void }) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-dispatch-'));
    const db = openOpsStore(path.join(base, 'ops.db'));
    fs.mkdirSync(path.join(base, 'ledgers'));
    t.after(() => { db.close(); fs.rmSync(base, { recursive: true, force: true }); });
    return { base, db, write: (name: string, events: unknown[]) => fs.writeFileSync(path.join(base, name), events.map(e => JSON.stringify(e)).join('\n') + '\n') };
}

test('fresh store is v2; v1 upgrade preserves existing rows and is repeatable', t => {
    const { base, db } = fixture(t);
    assert.equal(db.pragma('user_version', { simple: true }), 2);
    assert.deepEqual(db.pragma('foreign_key_list(dispatches)'), []);
    assert.equal((db.pragma('index_list(dispatches)') as unknown[]).length, 4);
    const file = path.join(base, 'v1.db');
    const old = new Database(file);
    old.exec(OPS_SCHEMA);
    old.pragma('user_version = 1');
    old.exec("INSERT INTO projects(id,name,owners_json,workspace_ref,config_json,created_at,updated_at) VALUES ('kept','Kept','[]','workspace','{}',0,0)");
    const before = old.prepare('SELECT * FROM projects').all();
    old.close();
    for (let i = 0; i < 2; i++) {
        const upgraded = openOpsStore(file);
        try {
            assert.equal(upgraded.pragma('user_version', { simple: true }), 2);
            assert.deepEqual(upgraded.prepare('SELECT * FROM projects').all(), before);
            assert.equal(upgraded.prepare('SELECT count(*) FROM dispatches').pluck().get(), 0);
        } finally { upgraded.close(); }
    }
});

test('overlapping ledgers are idempotent; reviews precede runs across files and newer reviews win', t => {
    const { base, db, write } = fixture(t);
    write('dispatch-ledger.jsonl', [review, { ...review, reviewed_at: 400, note: 'newest', accepted: false, score: 2 }]);
    write('ledgers/a.jsonl', [run, { ...review, reviewed_at: 250 }]);
    write('ledgers/b.jsonl', [run]);
    assert.deepEqual(ingestDispatchLedgers(db, base), { files: 3, inserted: 1, reviewed: 2, skipped: 0 });
    assert.deepEqual(ingestDispatchLedgers(db, base), { files: 3, inserted: 0, reviewed: 0, skipped: 0 });
    assert.deepEqual(db.prepare('SELECT cost_usd_micro,accepted,review_score,review_note,reviewed_at,is_exam FROM dispatches').get(), {
        cost_usd_micro: null, accepted: 0, review_score: 2, review_note: 'newest', reviewed_at: 400, is_exam: 0,
    });
    assert.ok(!(db.pragma('table_info(dispatches)') as Array<{ name: string }>).some(c => c.name === 'output_path'));
    write('dispatch-ledger.jsonl', [{ ...review, reviewed_at: 400, note: 'equal' }, { ...review, id: 'f'.repeat(32) }]);
    assert.equal(ingestDispatchLedgers(db, base).reviewed, 0);
});

test('strict validation skips malformed, oversized, unknown schema/key and invalid typed lines', t => {
    const { base, db, write } = fixture(t);
    const invalid = [
        { ...run, schema: 2 }, { ...run, unexpected: true }, { ...review, unexpected: true },
        { ...run, is_exam: 1 }, { ...run, cost_usd_micro: -1 }, { ...run, cost_usd_micro: 0.5 },
        { ...run, ended_at: 99 }, { ...run, duration_ms: -1 }, { ...run, started_at: '100' },
        { ...run, repo: 1 }, { ...run, exit_status: 'bad' }, { ...run, cost_source: 'bad' },
        { ...run, id: 'bad' }, { ...run, ticket_sha256: 'bad' }, { ...run, output_path: null },
        { ...review, score: 6 }, { ...review, accepted: 1 }, { ...review, reviewed_at: 1.1 },
        { ...review, note: false }, { ...review, host: null }, { ...run, worker: undefined },
        null, [], {}, { ...run, output_path: 'x'.repeat(64 * 1024) },
    ];
    write('dispatch-ledger.jsonl', [...invalid, run]);
    fs.appendFileSync(path.join(base, 'dispatch-ledger.jsonl'), '{invalid}\n');
    const huge = fs.openSync(path.join(base, 'ledgers/huge.jsonl'), 'w');
    fs.ftruncateSync(huge, 50 * 1024 * 1024 + 1);
    fs.closeSync(huge);
    fs.mkdirSync(path.join(base, 'ledgers/nested'));
    write('ledgers/nested/ignored.jsonl', [{ ...run, id: 'c'.repeat(32) }]);
    write('ledgers/ignored.txt', [{ ...run, id: 'd'.repeat(32) }]);
    assert.deepEqual(ingestDispatchLedgers(db, base), { files: 2, inserted: 1, reviewed: 0, skipped: invalid.length + 2 });
});

test('ingest is atomic when a database operation fails', t => {
    const { base, db, write } = fixture(t);
    write('dispatch-ledger.jsonl', [run, review]);
    db.exec("CREATE TRIGGER fail_review BEFORE UPDATE ON dispatches BEGIN SELECT RAISE(ABORT, 'test'); END");
    assert.throws(() => ingestDispatchLedgers(db, base), /test/);
    assert.equal(db.prepare('SELECT count(*) FROM dispatches').pluck().get(), 0);
});

test('throttle permits one attempt per 60 seconds, including failures with sanitized logging', t => {
    const { base, db, write } = fixture(t);
    write('dispatch-ledger.jsonl', [run]);
    let now = 0;
    const hook = createDispatchIngestHook(() => db, { base, now: () => now });
    assert.equal(hook()?.inserted, 1);
    write('dispatch-ledger.jsonl', [run, { ...run, id: 'c'.repeat(32) }]);
    now = 59_999;
    assert.equal(hook(), undefined);
    now = 60_000;
    assert.equal(hook()?.inserted, 1);
    const logs: string[] = [];
    let attempts = 0;
    const failed = createDispatchIngestHook(() => { attempts++; throw new Error('secret ledger contents'); }, { now: () => now, log: m => logs.push(m) });
    assert.doesNotThrow(failed);
    failed();
    assert.equal(attempts, 1);
    now += 60_000;
    failed();
    assert.equal(attempts, 2);
    assert.deepEqual(logs, ['Ops dispatch ledger ingest failed', 'Ops dispatch ledger ingest failed']);
});

test('startup and project service share the environment-configured ingest throttle', async t => {
    const { base, db, write } = fixture(t);
    const previous = process.env.VASCO_OS_HOME;
    process.env.VASCO_OS_HOME = base;
    t.after(() => { if (previous === undefined) delete process.env.VASCO_OS_HOME; else process.env.VASCO_OS_HOME = previous; });
    write('dispatch-ledger.jsonl', [run]);
    const service = createOpsService(async () => [], db);
    service.initialize();
    assert.equal(db.prepare('SELECT count(*) FROM dispatches').pluck().get(), 1);
    write('dispatch-ledger.jsonl', [{ ...run, id: 'c'.repeat(32) }]);
    await service.projects();
    assert.equal(db.prepare('SELECT count(*) FROM dispatches').pluck().get(), 1);
    const second = createOpsService(async () => [], db);
    await second.projects();
    assert.equal(db.prepare('SELECT count(*) FROM dispatches').pluck().get(), 2);
});
