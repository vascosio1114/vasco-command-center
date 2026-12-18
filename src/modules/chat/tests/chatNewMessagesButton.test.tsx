import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ScrollToLatestButton } from '@/modules/chat/ChatInterface';

describe('ScrollToLatestButton', () => {
  it('is hidden when the user is not scrolled up', () => {
    const { container, rerender } = render(
      <ScrollToLatestButton
        isUserScrolledUp={false}
        hasNewMessagesBelow={false}
        hasMessages
        onClick={vi.fn()}
        label="Scroll to bottom"
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <ScrollToLatestButton
        isUserScrolledUp={false}
        hasNewMessagesBelow
        hasMessages
        onClick={vi.fn()}
        label="Scroll to bottom"
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is hidden when there are no messages', () => {
    const { container } = render(
      <ScrollToLatestButton
        isUserScrolledUp
        hasNewMessagesBelow
        hasMessages={false}
        onClick={vi.fn()}
        label="Scroll to bottom"
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders the round arrow button when scrolled up without new messages', () => {
    render(
      <ScrollToLatestButton
        isUserScrolledUp
        hasNewMessagesBelow={false}
        hasMessages
        onClick={vi.fn()}
        label="Scroll to bottom"
      />,
    );
    const button = screen.getByRole('button', { name: 'Scroll to bottom' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.textContent).toBe('');
    expect(screen.queryByRole('button', { name: '跳到最新訊息' })).toBeNull();
  });

  it('renders the new-messages pill when scrolled up with new messages below', () => {
    render(
      <ScrollToLatestButton
        isUserScrolledUp
        hasNewMessagesBelow
        hasMessages
        onClick={vi.fn()}
        label="Scroll to bottom"
      />,
    );
    const button = screen.getByRole('button', { name: '跳到最新訊息' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.textContent).toContain('新訊息');
    expect(button.parentElement?.getAttribute('aria-live')).toBe('polite');
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('calls onClick once when clicked', () => {
    const onClick = vi.fn();
    render(
      <ScrollToLatestButton
        isUserScrolledUp
        hasNewMessagesBelow
        hasMessages
        onClick={onClick}
        label="Scroll to bottom"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '跳到最新訊息' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
