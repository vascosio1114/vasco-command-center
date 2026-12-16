import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { prepareCommand, resolveTemplate, guardArgv } from '../whitelist.js';
import { readYaml, safeYaml } from '../files.js';
import { createQueue } from '../queue.js';
import { parseAutomationConfig } from '../ops-adapter.js';
import { fixture } from './fixture.js';

const cases = [
    ['non-whitelisted script id', 'script_not_whitelisted'], ['hash mismatch', 'script_hash_mismatch'],
    ['path escape', 'script_path_rejected'], ['undeclared arg', 'arg_rejected'], ['bad arg type', 'arg_rejected'],
    ['dispatch_output outside dispatch-out', 'arg_rejected'], ['banned flag in argv', 'banned_flag'],
    ['agy_claude worker', 'worker_rejected'], ['inactive worker', 'worker_rejected'], ['unknown category', 'category_rejected'],
] as const;
for (const [name, code] of cases) test(`${name} refuses with ${code} and never retries`, async t => {
    const f = await fixture(t), step = f.config.steps[0]; step.retries = 5;
    switch (name) {
        case 'non-whitelisted script id': step.script = 'absent'; break;
        case 'hash mismatch': f.whitelist.scripts.health_check.sha256 = '0'.repeat(64); break;
        case 'path escape': f.whitelist.scripts.health_check.path = '../escape.py'; break;
        case 'undeclared arg': step.args = { undeclared: 1 }; break;
        case 'bad arg type': step.args = { days: '7' }; break;
        case 'dispatch_output outside dispatch-out': step.args = { research: path.join(f.root, 'scripts/automation/health_check.py') }; break;
        case 'banned flag in argv': step.args = { mode: '--yolo' }; break;
        default: Object.assign(step, { type: 'dispatch', worker: name === 'agy_claude worker' ? 'agy_claude' : name === 'inactive worker' ? 'missing-worker' : 'agy_neon', category: name === 'unknown category' ? 'missing' : 'web_research', ticket: 'GOAL: fixture' });
    }
    await f.saveWhitelist(); f.enqueue(); const queue = createQueue(f.db, f.d); queue.pump(); await queue.idle();
    assert.equal((f.db.prepare('SELECT error_code FROM run_steps').get() as any).error_code, code);
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM run_steps').get() as any).n, 1); assert.equal(f.calls.length, 0);
});

test('scheduled_date uses America/Toronto slot date instead of UTC or system date', () => {
    assert.equal(resolveTemplate('{{run.scheduled_date}}', {}, Date.parse('2026-12-21T02:30Z'), 'America/Toronto'), '2026-12-20');
});

test('whitelist arguments preserve declaration order and boolean flag semantics', async t => {
    const f = await fixture(t); const step = { ...f.config.steps[0], args: { dry_run: true, date: '2026-12-20', days: 3 } };
    let result = await prepareCommand(f.d, step, {}, f.clock.now(), f.config.timezone);
    assert.deepEqual(result.argv.slice(2), ['--days', '3', '--date', '2026-12-20', '--dry_run']);
    step.args.dry_run = false; result = await prepareCommand(f.d, step, {}, f.clock.now(), f.config.timezone);
    assert.deepEqual(result.argv.slice(2), ['--days', '3', '--date', '2026-12-20']);
});

test('dispatch final argv rejects banned effort flags', async t => {
    const f = await fixture(t);
    await assert.rejects(prepareCommand(f.d, { type: 'dispatch', worker: 'agy_neon', category: 'web_research', effort: '--dangerously-skip-permissions', ticket: 'test' }, {}, f.clock.now(), 'UTC'), /banned_flag/);
});

test('all dispatch BANNED tokens and equals forms are rejected case-insensitively', () => {
    for (const value of ['danger-full-access', '--dangerously-anything', '--approve-for-me', '--add-dir', '--trust', '--cyber-access-program', '--remote', '--yolo', '--full-auto', 'bypass', 'bypassPermissions', '--always-approve', 'dontAsk', '--vasco-approved']) {
        assert.throws(() => guardArgv(['python', value.toUpperCase()]), /banned_flag/);
        assert.throws(() => guardArgv(['python', `${value}=true`]), /banned_flag/);
    }
});

test('no dpapi path is ever opened, including canonical targets', async t => {
    const f = await fixture(t), opened: string[] = [];
    const original = f.d.fs;
    f.d.fs = new Proxy(original, { get(target, property) {
        if (property === 'realpath') return async (file: string) => file.endsWith('alias.yaml') ? path.join(f.root, 'secret.dpapi') : original.realpath(file);
        if (property === 'open' || property === 'readFile') return (...args: any[]) => {
            opened.push(String(args[0])); assert.doesNotMatch(String(args[0]), /\.dpapi/i);
            return (target[property] as (...a: any[]) => any)(...args);
        };
        return Reflect.get(target, property);
    } });
    await assert.rejects(readYaml(f.d, f.root, 'secret.dpapi'), /Sensitive path/);
    await assert.rejects(readYaml(f.d, f.root, 'alias.yaml'), /Sensitive path/);
    f.whitelist.scripts.health_check.path = 'scripts/secret.dpapi'; await f.saveWhitelist();
    await assert.rejects(prepareCommand(f.d, f.config.steps[0], {}, f.clock.now(), 'UTC'), /script_path_rejected/);
    assert.equal(opened.length, 0);
});

test('canonical script and dispatch-output escapes are refused before file reads', async t => {
    const f = await fixture(t), original = f.d.fs;
    f.d.fs = new Proxy(original, { get(target, property) {
        if (property === 'realpath') return async (file: string) => file.endsWith('health_check.py') ? path.join(f.base, 'outside.py') : original.realpath(file);
        return Reflect.get(target, property);
    } });
    await assert.rejects(prepareCommand(f.d, f.config.steps[0], {}, f.clock.now(), 'UTC'), /script_path_rejected/);
    f.d.fs = original;
    const outside = path.join(f.base, 'outside.txt'); await fs.writeFile(outside, 'fixture');
    const inside = path.join(f.home, 'dispatch-out', 'result.txt');
    f.d.fs = new Proxy(original, { get(target, property) {
        if (property === 'realpath') return async (file: string) => file === inside ? outside : original.realpath(file);
        return Reflect.get(target, property);
    } });
    await assert.rejects(prepareCommand(f.d, { ...f.config.steps[0], args: { research: inside } }, {}, f.clock.now(), 'UTC'), /arg_rejected/);
});

test('safe YAML refuses aliases tags duplicate keys and oversized documents', () => {
    for (const source of ['x: &a 1\ny: *a', 'x: !!str 1', 'x: 1\nx: 2', `x: ${'a'.repeat(131072)}`]) assert.throws(() => safeYaml(source));
});

test('copied real health-check and whitelist fixtures parse without running scripts', async () => {
    // Source fixtures are copied verbatim from vasco-os; runtime tests use synthetic hashes.
    const base = path.join(process.cwd(), 'server/runner/tests/fixtures');
    const whitelist = safeYaml(await fs.readFile(path.join(base, 'allowed-scripts.yaml'), 'utf8'));
    const automation = parseAutomationConfig(await fs.readFile(path.join(base, 'weekly-health-check.yaml'), 'utf8'), 'weekly-health-check');
    assert.equal(automation.version, 2); assert.equal(automation.steps[0].script, 'health_check');
    assert.equal(whitelist.scripts.health_check.interpreter, 'python');
});
