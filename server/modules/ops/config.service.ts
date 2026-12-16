import { open, realpath } from 'node:fs/promises';
import path from 'node:path';

import { parseDocument, visit, isAlias } from 'yaml';

import { validateOpsCron } from './schedule.service.js';
type Rule = (value: any, field: string) => void;
const fail = (field: string): never => { throw new Error(`Invalid configuration: ${field}`); };
const text: Rule = (v, f) => { if (typeof v !== 'string' || !v.length || v.length > 16384)
    fail(f); };
const boolean: Rule = (v, f) => { if (typeof v !== 'boolean')
    fail(f); };
const integer = (min: number, max = Number.MAX_SAFE_INTEGER): Rule => (v, f) => { if (!Number.isSafeInteger(v) || v < min || v > max)
    fail(f); };
const choice = (...values: unknown[]): Rule => (v, f) => { if (!values.includes(v))
    fail(f); };
const list = (rule: Rule, min = 0, max = 200): Rule => (v, f) => { if (!Array.isArray(v) || v.length < min || v.length > max)
    fail(f); v.forEach((x: unknown, i: number) => rule(x, `${f}[${i}]`)); };
function object(fields: Record<string, Rule>, required: string[] = []): Rule {
    return (v, f) => {
        if (!v || typeof v !== 'object' || Array.isArray(v))
            fail(f);
        for (const key of Object.keys(v)) {
            if (!Object.hasOwn(fields, key))
                fail(`${f}: unknown field`);
            fields[key](v[key], `${f}.${key}`);
        }
        for (const key of required)
            if (!Object.hasOwn(v, key))
                fail(`${f}.${key} required`);
    };
}
const slug: Rule = (v, f) => { text(v, f); if (!/^[a-z][a-z0-9-]{1,63}$/.test(v))
    fail(f); };
const role: Rule = (v, f) => { text(v, f); if (!/^role_[a-zA-Z0-9_-]+$/.test(v))
    fail(f); };
const relative: Rule = (v, f) => { text(v, f); if (path.isAbsolute(v) || v.includes('\\') || v.split('/').includes('..') || /[:*?]/.test(v))
    fail(f); };
const timezone: Rule = (v, f) => { text(v, f); try {
    new Intl.DateTimeFormat('en', { timeZone: v });
}
catch {
    fail(f);
} };
const format = choice('integer', 'HKD_minor', 'USD_minor', 'signed_percent', 'text');
const amount = object({ currency: choice('HKD', 'USD'), amount_minor: integer(0) }, ['currency', 'amount_minor']);
const params = object({ threshold: integer(0, 10000) });
const columns = list(object({ key: text, label: text, format }, ['key', 'label']), 1, 20);
const title: Rule = (v, f) => { text(v, f); if (v.length > 100)
    fail(f); };
