import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { ReadOnlyDetails } from '@/modules/ops/ReadOnlyDetails';
import { Today } from '@/modules/ops/Today';
import { opsApi } from '@/shared/api';

vi.mock('@/shared/api', () => ({ opsApi: {
    approvals: vi.fn(), decideApproval: vi.fn(), unappliedRoutingProposals: vi.fn(), runs: vi.fn(), run: vi.fn(),
} }));
const approval = (overrides: Record<string, unknown> = {}) => ({
    id: 'approval', kind: 'step', action: '執行研究', reason: '需要資料', amount_minor: 1234, currency: 'USD',
    project: 'Vasco', status: 'pending', effective_status: 'pending', expires_at: Date.now() + 60000, ...overrides,
});
beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(opsApi.approvals).mockResolvedValue([approval()]);
    vi.mocked(opsApi.decideApproval).mockResolvedValue({});
    vi.mocked(opsApi.unappliedRoutingProposals).mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('shows decision buttons only for pending unexpired rows', async () => {
    vi.mocked(opsApi.approvals).mockResolvedValue([
        approval(), approval({ id: 'expired', action: '過期研究', expires_at: Date.now() - 1000 }),
        approval({ id: 'approved', action: '已批研究', status: 'approved', effective_status: 'approved', decided_by: 'vasco', resolved_at: 1700000000000 }),
        approval({ id: 'rejected', action: '拒絕研究', status: 'rejected', effective_status: 'rejected' }),
        approval({ id: 'cancelled', action: '取消研究', status: 'cancelled', effective_status: 'cancelled' }),
        approval({ id: 'effective-expired', action: '伺服器已過期', effective_status: 'expired' }),
    ]);
    render(<ReadOnlyDetails/>);
    expect(await screen.findAllByRole('button', { name: '批准' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '拒絕' })).toHaveLength(1);
    const expired = screen.getByRole('heading', { name: '過期研究' }).closest('article')!;
    expect(within(expired).queryByRole('button')).toBeNull();
    expect(expired.textContent).toContain('已過期');
    expect(screen.getByRole('heading', { name: '已批研究' }).closest('article')!.textContent).toContain('vasco');
    expect(screen.getByRole('heading', { name: '執行研究' }).closest('article')!.textContent).toContain('USD 12.34');
});

