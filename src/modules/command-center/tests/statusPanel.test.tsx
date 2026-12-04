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
  const toggle = screen.getByLabelText('服務狀態', { selector: 'button' });
  expect(toggle.hidden).toBe(true);
  expect(screen.queryByRole('button', { name: '服務狀態' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收起服務狀態' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '服務狀態' })));
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(toggle.hidden).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '服務狀態' }));
  expect(screen.getByRole('complementary', { name: '服務狀態' })).toBeTruthy();
  expect(toggle.hidden).toBe(true);
});

test.each(['close button', 'Escape'])('mobile drawer restores focus after %s', async (method) => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList);
  // jsdom has no native modal implementation; emulate its open/close state.
  const { container } = render(createElement(CommandCenterStatusPanel));
  const drawer = container.querySelector('dialog')!;
  drawer.showModal = () => { drawer.open = true; };
  drawer.close = () => { drawer.open = false; };
  const toggle = screen.getByRole('button', { name: '服務狀態' });
  expect(toggle.hidden).toBe(false);
  fireEvent.click(toggle);
  const dialog = screen.getByRole('dialog');
  expect(toggle.hidden).toBe(false);
  if (method === 'Escape') fireEvent(dialog, new Event('cancel', { cancelable: true }));
  else fireEvent.click(screen.getByRole('button', { name: '收起服務狀態' }));
  await waitFor(() => expect(document.activeElement).toBe(toggle));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole('dialog')).toBeTruthy();
});
