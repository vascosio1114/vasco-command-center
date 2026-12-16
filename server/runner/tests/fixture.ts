import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { TestContext } from 'node:test';

import { openOpsStore, parseAutomationConfig } from '../ops-adapter.js';
import { systemDependencies } from '../dependencies.js';
import type { Dependencies } from '../dependencies.js';

/** Runner tests advance timers explicitly; no real time or worker process is used. */
export class FakeClock {
    value = Date.parse('2026-12-21T14:00:00Z');
    next = 0;
    timers = new Map<number, { at: number; callback: () => void }>();
    now = () => this.value;
    setTimeout = (callback: () => void, ms: number) => { const id = ++this.next; this.timers.set(id, { at: this.value + ms, callback }); return id; };
    clearTimeout = (id: unknown) => { this.timers.delete(id as number); };
    advance(ms: number): void {
        const end = this.value + ms;
        for (;;) {
            const entry = [...this.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!entry) break;
            this.value = entry[1].at; this.timers.delete(entry[0]); entry[1].callback();
        }
        this.value = end;
    }
}

/** Test fixtures model child stdout, stderr and close independently from the OS. */
export class FakeChild extends EventEmitter {
    pid = 1234;
    stdout = new PassThrough();
    stderr = new PassThrough();
    close(code = 0, stdout = '', stderr = ''): void {
        this.stdout.write(stdout); this.stderr.write(stderr); this.emit('close', code);
    }
}

/** All integration tests use an isolated temp ops.db and a whitelist modeled on the real health-check entry. */
export async function fixture(t: TestContext) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'vasco-runner-'));
    const root = path.join(base, 'root'), home = path.join(base, 'home'), project = path.join(base, 'project');
    for (const dir of ['automations', 'workers', 'scripts/automation', 'routing-proposals']) await fs.mkdir(path.join(root, dir), { recursive: true });
    await fs.mkdir(path.join(home, 'dispatch-out'), { recursive: true });
    await fs.mkdir(path.join(project, '.vasco'), { recursive: true });
    await fs.mkdir(path.join(project, 'automations'), { recursive: true });
    await fs.writeFile(path.join(root, 'scripts/automation/health_check.py'), '# fixture only\n');
    await fs.writeFile(path.join(root, 'workers/dispatch.py'), '# never executed\n');
    const sha = createHash('sha256').update('# fixture only\n').digest('hex');
    const whitelist = { version: 1, scripts: { health_check: { interpreter: 'python', path: 'scripts/automation/health_check.py', sha256: sha,
        max_timeout_seconds: 600, args: { days: { type: 'integer', min: 1, max: 31, required: false }, date: { type: 'date' },
            dry_run: { type: 'boolean' }, research: { type: 'dispatch_output' }, mode: { type: 'enum', values: ['safe', '--yolo'] } } } } };
    const saveWhitelist = () => fs.writeFile(path.join(root, 'automations/allowed-scripts.yaml'), JSON.stringify(whitelist));
    await saveWhitelist();
    await fs.writeFile(path.join(root, 'workers.yaml'), 'workers:\n  agy_neon: {status: active}\n  agy_claude: {status: active}\n');
    await fs.writeFile(path.join(root, 'routing.yaml'), 'categories:\n  web_research: {}\n');
    const db = openOpsStore(path.join(base, 'ops.db'));
    t.after(async () => { db.close(); await fs.rm(base, { recursive: true, force: true }); });
    const clock = new FakeClock(), children: FakeChild[] = [], calls: Array<{ file: string; args: string[]; options: any }> = [];
    let onSpawn: ((child: FakeChild) => void) | undefined;
    const d = systemDependencies({ root, home, python: path.join(base, 'python.exe'), database: db.name });
    d.clock = clock; d.platform = 'win32'; d.env = { PATH: 'fixture-path', SYSTEMROOT: 'fixture-system', SECRET_KEY: 'excluded', TOKEN: 'excluded' };
    d.spawn = ((file: string, args: string[], options: any) => {
        calls.push({ file, args, options });
        const child = new FakeChild();
        if (file === 'taskkill') { queueMicrotask(() => { children.at(-1)?.close(1); child.close(0); }); return child; }
        children.push(child); queueMicrotask(() => onSpawn?.(child)); return child;
    }) as unknown as Dependencies['spawn'];
    d.killGroup = () => { children.at(-1)?.close(1); };
    const addProject = (id = 'project-aa', rootPath = project) => db.prepare(`INSERT INTO projects(id,name,root_path,owners_json,workspace_ref,config_json,created_at,updated_at)
        VALUES(?,?,?,'["role_operator"]','workspace','{}',?,?)`).run(id, id, rootPath, clock.now(), clock.now());
    addProject();
    const config = parseAutomationConfig(JSON.stringify({ version: 2, id: 'health-check', name: 'Health', enabled: true, owner: 'role_operator', timezone: 'America/Toronto',
        trigger: { type: 'cron', cron: '0 9 * * *' }, catch_up: { policy: 'run_once', max_age_hours: 72 }, limits: { timeout_seconds: 600 },
        steps: [{ id: 'collect', type: 'script', script: 'health_check', args: { days: 7 }, timeout_seconds: 60, retries: 0 }] }));
    const addAutomation = (c = config, projectId = 'project-aa') => db.prepare(`INSERT INTO automations(project_id,id,name,enabled,owner_ref,trigger_type,timezone,config_json,created_at,updated_at)
        VALUES(?,?,?,1,'role_operator','cron',?,?,?,?)`).run(projectId, c.id, c.name, c.timezone, JSON.stringify(c), clock.now(), clock.now());
    addAutomation();
    const enqueue = (id = 'run-aa', c = config, projectId = 'project-aa') => db.prepare(`INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,scheduled_at,created_at)
        VALUES(?,?,?,'queued','cron',?,?,?)`).run(id, projectId, c.id, JSON.stringify(c), clock.now(), clock.now());
    return { base, root, home, project, db, d, clock, config, whitelist, saveWhitelist, children, calls, addProject, addAutomation, enqueue,
        autoClose: (callback: (child: FakeChild) => void) => { onSpawn = callback; } };
}

/** Tests yield to filesystem IO until a concrete event, with a bounded failure instead of sleeping. */
export async function until(predicate: () => boolean): Promise<void> {
    for (let n = 0; n < 2000; n++) { if (predicate()) return; await new Promise<void>(resolve => setImmediate(resolve)); }
    throw new Error('Expected asynchronous event did not arrive');
}
