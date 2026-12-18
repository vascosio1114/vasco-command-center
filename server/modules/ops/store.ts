import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { OPS_SCHEMA, OPS_DISPATCH_SCHEMA, OPS_RUNNER_SCHEMA, OPS_RUNNER_STATE_SCHEMA, OPS_ALERT_SCHEMA } from './schema.js';

function canonicalTarget(file: string): string {
    if (fs.existsSync(file)) return fs.realpathSync(file);
    const parent = path.dirname(file);
    if (parent === file) return file;
    return path.join(canonicalTarget(parent), path.basename(file));
}
/** Used by ops services; never opens or modifies the auth database. Tests supply an isolated file. */
export function openOpsStore(file = process.env.VASCO_OPS_DATABASE_PATH || path.join(process.env.DATABASE_PATH ? path.dirname(process.env.DATABASE_PATH) : path.join(os.homedir(), '.cloudcli'), 'ops.db')) {
    const resolved = canonicalTarget(path.resolve(file));
    const relative = path.relative(fs.realpathSync(process.cwd()), resolved);
    if (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        throw new Error('Ops database must be outside the application directory');
    // Also reject the installed application root when launched from a different working directory.
    let application = fileURLToPath(new URL('../../../', import.meta.url));
    if (path.basename(application) === 'dist-server')
        application = path.dirname(application);
    const insideApplication = path.relative(canonicalTarget(application), resolved);
    if (!insideApplication.startsWith(`..${path.sep}`) && !path.isAbsolute(insideApplication))
        throw new Error('Ops database must be outside the application directory');
    const authFile = process.env.DATABASE_PATH || path.join(os.homedir(), '.cloudcli', 'auth.db');
    if (path.relative(resolved, canonicalTarget(path.resolve(authFile))) === '')
        throw new Error('Ops database must be separate from auth');
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const db = new Database(resolved);
    try {
        db.pragma('busy_timeout = 5000');
        db.pragma('journal_mode = WAL');
        // Enforcement must be disabled outside the transaction while parent tables are rebuilt.
        db.pragma('foreign_keys = OFF');
        db.transaction(() => {
            const version = Number(db.pragma('user_version', { simple: true }));
            if (![0, 1, 2, 3, 4].includes(version)) throw new Error('Unsupported ops schema version');
            if (version === 0) db.exec(OPS_SCHEMA);
            if (version < 2) db.exec(OPS_DISPATCH_SCHEMA);
            if (version < 3) {
                db.exec(OPS_RUNNER_SCHEMA);
                for (const table of ['runs', 'run_steps', 'approvals']) {
                    const columns = (db.pragma('table_info(' + table + ')') as Array<{ name: string }>).map(c => c.name).join(',');
                    const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table) as Array<{ sql: string }>;
                    db.exec('INSERT INTO ' + table + '_v3 (' + columns + ') SELECT ' + columns + ' FROM ' + table + '; DROP TABLE ' + table + '; ALTER TABLE ' + table + '_v3 RENAME TO ' + table + ';');
                    for (const index of indexes) db.exec(index.sql);
                }
                db.exec(OPS_RUNNER_STATE_SCHEMA);
                if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('Ops migration foreign key check failed');
                db.pragma('user_version = 3');
            }
            if (version < 4) {
                db.exec(OPS_ALERT_SCHEMA);
                const columns = (db.pragma('table_info(approvals)') as Array<{ name: string }>).map(c => c.name).join(',');
                const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='approvals' AND sql IS NOT NULL").all() as Array<{ sql: string }>;
                db.exec('INSERT INTO approvals_v4 (' + columns + ') SELECT ' + columns + ' FROM approvals; DROP TABLE approvals; ALTER TABLE approvals_v4 RENAME TO approvals;');
                for (const index of indexes) db.exec(index.sql);
                if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('Ops migration foreign key check failed');
                db.pragma('user_version = 4');
            }
        }).immediate();
        db.pragma('foreign_keys = ON');
        return db;
    }
    catch (error) {
        db.close();
        throw error;
    }
}
