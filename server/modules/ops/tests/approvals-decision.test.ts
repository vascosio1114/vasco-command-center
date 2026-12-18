import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import express from 'express';
import type { Request, Response } from 'express';

import { openOpsStore } from '../store.js';
import { createOpsService } from '../ops.service.js';
import { createOpsRouter } from '../ops.routes.js';

async function fixture(t: TestContext) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-decisions-'));
    const db = openOpsStore(path.join(dir, 'ops.db'));
    t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
    const now = Date.now();
    for (const id of ['vasco-os', 'hidden']) {
        db.prepare(`INSERT INTO projects(id,name,root_path,owners_json,workspace_ref,config_json,created_at,updated_at)
            VALUES(?,?,?,'[]',?,'{}',?,?)`).run(id, id, dir, id, now, now);
    }
    db.prepare(`INSERT INTO automations(project_id,id,name,owner_ref,trigger_type,timezone,config_json,created_at,updated_at)
        VALUES('vasco-os','check','Check','role_operator','manual','UTC','{}',?,?)`).run(now, now);
    db.prepare(`INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,created_at)
        VALUES('run','vasco-os','check','queued','manual','{}',?)`).run(now);
    const visible = [{ projectId: 'vasco-os', displayName: 'Vasco', fullPath: dir }];
    const service = createOpsService(async () => visible, db);
    const app = express();
    app.use((req, _res, next) => {
        (req as Request & { user: { username?: string } }).user = req.headers['x-no-username'] ? {} : { username: 'vasco' };
        next();
    });
    app.use('/api/ops', createOpsRouter(service));
    // Exercise Express without listening sockets or any network request.
    async function request(method: string, url: string, body?: unknown, noUsername = false) {
        const req = new IncomingMessage(new Socket()) as Request;
        req.method = method; req.url = '/api/ops' + url; req.body = body;
        if (noUsername) req.headers['x-no-username'] = '1';
        const res = new ServerResponse(req) as Response;
        let payload = '';
        await new Promise<void>((resolve, reject) => {
            res.end = ((chunk?: unknown) => { payload = chunk == null ? '' : String(chunk); resolve(); return res; }) as typeof res.end;
            app(req, res, error => error ? reject(error) : resolve());
        });
        return { status: res.statusCode, body: payload ? JSON.parse(payload) : null };
    }
    function seed(id = 'approval', options: { status?: string; expired?: boolean; project?: string; ref?: string; step?: boolean; kind?: 'step' | 'routing_proposal' | 'alert'; snapshot?: unknown } = {}) {
        const status = options.status ?? 'pending';
        const kind = options.kind ?? (options.step ? 'step' : 'routing_proposal');
        db.prepare(`INSERT INTO approvals(id,project_id,run_id,kind,ref,action,action_snapshot_json,reason,currency,
            requested_by_ref,approver_refs_json,requested_at,expires_at,status,resolved_at,decided_by)
            VALUES(?,?,?,?,?,'Change routing',?,'Reason','USD','runner','["role_operator"]',?,?,?,?,?)`).run(
            id, options.project ?? 'vasco-os', kind === 'step' ? 'run' : null, kind,
            options.ref ?? (kind === 'step' ? 'research' : kind === 'alert' ? 'alerts/notice' : 'routing-proposals/pending.yaml'), JSON.stringify(options.snapshot ?? { ticket: 'resolved' }),
            now - 10000, options.expired ? now - 1 : now + 600000, status, status === 'pending' ? null : now, status === 'approved' ? 'vasco' : null);
    }
    const row = (id = 'approval') => db.prepare('SELECT * FROM approvals WHERE id=?').get(id) as Record<string, any>;
    const decide = (body: unknown = { decision: 'approve' }, id = 'approval', noUsername = false) => request('POST', `/approvals/${id}/decision`, body, noUsername);
    return { db, dir, now, visible, request, seed, row, decide };
}

test('approve 200 records authenticated username, resolved time and appended decision', async t => {
    const f = await fixture(t); f.seed('approval', { step: true });
    const response = await f.decide();
    assert.equal(response.status, 200);
    const row = f.row();
    assert.equal(row.status, 'approved'); assert.equal(row.decided_by, 'vasco'); assert.ok(row.resolved_at >= f.now);
    assert.deepEqual(JSON.parse(row.decisions_json), [{ by: 'vasco', at: row.resolved_at, decision: 'approve', note: null }]);
    assert.deepEqual(response.body, row);
});

