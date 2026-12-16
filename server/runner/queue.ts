import type { Store, Dependencies } from './dependencies.js';
import { executeRun } from './executor.js';

/** Lifecycle owns one serial pump; approvals return promptly and release its slot. */
export function createQueue(db: Store, d: Dependencies) {
    const control = new AbortController();
    let active: Promise<void> | undefined;
    return {
        pump(): void {
            if (active || control.signal.aborted) return;
            const id = db.transaction(() => {
                if (db.prepare("SELECT 1 FROM runs WHERE status='running'").get()) return;
                const row = db.prepare(`SELECT r.id FROM runs r JOIN projects p ON p.id=r.project_id
                    WHERE r.status='queued' AND p.archived=0 AND lower(p.root_path) NOT LIKE '%weishanlee%'
                    AND NOT EXISTS(SELECT 1 FROM runs a WHERE a.project_id=r.project_id AND a.automation_id=r.automation_id
                        AND a.id<>r.id AND a.status IN ('running','waiting_approval'))
                    ORDER BY r.created_at,r.id LIMIT 1`).get() as { id: string } | undefined;
                if (!row) return;
                db.prepare("UPDATE runs SET status='running',started_at=COALESCE(started_at,?) WHERE id=?").run(d.clock.now(), row.id);
                return row.id;
            }).immediate();
            if (id) active = executeRun(db, d, id, control.signal).finally(() => { active = undefined; });
        },
        async idle(): Promise<void> { await active; },
        async stop(): Promise<void> { control.abort('runner_stopped'); await active; },
    };
}
