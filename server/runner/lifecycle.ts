import { randomUUID } from 'node:crypto';

import { acquireLease, renewLease, releaseLease } from './lease.js';
import { discover } from './discovery.js';
import { schedule } from './scheduler.js';
import { reconcileApprovals, syncRoutingProposals } from './approvals.js';
import { createQueue } from './queue.js';
import type { Store, Dependencies } from './dependencies.js';

/** Entry point and lifecycle tests acquire ownership before recovering interrupted work. */
export function createRunner(db: Store, d: Dependencies, owner = randomUUID()) {
    if (!acquireLease(db, owner, d.clock.now())) throw new Error('runner_already_running');
    db.transaction(() => {
        db.prepare("UPDATE run_steps SET status='failed',ended_at=?,error_code='runner_interrupted' WHERE status='running' AND run_id IN (SELECT id FROM runs WHERE status='running')").run(d.clock.now());
        db.prepare("UPDATE runs SET status='failed',ended_at=?,error_code='runner_interrupted' WHERE status='running'").run(d.clock.now());
    }).immediate();
    const queue = createQueue(db, d);
    let stopped = false, timer: unknown, leaseTimer: unknown, ticking: Promise<void> | undefined;
    const tick = (): Promise<void> => {
        if (stopped) return Promise.resolve();
        if (ticking) return ticking;
        ticking = (async () => {
            reconcileApprovals(db, d.clock.now());
            await syncRoutingProposals(db, d);
            for (const item of await discover(db, d)) {
                if (stopped) return;
                schedule(db, item.project, item.config, d.clock.now());
            }
            if (!stopped) queue.pump();
        })().finally(() => { ticking = undefined; });
        return ticking;
    };
    const stop = async () => {
        stopped = true; d.clock.clearTimeout(timer); d.clock.clearTimeout(leaseTimer);
        await queue.stop(); await ticking;
        releaseLease(db, owner);
    };
    const heartbeat = () => {
        if (stopped) return;
        if (!renewLease(db, owner, d.clock.now())) { d.log('Runner lease lost'); void stop(); return; }
        leaseTimer = d.clock.setTimeout(heartbeat, 15000);
    };
    heartbeat();
    return { tick, stop,
        start(): void {
            const loop = async () => {
                try { await tick(); } catch { d.log('Runner tick failed'); }
                if (!stopped) timer = d.clock.setTimeout(() => { void loop(); }, d.tickInterval);
            };
            void loop();
        },
    };
}