it('approve calls decideApproval, disables controls in flight and reloads', async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(opsApi.decideApproval).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    vi.mocked(opsApi.approvals).mockResolvedValueOnce([approval()]).mockResolvedValueOnce([approval({ status: 'approved' })]);
    render(<ReadOnlyDetails project="vasco-os"/>);
    fireEvent.click(await screen.findByRole('button', { name: '批准' }));
    expect(opsApi.decideApproval).toHaveBeenCalledWith('approval', 'approve', undefined);
    expect((screen.getByRole('button', { name: '批准' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '拒絕' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { finish({}); });
    await waitFor(() => expect(opsApi.approvals).toHaveBeenCalledTimes(2));
    expect(opsApi.approvals).toHaveBeenLastCalledWith('vasco-os');
    expect(screen.queryByRole('button', { name: '批准' })).toBeNull();
});

it('409 shows the conflict message and reloads approvals', async () => {
    vi.mocked(opsApi.decideApproval).mockRejectedValue({ status: 409 });
    vi.mocked(opsApi.approvals).mockResolvedValueOnce([approval()]).mockResolvedValueOnce([]);
    render(<ReadOnlyDetails/>);
    fireEvent.click(await screen.findByRole('button', { name: '批准' }));
    expect((await screen.findByRole('alert')).textContent).toBe('已經處理或者已過期');
    await waitFor(() => expect(opsApi.approvals).toHaveBeenCalledTimes(2));
});

it('reject passes the optional note and reloads on success', async () => {
    render(<ReadOnlyDetails/>);
    fireEvent.click(await screen.findByRole('button', { name: '拒絕' }));
    fireEvent.change(screen.getByLabelText('拒絕原因（可留空）'), { target: { value: '暫時唔需要' } });
    fireEvent.click(screen.getByRole('button', { name: '確認拒絕' }));
    await waitFor(() => expect(opsApi.decideApproval).toHaveBeenCalledWith('approval', 'reject', '暫時唔需要'));
    await waitFor(() => expect(opsApi.approvals).toHaveBeenCalledTimes(2));
});

it('reject accepts an empty note and cancelling the form sends nothing', async () => {
    render(<ReadOnlyDetails/>);
    fireEvent.click(await screen.findByRole('button', { name: '拒絕' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(opsApi.decideApproval).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '拒絕' }));
    fireEvent.click(screen.getByRole('button', { name: '確認拒絕' }));
    await waitFor(() => expect(opsApi.decideApproval).toHaveBeenCalledWith('approval', 'reject', ''));
    await waitFor(() => expect(opsApi.approvals).toHaveBeenCalledTimes(2));
});

it('expiry countdown removes decision controls when time runs out', async () => {
    vi.useFakeTimers();
    vi.mocked(opsApi.approvals).mockResolvedValue([approval({ expires_at: Date.now() + 1000 })]);
    render(<ReadOnlyDetails/>);
    await act(async () => {});
    expect(screen.getByRole('button', { name: '批准' })).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('button', { name: '批准' })).toBeNull();
    expect(screen.getByText(/已過期/)).toBeTruthy();
});

it('routing approvals show their kind and proposal filename', async () => {
    vi.mocked(opsApi.approvals).mockResolvedValue([approval({ kind: 'routing_proposal', ref: 'routing-proposals/research.yaml' })]);
    render(<ReadOnlyDetails/>);
    expect(await screen.findByText('research.yaml')).toBeTruthy();
    expect(screen.getByText(/改路由申請/)).toBeTruthy();
});

it('alert rows show 警報 and 已知悉, omit approve/reject, and acknowledge via approve', async () => {
    vi.mocked(opsApi.approvals)
        .mockResolvedValueOnce([
            approval({ id: 'alert-pending', kind: 'alert', ref: 'alerts/disk', action: '磁碟空間警告', reason: '可用空間低於 10%' }),
            approval({ id: 'alert-ack', kind: 'alert', ref: 'alerts/old', action: '舊警報', reason: '已處理事項', status: 'approved', effective_status: 'approved' }),
        ])
        .mockResolvedValueOnce([
            approval({ id: 'alert-pending', kind: 'alert', ref: 'alerts/disk', action: '磁碟空間警告', reason: '可用空間低於 10%', status: 'approved', effective_status: 'approved' }),
            approval({ id: 'alert-ack', kind: 'alert', ref: 'alerts/old', action: '舊警報', reason: '已處理事項', status: 'approved', effective_status: 'approved' }),
        ]);
    render(<ReadOnlyDetails/>);
    const pendingCard = (await screen.findByRole('heading', { name: '磁碟空間警告' })).closest('article')!;
    expect(pendingCard.textContent).toContain('警報');
    expect(pendingCard.textContent).toContain('可用空間低於 10%');
    expect(pendingCard.textContent).toContain('未知悉');
    expect(within(pendingCard).queryByRole('button', { name: '批准' })).toBeNull();
    expect(within(pendingCard).queryByRole('button', { name: '拒絕' })).toBeNull();
    const ackCard = screen.getByRole('heading', { name: '舊警報' }).closest('article')!;
    expect(ackCard.textContent).toContain('警報');
    expect(ackCard.textContent).toContain('已知悉');
    expect(within(ackCard).queryByRole('button')).toBeNull();
    fireEvent.click(within(pendingCard).getByRole('button', { name: '已知悉' }));
    await waitFor(() => expect(opsApi.decideApproval).toHaveBeenCalledWith('alert-pending', 'approve', undefined));
    await waitFor(() => expect(opsApi.approvals).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: '已知悉' })).toBeNull();
    expect(screen.getByRole('heading', { name: '磁碟空間警告' }).closest('article')!.textContent).toContain('已知悉');
});

it('Today hides the unapplied section when the response is empty', async () => {
    await act(async () => { render(<MemoryRouter><Today projects={[]}/></MemoryRouter>); });
    expect(opsApi.unappliedRoutingProposals).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('heading', { name: '已批准、未套用嘅改路由申請' })).toBeNull();
});

it('Today lists approved unapplied proposals and explains Claude must apply them', async () => {
    const at = 1700000000000;
    vi.mocked(opsApi.unappliedRoutingProposals).mockResolvedValue([
        { id: 'proposal', ref: 'routing-proposals/research.yaml', action: '更改研究路由', decided_by: 'vasco', resolved_at: at },
    ]);
    render(<MemoryRouter><Today projects={[]}/></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: '已批准、未套用嘅改路由申請' })).toBeTruthy();
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('routing-proposals/research.yaml');
    expect(row.textContent).toContain('更改研究路由'); expect(row.textContent).toContain('vasco');
    expect(row.textContent).toContain(new Date(at).toLocaleString('zh-HK'));
    expect(screen.getByText('Claude 仲要將呢啲申請套用到 routing.yaml。')).toBeTruthy();
});

it('run detail displays each step diagnostic and the run error', async () => {
    vi.mocked(opsApi.runs).mockResolvedValue([{ id: 'run', status: 'failed', created_at: 1700000000000 }]);
    vi.mocked(opsApi.run).mockResolvedValue({ error_code: 'runner_interrupted', logs: [], steps: [
        { step_key: 'research', attempt: 2, status: 'failed', exit_code: 1, error_code: 'dispatch_failed', dispatch_id: 'dispatch-123' },
    ] });
    render(<ReadOnlyDetails project="vasco-os" automation="check"/>);
    fireEvent.click(await screen.findByRole('button'));
    expect(await screen.findByText('執行錯誤：runner_interrupted')).toBeTruthy();
    const step = screen.getByRole('listitem').textContent;
    for (const text of ['嘗試 #2', '狀態：failed', 'exit_code：1', 'error_code：dispatch_failed', 'dispatch_id：dispatch-123'])
        expect(step).toContain(text);
});
