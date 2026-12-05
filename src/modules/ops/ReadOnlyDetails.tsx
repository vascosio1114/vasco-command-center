import { useEffect, useState } from 'react';

import { opsApi } from '@/shared/api';
/** Used by ops routes to inspect approvals and run history without dispatching actions. */
export function ReadOnlyDetails({ project, automation }: {
    project?: string;
    automation?: string;
}) {
    // The request key determines whether these rows are approvals or run history.
    const [rows, setRows] = useState<Record<string, any>[] | null>(null);
    // Detail is loaded only when a specific run is selected.
    const [detail, setDetail] = useState<{
        steps: Record<string, any>[];
        logs: Record<string, any>[];
    } | null>(null);
    // Safe transport failures are shown instead of stale content.
    const [error, setError] = useState('');
    useEffect(() => { let active = true; (automation && project ? opsApi.runs(project, automation) : opsApi.approvals(project)).then(r => { if (active)
        setRows(r); }).catch(() => { if (active)
        setError('未能載入資料'); }); return () => { active = false; }; }, [project, automation]);
    if (error)
        return <p role="alert">{error}</p>;
    if (!rows)
        return <p>載入中…</p>;
    return <><h2>{automation ? '執行紀錄' : '審批'}</h2>{!rows.length ? <p className="ops-empty">未有數據</p> : rows.map(row => <article className="ops-widget" key={row.id}>{automation ? <button onClick={() => { setDetail(null); opsApi.run(project!, row.id).then(setDetail).catch(() => setError('未能載入執行詳情')); }}>{row.status} · {new Date(row.created_at).toLocaleString('zh-HK')}</button> : <><small>{row.project}</small><h3>{row.action}</h3><p>{row.reason}</p><p>{row.status} · {row.currency} {(row.amount_minor / 100).toFixed(2)}</p><span title="下一階段"><button disabled>批准</button><button disabled>拒絕</button></span></>}</article>)}{detail && <section className="ops-widget"><h3>步驟</h3>{detail.steps.length ? <ol>{detail.steps.map((s, i) => <li key={i}>{s.step_key} · {s.status} · #{s.attempt}</li>)}</ol> : <p>未有數據</p>}<h3>日誌</h3><pre>{detail.logs.length ? detail.logs.map(l => `[${l.level}] ${l.message}`).join('\n') : '未有數據'}</pre></section>}</>;
}
