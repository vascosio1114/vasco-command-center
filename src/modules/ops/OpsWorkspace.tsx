import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { opsApi } from '@/shared/api';
import type { OpsProject, Project, ProjectSession } from '@/shared/types';
import { ProjectTree } from '@/modules/ops/ProjectTree';
import { Today, AutomationRow } from '@/modules/ops/Today';
import { Widgets } from '@/modules/ops/Widgets';
import { ReadOnlyDetails } from '@/modules/ops/ReadOnlyDetails';
import '@/modules/ops/ops.css';
/** Used by ProjectWorkspaceShell, consuming its existing session state and navigation callbacks. */
export function OpsWorkspace({ cloudProjects, onSession, onLoadMore }: {
    cloudProjects: Project[];
    onSession: (session: ProjectSession, project: Project) => void;
    onLoadMore: (id: string) => void;
}) {
    const location = useLocation();
    const [, , view = 'today', projectId, automationId] = location.pathname.split('/');
    const bare = new URLSearchParams(location.search).get('chrome') === '0' && view === 'dashboard';
    // Ops metadata is independent of the existing project/session cache.
    const [projects, setProjects] = useState<OpsProject[] | null>(null);
    // Transport errors must remain visible and never fabricate project data.
    const [error, setError] = useState('');
    // Narrow-screen navigation uses a focus-contained drawer.
    const [drawer, setDrawer] = useState(false);
    const aside = useRef<HTMLElement>(null);
    const menu = useRef<HTMLButtonElement>(null);
    useEffect(() => { let active = true; const refresh = () => opsApi.projects().then(p => { if (active) {
        setProjects(p);
        setError('');
    } }).catch(() => { if (active)
        setError('未能載入營運資料'); }); void refresh(); const timer = setInterval(refresh, 60000); return () => { active = false; clearInterval(timer); }; }, []);
    useEffect(() => { if (drawer)
        aside.current?.querySelector<HTMLElement>('button')?.focus(); }, [drawer]);
    const close = () => { setDrawer(false); menu.current?.focus(); };
    const project = projects?.find(p => p.id === projectId);
    const cloud = cloudProjects.find(p => p.projectId === project?.cloudId);
    const reorder = async (ids: string[]) => { try {
        await opsApi.reorder(ids);
        setProjects(current => ids.map((id, i) => ({ ...current!.find(p => p.id === id)!, sort_order: i })));
    }
    catch {
        setError('未能儲存次序');
    } };
    return <div className={`ops-workspace ${drawer ? 'ops-drawer-open' : ''}`}>
    {!bare && <header className="ops-top"><button className="ops-menu" ref={menu} aria-label="開啟項目樹" aria-expanded={drawer} onClick={() => setDrawer(true)}>☰</button><Link className="ops-brand" to="/ops"><img src="/logo-64.png" alt="" aria-hidden="true" width={28} height={28} /><strong>Vasco</strong></Link><nav aria-label="工作模式"><Link to="/">對話</Link> ↔ <Link aria-current="page" to="/ops">營運</Link></nav></header>}
    <div className="ops-layout">{!bare && <><button className="ops-scrim" aria-label="關閉項目樹" onClick={close}/><aside ref={aside} aria-label="項目導覽" onKeyDown={e => { if (e.key === 'Escape')
        close(); if (drawer && e.key === 'Tab') {
        const items = Array.from(aside.current!.querySelectorAll<HTMLElement>('button,a,[tabindex="0"]'));
        if (e.shiftKey && document.activeElement === items[0]) {
            e.preventDefault();
            items.at(-1)?.focus();
        }
        else if (!e.shiftKey && document.activeElement === items.at(-1)) {
            e.preventDefault();
            items[0]?.focus();
        }
    } }}><button className="ops-close" onClick={close}>關閉 ✕</button><Link className="ops-today-link" to="/ops" onClick={close}>今日</Link><ProjectTree cloudProjects={cloudProjects} onSession={onSession} onLoadMore={onLoadMore} projects={projects || []} onReorder={ids => void reorder(ids)} onNavigate={close}/></aside></>}
    <main>{error && <p role="alert">{error}</p>}{!projects ? <p role="status">載入中…</p> : view === 'today' ? <Today projects={projects}/> : view === 'wall' ? <><h1>牆模式</h1><p>下一階段</p></> : view === 'approvals' ? <ReadOnlyDetails key={projectId || 'all'} project={projectId}/> : !project ? <p>找不到項目</p> : <><h1>{project.name} · {{ dashboard: '儀表板', automations: '自動化', chats: '對話' }[view]}</h1>{view === 'dashboard' ? <>{project.config?.dashboard?.new_window !== false && <Link className="ops-new-window" target="_blank" rel="noopener noreferrer" to={`/ops/dashboard/${project.id}?chrome=0`}>⧉ 新視窗</Link>}<Widgets key={project.id} project={project.id} view="dashboard" columns={project.config?.dashboard?.layout?.columns || 4}/></> : view === 'automations' ? <>{project.error ? <p role="alert">{project.error}</p> : !project.config ? <p>未設定</p> : !project.automations.length ? <p>未有數據</p> : project.automations.filter(a => !automationId || a.id === automationId).map(a => <AutomationRow key={a.id} automation={a} project={project}/>)}{automationId && <ReadOnlyDetails key={`${project.id}:${automationId}`} project={project.id} automation={automationId}/>}</> : view === 'chats' ? <div className="vasco-chats">{!cloud?.sessions?.length ? <p>未有數據</p> : cloud.sessions.map(s => <button className="ops-session" key={s.id} onClick={() => onSession(s, cloud)}><span>{s.provider || s.__provider || '◇'}</span><strong>{s.summary || s.title || s.name || '對話'}</strong><small>{s.messageCount ?? 0} 則 · {s.lastActivity ? new Date(s.lastActivity).toLocaleDateString('zh-HK') : ''}</small></button>)}{cloud?.sessionMeta?.hasMore && <button onClick={() => onLoadMore(cloud.projectId)}>載入更多</button>}</div> : <p>找不到畫面</p>}</>}</main></div>
  </div>;
}
