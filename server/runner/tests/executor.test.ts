import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { createQueue } from '../queue.js';
import { reconcileApprovals } from '../approvals.js';
import { childEnvironment, executeProcess } from '../process.js';
import { schedule } from '../scheduler.js';
import { fixture, until } from './fixture.js';

test('step timeout kills tree and records timed_out', async t => {
    const f = await fixture(t); f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump();
    await until(() => f.children.length === 1); f.clock.advance(60000); await queue.idle();
    assert.equal((f.db.prepare('SELECT status FROM run_steps').get() as any).status, 'timed_out');
    assert.deepEqual(f.calls[1].args, ['/PID', '1234', '/T', '/F']);
});

test('run-level timeout kills an active tree', async t => {
    const f = await fixture(t); f.config.limits.timeout_seconds = 2; f.enqueue();
    const queue = createQueue(f.db, f.d); queue.pump(); await until(() => f.children.length === 1);
    f.clock.advance(2000); await queue.idle();
    assert.equal((f.db.prepare('SELECT status FROM runs').get() as any).status, 'timed_out');
    assert.equal((f.db.prepare('SELECT error_code FROM run_steps').get() as any).error_code, 'run_timeout');
    assert.equal(f.calls[1].file, 'taskkill');
});

test('retry records attempts 1..3 after two failures with fake-clock backoff', async t => {
    const f = await fixture(t); f.config.steps[0].retries = 2; f.config.steps[0].backoff_seconds = 5;
    f.autoClose(child => child.close(f.children.length < 3 ? 1 : 0)); f.enqueue();
    const queue = createQueue(f.db, f.d); queue.pump();
    for (let i = 1; i <= 2; i++) {
        await until(() => (f.db.prepare("SELECT COUNT(*) n FROM run_steps WHERE status='failed'").get() as any).n === i);
        f.clock.advance(4999); assert.equal(f.children.length, i); f.clock.advance(1);
    }
    await queue.idle();
    assert.deepEqual(f.db.prepare('SELECT attempt,status FROM run_steps ORDER BY attempt').all(), [
        { attempt: 1, status: 'failed' }, { attempt: 2, status: 'failed' }, { attempt: 3, status: 'succeeded' }]);
});

test('policy refusal does not retry', async t => {
    const f = await fixture(t); f.config.steps[0].script = 'unknown'; f.config.steps[0].retries = 5; f.enqueue();
    const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    assert.equal(f.children.length, 0);
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM run_steps').get() as any).n, 1);
    assert.equal((f.db.prepare('SELECT error_code FROM runs').get() as any).error_code, 'script_not_whitelisted');
});

test('global serial executes two due automations one at a time', async t => {
    const f = await fixture(t), second = { ...f.config, id: 'second-job' }; f.addAutomation(second);
    for (const c of [f.config, second]) {
        f.db.prepare('INSERT INTO automation_state VALUES(?,?,?)').run('project-aa', c.id, f.clock.now() - 60000);
        schedule(f.db, 'project-aa', c, f.clock.now());
    }
    const queue = createQueue(f.db, f.d); queue.pump(); queue.pump(); await until(() => f.children.length === 1);
    assert.equal((f.db.prepare("SELECT COUNT(*) n FROM runs WHERE status='running'").get() as any).n, 1);
    f.children[0].close(); await queue.idle(); queue.pump(); await until(() => f.children.length === 2);
    f.children[1].close(); await queue.idle();
    assert.equal((f.db.prepare("SELECT COUNT(*) n FROM runs WHERE status='succeeded'").get() as any).n, 2);
});

test('waiting_approval frees the serial slot and approved resumes the snapshot step once', async t => {
    const f = await fixture(t);
    const original = structuredClone(f.config.steps[0]);
    f.config.steps.push({ ...original, id: 'approved-step', requires_approval: { action: 'Review', reason: 'Check', amount_minor: 0, currency: 'USD', expiry_seconds: 60 } });
    f.autoClose(child => child.close(0, 'RESULT {"value":7}\n')); f.enqueue();
    const second = { ...f.config, id: 'second-job', steps: [original] }; f.addAutomation(second); f.enqueue('run-bb', second);
    const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    assert.equal((f.db.prepare("SELECT status FROM runs WHERE id='run-aa'").get() as any).status, 'waiting_approval');
    queue.pump(); await queue.idle(); assert.equal(f.children.length, 2);
    f.db.prepare("UPDATE automations SET config_json='{}'").run();
    f.db.prepare("UPDATE approvals SET status='approved',resolved_at=?").run(f.clock.now());
    reconcileApprovals(f.db, f.clock.now()); queue.pump(); await queue.idle();
    assert.equal(f.children.length, 3);
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM approvals').get() as any).n, 1);
    assert.equal((f.db.prepare("SELECT COUNT(*) n FROM run_steps WHERE run_id='run-aa' AND step_key='collect'").get() as any).n, 1);
    assert.equal((f.db.prepare("SELECT status FROM runs WHERE id='run-aa'").get() as any).status, 'succeeded');
});

