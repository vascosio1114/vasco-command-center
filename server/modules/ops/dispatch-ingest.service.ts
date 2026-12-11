import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type Database from 'better-sqlite3';

const maxFileBytes = 50 * 1024 * 1024;
const maxLineBytes = 64 * 1024;
const text = (value: unknown): boolean => typeof value === 'string';
const nullableText = (value: unknown): boolean => value === null || text(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const runFields = {
    schema: (v: unknown) => v === 1, type: (v: unknown) => v === 'run',
    id: (v: unknown) => typeof v === 'string' && /^[a-fA-F0-9]{32}$/.test(v),
    worker: text, agent: text, category: text, host: text, repo: nullableText,
    started_at: integer, ended_at: integer, duration_ms: integer,
    exit_status: (v: unknown) => ['ok', 'error', 'quota', 'timeout'].includes(v as string),
    error_code: nullableText, cost_usd_micro: (v: unknown) => v === null || integer(v),
    cost_source: (v: unknown) => ['reported', 'estimated', 'quota', 'own_hardware', 'unknown'].includes(v as string),
    escalated_from: nullableText,
    ticket_sha256: (v: unknown) => typeof v === 'string' && /^[a-fA-F0-9]{64}$/.test(v),
    is_exam: (v: unknown) => typeof v === 'boolean', output_path: text,
};
const reviewFields = {
    schema: runFields.schema, type: (v: unknown) => v === 'review', id: runFields.id,
    accepted: runFields.is_exam, score: (v: unknown) => integer(v) && v >= 1 && v <= 5,
    note: nullableText, reviewed_at: integer, host: text,
};
type LedgerEvent = Record<string, string | number | boolean | null>;
function parseLine(line: Buffer): LedgerEvent | null {
    if (line.length > maxLineBytes) return null;
    try {
        const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
        if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
        const fields = event.type === 'run' ? runFields : reviewFields;
        if (Object.keys(event).length !== Object.keys(fields).length ||
            !Object.entries(fields).every(([key, validate]) => Object.hasOwn(event, key) && validate(event[key]))) return null;
        if (event.type === 'run' && event.ended_at < event.started_at) return null;
        return event;
    } catch { return null; }
}

/** Used by ops service and tests to atomically import only the configured ledger locations. */
export function ingestDispatchLedgers(db: Database.Database, base = process.env.VASCO_OS_HOME || path.join(os.homedir(), '.vasco-os')) {
    const result = { files: 0, inserted: 0, reviewed: 0, skipped: 0 };
    const files: string[] = [];
    // Reject directory/file symlinks rather than following them outside the ledger locations.
    if (!fs.existsSync(base)) return result;
    if (!fs.lstatSync(base).isDirectory() || fs.realpathSync(base) !== path.resolve(base))
        throw new Error('Invalid ledger directory');
    const local = path.join(base, 'dispatch-ledger.jsonl');
    if (fs.existsSync(local)) files.push(local);
    const copies = path.join(base, 'ledgers');
    if (fs.existsSync(copies)) {
        if (!fs.lstatSync(copies).isDirectory() || fs.lstatSync(copies).isSymbolicLink())
            throw new Error('Invalid ledger directory');
        for (const name of fs.readdirSync(copies).sort())
            if (name.endsWith('.jsonl')) files.push(path.join(copies, name));
    }
    const columns = Object.keys(runFields).filter(key => !['schema', 'type', 'output_path'].includes(key));
    const insert = db.prepare(`INSERT OR IGNORE INTO dispatches (${columns.join(',')},ingested_at) VALUES (${columns.map(() => '?').join(',')},?)`);
    const review = db.prepare(`UPDATE dispatches SET accepted=?,review_score=?,review_note=?,reviewed_at=?
        WHERE id=? AND (reviewed_at IS NULL OR reviewed_at<?)`);
    return db.transaction(() => {
        const reviews: LedgerEvent[] = [];
        const now = Date.now();
        for (const file of files) {
            result.files++;
            const stat = fs.lstatSync(file);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxFileBytes) { result.skipped++; continue; }
            const fd = fs.openSync(file, 'r');
            let bytes: Buffer;
            try {
                // Read at most the limit plus one byte, even if a producer appends during ingestion.
                const buffer = Buffer.alloc(Math.min(stat.size + 1, maxFileBytes + 1));
                const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
                bytes = buffer.subarray(0, count);
            } finally { fs.closeSync(fd); }
            if (bytes.length > maxFileBytes) { result.skipped++; continue; }
            let start = 0;
            for (let end = 0; end <= bytes.length; end++) {
                if (end !== bytes.length && bytes[end] !== 10) continue;
                if (end === bytes.length && start === end) break;
                const event = parseLine(bytes.subarray(start, end));
                start = end + 1;
                if (!event) { result.skipped++; continue; }
                if (event.type === 'review') reviews.push(event);
                else result.inserted += insert.run(...columns.map(key => key === 'is_exam' ? Number(event[key]) : event[key]), now).changes;
            }
        }
        // Reviews are deferred across ALL sources so file and line ordering do not lose reviews.
        for (const event of reviews)
            result.reviewed += review.run(Number(event.accepted), event.score, event.note, event.reviewed_at, event.id, event.reviewed_at).changes;
        return result;
    })();
}

/** Used by ops service and tests; failed attempts also consume the 60-second throttle window. */
export function createDispatchIngestHook(store: () => Database.Database, options: {
    base?: string; now?: () => number; log?: (message: string) => void;
} = {}) {
    let lastAttempt = -Infinity;
    return () => {
        const now = (options.now || Date.now)();
        if (now - lastAttempt < 60_000) return;
        lastAttempt = now;
        try { return ingestDispatchLedgers(store(), options.base); }
        catch { (options.log || console.error)('Ops dispatch ledger ingest failed'); }
    };
}
