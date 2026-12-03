import { createElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { CommandCenterStatusPanel } from '@/modules/command-center/CommandCenterStatusPanel';

vi.mock('@/shared/api', () => ({ api: {
  providers: { authStatus: async () => new Response(JSON.stringify({ success: true, data: { authenticated: true } })) },
  commandCenter: { claudeStatus: async () => new Response(JSON.stringify({ state: 'signed-in' })), gx10Health: async () => new Response(JSON.stringify({ configured: false, state: 'unknown' })) },
} }));

test('closing the desktop panel restores focus to the reopen control and hides unconfigured GX10', async () => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList);
  render(createElement(CommandCenterStatusPanel));
  expect(screen.queryByText('GX10')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收起服務狀態' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '服務狀態' })));
  expect(screen.queryByRole('complementary')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '服務狀態' }));
  expect(screen.getByRole('complementary', { name: '服務狀態' })).toBeTruthy();
});