test('approval wait longer than the run limit does not time the run out after approval', async t => {
    const f = await fixture(t);
    f.config.steps[0].requires_approval = { action: 'Review', reason: 'Check', amount_minor: 0, currency: 'USD', expiry_seconds: 86400 };
    f.autoClose(child => child.close(0, 'RESULT {"value":1}\n')); f.enqueue();
    const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    f.clock.advance((f.config.limits.timeout_seconds + 3600) * 1000);
    f.db.prepare("UPDATE approvals SET status='approved',resolved_at=?").run(f.clock.now());
    reconcileApprovals(f.db, f.clock.now()); queue.pump(); await queue.idle();
    assert.equal(f.children.length, 1);
    assert.equal((f.db.prepare('SELECT status FROM runs').get() as any).status, 'succeeded');
});

for (const decision of ['rejected', 'expired']) test(`approval ${decision} cancels run with approval_${decision}`, async t => {
    const f = await fixture(t);
    f.config.steps[0].requires_approval = { action: 'Review', reason: 'Check', amount_minor: 1, currency: 'USD', expiry_seconds: 60 };
    f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    if (decision === 'rejected') f.db.prepare("UPDATE approvals SET status='rejected',resolved_at=?").run(f.clock.now());
    else f.clock.advance(60000);
    reconcileApprovals(f.db, f.clock.now());
    assert.deepEqual(f.db.prepare('SELECT status,error_code FROM runs').get(), { status: 'cancelled', error_code: `approval_${decision}` });
    assert.equal((f.db.prepare('SELECT status FROM run_steps').get() as any).status, 'skipped');
    assert.equal((f.db.prepare('SELECT status FROM approvals').get() as any).status, decision);
    assert.equal((f.db.prepare('SELECT resolved_at FROM approvals').get() as any).resolved_at, f.clock.now());
});

test('child environment contains only allowlisted keys and spawn disables shell', async t => {
    const f = await fixture(t);
    assert.deepEqual(Object.keys(childEnvironment(f.d)).sort(), ['PATH', 'SYSTEMROOT', 'PYTHONIOENCODING', 'PYTHONUTF8', 'VASCO_OS_HOME', 'VASCO_OS_ROOT', 'VASCO_OPS_DATABASE_PATH'].sort());
    f.autoClose(c => c.close()); f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    assert.equal(f.calls[0].options.shell, false); assert.equal(f.calls[0].options.windowsHide, true);
    assert.equal(f.calls[0].options.env.SECRET_KEY, undefined);
});

test('RESULT outputs feed later templates and only declared feeds are persisted', async t => {
    const f = await fixture(t);
    f.config.outputs = { feeds: [{ id: 'workspace_health', schema: { type: 'object' } }] };
    f.config.steps.push({ ...f.config.steps[0], id: 'next-step', args: { days: '{{steps.collect.days}}' } });
    f.autoClose(child => child.close(0, 'log line\nRESULT {"days":4,"feeds":[{"feed_id":"workspace_health","source_key":"one","payload":{"ok":true},"ttl_hours":1},{"feed_id":"undeclared","source_key":"two","payload":{}}]}\n'));
    f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    assert.equal(f.calls[1].args.at(-1), '4');
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM feed_items').get() as any).n, 1);
    assert.ok((f.db.prepare('SELECT COUNT(*) n FROM run_logs').get() as any).n >= 2);
});

test('dispatch parses first DISPATCH record and deletes ticket file', async t => {
    const f = await fixture(t);
    f.config.steps = [{ id: 'research', type: 'dispatch', worker: 'agy_neon', category: 'web_research', ticket: 'GOAL: fixture', effort: 'medium', exam: true, timeout_seconds: 30, retries: 0 }];
    f.autoClose(c => c.close(0, 'DISPATCH {"id":"dispatch-one","output_path":"out","exit_status":"ok"}\nDISPATCH {"exit_status":"error"}\n'));
    f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    const call = f.calls[0]; assert.equal(call.file, f.d.python);
    assert.deepEqual(call.args.slice(1, 5), ['run', 'agy_neon', '--category', 'web_research']);
    assert.deepEqual(call.args.slice(-3), ['--effort', 'medium', '--exam']);
    assert.equal((f.db.prepare('SELECT dispatch_id FROM run_steps').get() as any).dispatch_id, 'dispatch-one');
    await assert.rejects(fs.stat(call.args[call.args.indexOf('--ticket-file') + 1]), { code: 'ENOENT' });
});

