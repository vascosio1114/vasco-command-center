import path from 'node:path';

import { parseDocument, visit, isAlias } from 'yaml';

import { readOpsYaml } from './ops-adapter.js';
import type { Dependencies } from './dependencies.js';

/** Discovery and command preparation reject sensitive paths before any file open. */
export function checkPath(file: string): void {
    if (/(^|[\\/])\.env[^\\/]*|\.dpapi(?:[\\/]|$)/i.test(file)) throw new Error('Sensitive path rejected');
}
/** Whitelist and discovery enforce containment against canonical paths. */
export function inside(root: string, file: string): boolean {
    const relative = path.relative(root, file);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
/** Runner readers reuse the existing bounded YAML reader after sensitive-target checks. */
export async function readYaml(d: Dependencies, root: string, ref: string): Promise<string | null> {
    checkPath(root); checkPath(ref);
    try {
        const base = await d.fs.realpath(root), target = await d.fs.realpath(path.join(root, ref));
        checkPath(base); checkPath(target);
        if (!inside(base, target)) throw new Error('Path escapes root');
        return await readOpsYaml(root, ref);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}
/** Whitelist and proposal readers mirror config.service's private safeYaml rules. */
export function safeYaml(source: string): Record<string, any> {
    if (Buffer.byteLength(source) > 131072) throw new Error('YAML exceeds 128 KiB');
    const doc = parseDocument(source, { schema: 'core', uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length) throw new Error('Invalid YAML');
    visit(doc, (_key, node) => {
        if (isAlias(node) || (node && typeof node === 'object' &&
            ('anchor' in node && node.anchor || 'tag' in node && node.tag))) throw new Error('Unsafe YAML');
    });
    const value = doc.toJS({ maxAliasCount: 0 });
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid YAML object');
    return value;
}