test('reject with note returns 200 and preserves the note in the decision audit', async t => {
    const f = await fixture(t); f.seed();
    assert.equal((await f.decide({ decision: 'reject', note: '唔需要' })).status, 200);
    assert.equal(f.row().status, 'rejected'); assert.equal(f.row().note, '唔需要');
    assert.equal(JSON.parse(f.row().decisions_json)[0].note, '唔需要');
});

test('alert approve returns 200, sets status approved and records decision entry', async t => {
    const f = await fixture(t); f.seed('alert-1', { kind: 'alert' });
    const response = await f.decide({ decision: 'approve' }, 'alert-1');
    assert.equal(response.status, 200);
    const row = f.row('alert-1');
    assert.equal(row.status, 'approved'); assert.equal(row.decided_by, 'vasco'); assert.ok(row.resolved_at >= f.now);
    assert.deepEqual(JSON.parse(row.decisions_json), [{ by: 'vasco', at: row.resolved_at, decision: 'approve', note: null }]);
    assert.deepEqual(response.body, row);
});

test('alert reject returns 400 and leaves the alert row unchanged', async t => {
    const f = await fixture(t); f.seed('alert-1', { kind: 'alert' });
    const before = f.row('alert-1');
    const response = await f.decide({ decision: 'reject', note: '唔需要' }, 'alert-1');
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'Invalid approval decision' });
    assert.deepEqual(f.row('alert-1'), before);
});

test('invalid decision bodies and notes longer than 500 return 400 without writes', async t => {
    const f = await fixture(t); f.seed(); const before = f.row();
    for (const body of [null, [], {}, 'approve', { decision: 'approved' }, { decision: 'approve', extra: true },
        { decision: 'approve', note: 1 }, { decision: 'reject', note: null }, { decision: 'reject', note: 'x'.repeat(501) }]) {
        assert.equal((await f.decide(body)).status, 400);
    }
    assert.deepEqual(f.row(), before);
    assert.equal((await f.decide({ decision: 'reject', note: 'x'.repeat(500) })).status, 200);
});

test('unknown and invisible project approvals return 404 without disclosure or writes', async t => {
    const f = await fixture(t); f.seed('hidden-approval', { project: 'hidden' });
    const before = f.row('hidden-approval');
    assert.equal((await f.decide(undefined, 'unknown')).status, 404);
    assert.equal((await f.decide(undefined, 'hidden-approval')).status, 404);
    assert.deepEqual(f.row('hidden-approval'), before);
    assert.deepEqual((await f.request('GET', '/approvals')).body, []);
});

test('already decided, expired and cancelled approvals return 409 unchanged', async t => {
    const f = await fixture(t);
    for (const status of ['approved', 'rejected', 'expired', 'cancelled']) {
        f.seed(status, { status }); const before = f.row(status);
        assert.equal((await f.decide(undefined, status)).status, 409);
        assert.deepEqual(f.row(status), before);
    }
});

test('pending approval past expiry returns 409 with the entire row untouched', async t => {
    const f = await fixture(t); f.seed('approval', { expired: true }); const before = f.row();
    assert.equal((await f.decide()).status, 409); assert.deepEqual(f.row(), before);
});

test('missing authenticated username returns 401 without a decision', async t => {
    const f = await fixture(t); f.seed(); const before = f.row();
    assert.equal((await f.decide(undefined, 'approval', true)).status, 401); assert.deepEqual(f.row(), before);
});

