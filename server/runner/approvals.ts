import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import { readYaml, safeYaml, checkPath, inside } from './files.js';
import type { Store, Dependencies } from './dependencies.js';

/** Tick resolves step gates atomically; ref stores the stable step key. */
export function reconcileApprovals(db: Store, now: number): void {
    db.transaction(() => {
        db.prepare("UPDATE approvals SET status='expired',resolved_at=? WHERE status='pending' AND expires_at<=?").run(now, now);
        const rows = db.prepare(`SELECT a.* FROM approvals a JOIN runs r ON r.id=a.run_id
            WHERE a.kind='step' AND r.status='waiting_approval' AND a.status IN ('approved','expired','rejected')
            AND EXISTS(SELECT 1 FROM run_steps s WHERE s.run_id=r.id AND s.step_key=a.ref AND s.status='waiting_approval')`).all() as Array<any>;
        for (const row of rows) {
            if (row.status === 'approved') db.prepare("UPDATE runs SET status='queued' WHERE id=?").run(row.run_id);
            else {
                const code = `approval_${row.status}`;
                db.prepare("UPDATE run_steps SET status='skipped',ended_at=?,error_code=? WHERE run_id=? AND step_key=? AND status='waiting_approval'").run(now, code, row.run_id, row.ref);
                db.prepare("UPDATE runs SET status='cancelled',ended_at=?,error_code=? WHERE id=?").run(now, code, row.run_id);
            }
        }
    }).immediate();
}

/** Tick mirrors proposal files into approvals without ever writing proposal or routing files. */
export async function syncRoutingProposals(db: Store, d: Dependencies): Promise<void> {
    if (!db.prepare("SELECT 1 FROM projects WHERE id='vasco-os'").get()) return;
    const directory = path.join(d.root, 'routing-proposals');
    let names: string[];
    try {
        checkPath(directory);
        const real = await d.fs.realpath(directory); checkPath(real);
        if (!inside(await d.fs.realpath(d.root), real)) return;
        names = await d.fs.readdir(directory);
    } catch { return; }
    for (const name of names.filter(n => /^[^/\\]+\.yaml$/.test(n) && !/\.dpapi/i.test(n)).sort()) {
        try {
            const ref = `routing-proposals/${name}`, source = await readYaml(d, d.root, ref);
            if (!source) continue;
            const proposal = safeYaml(source);
            if (proposal.status !== 'pending' || typeof proposal.category !== 'string') continue;
            const sha = createHash('sha256').update(source).digest('hex'), now = d.clock.now();
            db.transaction(() => {
                db.prepare("UPDATE approvals SET status='cancelled',resolved_at=? WHERE kind='routing_proposal' AND project_id='vasco-os' AND ref=? AND ref_sha256<>? AND status='pending'").run(now, ref, sha);
                if (db.prepare("SELECT 1 FROM approvals WHERE kind='routing_proposal' AND project_id='vasco-os' AND ref=? AND ref_sha256=?").get(ref, sha)) return;
                const summary = (typeof proposal.change === 'string' ? proposal.change : JSON.stringify(proposal.change ?? {})).replace(/\s+/g, ' ').slice(0, 500);
                db.prepare(`INSERT INTO approvals(id,project_id,kind,ref,ref_sha256,action,action_snapshot_json,reason,amount_minor,currency,requested_by_ref,approver_refs_json,requested_at,expires_at)
                    VALUES(?,'vasco-os','routing_proposal',?,?,?,?,?,0,'USD','runner','["role_operator"]',?,?)`)
                    .run(randomUUID(), ref, sha, `改路由：${proposal.category}`, JSON.stringify(proposal.change ?? {}), summary, now, now + 604800000);
            }).immediate();
        } catch { d.log(`Invalid routing proposal: ${name}`); }
    }
}
