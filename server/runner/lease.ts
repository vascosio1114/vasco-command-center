import type { Store } from './dependencies.js';

/** Lifecycle uses an immediate transaction to exclude competing runner owners. */
export function acquireLease(db: Store, owner: string, now: number): boolean {
    return db.transaction(() => {
        const lease = db.prepare('SELECT owner,renewed_at FROM runner_lease WHERE id=1').get() as { owner: string; renewed_at: number } | undefined;
        if (lease && lease.owner !== owner && now - lease.renewed_at < 60000) return false;
        db.prepare('INSERT INTO runner_lease(id,owner,renewed_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,renewed_at=excluded.renewed_at').run(owner, now);
        return true;
    }).immediate();
}
/** Lifecycle renewal never steals a lease after ownership has changed. */
export function renewLease(db: Store, owner: string, now: number): boolean {
    return db.prepare('UPDATE runner_lease SET renewed_at=? WHERE id=1 AND owner=?').run(now, owner).changes === 1;
}
/** Shutdown releases only its own lease. */
export function releaseLease(db: Store, owner: string): void {
    db.prepare('DELETE FROM runner_lease WHERE id=1 AND owner=?').run(owner);
}
