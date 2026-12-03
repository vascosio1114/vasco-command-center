import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '@/shared/api';
import { useCommandCenterStatus } from '@/modules/command-center/hooks/useCommandCenterStatus';

vi.mock('@/shared/api', () => ({ api: { providers: { authStatus: vi.fn() }, commandCenter: { gx10Health: vi.fn(), claudeStatus: vi.fn() } } }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.commandCenter.claudeStatus).mockImplementation(async () => new Response(JSON.stringify({ state: 'signed-in' })));
});
afterEach(() => { vi.useRealTimers(); });

test('shows real auth states and hides an unconfigured GX10', async () => {
  vi.mocked(api.providers.authStatus).mockImplementation(async (provider) => new Response(JSON.stringify({ success: true, data: { authenticated: provider === 'claude' } })));
  vi.mocked(api.commandCenter.gx10Health).mockResolvedValue(new Response(JSON.stringify({ configured: false, state: 'unknown', checkedAt: null })));
  const { result } = renderHook(() => useCommandCenterStatus(true));
  await waitFor(() => expect(result.current.claude).toBe('signed-in'));
  expect(result.current.codex).toBe('signed-out');
  expect(result.current.gx10?.configured).toBe(false);
  expect(result.current.checkedAt).not.toBeNull();
});

test('failed or malformed status is unknown rather than a claimed login', async () => {
  vi.mocked(api.commandCenter.claudeStatus).mockImplementation(async () => new Response(JSON.stringify({ state: 'invalid' })));
  vi.mocked(api.providers.authStatus).mockResolvedValue(new Response(JSON.stringify({ success: false, data: { authenticated: true } })));
  vi.mocked(api.commandCenter.gx10Health).mockRejectedValue(new Error('unreachable'));
  const { result } = renderHook(() => useCommandCenterStatus(true));
  await waitFor(() => expect(result.current.claude).toBe('unknown'));
  expect(result.current.codex).toBe('unknown');
  expect(result.current.gx10).toBeNull();
});

test('closed panel makes no requests and ignores a late response after closing', async () => {
  const completions: Array<(response: Response) => void> = [];
  vi.mocked(api.commandCenter.claudeStatus).mockImplementation(() => new Promise((resolve) => { completions.push(resolve); }));
  const login = vi.mocked(api.providers.authStatus).mockImplementation(() => new Promise((resolve) => { completions.push(resolve); }));
  const health = vi.mocked(api.commandCenter.gx10Health).mockResolvedValue(new Response(JSON.stringify({ configured: false, state: 'unknown' })));
  const { result, rerender } = renderHook(({ active }) => useCommandCenterStatus(active), { initialProps: { active: false } });
  expect(login).not.toHaveBeenCalled();
  expect(health).not.toHaveBeenCalled();
  rerender({ active: true });
  rerender({ active: false });
  await act(async () => {
    completions.forEach((complete) => complete(new Response(JSON.stringify({ success: true, data: { authenticated: true } }))));
  });
  expect(result.current.checkedAt).toBeNull();
});

test('polling pauses in hidden pages and stops when the panel closes', async () => {
  vi.useFakeTimers();
  let hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  const login = vi.mocked(api.providers.authStatus).mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { authenticated: true } })));
  vi.mocked(api.commandCenter.gx10Health).mockImplementation(async () => new Response(JSON.stringify({ configured: true, state: 'offline', checkedAt: '2026-12-03T00:00:00Z' })));
  const { result, rerender } = renderHook(({ active }) => useCommandCenterStatus(active), { initialProps: { active: true } });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(result.current.gx10?.state).toBe('offline');
  expect(login).toHaveBeenCalledTimes(1);
  hidden = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(login).toHaveBeenCalledTimes(1);
  hidden = false;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
  expect(login).toHaveBeenCalledTimes(2);
  rerender({ active: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(login).toHaveBeenCalledTimes(2);
});
