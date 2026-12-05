import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { opsApi } from '@/shared/api';
import type { OpsWidgetResult } from '@/shared/types';
function format(value: unknown, kind = 'text') {
    if (value === null || value === undefined)
        return '—';
    if (kind === 'text')
        return typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (typeof value !== 'number' || !Number.isFinite(value))
        return '—';
    if (kind === 'HKD_minor' || kind === 'USD_minor')
        return Number.isInteger(value) ? `${kind === 'HKD_minor' ? 'HK$' : 'US$'} ${(value / 100).toFixed(2)}` : '—';
    if (kind === 'signed_percent')
        return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
    return value.toLocaleString('en', { maximumFractionDigits: 0 });
}
/** Used by Widgets and its tests; all database text is escaped by React. */
export function WidgetCard({ result, project }: {
    result: OpsWidgetResult;
    project: string;
}) {
    const { widget: w, rows, error, unsupported } = result;
    const columns = w.columns || [];
    return <article className="ops-widget" style={{ gridColumn: `span ${w.span || 2}` }}>
    <h3>{w.title}</h3><small>{w.query || 'inline SQL'}</small>
    {unsupported ? <p>此組件類型未支援</p> : error ? <p role="alert">{error}</p> : !rows?.length ? <p className="ops-empty">未有數據</p> : w.type === 'metric' ? <div className="ops-metric">{format(rows[0].value, w.format || 'integer')}</div> : w.type === 'mini-list' ? <ul>{rows.slice(0, w.limit || 5).map((r, i) => <li key={i}><strong>{format(r[String(columns[0])])}</strong><p>{format(r[String(columns[1])])}</p></li>)}</ul> : <div className="ops-table"><table><thead><tr>{columns.map(c => typeof c === 'string' ? <th key={c}>{c}</th> : <th key={c.key}>{c.label}</th>)}</tr></thead><tbody>{rows.slice(0, w.type === 'mini-table' ? (w.limit || 5) : 200).map((r, i) => <tr key={i}>{columns.map(c => <td key={typeof c === 'string' ? c : c.key}>{typeof c === 'string' ? format(r[c]) : format(r[c.key], c.format)}</td>)}</tr>)}</tbody></table></div>}
    {w.link && <Link to={`/ops/dashboard/${project}`}>開啟儀表板 ↗</Link>}
  </article>;
}
/** Used by dashboard and Today so both screens share query state and rendering. */
export function Widgets({ project, view, columns = 4 }: {
    project: string;
    view: 'dashboard' | 'today';
    columns?: number;
}) {
    // Retain the latest response for this exact project/view, clearing it before a new request.
    const [result, setResult] = useState<{
        configured: boolean;
        error?: string;
        widgets: OpsWidgetResult[];
    } | null>(null);
    useEffect(() => { let active = true; const refresh = () => opsApi.widgets(project, view).then(r => { if (active)
        setResult(r); }).catch(() => { if (active)
        setResult({ configured: true, error: '未能載入組件', widgets: [] }); }); void refresh(); const timer = setInterval(refresh, 60000); return () => { active = false; clearInterval(timer); }; }, [project, view]);
    if (!result)
        return <p role="status">載入中…</p>;
    if (result.error)
        return <p role="alert">{result.error}</p>;
    if (!result.configured)
        return <p className="ops-empty">未設定</p>;
    if (!result.widgets.length)
        return view === 'today' ? null : <p className="ops-empty">未有數據</p>;
    return <div className={`ops-widgets ${view === 'today' ? 'ops-mini' : ''}`} style={{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))` }}>{result.widgets.map((r, i) => <WidgetCard key={i} result={r} project={project}/>)}</div>;
}
