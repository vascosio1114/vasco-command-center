import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import { checkPath, inside, readYaml, safeYaml } from './files.js';
import type { Dependencies } from './dependencies.js';

/** Executor distinguishes policy refusals from retryable process failures. */
export class Refusal extends Error {}
const refuse = (code: string): never => { throw new Refusal(code); };
const banned = new Set(['danger-full-access', '--approve-for-me', '--add-dir', '--trust',
    '--cyber-access-program', '--remote', '--yolo', '--full-auto', 'bypass', 'bypasspermissions',
    '--always-approve', 'dontask', '--vasco-approved']);

/** Command preparation checks every final argument, including values and executable paths. */
export function guardArgv(argv: string[]): void {
    for (const arg of argv) {
        const value = arg.toLowerCase().split('=', 1)[0];
        if (banned.has(value) || value.startsWith('--dangerously')) refuse('banned_flag');
    }
}

/** Executor resolves typed whole-value templates without coercing booleans or integers. */
export function resolveTemplate(value: unknown, outputs: Record<string, any>, slot: number, timezone: string): any {
    if (typeof value !== 'string') return value;
    const lookup = (ref: string) => {
        if (ref.trim() === 'run.scheduled_date') {
            const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(slot);
            return ['year', 'month', 'day'].map(k => parts.find(p => p.type === k)!.value).join('-');
        }
        const [, step, field] = ref.trim().split('.');
        const result = outputs[step]?.[field];
        if (!['string', 'number', 'boolean'].includes(typeof result)) refuse('arg_rejected');
        return result;
    };
    const whole = /^\{\{([^{}]+)\}\}$/.exec(value);
    return whole ? lookup(whole[1]) : value.replace(/\{\{([^{}]+)\}\}/g, (_m, ref) => String(lookup(ref)));
}

async function canonical(d: Dependencies, root: string, file: string, code: string): Promise<string> {
    try {
        checkPath(root); checkPath(file);
        const base = await d.fs.realpath(root), target = await d.fs.realpath(file);
        checkPath(base); checkPath(target);
        if (!inside(base, target) || !(await d.fs.stat(target)).isFile()) return refuse(code);
        return target;
    } catch { return refuse(code); }
}

/** Executor prepares validated commands before approval and again before each execution attempt. */
export async function prepareCommand(d: Dependencies, step: Record<string, any>, outputs: Record<string, any>, slot: number, timezone: string) {
    const resolve = (v: unknown) => resolveTemplate(v, outputs, slot, timezone);
    if (step.type === 'script') {
        let whitelist: Record<string, any>;
        try { whitelist = safeYaml(await readYaml(d, d.root, 'automations/allowed-scripts.yaml') || ''); }
        catch { return refuse('script_not_whitelisted'); }
        const entry = Object.hasOwn(whitelist.scripts || {}, step.script) && whitelist.scripts[step.script];
        if (whitelist.version !== 1 || !entry || entry.interpreter !== 'python') return refuse('script_not_whitelisted');
        if (typeof entry.path !== 'string' || path.isAbsolute(entry.path) || /[:\\]/.test(entry.path) || entry.path.split('/').includes('..')) return refuse('script_path_rejected');
        const file = await canonical(d, d.root, path.join(d.root, entry.path), 'script_path_rejected');
        const hash = createHash('sha256').update(await d.fs.readFile(file)).digest('hex');
        if (typeof entry.sha256 !== 'string' || hash !== entry.sha256.toLowerCase()) return refuse('script_hash_mismatch');
        if (!Number.isInteger(entry.max_timeout_seconds) || step.timeout_seconds > entry.max_timeout_seconds) return refuse('arg_rejected');
        const args = step.args || {}, declarations = entry.args || {};
        if (Object.keys(args).some(k => !Object.hasOwn(declarations, k))) return refuse('arg_rejected');
        const argv = [d.python, file];
        for (const [name, rule] of Object.entries(declarations) as Array<[string, any]>) {
            if (!/^[a-zA-Z][\w-]*$/.test(name)) return refuse('arg_rejected');
            if (!Object.hasOwn(args, name)) { if (rule.required) return refuse('arg_rejected'); continue; }
            let value = resolve(args[name]);
            switch (rule.type) {
                case 'integer':
                    if (!Number.isSafeInteger(value) || value < (rule.min ?? Number.MIN_SAFE_INTEGER) || value > (rule.max ?? Number.MAX_SAFE_INTEGER)) return refuse('arg_rejected');
                    break;
                case 'boolean': if (typeof value !== 'boolean') return refuse('arg_rejected'); break;
                case 'date':
                    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) return refuse('arg_rejected');
                    break;
                case 'enum': if (typeof value !== 'string' || !Array.isArray(rule.values) || !rule.values.includes(value)) return refuse('arg_rejected'); break;
                case 'dispatch_output':
                    if (typeof value !== 'string') return refuse('arg_rejected');
                    value = await canonical(d, path.join(d.home, 'dispatch-out'), value, 'arg_rejected'); break;
                default: return refuse('arg_rejected');
            }
            if (rule.type === 'boolean') { if (value) argv.push(`--${name}`); }
            else argv.push(`--${name}`, String(value));
        }
        guardArgv(argv);
        return { argv, snapshot: argv as string[] | string, ticket: undefined as string | undefined, ticketFile: undefined as string | undefined };
    }
    let workers: Record<string, any>, routing: Record<string, any>;
    try { workers = safeYaml(await readYaml(d, d.root, 'workers.yaml') || ''); }
    catch { return refuse('worker_rejected'); }
    if (step.worker === 'agy_claude' || !Object.hasOwn(workers.workers || {}, step.worker) || workers.workers[step.worker].status !== 'active') return refuse('worker_rejected');
    try { routing = safeYaml(await readYaml(d, d.root, 'routing.yaml') || ''); }
    catch { return refuse('category_rejected'); }
    if (!Object.hasOwn(routing.categories || {}, step.category)) return refuse('category_rejected');
    const script = await canonical(d, d.root, path.join(d.root, 'workers/dispatch.py'), 'script_path_rejected');
    const ticket = String(resolve(step.ticket));
    const ticketFile = path.join(d.home, 'runner', `${randomUUID()}.ticket.txt`);
    checkPath(ticketFile);
    const argv = [d.python, script, 'run', step.worker, '--category', step.category, '--ticket-file', ticketFile];
    if (step.effort !== undefined) argv.push('--effort', step.effort);
    if (step.exam) argv.push('--exam');
    guardArgv(argv);
    return { argv, snapshot: ticket as string[] | string, ticket, ticketFile };
}
