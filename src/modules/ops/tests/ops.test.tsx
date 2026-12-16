import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { OpsBadges, ProjectTree } from '@/modules/ops/ProjectTree';
import { WidgetCard } from '@/modules/ops/Widgets';
import { Today } from '@/modules/ops/Today';
import type { OpsProject } from '@/shared/types';
vi.mock('@/shared/api', () => ({ opsApi: { unappliedRoutingProposals: async () => [], widgets: async () => ({ configured: true, widgets: [] }) } }));
afterEach(cleanup);
const project = (id: string, extra: Partial<OpsProject> = {}): OpsProject => ({ id, cloudId: id, name: id, color: '#718c76', sort_order: 0, running: 0, failed: 0, pending: 0, activeToday: false, config: null, automations: [], usage: null, ...extra });
describe('ops workspace', () => {
    it('hides zero badges', () => { const { container } = render(<OpsBadges project={project('one')}/>); expect(container.textContent).toBe(''); });
    it('renders nonzero badges with labels', () => { render(<OpsBadges project={project('one', { running: 1, failed: 2, pending: 3 })}/>); expect(screen.getByTitle('失敗').textContent).toBe('⚠2'); });
    it('orders today failed, running, tree order and collapses idle groups', () => {
        const { container } = render(<MemoryRouter><Today projects={[project('idle', { sort_order: 0 }), project('running', { running: 1, activeToday: true, sort_order: 1 }), project('failed', { failed: 1, activeToday: true, sort_order: 2 })]}/></MemoryRouter>);
        const groups = container.querySelectorAll('.ops-group');
        expect(groups[0].textContent).toContain('failed');
        expect(groups[1].textContent).toContain('running');
        expect(groups[2].hasAttribute('open')).toBe(false);
        expect(screen.getByText('idle · 今日冇活動')).toBeTruthy();
    });
    it('renders empty and safe query error states', () => {
        const { rerender } = render(<WidgetCard project="one" result={{ widget: { type: 'metric', title: 'Metric', query: 'count' }, rows: [] }}/>);
        expect(screen.getByText('未有數據')).toBeTruthy();
        rerender(<WidgetCard project="one" result={{ widget: { type: 'metric', title: 'Metric' }, error: 'Query rejected (trace)' }}/>);
        expect(screen.getByRole('alert').textContent).toContain('trace');
    });
    it('supports expansion, roving focus and Alt reorder', () => {
        localStorage.clear();
        const reorder = vi.fn();
        render(<MemoryRouter><ProjectTree projects={[project('one'), project('two')]} onReorder={reorder} onNavigate={() => { }}/></MemoryRouter>);
        const first = screen.getAllByRole('treeitem')[0];
        first.focus();
        fireEvent.keyDown(first, { key: 'ArrowRight' });
        expect(screen.getAllByRole('treeitem')).toHaveLength(6);
        fireEvent.keyDown(first, { key: 'ArrowDown' });
        expect(document.activeElement?.textContent).toContain('對話');
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(first);
        fireEvent.keyDown(first, { key: 'ArrowDown', altKey: true });
        expect(reorder).toHaveBeenCalledWith(['two', 'one']);
    });
});
