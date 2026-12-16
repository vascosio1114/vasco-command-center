import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';

import { nextOpsRun } from '../schedule.service.js';

// Independent minute-by-minute oracle reconstructed from the part-1 contract.
// Keep its parser and Intl conversion separate from the optimized implementation.
function localParts(at: number, formatter: Intl.DateTimeFormat) {
    const parts = formatter.formatToParts(at);
    const get = (key: string) => parts.find(p => p.type === key)!.value;
    return { year: +get('year'), month: +get('month'), day: +get('day'), hour: +get('hour'), minute: +get('minute') };
}
function parseCron(cron: string) {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5)
        throw new Error('Invalid configuration: cron requires five fields');
    const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
    const sets = fields.map((field, i) => {
        const values = new Set<number>();
        const [min, max] = bounds[i];
        for (const item of field.split(',')) {
            const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
            if (!match)
                throw new Error('Invalid configuration: cron field');
            const step = Number(match[2] || 1);
            const range = match[1] === '*' ? [min, max] : match[1].split('-').map(Number);
            const start = range[0], end = range[1] ?? (match[2] ? max : start);
            if (step < 1 || step > max + 1 || start < min || end > max || start > end)
                throw new Error('Invalid configuration: cron range');
            for (let n = start; n <= end; n += step)
                values.add(i === 4 ? n % 7 : n);
        }
        return values;
    });
    return { fields, sets };
}

function referenceNextOpsRun(trigger: {
    type: string;
    cron?: string;
    day_match?: 'any' | 'all';
    interval_seconds?: number;
}, timezone: string, now: number, previous?: number): number | null {
    if (trigger.type === 'interval') {
        const interval = Number(trigger.interval_seconds) * 1000;
        if (!Number.isSafeInteger(interval) || interval < 60000)
            throw new Error('Invalid configuration: interval');
        const origin = previous ?? now;
        return origin + (Math.max(0, Math.floor((now - origin) / interval)) + 1) * interval;
    }
    if (trigger.type !== 'cron')
        return null;
    const { fields, sets } = parseCron(trigger.cron ?? '');
    if (trigger.day_match !== undefined && !['any', 'all'].includes(trigger.day_match))
        throw new Error('Invalid configuration: day_match');
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const stamp = (at: number) => {
        const p = localParts(at, formatter);
        return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    };
    const matches = (local: number) => {
        // UTC getters here decode a local calendar tuple, not a system-zone date.
        const p = new Date(local);
        const dom = sets[2].has(p.getUTCDate()), dow = sets[4].has(p.getUTCDay());
        const day = trigger.day_match === 'all' || fields[2].startsWith('*') || fields[4].startsWith('*') ? dom && dow : dom || dow;
        return sets[3].has(p.getUTCMonth() + 1) && day && sets[1].has(p.getUTCHours()) && sets[0].has(p.getUTCMinutes());
    };
    let at = Math.floor(now / 60000) * 60000 + 60000;
    const until = at + 366 * 86400000;
    let previousLocal = stamp(at - 60000);
    while (at < until) {
        const local = stamp(at);
        // Missing wall-clock minutes all map to the first existing minute after the gap.
        for (let missing = previousLocal + 60000; missing < local; missing += 60000)
            if (matches(missing)) return at;
        if (matches(local)) {
            // The prior day's offset also handles overlaps that are not exactly one hour.
            const before = at - 86400000;
            const earlier = local - (stamp(before) - before);
            if (earlier >= at || stamp(earlier) !== local) return at;
        }
        previousLocal = local;
        at += 60000;
    }
    return null;
}

const zones = ['America/Toronto', 'Asia/Macau', 'Europe/London', 'Australia/Lord_Howe'];
const transitions = [
    '2026-03-08T07:00:00Z', '2026-11-01T06:00:00Z',
    '2026-03-29T01:00:00Z', '2026-10-25T01:00:00Z',
    // These UTC instants are April 5 and October 4 locally on Lord Howe.
    '2026-04-04T15:00:00Z', '2026-10-03T15:30:00Z',
];
const starts = [
    ...transitions.flatMap(value => [-7200000, -60000, 0, 1800000, 86400000].map(delta => Date.parse(value) + delta)),
    Date.parse('2026-01-15T12:34:56Z'), Date.parse('2026-12-16T12:00:00Z'),
];
// Deterministic cross-product property cases cover lists, ranges, steps, Sunday
// aliases, wildcard-prefix day semantics, and explicit OR/AND day matching.
const expressions = [
    '* * * * *', '*/7 * * * *', '0 * * * *', '59 * * * *',
    '0,15,30,45 * * * *', '5-55/10 * * * *', '7/13 * * * *',
    ...[0, 1, 2, 3, 9, 23].flatMap(hour => [0, 15, 30, 45].map(minute => `${minute} ${hour} * * *`)),
    '0 9 * * 1', '0 10 1-7 * 1', '15 2 */2 * *',
    '30 1 * * */2', '45 1 1-31 * 0', '0 2 1-31 * 7',
    '0 0 * 1-12 *', '15 1-3/2 * * *', '0,30 1,2 * * *',
    '0 9 *,15 * 1', '0 9 15,* * 1', '0 9 * * 0,7',
];

