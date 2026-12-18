import { useEffect, useRef, useState } from 'react';

import { opsApi } from '@/shared/api';

const KIND_LABELS: Record<string, string> = { alert: '警報', routing_proposal: '改路由申請' };
const STATUS_LABELS: Record<string, string> = { pending: '等審批', approved: '已批准', rejected: '已拒絕', cancelled: '已取消' };
const ALERT_STATUS_LABELS: Record<string, string> = { pending: '未知悉', approved: '已知悉' };

/** Used by ops routes to decide approvals and inspect run history. */
export function ReadOnlyDetails({ project, automation }: { project?: string; automation?: string }) {
    // The request key determines whether these rows are approvals or run history.
    const [rows, setRows] = useState<Record<string, any>[] | null>(null);
    // Detail is loaded only when a specific run is selected.
    const [detail, setDetail] = useState<{
        steps: Record<string, any>[]; logs: Record<string, any>[]; error_code?: string | null;
    } | null>(null);
    // Transport and decision failures remain visible while the list reloads.
    const [error, setError] = useState('');
    // Disable decision controls until both the mutation and reload finish.
    const [busy, setBusy] = useState(false);
    // A rejection form retains its optional note until submitted or cancelled.
    const [rejection, setRejection] = useState<{ id: string; note: string } | null>(null);
    // Refresh the countdown and remove controls when an approval expires locally.
    const [now, setNow] = useState(Date.now);
    const generation = useRef(0);
    useEffect(() => {
        const current = ++generation.current;
        setRows(null); setDetail(null); setError(''); setRejection(null);
        (automation && project ? opsApi.runs(project, automation) : opsApi.approvals(project))
            .then(result => { if (current === generation.current) setRows(result); })
            .catch(() => { if (current === generation.current) setError('未能載入資料'); });
        return () => { generation.current++; };
    }, [project, automation]);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, []);
    async function decide(id: string, decision: 'approve' | 'reject', note?: string) {
        const current = generation.current;
        setBusy(true); setError('');
        try {
            try { await opsApi.decideApproval(id, decision, note); }
            catch (failure) {
                if ((failure as { status?: number }).status !== 409) throw failure;
                if (current === generation.current) setError('已經處理或者已過期');
            }
            const updated = await opsApi.approvals(project);
            if (current === generation.current) { setRows(updated); setRejection(null); }
        } catch { if (current === generation.current) setError('未能儲存或重新載入審批，請再試'); }
        finally { setBusy(false); }
    }
    const time = (at: number) => new Date(at).toLocaleString('zh-HK');
    return <>
        <h2>{automation ? '執行紀錄' : '審批'}</h2>
        {error && <p role="alert">{error}</p>}
        {!rows ? <p>載入中…</p> : !rows.length ? <p className="ops-empty">未有數據</p> : rows.map(row => {
            const expired = row.effective_status === 'expired' || row.status === 'expired' || (row.status === 'pending' && row.expires_at <= now);
            const pending = row.status === 'pending' && !expired;
            const isAlert = row.kind === 'alert';
            const statusLabel = expired ? '已過期' : ((isAlert && ALERT_STATUS_LABELS[row.status]) || STATUS_LABELS[row.status] || row.status);
            return <article className="ops-widget" key={row.id}>{automation
                ? <button onClick={() => {
                    const current = generation.current;
                    setDetail(null);
                    opsApi.run(project!, row.id).then(result => { if (current === generation.current) setDetail(result); })
                        .catch(() => { if (current === generation.current) setError('未能載入執行詳情'); });
                }}>{row.status} · {time(row.created_at)}</button>
                : <>
                    <small>{row.project} · {KIND_LABELS[row.kind] || '步驟審批'}</small>
                    <h3>{row.action}</h3><p>{row.reason}</p>
                    <p>{isAlert ? statusLabel : `${row.currency} ${(row.amount_minor / 100).toFixed(2)} · ${statusLabel}`}</p>
                    {pending && <p>仲有 {Math.max(1, Math.ceil((row.expires_at - now) / 60000))} 分鐘到期</p>}
                    {row.kind === 'routing_proposal' && <p>{row.ref?.split('/').pop()}</p>}
                    {row.decided_by && <p>{row.decided_by} · {row.resolved_at != null ? time(row.resolved_at) : ''}</p>}
                    {row.note && <p>{row.note}</p>}
                    {pending && (isAlert
                        ? <button disabled={busy} onClick={() => void decide(row.id, 'approve')}>已知悉</button>
                        : <>
                        <button disabled={busy} onClick={() => void decide(row.id, 'approve')}>批准</button>
                        <button disabled={busy} onClick={() => setRejection({ id: row.id, note: '' })}>拒絕</button>
                        {rejection?.id === row.id && <form onSubmit={event => { event.preventDefault(); void decide(row.id, 'reject', rejection?.note ?? ''); }}>
                            <label>拒絕原因（可留空）<textarea maxLength={500} disabled={busy} value={rejection?.note ?? ''}
                                onChange={event => setRejection({ id: row.id, note: event.target.value })}/></label>
                            <button disabled={busy} type="submit">確認拒絕</button>
                            <button disabled={busy} type="button" onClick={() => setRejection(null)}>取消</button>
                        </form>}
                    </>)}
                </>}</article>;
        })}
        {detail && <section className="ops-widget"><h3>步驟</h3>
            {detail.error_code && <p>執行錯誤：{detail.error_code}</p>}
            {detail.steps.length ? <ol>{detail.steps.map((step, i) => <li key={i}>
                {step.step_key} · 嘗試 #{step.attempt} · 狀態：{step.status} · exit_code：{step.exit_code ?? '—'}
                {' · '}error_code：{step.error_code ?? '—'} · dispatch_id：{step.dispatch_id ?? '—'}
            </li>)}</ol> : <p>未有數據</p>}
            <h3>日誌</h3><pre>{detail.logs.length ? detail.logs.map(log => `[${log.level}] ${log.message}`).join('\n') : '未有數據'}</pre>
        </section>}
    </>;
}
