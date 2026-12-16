import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { openOpsStore } from './ops-adapter.js';
import { systemDependencies } from './dependencies.js';
import { checkPath } from './files.js';
import { createRunner } from './lifecycle.js';

async function main(): Promise<void> {
    const python = process.env.VASCO_PYTHON;
    if (!python || !path.isAbsolute(python)) throw new Error('VASCO_PYTHON must be an absolute existing file');
    checkPath(python); checkPath(fs.realpathSync(python));
    if (!fs.statSync(python).isFile()) throw new Error('VASCO_PYTHON must be an absolute existing file');
    const root = path.resolve(process.env.VASCO_OS_ROOT || path.join(os.homedir(), 'vasco-os'));
    const home = path.resolve(process.env.VASCO_OS_HOME || path.join(os.homedir(), '.vasco-os'));
    checkPath(root); checkPath(home);
    const directory = path.join(home, 'runner');
    fs.mkdirSync(directory, { recursive: true }); checkPath(fs.realpathSync(directory));
    const logfile = path.join(directory, 'runner.log');
    if (fs.existsSync(logfile)) checkPath(fs.realpathSync(logfile));
    const database = process.env.VASCO_OPS_DATABASE_PATH || path.join(process.env.DATABASE_PATH ? path.dirname(process.env.DATABASE_PATH) : path.join(os.homedir(), '.cloudcli'), 'ops.db');
    checkPath(database);
    if (fs.existsSync(database)) checkPath(fs.realpathSync(database));
    const db = openOpsStore(database);
    const d = systemDependencies({ root, home, python, database: db.name });
    d.log = message => { fs.appendFileSync(logfile, `${new Date().toISOString()} ${message}\n`); };
    let runner: ReturnType<typeof createRunner>;
    try { runner = createRunner(db, d); } catch (error) { db.close(); throw error; }
    let stopping = false;
    const shutdown = () => {
        if (stopping) return;
        stopping = true;
        void runner.stop().then(() => { d.log('Runner stopped'); db.close(); }).catch(() => { process.exitCode = 1; });
    };
    process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
    d.log('Runner started'); runner.start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
    void main().catch(error => { console.error(error instanceof Error ? error.message : 'Runner startup failed'); process.exitCode = 1; });
