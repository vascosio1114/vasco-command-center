import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';

import type Database from 'better-sqlite3';

import type { parseAutomationConfig } from './ops-adapter.js';

/** Runner components share the existing parser's configuration representation. */
export type Automation = ReturnType<typeof parseAutomationConfig>;
/** Runner components accept a store opened by openOpsStore, never the auth store. */
export type Store = Database.Database;
/** Executor and loop share an injectable clock; all durations are milliseconds. */
export type Clock = {
    now: () => number;
    setTimeout: (callback: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
};
/** Runner services use explicit paths and injected IO; tests never launch real workers. */
export type Dependencies = {
    root: string; home: string; python: string; database: string;
    fs: typeof fs; spawn: typeof spawn; clock: Clock;
    platform: NodeJS.Platform; killGroup: (pid: number) => void;
    env: NodeJS.ProcessEnv; tickInterval: number; log: (message: string) => void;
};
/** Entry point uses these defaults; tests replace process, clock, paths and filesystem. */
export function systemDependencies(paths: Pick<Dependencies, 'root' | 'home' | 'python' | 'database'>): Dependencies {
    return { ...paths, fs, spawn, platform: process.platform, env: process.env,
        killGroup: pid => { process.kill(-pid, 'SIGKILL'); }, tickInterval: 15000,
        clock: { now: Date.now, setTimeout: (fn, ms) => setTimeout(fn, ms),
            clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout) }, log: () => {} };
}
