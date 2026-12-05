import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import type { OpsProject, Project, ProjectSession } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
/** Used by the ops tree and tests; zero badges are absent from the accessibility tree too. */
export function OpsBadges({ project: p }: {
    project: Pick<OpsProject, 'running' | 'failed' | 'pending'>;
}) {
    return <span className="ops-badges">{p.running > 0 && <span title="跑緊">●{p.running}</span>}{p.failed > 0 && <span title="失敗">⚠{p.failed}</span>}{p.pending > 0 && <span title="待審批">✋{p.pending}</span>}</span>;
}
/** Used by OpsWorkspace; session leaves consume the workspace's existing cache and selection callback. */
export function ProjectTree({ projects, onReorder, onNavigate, cloudProjects = [], onSession, onLoadMore }: {
    projects: OpsProject[];
    onReorder: (ids: string[]) => void;
    onNavigate: () => void;
    cloudProjects?: Project[];
    onSession?: (session: ProjectSession, project: Project) => void;
    onLoadMore?: (id: string) => void;
}) {
    const navigate = useNavigate();
    const location = useLocation();
    const tree = useRef<HTMLDivElement>(null);
    // Expansion is a device preference; blocked storage leaves it in memory.
    const [expanded, setExpanded] = useState<string[]>(() => { try {
        const value = JSON.parse(localStorage.getItem('vasco.ops.expanded') || '[]');
        return Array.isArray(value) ? value.filter(x => typeof x === 'string') : [];
    }
    catch {
        return [];
    } });
    // Focus and selection are separate: arrows never navigate the content pane.
    const [focus, setFocus] = useState('');
    const toggle = (id: string) => setExpanded(current => { const next = current.includes(id) ? current.filter(x => x !== id) : [...current, id]; try {
        localStorage.setItem('vasco.ops.expanded', JSON.stringify(next));
    }
    catch { /* Storage is optional. */ } return next; });
    const reorder = (source: string, target: string, after: boolean) => { if (source === target)
        return; const ids = projects.map(p => p.id).filter(id => id !== source); if (!projects.some(p => p.id === source) || !ids.includes(target))
        return; ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, source); onReorder(ids); };
    const nodes: Array<{
        key: string;
        project: string;
        parent?: string;
        level: number;
        folder?: boolean;
        branch?: boolean;
        label: ReactNode;
        activate: () => void;
        selected?: boolean;
    }> = [];
    for (const p of projects) {
        nodes.push({ key: p.id, project: p.id, level: 1, folder: true, branch: true, label: <><Folder size={16}/><i style={{ background: p.color }}/><span className="ops-label">{p.name}</span><OpsBadges project={p}/></>, activate: () => toggle(p.id) });
        if (!expanded.includes(p.id))
            continue;
        for (const [view, label] of [['chats', '對話'], ['automations', '自動化'], ['dashboard', '儀表板'], ['approvals', '審批']]) {
            const key = `${p.id}:${view}`;
            const branch = view === 'chats' || view === 'automations';
            const url = `/ops/${view}/${p.id}`;
            nodes.push({ key, project: p.id, parent: p.id, level: 2, branch, label: <><span className="ops-label">{label}</span>{view === 'approvals' && p.pending > 0 && <span>{p.pending}</span>}</>, selected: location.pathname === url, activate: () => { if (branch && !expanded.includes(key))
                    toggle(key); navigate(url); onNavigate(); } });
            if (!expanded.includes(key))
                continue;
            if (view === 'automations')
                for (const a of p.automations)
                    nodes.push({ key: `${key}:${a.id}`, project: p.id, parent: key, level: 3, label: <><span className="ops-label">{a.name}</span><small>{a.status === 'failed' ? '⚠' : a.status === 'running' ? '●' : ''}</small></>, selected: location.pathname === `${url}/${a.id}`, activate: () => { navigate(`${url}/${a.id}`); onNavigate(); } });
            if (view === 'chats') {
                const cloud = cloudProjects.find(c => c.projectId === p.cloudId);
                for (const s of cloud?.sessions || [])
                    nodes.push({ key: `${key}:${s.id}`, project: p.id, parent: key, level: 3, label: <><LLMProviderLogo provider={s.provider || s.__provider || 'claude'} className="h-4 w-4"/><span className="ops-label">{s.summary || s.title || s.name || '對話'}</span><small>{s.messageCount ?? 0}</small></>, activate: () => { onSession?.(s, cloud!); onNavigate(); } });
                if (cloud?.sessionMeta?.hasMore)
                    nodes.push({ key: `${key}:more`, project: p.id, parent: key, level: 3, label: '載入更多', activate: () => onLoadMore?.(cloud.projectId) });
            }
        }
    }
    const focusKey = nodes.some(n => n.key === focus) ? focus : nodes[0]?.key;
    const focusNode = (key?: string) => { if (key)
        Array.from(tree.current!.querySelectorAll<HTMLElement>('[role=treeitem]')).find(n => n.dataset.key === key)?.focus(); };
    return <><div className="ops-tree-label">項目 <small>拖拉排序 · Alt ↑ ↓</small></div><div ref={tree} role="tree" aria-label="項目與工作" onKeyDown={event => {
            const item = (event.target as HTMLElement).closest<HTMLElement>('[role=treeitem]');
            if (!item)
                return;
            const index = nodes.findIndex(n => n.key === item.dataset.key), node = nodes[index];
            let next: string | undefined;
            if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key) && node.folder) {
                const target = projects[projects.findIndex(p => p.id === node.project) + (event.key === 'ArrowUp' ? -1 : 1)];
                if (target)
                    reorder(node.project, target.id, event.key === 'ArrowDown');
            }
            else if (event.key === 'ArrowDown')
                next = nodes[index + 1]?.key;
            else if (event.key === 'ArrowUp')
                next = nodes[index - 1]?.key;
            else if (event.key === 'Home')
                next = nodes[0]?.key;
            else if (event.key === 'End')
                next = nodes.at(-1)?.key;
            else if (event.key === 'ArrowRight') {
                if (node.branch && !expanded.includes(node.key))
                    toggle(node.key);
                else if (node.branch)
                    next = nodes[index + 1]?.key;
            }
            else if (event.key === 'ArrowLeft') {
                if (node.branch && expanded.includes(node.key))
                    toggle(node.key);
                else
                    next = node.parent;
            }
            else if (['Enter', ' '].includes(event.key))
                node.activate();
            else
                return;
            event.preventDefault();
            focusNode(next);
        }}>{nodes.map(node => <div key={node.key} role="treeitem" aria-level={node.level} aria-expanded={node.branch ? expanded.includes(node.key) : undefined} aria-selected={!!node.selected} tabIndex={focusKey === node.key ? 0 : -1} data-key={node.key} className="ops-tree-row" style={{ paddingLeft: 8 + (node.level - 1) * 20 }} draggable={node.folder || undefined} onFocus={() => setFocus(node.key)} onClick={node.activate} onDragStart={e => { if (node.folder)
        e.dataTransfer.setData('text/plain', node.project); }} onDragOver={e => { if (node.folder)
        e.preventDefault(); }} onDrop={e => { if (!node.folder)
        return; e.preventDefault(); reorder(e.dataTransfer.getData('text/plain'), node.project, e.clientY > e.currentTarget.getBoundingClientRect().top + 22); }}>{node.branch && <span onClick={e => { e.stopPropagation(); toggle(node.key); }} aria-hidden="true">{expanded.includes(node.key) ? '⌄' : '›'}</span>}{node.label}</div>)}</div><nav className="ops-pinned"><Link to="/ops/approvals" onClick={onNavigate}>✋ 全部審批</Link><Link to="/ops/wall" onClick={onNavigate}>▦ 牆模式 ↗</Link></nav></>;
}
