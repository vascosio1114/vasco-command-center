import { createElement } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { api } from '@/shared/api';
import { CommandCenterStatusPanel } from '@/modules/command-center/CommandCenterStatusPanel';
import { useCommandCenterData } from '@/modules/command-center/hooks/useCommandCenterData';
import { UsageTab } from '@/modules/command-center/UsageTab';

vi.mock('@/shared/api', () => ({ api: {
  providers: { authStatus: vi.fn() },
  commandCenter: { claudeStatus: vi.fn(), gx10Health: vi.fn(), usage: vi.fn(), schedules: vi.fn() },
} }));
const claude = { input: 12345, output: 2, cacheCreation: 3, cacheRead: 4 };
const codex = { input: 50, cachedInput: 10, output: 20, reasoningOutput: 5, total: 70 };
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList);
  vi.mocked(api.commandCenter.claudeStatus).mockImplementation(async () => Response.json({ state: 'signed-in' }));
  vi.mocked(api.providers.authStatus).mockImplementation(async () => Response.json({ success: true, data: { authenticated: true } }));
  vi.mocked(api.commandCenter.gx10Health).mockImplementation(async () => Response.json({ configured: false, state: 'unknown' }));
  vi.mocked(api.commandCenter.usage).mockImplementation(async () => Response.json({
    claude: { today: claude, last7Days: claude, last5Hours: claude }, codex: { today: codex, last7Days: codex, rateLimits: null },
    gx10: { configured: true, state: 'available', prompt: 1000, generation: 2000 }, gemini: { state: 'no-data' }, grok: { state: 'no-data' },
  }));
  vi.mocked(api.commandCenter.schedules).mockImplementation(async () => Response.json({ configured: true, tasks: [{
    task: 'Synthetic task', agent: 'writer', frequency: 'daily', reviewer: 'Reviewer', outputPath: 'inbox/result',
    lastRunAt: null, status: 'no-report', pendingReview: true,
  }] }));
});

test('tabs fetch on visibility, support keyboard navigation and display labelled read-only data', async () => {
  render(createElement(CommandCenterStatusPanel));
  await waitFor(() => expect(screen.getAllByText('已登入')).toHaveLength(2));
  expect(api.commandCenter.usage).not.toHaveBeenCalled();
  expect(api.commandCenter.schedules).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('tab', { name: '服務狀態' }), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: '用量' }));
  await waitFor(() => expect(screen.getAllByText('12,345')).toHaveLength(3));
  expect(screen.getAllByText('未有數據')).toHaveLength(2);
  expect(screen.getByText(/無法讀取 Pro/)).toBeTruthy();
  expect(screen.getByText('5 小時：未有數據')).toBeTruthy();
  expect(screen.getByText('每週：未有數據')).toBeTruthy();
  expect(screen.getByText(/自伺服器啟動起累計/)).toBeTruthy();
  expect(screen.getAllByText(/輸入 · 本機 log 估算/).length).toBeGreaterThan(0);
  expect(api.commandCenter.schedules).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('tab', { name: '用量' }), { key: 'End' });
  await screen.findByText('Synthetic task');
  expect(screen.getByText('等審核')).toBeTruthy();
  expect(screen.getByText('是')).toBeTruthy();
  expect(screen.getByRole('tabpanel').querySelector('button')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收起服務狀態' }));
  expect(api.commandCenter.usage).toHaveBeenCalledTimes(1);
  expect(api.commandCenter.schedules).toHaveBeenCalledTimes(1);
});

test.each([false, true])('Codex quota windows show local resets, observation time and stale status (fiveHour=%s)', async (hasFiveHour) => {
  const observedAt = new Date(Date.now() - 60000).toISOString();
  const expired = new Date(Date.now() - 1000).toISOString();
  const future = new Date(Date.now() + 86400000).toISOString();
  const localTime = new Intl.DateTimeFormat('zh-HK', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  vi.mocked(api.commandCenter.usage).mockResolvedValue(Response.json({
    claude: { today: claude, last7Days: claude, last5Hours: claude },
    codex: { today: codex, last7Days: codex, rateLimits: {
      fiveHour: hasFiveHour ? { usedPercent: 25.5, resetsAt: future, windowMinutes: 300 } : null,
      weekly: { usedPercent: 13, resetsAt: expired, windowMinutes: 10080 }, observedAt, planType: 'plus',
    } },
    gx10: { configured: false },
  }));
  render(createElement(UsageTab, { active: true }));
  await screen.findByText('每週：13%');
  expect(screen.getByText(hasFiveHour ? '5 小時：25.5%' : '5 小時：未有數據')).toBeTruthy();
  expect(screen.getAllByText(/已過重置時間，數據可能過時/)).toHaveLength(1);
  expect(screen.getByText(`重置：${localTime.format(new Date(expired))} · 已過重置時間，數據可能過時`)).toBeTruthy();
  if (hasFiveHour) expect(screen.getByText(`重置：${localTime.format(new Date(future))}`)).toBeTruthy();
  expect(screen.getByText(`資料時間：${localTime.format(new Date(observedAt))}（最近一次 Codex 回應）`)).toBeTruthy();
  expect(screen.getAllByText('12,345')).toHaveLength(3);
  expect(screen.getAllByText('70')).toHaveLength(2);
});

test('inactive reads are skipped and late responses are ignored', async () => {
  let complete!: (response: Response) => void;
  const read = vi.fn(() => new Promise<Response>((resolve) => { complete = resolve; }));
  const { result, rerender } = renderHook(({ active }) => useCommandCenterData(active, read), { initialProps: { active: false } });
  expect(read).not.toHaveBeenCalled();
  rerender({ active: true });
  rerender({ active: false });
  await act(async () => { complete(Response.json({ value: 1 })); });
  expect(result.current.data).toBeNull();
});

test('failed requests expose a generic error state', async () => {
  const read = vi.fn(async () => new Response('private', { status: 500 }));
  const { result } = renderHook(() => useCommandCenterData(true, read));
  await waitFor(() => expect(result.current.state).toBe('error'));
  expect(result.current.data).toBeNull();
});

test('unconfigured schedules show an empty state', async () => {
  vi.mocked(api.commandCenter.schedules).mockResolvedValue(Response.json({ configured: false, tasks: [] }));
  render(createElement(CommandCenterStatusPanel));
  fireEvent.click(screen.getByRole('tab', { name: '定期任務' }));
  await screen.findByText('未設定定期任務');
});