const widget = object({ id: slug, type: choice('metric', 'table', 'mini-table', 'mini-list', 'chart', 'list', 'log'), title, query: text, sql: text, params,
    columns: (v, f) => { if (Array.isArray(v) && v.every(x => typeof x === 'string'))
        list(text, 2, 2)(v, f);
    else
        columns(v, f); },
    format, chart: object({ kind: choice('line', 'bar'), x: text, y: text }, ['kind', 'x', 'y']), refresh_seconds: integer(15, 3600), size: choice('auto', 'compact', 'tall'), span: integer(1, 6),
    thresholds: list(object({ op: choice('gte', 'gt', 'lte', 'lt', 'eq'), value: (v, f) => { if (typeof v !== 'number' || !Number.isFinite(v))
            fail(f); }, color: choice('accent', 'warning', 'danger', 'neutral'), label: text }, ['op', 'value', 'label'])),
    limit: integer(1, 5), link: object({ view: choice('dashboard') }, ['view']),
}, ['type', 'title']);
const project = object({ version: choice(2), id: slug, name: title, color: (v, f) => { if (typeof v !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(v))
        fail(f); }, description: (v, f) => { if (typeof v !== 'string')
        fail(f); }, owners: list(role, 1), timezone,
    paths: object({ workspace: relative }), automations: list((v, f) => { if (typeof v !== 'string' || !/^automations\/[a-z][a-z0-9-]{1,63}\.yaml$/.test(v))
        fail(f); }),
    dashboard: object({ layout: object({ columns: integer(1, 6), sections: list(object({ id: slug, title, rows: list(list(text, 1), 1) }, ['id', 'title', 'rows'])) }), widgets: list(widget, 0, 24), refresh_seconds: integer(15, 3600), new_window: boolean }),
    today: object({ widgets: list(widget, 0, 2) }), queries: (v, f) => { if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 50)
        fail(f); for (const [k, s] of Object.entries(v)) {
        if (!/^[a-zA-Z][\w-]*$/.test(k))
            fail(f);
        text(s, f);
        if (Buffer.byteLength(s as string) > 16384)
            fail(f);
    } },
    wall: object({ include: boolean, tiles: list(object({ title, query: text, field: text, format, reduce: choice('first', 'last', 'sum') }, ['title', 'query', 'field', 'format']), 0, 4) }),
    approvals: object({ required: boolean, approvers: list(role, 1), mode: choice('any', 'all'), expiry_seconds: integer(60, 604800), amount_thresholds: list(amount) }),
    files: object({ enabled: boolean, roots: list(relative), exclude: list(text) }),
}, ['version', 'id', 'name', 'owners']);
function safeYaml(source: string): Record<string, any> {
    if (Buffer.byteLength(source) > 131072)
        fail('file exceeds 128 KiB');
    const doc = parseDocument(source, { schema: 'core', uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length)
        fail('YAML syntax');
    visit(doc, (_key, node) => { if (isAlias(node) || (node && typeof node === 'object' && ('anchor' in node && node.anchor || 'tag' in node && node.tag)))
        fail('YAML tags, anchors and aliases are forbidden'); });
    const result = doc.toJS({ maxAliasCount: 0 });
    if (!result || typeof result !== 'object' || Array.isArray(result))
        fail('document');
    return result;
}
/** Used by ops approval display; proposals share the configuration YAML safety rules. */
export function parseRoutingProposal(source: string) {
    return safeYaml(source);
}
/** Used by the config loader and tests to validate the v2 contract plus v3 today widgets. */
export function parseProjectConfig(source: string) {
    const config = safeYaml(source);
    project(config, 'project');
    const widgets = config.dashboard?.widgets || [];
    const ids = widgets.map((w: any) => w.id).filter(Boolean);
    if (new Set(ids).size !== ids.length || new Set(config.automations || []).size !== (config.automations || []).length)
        fail('duplicate reference');
    for (const [today, entries] of [[false, widgets], [true, config.today?.widgets || []]] as const)
        for (const w of entries) {
            if (Boolean(w.query) === Boolean(w.sql) || (w.query && !Object.hasOwn(config.queries || {}, w.query)))
                fail('widget query reference');
            if (today && !['metric', 'mini-table', 'mini-list'].includes(w.type))
                fail('today widget type');
            if (today && Object.keys(w).some(k => !['type', 'title', 'query', 'sql', 'params', 'columns', 'format', 'limit', 'link'].includes(k)))
                fail('today widget field');
            if (w.type === 'metric' && (w.limit !== undefined || w.columns !== undefined))
                fail('metric fields');
            if (['table', 'mini-table'].includes(w.type) && (!w.columns || w.columns.some((c: any) => typeof c !== 'object') || (w.type === 'mini-table' && w.columns.length > 4)))
                fail('table columns');
            if (['list', 'mini-list', 'log'].includes(w.type) && (!w.columns || w.columns.length !== 2 || w.columns.some((c: any) => typeof c !== 'string')))
                fail('list columns');
            if (w.type === 'chart' && !w.chart)
                fail('chart');
            if ((w.span || 2) > (config.dashboard?.layout?.columns || 4) && !today)
                fail('widget span');
        }
    const referenced: string[] = [];
    for (const section of config.dashboard?.layout?.sections || [])
        for (const row of section.rows) {
            let span = 0;
            for (const id of row) {
                const w = widgets.find((w: any) => w.id === id);
                if (!w || referenced.includes(id))
                    fail('section reference');
                referenced.push(id);
                span += w.span || 2;
            }
            if (span > (config.dashboard?.layout?.columns || 4))
                fail('section span');
        }
    if (referenced.length && referenced.length !== widgets.length)
        fail('section missing widget');
    for (const tile of config.wall?.tiles || [])
        if (!Object.hasOwn(config.queries || {}, tile.query))
            fail('wall query');
    return config;
}
/** Used by the ops service; reads only bounded YAML inside the project's real root or external override root. */
export async function readOpsYaml(root: string, relativeFile: string): Promise<string | null> {
    try {
        const base = await realpath(root);
        const file = await realpath(path.join(base, relativeFile));
        const rel = path.relative(base, file);
        if (path.isAbsolute(rel) || rel.startsWith('..') || /(^|[\\/])\.env/i.test(rel))
            fail('file escapes project');
        const handle = await open(file, 'r');
        try {
            if (!(await handle.stat()).isFile() || (await handle.stat()).size > 131072)
                fail('file exceeds 128 KiB');
            const buffer = Buffer.alloc(131073);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            if (bytesRead > 131072)
                fail('file exceeds 128 KiB');
            return buffer.subarray(0, bytesRead).toString('utf8');
        }
        finally {
            await handle.close();
        }
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            return null;
        if (error instanceof Error && error.message.startsWith('Invalid configuration:'))
            throw error;
        throw new Error('Invalid configuration: unable to read YAML');
    }
}
const data: Rule = (v, f) => { if (!v || typeof v !== 'object' || Array.isArray(v))
    fail(f); };
const feedSchema: Rule = (v, f) => object({
    type: choice('object', 'array', 'string', 'number', 'integer', 'boolean', 'null'),
    properties: (value, field) => { data(value, field); for (const child of Object.values(value))
        feedSchema(child, field); },
    required: list(text), enum: list((value, field) => { if (value !== null && !['string', 'number', 'boolean'].includes(typeof value))
        fail(field); }, 1),
    minimum: (value, field) => { if (typeof value !== 'number' || !Number.isFinite(value))
        fail(field); },
}, ['type'])(v, f);
const automation = object({ version: choice(1), id: slug, name: title, description: text, enabled: boolean, owner: role,
    trigger: object({ type: choice('cron', 'interval', 'manual', 'event'), cron: text, interval_seconds: integer(60), event: text }, ['type']), timezone,
    ai: object({ agent: text, model: text, fallback: list(object({ agent: text, model: text }, ['agent', 'model'])) }, ['agent', 'model']),
    steps: list(object({ id: slug, type: choice('fetch_fixture', 'transform', 'ai', 'feed_write', 'approval', 'action'), inputs: data, outputs: data }, ['id', 'type']), 1), params: data, secrets: list(text),
    approval: object({ required: boolean, conditions: list(object({ field: text, op: choice('eq', 'gt', 'gte', 'lt', 'lte'), value: () => { } }, ['field', 'op', 'value'])), amount_thresholds: list(amount), approvers: list(role, 1), mode: choice('any', 'all'), expiry_seconds: integer(60, 86400) }),
    limits: object({ currency: choice('USD'), max_cost_per_run_minor: integer(1), max_cost_per_day_minor: integer(1), max_runs_per_day: integer(1), timeout_seconds: integer(1), retries: integer(0, 5), backoff: object({ strategy: choice('fixed', 'exponential'), initial_seconds: integer(1), max_seconds: integer(1) }, ['strategy', 'initial_seconds', 'max_seconds']), concurrency: integer(1) }, ['max_cost_per_run_minor', 'max_cost_per_day_minor', 'max_runs_per_day']),
    outputs: object({ feeds: list(object({ id: slug, schema: feedSchema, retention_days: integer(1, 3650) }, ['id', 'schema'])) }),
    notifications: list(object({ on: list(choice('failed', 'approval_pending', 'completed'), 1), channel: choice('in_app', 'webhook'), destination_ref: text }, ['on', 'channel', 'destination_ref'])),
    wall: object({ visible: boolean, label: title, show_feed: boolean }),
}, ['version', 'id', 'name', 'owner', 'trigger', 'timezone', 'ai', 'steps', 'limits']);
const identifier: Rule = (v, f) => { text(v, f); if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(v)) fail(f); };
const stepApproval = object({
    action: (v, f) => { text(v, f); if (v.length > 200) fail(f); }, reason: text,
    amount_minor: integer(0), currency: choice('HKD', 'USD'), expiry_seconds: integer(60, 86400),
}, ['action', 'reason', 'amount_minor', 'currency']);
const stepCommon = { id: slug, timeout_seconds: integer(1, 86400), retries: integer(0, 5),
    backoff_seconds: integer(1), requires_approval: stepApproval };