test('two concurrent approve requests yield exactly one 200 and one 409', async t => {
    const f = await fixture(t); f.seed();
    const responses = await Promise.all([f.decide(), f.decide()]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    assert.equal(JSON.parse(f.row().decisions_json).length, 1);
});

test('GET computes effective expiry and step metadata without any database writes', async t => {
    const f = await fixture(t); f.seed('approval', { expired: true, step: true });
    f.seed('large', { snapshot: { ticket: '廣'.repeat(5000) } });
    const before = f.row(); const changes = f.db.prepare('SELECT total_changes() n').get();
    const response = await f.request('GET', '/approvals');
    assert.equal(response.status, 200);
    const row = response.body.find((a: any) => a.id === 'approval');
    assert.equal(row.status, 'pending'); assert.equal(row.effective_status, 'expired');
    assert.equal(row.kind, 'step'); assert.equal(row.ref, 'research'); assert.equal(row.step_key, 'research');
    assert.equal(row.automation_id, 'check'); assert.equal(row.decided_by, null); assert.equal(row.resolved_at, null); assert.equal(row.note, null);
    assert.deepEqual(row.action_snapshot_json, { ticket: 'resolved' });
    assert.ok(Buffer.byteLength(JSON.stringify(response.body.find((a: any) => a.id === 'large').action_snapshot_json)) <= 4096);
    assert.deepEqual(f.row(), before); assert.deepEqual(f.db.prepare('SELECT total_changes() n').get(), changes);
});

test('unapplied returns only approved pending YAML and ignores missing, unsafe and escaping refs', async t => {
    const f = await fixture(t); await mkdir(path.join(f.dir, 'routing-proposals'));
    const sources: Record<string, string> = {
        pending: 'status: pending\n', applied: 'status: applied\n', alias: 'status: &state pending\ncopy: *state\n',
        duplicate: 'status: pending\nstatus: applied\n', tagged: 'status: !!str pending\n', malformed: 'status: [\n',
    };
    for (const [name, source] of Object.entries(sources)) {
        await writeFile(path.join(f.dir, 'routing-proposals', `${name}.yaml`), source);
        f.seed(name, { status: 'approved', ref: `routing-proposals/${name}.yaml` });
    }
    f.seed('unapproved'); f.seed('rejected', { status: 'rejected' }); f.seed('missing', { status: 'approved', ref: 'routing-proposals/missing.yaml' });
    await writeFile(path.join(f.dir, 'outside.yaml'), 'status: pending\n');
    for (const [index, ref] of ['routing-proposals/../outside.yaml', 'outside.yaml', 'routing-proposals\\..\\outside.yaml', path.join(f.dir, 'outside.yaml')].entries())
        f.seed(`escape-${index}`, { status: 'approved', ref });
    const response = await f.request('GET', '/routing-proposals/unapplied');
    assert.equal(response.status, 200); assert.deepEqual(response.body.map((r: any) => r.id), ['pending']);
    assert.deepEqual(Object.keys(response.body[0]).sort(), ['action', 'decided_by', 'id', 'reason', 'ref', 'resolved_at']);
    assert.equal(await readFile(path.join(f.dir, 'routing-proposals/pending.yaml'), 'utf8'), sources.pending);
    f.visible.length = 0; assert.deepEqual((await f.request('GET', '/routing-proposals/unapplied')).body, []);
});

test('unapplied rejects a proposal directory symlink escaping its project', async t => {
    const f = await fixture(t);
    const outside = await mkdtemp(path.join(os.tmpdir(), 'ops-proposals-outside-'));
    t.after(() => rm(outside, { recursive: true, force: true }));
    await writeFile(path.join(outside, 'pending.yaml'), 'status: pending\n');
    await symlink(outside, path.join(f.dir, 'routing-proposals'), process.platform === 'win32' ? 'junction' : 'dir');
    f.seed('approval', { status: 'approved' });
    assert.deepEqual((await f.request('GET', '/routing-proposals/unapplied')).body, []);
});

test('run detail includes run error and step attempt, status, exit, error and dispatch fields', async t => {
    const f = await fixture(t);
    f.db.prepare("UPDATE runs SET error_code='runner_interrupted' WHERE id='run'").run();
    f.db.prepare(`INSERT INTO run_steps(id,project_id,run_id,step_key,position,attempt,type,status,exit_code,error_code,dispatch_id)
        VALUES('step','vasco-os','run','research',0,2,'dispatch','failed',1,'dispatch_failed','dispatch-123')`).run();
    const response = await f.request('GET', '/projects/vasco-os/runs/run');
    assert.equal(response.status, 200); assert.equal(response.body.error_code, 'runner_interrupted');
    const step = response.body.steps[0];
    assert.equal(step.attempt, 2); assert.equal(step.status, 'failed'); assert.equal(step.exit_code, 1);
    assert.equal(step.error_code, 'dispatch_failed'); assert.equal(step.dispatch_id, 'dispatch-123');
});

test('server mounts the ops router behind authenticateToken', async () => {
    const source = await readFile(new URL('../../../index.ts', import.meta.url), 'utf8');
    assert.match(source, /app\.use\('\/api\/ops',\s*authenticateToken,\s*parseAuthenticatedBody,\s*createOpsRouter\(opsService\)\)/);
});
