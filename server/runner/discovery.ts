import path from 'node:path';

import { parseProjectConfig, parseAutomationConfig } from './ops-adapter.js';
import { readYaml, safeYaml } from './files.js';
import type { Dependencies, Store, Automation } from './dependencies.js';

/** Scheduler discovers only explicitly listed v2 automations in eligible projects. */
export async function discover(db: Store, d: Dependencies): Promise<Array<{ project: string; config: Automation }>> {
    const found: Array<{ project: string; config: Automation }> = [];
    for (const row of db.prepare('SELECT id,root_path FROM projects WHERE archived=0').all() as Array<{ id: string; root_path: string }>) {
        if (!row.root_path || /weishanlee/i.test(row.root_path)) continue;
        try {
            if (/weishanlee/i.test(await d.fs.realpath(row.root_path))) continue;
            const source = await readYaml(d, row.root_path, '.vasco/project.yaml');
            if (!source) continue;
            const project = parseProjectConfig(source);
            for (const ref of project.automations || []) {
                try {
                    const text = await readYaml(d, row.root_path, ref);
                    if (!text) continue;
                    const sourceConfig = safeYaml(text);
                    // The existing v2 parser has no approval field yet. Validate only this
                    // runner-side extension here, while reusing all existing v2 validation.
                    const approval = sourceConfig.version === 2 ? sourceConfig.approval : undefined;
                    if (approval !== undefined) {
                        if (!approval || typeof approval !== 'object' || Array.isArray(approval) ||
                            Object.keys(approval).some(k => k !== 'approvers') || !Array.isArray(approval.approvers) ||
                            !approval.approvers.length || approval.approvers.some((v: unknown) => typeof v !== 'string' || !/^role_[a-zA-Z0-9_-]+$/.test(v)))
                            throw new Error('Invalid approval approvers');
                        delete sourceConfig.approval;
                    }
                    const config = parseAutomationConfig(JSON.stringify(sourceConfig), path.basename(ref, '.yaml'));
                    if (approval) config.approval = approval;
                    if (config.version !== 2) continue;
                    const now = d.clock.now();
                    db.prepare(`INSERT INTO automations(project_id,id,name,description,enabled,owner_ref,trigger_type,timezone,config_json,created_at,updated_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET name=excluded.name,description=excluded.description,
                        enabled=excluded.enabled,owner_ref=excluded.owner_ref,trigger_type=excluded.trigger_type,timezone=excluded.timezone,config_json=excluded.config_json,updated_at=excluded.updated_at`)
                        .run(row.id, config.id, config.name, config.description || '', +config.enabled, config.owner, config.trigger.type, config.timezone, JSON.stringify(config), now, now);
                    found.push({ project: row.id, config });
                } catch { d.log(`Invalid automation configuration: ${row.id}/${path.basename(ref)}`); }
            }
        } catch { d.log(`Project discovery failed: ${row.id}`); }
    }
    return found;
}