const runnerStep: Rule = (v, f) => {
    data(v, f);
    if (v.type === 'script')
        object({ ...stepCommon, type: choice('script'), script: identifier, args: (args, field) => {
            data(args, field);
            for (const [key, value] of Object.entries(args)) {
                identifier(key, field);
                if (typeof value === 'string') { if (value.length > 16384) fail(field); }
                else if (typeof value !== 'boolean') integer(Number.MIN_SAFE_INTEGER)(value, field);
            }
        } }, ['id', 'type', 'script', 'timeout_seconds', 'retries'])(v, f);
    else if (v.type === 'dispatch')
        object({ ...stepCommon, type: choice('dispatch'), worker: (worker, field) => {
            identifier(worker, field); if (worker === 'agy_claude') fail(field);
        }, category: identifier, effort: text, exam: boolean, ticket: text },
        ['id', 'type', 'worker', 'category', 'ticket', 'timeout_seconds', 'retries'])(v, f);
    else fail(`${f}.type`);
};
const automationV2 = object({
    version: choice(2), id: slug, name: title, description: text, enabled: boolean, owner: role, timezone,
    trigger: object({ type: choice('cron', 'manual'), cron: text, day_match: choice('any', 'all') }, ['type']),
    catch_up: object({ policy: choice('run_once', 'skip'), max_age_hours: integer(1, 720) }, ['policy', 'max_age_hours']),
    limits: object({ timeout_seconds: integer(1, 86400) }, ['timeout_seconds']),
    steps: list(runnerStep, 1, 20),
    outputs: object({ feeds: list(object({ id: identifier, schema: feedSchema, retention_days: integer(1, 3650) }, ['id', 'schema'])) }),
}, ['version', 'id', 'name', 'enabled', 'owner', 'trigger', 'limits', 'steps']);

