import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { OPS_SCHEMA, OPS_DISPATCH_SCHEMA } from './schema.js';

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
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    const version = db.pragma('user_version', { simple: true });
    if (version === 0)
        db.transaction(() => { db.exec(OPS_SCHEMA); db.pragma('user_version = 1'); })();
    if (version === 0 || version === 1)
        db.transaction(() => { db.exec(OPS_DISPATCH_SCHEMA); db.pragma('user_version = 2'); })();
    else if (version !== 2) {
        db.close();
        throw new Error('Unsupported ops schema version');
    }
    return db;
}
