import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { Dependencies, Store } from './dependencies.js';
import { prepareCommand, Refusal } from './whitelist.js';
import { executeProcess } from './process.js';
import { logRun } from './scheduler.js';
import { checkPath, inside } from './files.js';

const noRetry = new Set(['private_data_rejected', 'exam_data_rejected', 'cwd_rejected',
    'needs_vasco_approval', 'unsafe_worker_flag', 'bad_effort', 'git_guard_failed']);

function pause(d: Dependencies, ms: number, signal: AbortSignal): Promise<void> {
    return new Promise(resolve => {
        if (signal.aborted) { resolve(); return; }
        const done = () => { d.clock.clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
        const timer = d.clock.setTimeout(done, ms);
        signal.addEventListener('abort', done, { once: true });
    });
}

/** Queue executes the stored snapshot; shutdown aborts both active children and retry backoff. */
export async function executeRun(db: Store, d: Dependencies, runId: string, stop: AbortSignal): Promise<void> {
    const run = db.prepare('SELECT * FROM runs WHERE id=?').get(runId) as any;
    const config = JSON.parse(run.config_snapshot_json), outputs: Record<string, any> = {};
    const control = new AbortController();
    const abort = () => control.abort('runner_stopped');
    stop.addEventListener('abort', abort, { once: true });
    if (stop.aborted) abort();
    // Time spent waiting for a human approval does not count against the run limit:
    // the window restarts when the latest step approval was granted.
    const approvedAt = (db.prepare("SELECT MAX(resolved_at) t FROM approvals WHERE run_id=? AND kind='step' AND status='approved'").get(runId) as { t: number | null }).t;
    const remaining = Math.max(0, Math.max(run.started_at, approvedAt ?? 0) + config.limits.timeout_seconds * 1000 - d.clock.now());
    const timer = d.clock.setTimeout(() => control.abort('run_timeout'), remaining);
    if (!remaining) control.abort('run_timeout');
    const finish = (status: string, code: string | null = null) => db.prepare('UPDATE runs SET status=?,ended_at=?,error_code=?,output_json=? WHERE id=?')
        .run(status, d.clock.now(), code, JSON.stringify(outputs), runId);
    const stopped = () => {
        if (!control.signal.aborted) return false;
        finish(control.signal.reason === 'run_timeout' ? 'timed_out' : 'failed', String(control.signal.reason)); return true;
    };
    try {
        if (config.version !== 2) { finish('failed', 'config_rejected'); return; }
        for (let position = 0; position < config.steps.length; position++) {
            if (stopped()) return;
            const step = config.steps[position];
            const previous = db.prepare('SELECT * FROM run_steps WHERE run_id=? AND step_key=? ORDER BY attempt DESC LIMIT 1').get(runId, step.id) as any;
            if (previous?.status === 'succeeded') { outputs[step.id] = JSON.parse(previous.outputs_json || '{}'); continue; }
            for (let attempt = previous?.attempt || 1; attempt <= step.retries + 1; attempt++) {
                if (stopped()) return;
                const id = previous?.status === 'waiting_approval' && attempt === previous.attempt ? previous.id : randomUUID();
                db.prepare(`INSERT OR IGNORE INTO run_steps(id,project_id,run_id,step_key,position,attempt,type,status,started_at)
                    VALUES(?,?,?,?,?,?,?,'pending',?)`).run(id, run.project_id, runId, step.id, position, attempt, step.type, d.clock.now());
                let code: string | null = null, status = 'failed', exitCode: number | null = null, result: Record<string, any> = {}, retryable = true;
                let command: Awaited<ReturnType<typeof prepareCommand>> | undefined;
                try {
                    command = await prepareCommand(d, step, outputs, run.scheduled_at ?? run.created_at, config.timezone);
                    if (control.signal.aborted) throw new Error(String(control.signal.reason));
                    if (step.requires_approval && !db.prepare("SELECT 1 FROM approvals WHERE run_id=? AND kind='step' AND ref=? AND status='approved'").get(runId, step.id)) {
                        const a = step.requires_approval, now = d.clock.now();
                        db.transaction(() => {
                            db.prepare("UPDATE run_steps SET status='waiting_approval',inputs_json=? WHERE id=?").run(JSON.stringify(command!.snapshot), id);
                            db.prepare("UPDATE runs SET status='waiting_approval' WHERE id=?").run(runId);
                            db.prepare(`INSERT INTO approvals(id,project_id,run_id,kind,ref,action,reason,amount_minor,currency,action_snapshot_json,requested_by_ref,approver_refs_json,requested_at,expires_at)
                                VALUES(?,?,?,'step',?,?,?,?,?,?,'runner',?,?,?)`).run(randomUUID(), run.project_id, runId, step.id,
                                a.action, a.reason, a.amount_minor, a.currency, JSON.stringify(command!.snapshot),
                                JSON.stringify(config.approval?.approvers || ['role_operator']), now, now + (a.expiry_seconds ?? 86400) * 1000);
                        }).immediate();
                        return;
                    }
                    if (command.ticketFile) {
                        await d.fs.mkdir(path.dirname(command.ticketFile), { recursive: true });
                        const home = await d.fs.realpath(d.home), directory = await d.fs.realpath(path.dirname(command.ticketFile));
                        checkPath(home); checkPath(directory);
                        if (!inside(home, directory)) throw new Refusal('script_path_rejected');
                        await d.fs.writeFile(command.ticketFile, command.ticket!, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
                    }
                    db.prepare("UPDATE run_steps SET status='running',inputs_json=? WHERE id=?").run(JSON.stringify(command.snapshot), id);
                    const child = await executeProcess(d, command.argv, step.timeout_seconds * 1000, control.signal);
                    exitCode = child.exitCode;
                    for (const [channel, text] of [['stdout', child.stdout], ['stderr', child.stderr]])
                        for (const line of text.split(/\r?\n/).filter(Boolean)) logRun(db, runId, run.project_id, d.clock.now(), line, step.id, channel);
                    if (child.timedOut || control.signal.reason === 'run_timeout') { status = 'timed_out'; code = 'step_timeout'; }
                    else if (child.error) code = child.error;
                    else if (step.type === 'dispatch') {
                        const line = child.stdout.split(/\r?\n/).find(l => l.startsWith('DISPATCH '));
                        const payload = line ? JSON.parse(line.slice(9)) : null;
                        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('dispatch_protocol_error');
                        // dispatch.py's wire header calls this field `id`; expose the
                        // contract's stable dispatch_id to subsequent step templates.
                        result = { dispatch_id: payload.dispatch_id ?? payload.id, output_path: payload.output_path, exit_status: payload.exit_status, error_code: payload.error_code };
                        code = payload.error_code || (payload.exit_status === 'ok' ? null : 'dispatch_failed');
                        status = payload.exit_status === 'ok' && exitCode === 0 ? 'succeeded' : 'failed';
                        retryable = !noRetry.has(code || '');
                    } else {
                        const lines = child.stdout.trimEnd().split(/\r?\n/), results = lines.filter(l => l.startsWith('RESULT '));
                        if (results.length) {
                            if (results.length !== 1 || results[0] !== lines.at(-1)) throw new Error('result_protocol_error');
                            result = JSON.parse(results[0].slice(7));
                            if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('result_protocol_error');
                        }
                        status = exitCode === 0 ? 'succeeded' : 'failed'; code = exitCode === 0 ? null : 'nonzero_exit';
                    }
                } catch (error) {
                    code = error instanceof Refusal ? error.message : 'execution_error';
                    retryable = !(error instanceof Refusal);
                } finally {
                    if (command?.ticketFile) await d.fs.unlink(command.ticketFile).catch(() => {});
                }
                if (control.signal.aborted) {
                    status = control.signal.reason === 'run_timeout' ? 'timed_out' : 'failed'; code = String(control.signal.reason);
                }
                db.prepare('UPDATE run_steps SET status=?,ended_at=?,exit_code=?,error_code=?,dispatch_id=?,outputs_json=? WHERE id=?')
                    .run(status, d.clock.now(), exitCode, code, typeof result.dispatch_id === 'string' ? result.dispatch_id : null, JSON.stringify(result), id);
                if (stopped()) return;
                if (status === 'succeeded') {
                    outputs[step.id] = result;
                    for (const feed of Array.isArray(result.feeds) ? result.feeds : []) {
                        const declaration = config.outputs?.feeds?.find((f: any) => f.id === feed.feed_id);
                        if (!declaration || typeof feed.source_key !== 'string' || !feed.payload || typeof feed.payload !== 'object' || Array.isArray(feed.payload)) continue;
                        const hours = feed.ttl_hours ?? (declaration.retention_days ?? 30) * 24;
                        if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0) continue;
                        const now = d.clock.now();
                        db.prepare(`INSERT OR IGNORE INTO feed_items(id,project_id,feed_id,run_id,source_key,payload_json,observed_at,expires_at) VALUES(?,?,?,?,?,?,?,?)`)
                            .run(randomUUID(), run.project_id, feed.feed_id, runId, feed.source_key, JSON.stringify(feed.payload), now, now + hours * 3600000);
                    }
                    break;
                }
                if (!retryable || attempt > step.retries) { finish('failed', code); return; }
                await pause(d, (step.backoff_seconds ?? 60) * 1000, control.signal);
            }
        }
        if (!stopped()) finish('succeeded');
    } catch { finish('failed', 'runner_error'); }
    finally { d.clock.clearTimeout(timer); stop.removeEventListener('abort', abort); }
}
