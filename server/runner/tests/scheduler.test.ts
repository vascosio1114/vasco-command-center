import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { schedule } from '../scheduler.js';
import { discover } from '../discovery.js';
import { createRunner } from '../lifecycle.js';
import { acquireLease, renewLease, releaseLease } from '../lease.js';
import { syncRoutingProposals } from '../approvals.js';
import { fixture } from './fixture.js';

test('first sight establishes now without replaying history', async t => {
    const f = await fixture(t); schedule(f.db, 'project-aa', f.config, f.clock.now());
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM runs').get() as any).n, 0);
    assert.equal((f.db.prepare('SELECT last_slot_at FROM automation_state').get() as any).last_slot_at, f.clock.now());
});

for (const scenario of [
    { name: 'on-time slot enqueues', delay: 120000, policy: 'skip', status: 'queued' },
    { name: 'run_once within max_age enqueues exactly one missed run', delay: 3600000, policy: 'run_once', status: 'queued' },
    { name: 'run_once beyond max_age writes one skipped row', delay: 96 * 3600000, policy: 'run_once', status: 'skipped' },
    { name: 'skip policy writes one skipped row', delay: 3600000, policy: 'skip', status: 'skipped' },
]) test(scenario.name, async t => {
    const f = await fixture(t); f.config.trigger.cron = '0 9 * * 1'; f.config.catch_up.policy = scenario.policy;
    const slot = f.clock.now();
    f.db.prepare('INSERT INTO automation_state VALUES(?,?,?)').run('project-aa', f.config.id, slot - 8 * 86400000);
    schedule(f.db, 'project-aa', f.config, slot + scenario.delay); schedule(f.db, 'project-aa', f.config, slot + scenario.delay);
    const rows = f.db.prepare('SELECT * FROM runs').all() as any[];
    assert.equal(rows.length, 1); assert.equal(rows[0].status, scenario.status); assert.equal(rows[0].scheduled_at, slot);
    if (scenario.status === 'skipped') {
        assert.equal(rows[0].error_code, 'missed_skipped'); assert.deepEqual(JSON.parse(rows[0].output_json), { missed_slots: 2 });
    } else if (scenario.delay > 120000) assert.equal((f.db.prepare('SELECT message FROM run_logs').get() as any).message, 'catch_up');
    assert.equal((f.db.prepare('SELECT last_slot_at FROM automation_state').get() as any).last_slot_at, slot);
});

test('an active automation never gains a second queued run', async t => {
    const f = await fixture(t); f.enqueue(); f.db.prepare('INSERT INTO automation_state VALUES(?,?,?)').run('project-aa', f.config.id, f.clock.now() - 60000);
    schedule(f.db, 'project-aa', f.config, f.clock.now());
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM runs').get() as any).n, 1);
});

test('weishanlee project is ignored before any filesystem access', async t => {
    const f = await fixture(t); f.db.prepare('UPDATE projects SET root_path=?').run(path.join(f.base, 'WeiShAnLeE-private'));
    f.d.fs = new Proxy(f.d.fs, { get() { throw new Error('No filesystem operation permitted'); } });
    assert.deepEqual(await discover(f.db, f.d), []);
});

test('discovery reuses v2 parser and preserves runner approval approvers', async t => {
    const f = await fixture(t);
    await fs.writeFile(path.join(f.project, '.vasco/project.yaml'), JSON.stringify({ version: 2, id: 'project-aa', name: 'Fixture', owners: ['role_operator'], automations: ['automations/health-check.yaml'] }));
    await fs.writeFile(path.join(f.project, 'automations/health-check.yaml'), JSON.stringify({ ...f.config, approval: { approvers: ['role_reviewer'] } }));
    const entries = await discover(f.db, f.d); assert.equal(entries.length, 1);
    assert.deepEqual(entries[0].config.approval.approvers, ['role_reviewer']);
});

test('startup fails interrupted runs without re-executing them', async t => {
    const f = await fixture(t); f.enqueue(); f.db.prepare("UPDATE runs SET status='running',started_at=?").run(f.clock.now());
    const runner = createRunner(f.db, f.d); await runner.tick(); await runner.stop();
    assert.deepEqual(f.db.prepare('SELECT status,error_code FROM runs').get(), { status: 'failed', error_code: 'runner_interrupted' });
    assert.equal(f.children.length, 0); assert.equal((f.db.prepare('SELECT COUNT(*) n FROM runner_lease').get() as any).n, 0);
});

test('second runner is refused while lease is fresh and renewal is every 15 seconds', async t => {
    const f = await fixture(t); const runner = createRunner(f.db, f.d, '00000000-0000-4000-8000-000000000001');
    assert.throws(() => createRunner(f.db, f.d, '00000000-0000-4000-8000-000000000002'), /runner_already_running/);
    f.clock.advance(15000);
    assert.equal((f.db.prepare('SELECT renewed_at FROM runner_lease').get() as any).renewed_at, f.clock.now());
    await runner.stop(); assert.equal(acquireLease(f.db, 'owner-two', f.clock.now()), true);
    assert.equal(renewLease(f.db, 'wrong-owner', f.clock.now()), false); releaseLease(f.db, 'wrong-owner');
    assert.equal(acquireLease(f.db, 'owner-three', f.clock.now() + 59999), false);
    assert.equal(acquireLease(f.db, 'owner-three', f.clock.now() + 60000), true);
});

test('routing proposal sync inserts once and cancels pending row on sha change', async t => {
    const f = await fixture(t); f.addProject('vasco-os', f.root);
    const file = path.join(f.root, 'routing-proposals/proposal.yaml');
    await fs.writeFile(file, 'status: pending\ncategory: web_research\nchange: use another worker\n');
    await syncRoutingProposals(f.db, f.d); await syncRoutingProposals(f.db, f.d);
    let rows = f.db.prepare('SELECT * FROM approvals').all() as any[]; assert.equal(rows.length, 1);
    assert.equal(rows[0].action, '改路由：web_research'); assert.equal(rows[0].ref, 'routing-proposals/proposal.yaml');
    assert.equal(rows[0].expires_at - rows[0].requested_at, 604800000); assert.equal(rows[0].run_id, null);
    const changed = 'status: pending\ncategory: web_research\nchange: use a third worker\n'; await fs.writeFile(file, changed);
    await syncRoutingProposals(f.db, f.d); rows = f.db.prepare('SELECT * FROM approvals ORDER BY rowid').all() as any[];
    assert.equal(rows.length, 2); assert.equal(rows[0].status, 'cancelled'); assert.equal(rows[1].status, 'pending');
    assert.notEqual(rows[0].ref_sha256, rows[1].ref_sha256); assert.equal(await fs.readFile(file, 'utf8'), changed);
});

test('routing proposals silently skip a missing vasco-os project', async t => {
    const f = await fixture(t); f.d.fs = new Proxy(f.d.fs, { get() { throw new Error('No filesystem access expected'); } });
    await syncRoutingProposals(f.db, f.d); assert.equal((f.db.prepare('SELECT COUNT(*) n FROM approvals').get() as any).n, 0);
});
