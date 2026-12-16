import { randomUUID } from 'node:crypto';

import { nextOpsRun } from './ops-adapter.js';
import type { Store, Automation } from './dependencies.js';

/** Scheduler and executor append monotonically sequenced, bounded process lines. */
export function logRun(db: Store, run: string, project: string, now: number, message: string, step: string | null = null, channel = 'general'): void {
    db.prepare(`INSERT INTO run_logs(project_id,run_id,sequence,step_key,channel,level,message,occurred_at)
        SELECT ?,?,COALESCE(MAX(sequence),-1)+1,?,?,'info',?,? FROM run_logs WHERE run_id=?`)
        .run(project, run, step, channel, message, now, run);
}
/** Tick computes slots with the existing DST-aware implementation and atomically advances state. */
export function schedule(db: Store, project: string, config: Automation, now: number): void {
    if (!config.enabled || config.trigger.type !== 'cron') return;
    db.transaction(() => {
        const state = db.prepare('SELECT last_slot_at FROM automation_state WHERE project_id=? AND automation_id=?').get(project, config.id) as { last_slot_at: number } | undefined;
        if (!state) {
            db.prepare('INSERT INTO automation_state VALUES(?,?,?)').run(project, config.id, now);
            return;
        }
        let latest = state.last_slot_at, count = 0;
        for (;;) {
            const slot = nextOpsRun(config.trigger, config.timezone, latest);
            if (slot === null || slot > now) break;
            latest = slot; count++;
        }
        if (!count) return;
        db.prepare('UPDATE automation_state SET last_slot_at=? WHERE project_id=? AND automation_id=?').run(latest, project, config.id);
        if (db.prepare("SELECT 1 FROM runs WHERE project_id=? AND automation_id=? AND status IN ('queued','running','waiting_approval')").get(project, config.id)) return;
        const onTime = now - latest <= 120000;
        const enqueue = onTime || (config.catch_up.policy === 'run_once' && now - latest <= config.catch_up.max_age_hours * 3600000);
        const id = randomUUID();
        db.prepare(`INSERT INTO runs(id,project_id,automation_id,status,trigger_type,config_snapshot_json,scheduled_at,created_at,ended_at,error_code,output_json)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, project, config.id, enqueue ? 'queued' : 'skipped', 'cron', JSON.stringify(config), latest, now,
                enqueue ? null : now, enqueue ? null : 'missed_skipped', enqueue ? null : JSON.stringify({ missed_slots: count }));
        if (enqueue && !onTime) logRun(db, id, project, now, 'catch_up');
    }).immediate();
}
