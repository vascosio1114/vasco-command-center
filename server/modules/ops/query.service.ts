import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
function sqlTokens(sql: string) {
    return sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|[:@$][a-zA-Z_][\w]*|[a-zA-Z_][\w]*|[^\s]/g) || [];
}
/** Used by the ops service to bind only referenced host parameters, retaining unused user parameters for rejection. */
export function bindOpsQueryParameters(sql: string, available: Record<string, number>) {
    const tokens = new Set(sqlTokens(sql));
    return Object.fromEntries(Object.entries(available).filter(([name]) => tokens.has(name) || name === ':threshold'));
}
/** Used by ops service startup and tests; unsupported Node versions never gain an alternate execution path. */
export function opsQueryRuntimeError(): string | null {
    try {
        const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
        return typeof DatabaseSync.prototype.setAuthorizer === 'function' && typeof DatabaseSync.prototype.enableDefensive === 'function'
            ? null : 'Unsupported runtime: node:sqlite setAuthorizer required';
    }
    catch {
        return 'Unsupported runtime: node:sqlite setAuthorizer required';
    }
}
// Serialized into a child process after TypeScript transpilation. Keep it self-contained.
function queryWorker() {
    process.once('message', (workerData: any) => {
        const { DatabaseSync, constants: c } = require('node:sqlite');
        const { file, projectId, sql, params, betterPath } = workerData;
        let db: any;
        let checker: any;
        try {
            db = new DatabaseSync(file, { readOnly: true, allowExtension: false, defensive: true });
            if (typeof db.setAuthorizer !== 'function' || typeof db.enableDefensive !== 'function') {
                process.send?.({ error: 'Unsupported runtime: node:sqlite setAuthorizer required' });
                return;
            }
            db.enableDefensive(true);
            db.enableLoadExtension(false);
            // A host closure fixes the scope; no SQL parameter can replace it.
            db.function('current_project_id', { deterministic: true }, () => projectId);
            const views: Record<string, string[]> = {
                metric_points: ['metric', 'occurred_at', 'series_key', 'value', 'dimensions_json'],
                feed_items: ['id', 'feed_id', 'source_key', 'payload_json', 'observed_at', 'expires_at'],
                run_logs: ['id', 'channel', 'level', 'message', 'occurred_at'],
                runs: ['id', 'status', 'created_at', 'ended_at'],
            };
            for (const [table, columns] of Object.entries(views))
                db.exec(`CREATE TEMP VIEW scoped_${table} AS SELECT ${columns.join(',')} FROM main.${table} WHERE project_id=current_project_id()`);
            db.exec('CREATE TEMP VIEW scoped_current_feed AS SELECT id,feed_id,source_key,payload_json,observed_at,expires_at FROM (SELECT *,ROW_NUMBER() OVER (PARTITION BY feed_id,source_key ORDER BY observed_at DESC,id DESC) AS rn FROM scoped_feed_items) WHERE rn=1');
            const functions = new Set(['count', 'sum', 'avg', 'min', 'max', 'coalesce', 'ifnull', 'nullif', 'abs', 'round', 'lower', 'upper', 'length', 'substr', 'substring', 'trim', 'json_extract', 'json_type', 'json_valid', 'strftime', 'date', 'datetime', 'unixepoch', 'row_number']);
            const trustedViews = new Set([...Object.keys(views).map(t => `scoped_${t}`), 'scoped_current_feed']);
            db.setAuthorizer((action: number, table: string, column: string, database: string, source: string) => {
                if (action === c.SQLITE_SELECT)
                    return c.SQLITE_OK;
                if (action === c.SQLITE_FUNCTION)
                    return functions.has(column) || (column === 'current_project_id' && trustedViews.has(source)) ? c.SQLITE_OK : c.SQLITE_DENY;
                if (action === c.SQLITE_READ) {
                    if (database === 'temp' && trustedViews.has(table))
                        return c.SQLITE_OK;
                    if (database === 'main' && source === `scoped_${table}` && views[table] && (column === 'project_id' || views[table].includes(column)))
                        return c.SQLITE_OK;
                }
                return c.SQLITE_DENY;
            });
            // SQLite itself parses the entire wrapped SELECT, rejecting trailing statements.
            const wrapped = `SELECT * FROM (${sql}\n) LIMIT 200`;
            const statement = db.prepare(wrapped);
            statement.setAllowBareNamedParameters(false);
            statement.setAllowUnknownNamedParameters(false);
            // node:sqlite does not expose sqlite3_stmt_readonly. Verify it separately without executing.
            const Better = require(betterPath);
            checker = new Better(file, { readonly: true, fileMustExist: true });
            checker.function('current_project_id', () => projectId);
            for (const [table, columns] of Object.entries(views))
                checker.exec(`CREATE TEMP VIEW scoped_${table} AS SELECT ${columns.join(',')} FROM main.${table} WHERE project_id=current_project_id()`);
            checker.exec('CREATE TEMP VIEW scoped_current_feed AS SELECT * FROM scoped_feed_items');
            if (!checker.prepare(wrapped).readonly)
                throw new Error('readonly');
            const rows = [];
            let bytes = 0;
            for (const row of statement.iterate(params)) {
                bytes += Buffer.byteLength(JSON.stringify(row));
                if (bytes > 1024 * 1024)
                    throw new Error('size');
                rows.push(row);
            }
            process.send?.({ rows });
        }
        catch {
            process.send?.({ error: 'Query rejected or invalid result' });
        }
        finally {
            checker?.close();
            db?.close();
            process.disconnect?.();
        }
    });
}
/** Used by ops dashboards and isolation tests. Every invocation has an independent, terminated query process. */
export async function queryOps(file: string, projectId: string, sql: string, params: Record<string, string | number | null> = {}, timeout = 250): Promise<{
    rows?: Record<string, unknown>[];
    error?: string;
}> {
    if (Buffer.byteLength(sql) > 16384)
        return { error: 'Query exceeds size limit' };
    // Lex literals/comments before policy checks, so quoted text is never interpreted as SQL syntax.
    const tokens = sqlTokens(sql);
    if (tokens.some(t => t === ';' || t === '?' || /^with$/i.test(t)))
        return { error: 'Only a single SELECT without CTEs is supported' };
    const names = tokens.filter(t => /^[:@$][a-zA-Z_]/.test(t));
    if (names.some(t => !t.startsWith(':') || t === ':project_id' || !(t in params)) || Object.keys(params).some(k => !names.includes(k)))
        return { error: 'Invalid query parameters' };
    return new Promise(resolve => {
        // An OS process can be killed while SQLite is in native code. Worker.terminate cannot guarantee that.
        const worker = spawn(process.execPath, ['--max-old-space-size=32', '-e', `(${queryWorker.toString()})()`], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
        let outcome: {
            rows?: Record<string, unknown>[];
            error?: string;
        } = { error: 'Query worker unavailable' };
        const timer = setTimeout(() => { outcome = { error: 'Query timeout' }; worker.kill(); }, timeout);
        worker.once('message', result => { clearTimeout(timer); outcome = result as typeof outcome; worker.kill(); });
        worker.once('error', () => { clearTimeout(timer); resolve({ error: 'Query worker unavailable' }); });
        worker.once('exit', () => { clearTimeout(timer); resolve(outcome); });
        worker.send({ file, projectId, sql, params, betterPath: createRequire(import.meta.url).resolve('better-sqlite3') }, error => { if (error) {
            clearTimeout(timer);
            worker.kill();
            resolve({ error: 'Query worker unavailable' });
        } });
    });
}
