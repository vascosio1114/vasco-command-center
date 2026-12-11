import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

import { openOpsStore } from './store.js';
import { createDispatchIngestHook } from './dispatch-ingest.service.js';
import { parseProjectConfig, parseAutomationConfig, readOpsYaml } from './config.service.js';
import { queryOps, opsQueryRuntimeError, bindOpsQueryParameters } from './query.service.js';
import { opsDayWindow, nextOpsRun } from './schedule.service.js';
/** Used by the router factory and tests; project discovery is injected to avoid auth/runtime side effects. */
export function createOpsService(discover: () => Promise<Array<{
    projectId: string;
    displayName: string;
    fullPath: string;
}>>, database?: ReturnType<typeof openOpsStore>) {
    const runtimeError = opsQueryRuntimeError();
    let connection = database;
    const store = () => connection ||= openOpsStore();
    const ingestDispatches = createDispatchIngestHook(store);
    async function projects() {
        ingestDispatches();
        const cloud = await discover();
        const db = store();
        const result = [];
        for (const item of cloud) {
            const folder = path.basename(item.fullPath).toLowerCase();
            const fallback = /^[a-z][a-z0-9-]{1,63}$/.test(folder) ? folder : `project-${createHash('sha256').update(item.projectId).digest('hex').slice(0, 24)}`;
            const existing = db.prepare('SELECT id FROM projects WHERE workspace_ref=?').get(item.projectId) as {
                id: string;
            } | undefined;
            let config: Record<string, any> | null = null;
            let error: string | null = null;
            try {
                const source = await readOpsYaml(item.fullPath, '.vasco/project.yaml') ?? await readOpsYaml(path.join(path.dirname(db.name), 'projects'), `${existing?.id || fallback}.yaml`);
                if (source)
                    config = parseProjectConfig(source);
            }
            catch (e) {
                error = (e as Error).message;
            }
            const id = existing?.id || config?.id || fallback;
            if (config && config.id !== id) {
                error = 'Invalid configuration: project id is immutable';
                config = null;
            }
            const collision = db.prepare('SELECT workspace_ref FROM projects WHERE id=?').get(id) as {
                workspace_ref: string;
            } | undefined;
            if (collision && collision.workspace_ref !== item.projectId) {
                result.push({ id: fallback, cloudId: item.projectId, name: item.displayName, color: '#718c76', sort_order: 9999, error: 'Invalid configuration: duplicate project id', config: null, automations: [], running: 0, failed: 0, pending: 0, activeToday: false, usage: null });
                continue;
            }
            const now = Date.now();
            db.prepare(`INSERT INTO projects(id,name,color,root_path,sort_order,owners_json,workspace_ref,config_json,created_at,updated_at) VALUES (?,?,?,?,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM projects),?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,root_path=excluded.root_path,config_json=excluded.config_json,updated_at=excluded.updated_at`).run(id, config?.name || item.displayName, config?.color || '#718c76', item.fullPath, JSON.stringify(config?.owners || []), item.projectId, JSON.stringify(config || {}), now, now);
            const row = db.prepare('SELECT id,name,color,sort_order FROM projects WHERE id=?').get(id) as any;
            const automations = [];
            for (const ref of config?.automations || []) {
                try {
                    const source = await readOpsYaml(item.fullPath, ref) ?? await readOpsYaml(path.join(path.dirname(db.name), 'projects', id), ref);
                    if (!source)
                        throw new Error('Invalid configuration: automation file missing');
                    const automation = parseAutomationConfig(source);
                    if (path.basename(ref, '.yaml') !== automation.id)
                        throw new Error('Invalid configuration: automation filename');
                    const last = db.prepare('SELECT id,status,started_at,ended_at,created_at,output_json FROM runs WHERE project_id=? AND automation_id=? ORDER BY created_at DESC,id DESC LIMIT 1').get(id, automation.id) as any;
                    const next = nextOpsRun(automation.trigger, automation.timezone, now, last?.created_at);
                    db.prepare(`INSERT INTO automations(project_id,id,name,description,enabled,owner_ref,trigger_type,timezone,config_json,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET name=excluded.name,description=excluded.description,enabled=excluded.enabled,config_json=excluded.config_json,next_run_at=excluded.next_run_at,updated_at=excluded.updated_at`).run(id, automation.id, automation.name, automation.description || '', automation.enabled ? 1 : 0, automation.owner, automation.trigger.type, automation.timezone, JSON.stringify(automation), automation.enabled ? next : null, now, now);
                    let summary: string | null = null;
                    try {
                        const output = JSON.parse(last?.output_json || 'null');
                        if (typeof output?.summary === 'string')
                            summary = output.summary.split('\n')[0].slice(0, 300);
                    }
                    catch { /* No summary without valid output. */ }
                    automations.push({ id: automation.id, name: automation.name, description: automation.description, trigger: automation.trigger, enabled: !!automation.enabled, nextRun: automation.enabled ? next : null, last: last ? { ...last, output_json: undefined, summary } : null, status: last?.status || (automation.enabled && next ? 'scheduled' : 'disabled') });
                }
                catch (e) {
                    automations.push({ id: path.basename(ref, '.yaml'), name: path.basename(ref, '.yaml'), error: (e as Error).message, status: 'disabled', nextRun: null, last: null });
                }
            }
            const zone = config?.timezone || 'Asia/Hong_Kong';
            const day = opsDayWindow(now, zone);
            const counts = db.prepare(`SELECT COUNT(DISTINCT CASE WHEN status IN ('running','waiting_approval') THEN automation_id END) running,
        COUNT(DISTINCT CASE WHEN status IN ('failed','timed_out') AND created_at>=? AND created_at<?
          AND NOT EXISTS(SELECT 1 FROM runs newer WHERE newer.project_id=r.project_id AND newer.automation_id=r.automation_id
            AND (newer.created_at>r.created_at OR newer.created_at=r.created_at AND newer.id>r.id)) THEN automation_id END) failed
        FROM runs r WHERE project_id=?`).get(day.start, day.end, id) as any;
            const pending = (db.prepare("SELECT COUNT(*) n FROM approvals WHERE project_id=? AND status='pending' AND expires_at>?").get(id, now) as any).n;
            const activity = (db.prepare('SELECT COUNT(*) n FROM runs WHERE project_id=? AND (status=\'running\' OR created_at>=? AND created_at<?)').get(id, day.start, day.end) as any).n;
            const usage = db.prepare('SELECT COUNT(*) n,SUM(input_tokens+output_tokens) tokens,SUM(cost_minor) cost FROM usage_events WHERE project_id=? AND occurred_at>=? AND occurred_at<?').get(id, day.start, day.end) as any;
            const observations = db.prepare(`SELECT EXISTS(SELECT 1 FROM feed_items WHERE project_id=? AND observed_at>=? AND observed_at<?)
        OR EXISTS(SELECT 1 FROM metric_points WHERE project_id=? AND occurred_at>=? AND occurred_at<?) AS active`).get(id, day.start, day.end, id, day.start, day.end) as any;
            result.push({ ...row, cloudId: item.projectId, config, error, automations, timezone: zone, running: counts.running || 0, failed: counts.failed || 0, pending, activeToday: activity > 0 || !!observations.active || usage.n > 0 || automations.some(a => a.nextRun && a.nextRun < day.end), usage: usage.n ? { tokens: usage.tokens, cost: usage.cost } : null });
        }
        return result.sort((a, b) => a.sort_order - b.sort_order);
    }
    async function requireProject(id: string) { const p = (await projects()).find(p => p.id === id); if (!p)
        throw new Error('Project not found'); return p; }
    return {
        initialize: ingestDispatches,
        projects,
        async reorder(ids: string[]) {
            const current = await projects();
            if (ids.length !== current.length || new Set(ids).size !== ids.length || ids.some(id => !current.some(p => p.id === id)))
                throw new Error('Invalid project order');
            const db = store();
            db.transaction(() => ids.forEach((id, i) => db.prepare('UPDATE projects SET sort_order=?,updated_at=? WHERE id=?').run(i, Date.now(), id)))();
            return { ok: true };
        },
        async widgets(id: string, view: 'dashboard' | 'today') {
            const p = await requireProject(id);
            const config = p.config;
            const start = Date.now();
            if (runtimeError)
                return { configured: !!config, error: runtimeError, widgets: [] };
            const day = opsDayWindow(start, p.timezone);
            const entries = config?.[view]?.widgets || [];
            const results = [];
            const cache = new Map<string, Awaited<ReturnType<typeof queryOps>>>();
            for (const widget of entries) {
                if (!['metric', 'table', 'mini-table', 'mini-list'].includes(widget.type)) {
                    results.push({ widget, unsupported: true });
                    continue;
                }
                const sql = widget.sql || config?.queries[widget.query];
                const available: Record<string, number> = { ':now_ms': start, ':day_start_ms': day.start, ':day_end_ms': day.end, ':range_start_ms': day.start - 30 * 86400000, ':range_end_ms': day.end };
                if (widget.params?.threshold !== undefined)
                    available[':threshold'] = widget.params.threshold;
                const params = bindOpsQueryParameters(sql, available);
                const key = JSON.stringify([sql, params]);
                let result = cache.get(key);
                if (!result) {
                    result = Date.now() - start >= 2000 ? { error: 'Dashboard timeout' } : await queryOps(store().name, id, sql, params, Math.min(250, 2000 - (Date.now() - start)));
                    cache.set(key, result);
                }
                let rows = result.rows;
                if (rows && widget.type === 'metric' && rows.length && (rows.length !== 1 || !Object.hasOwn(rows[0], 'value') || (widget.format !== 'text' && rows[0].value !== null && (typeof rows[0].value !== 'number' || !Number.isFinite(rows[0].value)))))
                    result = { error: 'Invalid metric result' };
                if (rows && widget.type !== 'metric' && rows.some(row => widget.columns.some((column: any) => !Object.hasOwn(row, typeof column === 'string' ? column : column.key))))
                    result = { error: 'Missing result column' };
                if (rows) {
                    const formattedColumns = widget.type === 'metric' ? [{ key: 'value', format: widget.format || 'integer' }] : (widget.columns || []).filter((c: any) => typeof c === 'object');
                    if (rows.some(row => formattedColumns.some((c: any) => row[c.key] !== null && c.format && c.format !== 'text' && (typeof row[c.key] !== 'number' || !Number.isFinite(row[c.key]) || (['HKD_minor', 'USD_minor'].includes(c.format) && !Number.isSafeInteger(row[c.key]))))))
                        result = { error: 'Invalid formatted result' };
                }
                if (widget.type.startsWith('mini-'))
                    rows = rows?.slice(0, widget.limit || 5);
                results.push({ widget, rows: result.error ? undefined : rows, error: result.error ? `${result.error} (${randomUUID()})` : undefined });
            }
            return { configured: !!config, error: p.error, widgets: results };
        },
        async approvals(id?: string) {
            const allowed = (await projects()).filter(p => !id || p.id === id);
            const db = store();
            return allowed.flatMap(p => (db.prepare('SELECT id,action,reason,status,amount_minor,currency,requested_at,expires_at FROM approvals WHERE project_id=? ORDER BY requested_at DESC LIMIT 200').all(p.id) as any[]).map(a => ({ ...a, project: p.name, projectId: p.id })));
        },
        async runs(id: string, automation: string) { await requireProject(id); return store().prepare('SELECT id,status,started_at,ended_at,created_at FROM runs WHERE project_id=? AND automation_id=? ORDER BY created_at DESC LIMIT 200').all(id, automation); },
        async run(id: string, run: string) { await requireProject(id); const db = store(); return { steps: db.prepare('SELECT step_key,position,attempt,type,status,started_at,ended_at FROM run_steps WHERE project_id=? AND run_id=? ORDER BY position,attempt').all(id, run), logs: db.prepare('SELECT sequence,level,message,occurred_at FROM run_logs WHERE project_id=? AND run_id=? ORDER BY sequence LIMIT 200').all(id, run) }; },
    };
}
