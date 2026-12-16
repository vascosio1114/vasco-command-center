import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import type { OpsProject, OpsAutomation } from '@/shared/types';
import { Widgets } from '@/modules/ops/Widgets';
import { opsApi } from '@/shared/api';

function UnappliedRoutingProposals() {
    // The server filters approved proposals against their current YAML status.
    const [proposals, setProposals] = useState<Array<{ id: string; ref: string; action: string; decided_by: string | null; resolved_at: number | null }>>([]);
    // A failed fetch must not look like a confirmed empty list.
    const [error, setError] = useState('');
    useEffect(() => {
        let active = true;
        opsApi.unappliedRoutingProposals().then(rows => { if (active) setProposals(rows); })
            .catch(() => { if (active) setError('未能載入改路由申請'); });
        return () => { active = false; };
    }, []);
    if (error) return <p role="alert">{error}</p>;
    if (!proposals.length) return null;
    return <section className="ops-widget"><h2>已批准、未套用嘅改路由申請</h2>
        <p>Claude 仲要將呢啲申請套用到 routing.yaml。</p>
        <ul>{proposals.map(proposal => <li key={proposal.id}>
            {proposal.ref} · {proposal.action} · {proposal.decided_by} · {proposal.resolved_at != null ? new Date(proposal.resolved_at).toLocaleString('zh-HK') : ''}
        </li>)}</ul>
    </section>;
}
/** Used by Today and automation details for consistent status, result and time display. */
export function AutomationRow({ automation: a, project: p }: {
    automation: OpsAutomation;
    project: OpsProject;
}) {
    const labels: Record<string, string> = { running: '跑緊', waiting_approval: '跑緊', succeeded: '完成', failed: '失敗', timed_out: '失敗', queued: '排咗期', scheduled: '排咗期', disabled: '停用', cancelled: '停用' };
    const time = (at?: number | null) => at ? new Date(at).toLocaleString('zh-HK', { timeZone: p.timezone || 'Asia/Hong_Kong' }) : '未有數據';
    return <Link className="ops-automation" to={`/ops/automations/${p.id}/${a.id}`}><div><strong>{a.name}</strong><span data-status={a.status}>{labels[a.status] || a.status}</span></div><p>{a.error || a.last?.summary || '未有數據'}</p><small>{time(a.last?.ended_at || a.last?.started_at || a.last?.created_at)} <span>下次：{time(a.nextRun)}</span></small></Link>;
}
function TodayGroup({ project: p }: {
    project: OpsProject;
}) {
    // Idle groups defer their widgets until explicitly expanded, avoiding hidden database work.
    const [open, setOpen] = useState(false);
    const content = <><header><Link to={`/ops/dashboard/${p.id}`}><i style={{ background: p.color }}/>{p.name} ↗</Link></header><div className="ops-today-body"><div>{p.error ? <p role="alert">{p.error}</p> : !p.config ? <p>未設定</p> : !p.automations.length ? <p className="ops-empty">未有數據</p> : p.automations.map(a => <AutomationRow key={a.id} automation={a} project={p}/>)}</div>{(p.activeToday || open) && p.config && <Widgets project={p.id} view="today"/>}</div></>;
    return p.activeToday ? <section className="ops-group">{content}</section> : <details className="ops-group" onToggle={e => setOpen(e.currentTarget.open)}><summary>{p.name} · 今日冇活動</summary>{content}</details>;
}
/** Used by the workspace and tests; failed/running priority is stable within the persisted tree order. */
export function Today({ projects }: {
    projects: OpsProject[];
}) {
    const priority = (p: OpsProject) => p.failed ? 0 : p.running ? 1 : 2;
    const ordered = [...projects].sort((a, b) => priority(a) - priority(b) || a.sort_order - b.sort_order);
    const usage = projects.filter(p => p.usage);
    return <><h1>今日</h1><p className="ops-subtitle">自動化按項目整理 · 失敗優先，其次跑緊</p><div className="ops-summary"><Link to="/ops/approvals">✋ {projects.reduce((n, p) => n + p.pending, 0)} 項等審批</Link><span>·</span><details><summary>今日 {usage.length ? `${usage.reduce((n, p) => n + p.usage!.tokens, 0).toLocaleString()} tokens · US$ ${(usage.reduce((n, p) => n + p.usage!.cost, 0) / 100).toFixed(2)}` : '未有數據'}</summary>{projects.map(p => <p key={p.id}>{p.name} · {p.usage ? `${p.usage.tokens.toLocaleString()} tokens · US$ ${(p.usage.cost / 100).toFixed(2)}` : '未有數據'}</p>)}</details></div><UnappliedRoutingProposals/><div className="ops-today-groups">{ordered.map(p => <TodayGroup project={p} key={p.id}/>)}</div>{!projects.length && <p>未有數據</p>}</>;
}