for (const code of ['private_data_rejected', 'exam_data_rejected', 'cwd_rejected', 'needs_vasco_approval', 'unsafe_worker_flag', 'bad_effort', 'git_guard_failed'])
    test(`dispatch refusal ${code} does not retry`, async t => {
        const f = await fixture(t); f.config.steps = [{ id: 'research', type: 'dispatch', worker: 'agy_neon', category: 'web_research', ticket: 'GOAL: fixture', timeout_seconds: 30, retries: 3 }];
        f.autoClose(c => c.close(1, `DISPATCH ${JSON.stringify({ exit_status: 'error', error_code: code })}\n`));
        f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
        assert.equal(f.children.length, 1); assert.equal((f.db.prepare('SELECT error_code FROM runs').get() as any).error_code, code);
    });

test('process capture caps stdout and stderr at one MiB each', async t => {
    const f = await fixture(t); f.autoClose(c => c.close(0, 'x'.repeat(2 * 1048576), 'y'.repeat(2 * 1048576)));
    const result = await executeProcess(f.d, ['fake'], 1000, new AbortController().signal);
    assert.equal(Buffer.byteLength(result.stdout), 1048576); assert.equal(Buffer.byteLength(result.stderr), 1048576);
});

test('shutdown kills active tree and marks runner_stopped', async t => {
    const f = await fixture(t); f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump();
    await until(() => f.children.length === 1); await queue.stop();
    assert.equal((f.db.prepare('SELECT error_code FROM runs').get() as any).error_code, 'runner_stopped');
    assert.equal(f.calls[1].file, 'taskkill');
});

test('POSIX timeout kills process group', async t => {
    const f = await fixture(t); f.d.platform = 'linux'; let killed: number | undefined;
    f.d.killGroup = pid => { killed = pid; f.children[0].close(1); };
    const pending = executeProcess(f.d, ['fake'], 1000, new AbortController().signal);
    f.clock.advance(1000); assert.equal((await pending).timedOut, true); assert.equal(killed, 1234);
    assert.equal(f.calls[0].options.detached, true);
});

test('run-level timeout interrupts retry backoff without another spawn', async t => {
    const f = await fixture(t); f.config.limits.timeout_seconds = 2; f.config.steps[0].retries = 3;
    f.autoClose(c => c.close(1)); f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump();
    await until(() => (f.db.prepare("SELECT COUNT(*) n FROM run_steps WHERE status='failed'").get() as any).n === 1);
    f.clock.advance(2000); await queue.idle();
    assert.equal(f.children.length, 1); assert.equal((f.db.prepare('SELECT status FROM runs').get() as any).status, 'timed_out');
});

for (const exitStatus of ['timeout', 'error']) test(`dispatch ${exitStatus} retries after backoff`, async t => {
    const f = await fixture(t); f.config.steps = [{ id: 'research', type: 'dispatch', worker: 'agy_neon', category: 'web_research', ticket: 'GOAL: fixture', timeout_seconds: 30, retries: 1, backoff_seconds: 2 }];
    f.autoClose(c => c.close(f.children.length === 1 ? 1 : 0, `DISPATCH ${JSON.stringify({ exit_status: f.children.length === 1 ? exitStatus : 'ok' })}\n`));
    f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump();
    await until(() => (f.db.prepare("SELECT COUNT(*) n FROM run_steps WHERE status='failed'").get() as any).n === 1);
    f.clock.advance(2000); await queue.idle(); assert.equal(f.children.length, 2);
    assert.equal((f.db.prepare('SELECT status FROM runs').get() as any).status, 'succeeded');
});

test('approval resume rechecks script hash before spawning', async t => {
    const f = await fixture(t); f.config.steps[0].requires_approval = { action: 'Review', reason: 'Check', amount_minor: 0, currency: 'USD', expiry_seconds: 60 };
    f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    f.whitelist.scripts.health_check.sha256 = '0'.repeat(64); await f.saveWhitelist();
    f.db.prepare("UPDATE approvals SET status='approved',resolved_at=?").run(f.clock.now());
    reconcileApprovals(f.db, f.clock.now()); queue.pump(); await queue.idle();
    assert.equal(f.children.length, 0); assert.equal((f.db.prepare('SELECT error_code FROM runs').get() as any).error_code, 'script_hash_mismatch');
});

test('an earlier approved gate cannot release a later pending gate', async t => {
    const f = await fixture(t); const approval = { action: 'Review', reason: 'Check', amount_minor: 0, currency: 'USD', expiry_seconds: 60 };
    f.config.steps[0].requires_approval = approval;
    f.config.steps.push({ ...f.config.steps[0], id: 'second-gate' });
    f.autoClose(c => c.close()); f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    f.db.prepare("UPDATE approvals SET status='approved',resolved_at=?").run(f.clock.now());
    reconcileApprovals(f.db, f.clock.now()); queue.pump(); await queue.idle();
    reconcileApprovals(f.db, f.clock.now());
    assert.equal((f.db.prepare('SELECT status FROM runs').get() as any).status, 'waiting_approval');
    assert.equal(f.children.length, 1);
});