for (const timezone of zones) {
    test(`optimized cron equals minute oracle: ${timezone}`, t => {
        assert.ok(new Set(expressions).size >= 40);
        let comparisons = 0;
        for (const cron of expressions) {
            for (const day_match of [undefined, 'any', 'all'] as const) {
                for (const now of starts) {
                    const trigger = { type: 'cron', cron, day_match };
                    assert.equal(nextOpsRun(trigger, timezone, now), referenceNextOpsRun(trigger, timezone, now),
                        `${cron}; ${day_match}; ${timezone}; ${new Date(now).toISOString()}`);
                    comparisons++;
                }
            }
        }
        t.diagnostic(`${comparisons} oracle comparisons`);
    });
}

test('sparse dates and exhausted search horizon equal the minute oracle', () => {
    for (const timezone of zones) {
        for (const cron of ['0 9 15 11 *', '0 0 31 2 *', '0 0 29 2 *']) {
            const trigger = { type: 'cron', cron };
            const now = Date.parse('2026-12-16T12:00:00Z');
            assert.equal(nextOpsRun(trigger, timezone, now), referenceNextOpsRun(trigger, timezone, now), `${cron}; ${timezone}`);
        }
    }
});

test('skips preserve gap and overlap boundaries regardless of the process timezone', () => {
    const cases = [
        ['America/Toronto', '30 2 * * *', '2026-03-08T05:00:00Z', '2026-03-08T07:00:00Z'],
        ['America/Toronto', '30 1 * * *', '2026-11-01T04:00:00Z', '2026-11-01T05:30:00Z'],
        ['America/Toronto', '30 1 * * *', '2026-11-01T05:30:00Z', '2026-11-02T06:30:00Z'],
        ['Europe/London', '30 1 * * *', '2026-03-29T00:00:00Z', '2026-03-29T01:00:00Z'],
        ['Europe/London', '30 1 * * *', '2026-10-25T00:30:00Z', '2026-10-26T01:30:00Z'],
        ['Australia/Lord_Howe', '15 2 * * *', '2026-10-03T14:00:00Z', '2026-10-03T15:30:00Z'],
        ['Australia/Lord_Howe', '45 1 * * *', '2026-04-04T14:45:00Z', '2026-04-05T15:15:00Z'],
        ['Asia/Macau', '0 0 * * *', '2026-12-16T15:59:59Z', '2026-12-16T16:00:00Z'],
    ];
    const original = process.env.TZ;
    try {
        for (const systemZone of ['UTC', 'Asia/Macau', 'America/Toronto']) {
            process.env.TZ = systemZone;
            for (const [timezone, cron, now, expected] of cases) {
                const trigger = { type: 'cron', cron };
                assert.equal(referenceNextOpsRun(trigger, timezone, Date.parse(now)), Date.parse(expected));
                assert.equal(nextOpsRun(trigger, timezone, Date.parse(now)), Date.parse(expected),
                    `${systemZone}; ${timezone}; ${cron}; ${now}`);
            }
        }
    }
    finally {
        if (original === undefined) delete process.env.TZ;
        else process.env.TZ = original;
    }
});

test('requested Toronto schedules take less than 10 ms per call', t => {
    const timezone = 'America/Toronto';
    const now = Date.parse('2026-12-16T12:00:00Z');
    // Exclude first-use Intl initialization; retain formatter construction per call.
    nextOpsRun({ type: 'cron', cron: '* * * * *' }, timezone, now);
    for (const trigger of [
        { type: 'cron', cron: '0 9 * * 1' },
        { type: 'cron', cron: '0 10 1-7 * 1', day_match: 'all' as const },
        { type: 'cron', cron: '0 9 15 11 *' },
    ]) {
        const beforeStart = performance.now();
        const expected = referenceNextOpsRun(trigger, timezone, now);
        const before = performance.now() - beforeStart;
        const durations: number[] = [];
        for (let run = 0; run < 10; run++) {
            const start = performance.now();
            const actual = nextOpsRun(trigger, timezone, now);
            const duration = performance.now() - start;
            durations.push(duration);
            assert.equal(actual, expected);
            assert.ok(duration < 10, `${trigger.cron}: ${duration.toFixed(3)} ms (run ${run + 1})`);
        }
        durations.sort((a, b) => a - b);
        t.diagnostic(`${trigger.cron}: oracle ${before.toFixed(3)} ms; optimized median ${durations[5].toFixed(3)} ms, max ${durations[9].toFixed(3)} ms (10 calls)`);
    }
});

