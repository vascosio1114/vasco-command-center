function localParts(at: number, formatter: Intl.DateTimeFormat) {
    const parts = formatter.formatToParts(at);
    const get = (key: string) => parts.find(p => p.type === key)!.value;
    return { year: +get('year'), month: +get('month'), day: +get('day'), hour: +get('hour'), minute: +get('minute') };
}
/** Used by ops queries and tests to bind real local day boundaries, including DST days. */
export function opsDayWindow(now: number, timezone = 'Asia/Hong_Kong') {
    const date = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(n);
    const target = date(now);
    function boundary(low: number, high: number, end: boolean) {
        while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (end ? date(mid) === target : date(mid) !== target)
                low = mid;
            else
                high = mid;
        }
        return high;
    }
    return { start: boundary(now - 36 * 3600000, now, false), end: boundary(now, now + 36 * 3600000, true) };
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

/** Used by ops config validation to check syntax without searching for a future slot. */
export function validateOpsCron(cron: string): void {
    parseCron(cron);
}

/** Used by ops automation display, the runner, and tests. Computes schedules only; never dispatches work. */
export function nextOpsRun(trigger: {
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
    // UTC getters here decode a local calendar tuple, not a system-zone date.
    const matchesDay = (p: Date) => {
        const dom = sets[2].has(p.getUTCDate()), dow = sets[4].has(p.getUTCDay());
        const day = trigger.day_match === 'all' || fields[2].startsWith('*') || fields[4].startsWith('*') ? dom && dow : dom || dow;
        return sets[3].has(p.getUTCMonth() + 1) && day;
    };
    const matches = (local: number) => {
        const p = new Date(local);
        return matchesDay(p) && sets[1].has(p.getUTCHours()) && sets[0].has(p.getUTCMinutes());
    };
    let at = Math.floor(now / 60000) * 60000 + 60000;
    const until = at + 366 * 86400000;
    let previousLocal = stamp(at - 60000);
    let local = stamp(at);
    while (at < until) {
        // Missing wall-clock minutes all map to the first existing minute after the gap.
        for (let missing = previousLocal + 60000; missing < local; missing += 60000)
            if (matches(missing)) return at;
        if (matches(local)) {
            // The prior day's offset also handles overlaps that are not exactly one hour.
            const before = at - 86400000;
            const earlier = local - (stamp(before) - before);
            if (earlier >= at || stamp(earlier) !== local) return at;
        }
        const p = new Date(local);
        const dayMatches = matchesDay(p);
        let step = 60000;
        if (!dayMatches)
            step = (24 * 60 - p.getUTCHours() * 60 - p.getUTCMinutes()) * 60000;
        else if (!sets[1].has(p.getUTCHours()))
            step = (60 - p.getUTCMinutes()) * 60000;
        // A constant offset makes these nonmatching local spans safe to skip.
        // Check at most one day at a time so seasonal transitions cannot cancel
        // each other. On a transition day try an hour, then walk minute by minute.
        step = Math.min(step, until - at);
        let nextLocal = stamp(at + step);
        if (step > 60000 && nextLocal - (at + step) !== local - at) {
            step = Math.min(step, (60 - p.getUTCMinutes()) * 60000);
            nextLocal = stamp(at + step);
            if (step > 60000 && nextLocal - (at + step) !== local - at) {
                step = 60000;
                nextLocal = stamp(at + step);
            }
        }
        // Preserve the immediately preceding wall minute, not the start of the
        // skipped span: otherwise the gap loop would replay every skipped minute.
        previousLocal = local + step - 60000;
        at += step;
        // The offset probe already formatted this endpoint; reuse it on entry.
        local = nextLocal;
    }
    return null;
}