function parseRunnerConfig(config: Record<string, any>) {
    automationV2(config, 'automation');
    config.timezone ??= 'America/Toronto';
    if (config.trigger.type === 'cron') {
        if (!config.catch_up) fail('catch_up required');
        if (!config.trigger.cron) fail('trigger.cron required');
        config.trigger.day_match ??= 'any';
        validateOpsCron(config.trigger.cron);
    }
    else if (config.trigger.cron !== undefined || config.trigger.day_match !== undefined) fail('trigger union');
    const prior = new Set<string>();
    for (const step of config.steps) {
        if (prior.has(step.id)) fail('duplicate step id');
        const values = step.type === 'script' ? Object.values(step.args || {}) : [step.ticket];
        for (const value of values) {
            if (typeof value !== 'string') continue;
            const remainder = value.replace(/\{\{([^{}]+)\}\}/g, (_match, reference: string) => {
                const ref = reference.trim();
                const parts = ref.split('.');
                if (ref !== 'run.scheduled_date' && (parts.length !== 3 || parts[0] !== 'steps' || !prior.has(parts[1]) || !/^[a-zA-Z_][\w]*$/.test(parts[2])))
                    fail('step reference');
                return '';
            });
            if (remainder.includes('{{') || remainder.includes('}}')) fail('step reference');
        }
        prior.add(step.id);
        step.backoff_seconds ??= 60;
        if (step.requires_approval) step.requires_approval.expiry_seconds ??= 86400;
    }
    return config;
}
/** Used by ops automation display and tests; v1 remains display-only, v2 gets runner validation. */
export function parseAutomationConfig(source: string, basename?: string) {
    const config = safeYaml(source);
    if (basename !== undefined && config.id !== basename.replace(/\.yaml$/, '')) fail('automation filename');
    if (config.version === 2) return parseRunnerConfig(config);
    automation(config, 'automation');
    const trigger = config.trigger;
    const field: Record<string, string> = { cron: 'cron', interval: 'interval_seconds', event: 'event' };
    if (Object.keys(trigger).some(k => k !== 'type' && k !== field[trigger.type]) || (field[trigger.type] && trigger[field[trigger.type]] === undefined))
        fail('trigger union');
    if (new Set(config.steps.map((s: any) => s.id)).size !== config.steps.length)
        fail('duplicate step id');
    const prior = new Set<string>();
    for (const step of config.steps) {
        for (const match of JSON.stringify(step.inputs || {}).matchAll(/\{\{([^{}]+)\}\}/g)) {
            const parts = match[1].trim().split('.');
            if (parts[0] === 'steps' ? parts.length !== 3 || !prior.has(parts[1]) : parts[0] !== 'params' || parts.length !== 2 || !Object.hasOwn(config.params || {}, parts[1]))
                fail('step reference');
        }
        prior.add(step.id);
        for (const value of Object.values(step.outputs || {}))
            choice('array', 'object', 'string', 'number', 'integer', 'boolean', 'null')(value, 'step output type');
    }
    const agents = new Set([`${config.ai.agent}:${config.ai.model}`]);
    for (const fallback of config.ai.fallback || []) {
        const key = `${fallback.agent}:${fallback.model}`;
        if (agents.has(key))
            fail('duplicate agent fallback');
        agents.add(key);
    }
    if (config.secrets?.some((name: string) => !/^[A-Z][A-Z0-9_]*$/.test(name)))
        fail('secret reference name');
    if (config.approval?.required !== false && !config.approval?.approvers?.length)
        fail('approval approvers');
    if (config.limits.max_cost_per_run_minor > config.limits.max_cost_per_day_minor || (config.limits.backoff && config.limits.backoff.initial_seconds > config.limits.backoff.max_seconds))
        fail('limits');
    return config;
}
