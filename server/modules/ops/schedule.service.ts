function localParts(at: number, timezone: string) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(at);
    const get = (key: string) => parts.find(p => p.type === key)!.value;
    return { year: +get('year'), month: +get('month'), day: +get('day'), hour: +get('hour'), minute: +get('minute'), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')) };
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
/** Used by automation display and tests. Computes schedules only; never dispatches work. */
export function nextOpsRun(trigger: {
    type: string;
    cron?: string;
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
    const fields = trigger.cron?.trim().split(/\s+/) || [];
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
    let at = Math.floor(now / 60000) * 60000 + 60000;
    const until = at + 366 * 86400000;
    while (at < until) {
        const p = localParts(at, timezone);
        const day = fields[2] === '*' ? sets[4].has(p.weekday) : fields[4] === '*' ? sets[2].has(p.day) : sets[2].has(p.day) || sets[4].has(p.weekday);
        if (!sets[3].has(p.month) || !day || !sets[1].has(p.hour)) {
            at += (60 - p.minute) * 60000;
            continue;
        }
        if (sets[0].has(p.minute)) {
            // During a fall-back overlap, return only the first occurrence of a local minute.
            const earlier = localParts(at - 3600000, timezone);
            if (earlier.day !== p.day || earlier.hour !== p.hour || earlier.minute !== p.minute)
                return at;
        }
        at += 60000;
    }
    return null;
}
