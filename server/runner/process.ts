import type { Dependencies } from './dependencies.js';

/** Process execution and tests use an explicit environment, never inherited secrets. */
export function childEnvironment(d: Dependencies): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const name of ['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP']) {
        const key = Object.keys(d.env).find(k => k.toUpperCase() === name);
        if (key !== undefined) env[name] = d.env[key];
    }
    return { ...env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', VASCO_OS_HOME: d.home,
        VASCO_OS_ROOT: d.root, VASCO_OPS_DATABASE_PATH: d.database };
}

/** Executor waits for close after tree termination, preserving the global serial slot. */
export function executeProcess(d: Dependencies, argv: string[], timeout: number, signal: AbortSignal) {
    return new Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; error?: string }>(resolve => {
        let stdout: Buffer = Buffer.alloc(0), stderr: Buffer = Buffer.alloc(0), timedOut = false, error: string | undefined;
        let timer: unknown, closed = false, terminating = false, childClosed = false;
        let childExit: number | null = null;
        const options = { shell: false, windowsHide: true, detached: d.platform !== 'win32',
            env: childEnvironment(d), stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'] };
        if (signal.aborted) { resolve({ stdout: '', stderr: '', exitCode: null, timedOut: false, error: String(signal.reason) }); return; }
        let child: ReturnType<Dependencies['spawn']>;
        const finish = (exitCode: number | null) => {
            childClosed = true; childExit = exitCode;
            if (closed || terminating) return;
            closed = true; d.clock.clearTimeout(timer); signal.removeEventListener('abort', abort);
            resolve({ stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'), exitCode, timedOut, error });
        };
        const kill = () => {
            if (!child.pid || closed || terminating) return;
            try {
                if (d.platform === 'win32') {
                    terminating = true;
                    const killer = d.spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { ...options, detached: false, stdio: 'ignore' });
                    killer.on('close', code => {
                        terminating = false;
                        if (code !== 0) { error = 'tree_kill_failed'; d.log('Tree termination returned failure'); }
                        if (childClosed) finish(childExit);
                    });
                    killer.on('error', () => {
                        terminating = false; error = 'tree_kill_failed';
                        d.log('Tree termination failed; retaining execution slot until child closes');
                        if (childClosed) finish(childExit);
                    });
                } else d.killGroup(child.pid);
            } catch { terminating = false; error = 'tree_kill_failed'; d.log('Tree termination failed; retaining execution slot until child closes'); }
        };
        const abort = () => { error = String(signal.reason || 'runner_stopped'); kill(); };
        try { child = d.spawn(argv[0], argv.slice(1), options); }
        catch { error = 'spawn_failed'; finish(null); return; }
        const append = (old: Buffer, chunk: Buffer | string) => Buffer.concat([old, Buffer.from(chunk).subarray(0, Math.max(0, 1048576 - old.length))]);
        child.stdout?.on('data', chunk => { stdout = append(stdout, chunk); });
        child.stderr?.on('data', chunk => { stderr = append(stderr, chunk); });
        child.on('error', () => { error = 'spawn_failed'; finish(null); });
        child.on('close', code => finish(code));
        signal.addEventListener('abort', abort, { once: true });
        timer = d.clock.setTimeout(() => { timedOut = true; kill(); }, timeout);
        if (signal.aborted) abort();
    });
}
