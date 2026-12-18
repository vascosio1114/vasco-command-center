import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatSessionState } from '@/modules/chat/hooks/useChatSessionState';
import type { NormalizedMessage, Project, ProjectSession } from '@/shared/types';

vi.mock('@/shared/api', () => ({
  api: { providers: { sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }) } },
}));

const SESSION_A = 'session-a';
const SESSION_B = 'session-b';
const SCROLL_HEIGHT = 5000;
const CLIENT_HEIGHT = 500;
const BOTTOM_TOP = SCROLL_HEIGHT - CLIENT_HEIGHT;
const project: Project = { projectId: 'project-1', path: '/repo', fullPath: '/repo', displayName: 'Repo', isStarred: false };

const buildMessage = (index: number, content = `message ${index}`, sessionId = SESSION_A): NormalizedMessage => ({
  id: `m-${index}`, kind: 'text', role: index % 2 === 0 ? 'user' : 'assistant', provider: 'claude',
  sessionId, content, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
} as NormalizedMessage);

function createContainer(scrollHeight = SCROLL_HEIGHT, clientHeight = CLIENT_HEIGHT) {
  const element = document.createElement('div');
  const writes: number[] = [];
  let scrollTop = scrollHeight - clientHeight;
  Object.defineProperty(element, 'scrollHeight', { get: () => scrollHeight });
  Object.defineProperty(element, 'clientHeight', { get: () => clientHeight });
  Object.defineProperty(element, 'scrollTop', {
    get: () => scrollTop,
    set: (next: number) => { scrollTop = next; writes.push(next); },
  });
  element.getBoundingClientRect = () => ({ top: 0, bottom: clientHeight, height: clientHeight, width: 400 }) as DOMRect;
  element.getClientRects = () => [element.getBoundingClientRect()] as unknown as DOMRectList;
  return { element: element as HTMLDivElement, writes };
}

function createRafQueue() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const raf = vi.fn((cb: FrameRequestCallback) => { const id = nextId++; callbacks.set(id, cb); return id; });
  const cancelRaf = vi.fn((id: number) => { callbacks.delete(id); });
  const flushFrame = () => {
    const batch = Array.from(callbacks.values());
    callbacks.clear();
    for (const cb of batch) cb(0);
  };
  const drainFrames = () => { for (let i = 0; i < 10 && callbacks.size > 0; i += 1) flushFrame(); };
  return { raf, cancelRaf, flushFrame, drainFrames };
}

function createStore(messagesBySession: Map<string, NormalizedMessage[]>, options: { hasMore?: boolean; total?: number } = {}) {
  const slotFor = (sessionId: string) => {
    const count = messagesBySession.get(sessionId)?.length ?? 0;
    return { fetchedAt: 1, status: 'idle' as const, total: options.total ?? count, hasMore: options.hasMore ?? false, offset: count };
  };
  return {
    fetchFromServer: vi.fn(async (id: string) => slotFor(id)),
    fetchMore: vi.fn(async (id: string) => ({ slot: slotFor(id), prependedCount: 0 })),
    appendRealtime: vi.fn(),
    refreshLatestFromServer: vi.fn(async (id: string) => ({ slot: slotFor(id), applied: true, changed: false, deferred: false })),
    setActiveSession: vi.fn(),
    isStale: vi.fn(() => false),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
    getMessages: vi.fn((id: string) => messagesBySession.get(id) ?? []),
    getSessionSlot: vi.fn((id: string) => slotFor(id)),
  };
}

async function mountSession(
  messagesBySession: Map<string, NormalizedMessage[]>,
  rafQueue: ReturnType<typeof createRafQueue>,
  storeOptions?: { hasMore?: boolean; total?: number },
) {
  const store = createStore(messagesBySession, storeOptions);
  const container = createContainer();
  const session: ProjectSession = { id: SESSION_A };
  const hook = renderHook(
    ({ activeSession, isActive }: { activeSession: ProjectSession; isActive: boolean }) => useChatSessionState({
      isActive, selectedProject: project, selectedSession: activeSession, ws: null, sendMessage: vi.fn(),
      resetStreamingState: vi.fn(), statusCheckSentAtRef: { current: new Map() }, lastSeqRef: { current: new Map() },
      sessionStore: store as never,
    }),
    { initialProps: { activeSession: session, isActive: false } },
  );
  (hook.result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;
  await act(async () => { hook.rerender({ activeSession: session, isActive: true }); await vi.advanceTimersByTimeAsync(0); });
  act(() => { rafQueue.drainFrames(); });
  container.writes.length = 0;
  rafQueue.raf.mockClear();
  rafQueue.cancelRaf.mockClear();
  return { ...hook, store, container, session };
}

let rafQueue: ReturnType<typeof createRafQueue>;

beforeEach(() => {
  vi.useFakeTimers();
  rafQueue = createRafQueue();
  vi.stubGlobal('requestAnimationFrame', rafQueue.raf);
  vi.stubGlobal('cancelAnimationFrame', rafQueue.cancelRaf);
  localStorage.clear();
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('transcript stick-to-bottom', () => {
  it('treats 79 px from bottom as at-bottom and 81 px as scrolled up', async () => {
    const runCase = async (distanceFromBottom: number) => {
      const messages = new Map([[SESSION_A, [buildMessage(0)]]]);
      const ctx = await mountSession(messages, rafQueue);
      ctx.container.element.scrollTop = BOTTOM_TOP - distanceFromBottom;
      await act(async () => { await ctx.result.current.handleScroll(); });
      ctx.container.writes.length = 0;
      messages.set(SESSION_A, [...messages.get(SESSION_A)!, buildMessage(1)]);
      act(() => { ctx.rerender({ activeSession: ctx.session, isActive: true }); });
      act(() => { vi.advanceTimersByTime(200); rafQueue.flushFrame(); });
      const snapshot = { scrolledUp: ctx.result.current.isUserScrolledUp, writes: [...ctx.container.writes], scrollTop: ctx.container.element.scrollTop };
      ctx.unmount();
      return snapshot;
    };

    const near = await runCase(79);
    expect(near.scrolledUp).toBe(false);
    expect(near.writes.length).toBeGreaterThan(0);
    expect(near.writes.every((top) => top === SCROLL_HEIGHT)).toBe(true);

    const far = await runCase(81);
    expect(far.scrolledUp).toBe(true);
    expect(far.writes).toEqual([]);
    expect(far.scrollTop).toBe(BOTTOM_TOP - 81);
  });

  it('sets hasNewMessagesBelow on appended messages and streaming updates while scrolled up', async () => {
    const first = buildMessage(0);
    const streaming = buildMessage(1, 'Hello');
    const messages = new Map([[SESSION_A, [first]]]);
    const { result, rerender, container, session } = await mountSession(messages, rafQueue);

    container.element.scrollTop = BOTTOM_TOP - 81;
    await act(async () => { await result.current.handleScroll(); });
    expect(result.current.hasNewMessagesBelow).toBe(false);

    messages.set(SESSION_A, [first, streaming]);
    act(() => { rerender({ activeSession: session, isActive: true }); });
    expect(result.current.hasNewMessagesBelow).toBe(true);

    act(() => { result.current.scrollToBottomAndReset(); });
    expect(result.current.hasNewMessagesBelow).toBe(false);

    messages.set(SESSION_A, [first, { ...streaming, content: 'Hello world' }]);
    act(() => { rerender({ activeSession: session, isActive: true }); });
    expect(result.current.hasNewMessagesBelow).toBe(true);
  });

  it('clears hasNewMessagesBelow when scrolling within 80 px, resetting, or switching sessions', async () => {
    const messages = new Map([[SESSION_A, [buildMessage(0)]], [SESSION_B, [buildMessage(0, 'other', SESSION_B)]]]);
    const { result, rerender, container, session } = await mountSession(messages, rafQueue);
    const appendWhileScrolledUp = async (index: number) => {
      container.element.scrollTop = BOTTOM_TOP - 200;
      await act(async () => { await result.current.handleScroll(); });
      messages.set(SESSION_A, [...messages.get(SESSION_A)!, buildMessage(index)]);
      act(() => { rerender({ activeSession: session, isActive: true }); });
      expect(result.current.hasNewMessagesBelow).toBe(true);
    };

    await appendWhileScrolledUp(1);
    container.element.scrollTop = BOTTOM_TOP - 79;
    await act(async () => { await result.current.handleScroll(); });
    expect(result.current.isUserScrolledUp).toBe(false);
    expect(result.current.hasNewMessagesBelow).toBe(false);

    await appendWhileScrolledUp(2);
    act(() => { result.current.scrollToBottomAndReset(); });
    expect(result.current.hasNewMessagesBelow).toBe(false);

    await appendWhileScrolledUp(3);
    await act(async () => { rerender({ activeSession: { id: SESSION_B }, isActive: true }); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.hasNewMessagesBelow).toBe(false);
  });

  it('does not set hasNewMessagesBelow when prepending older history while scrolled up', async () => {
    const olderPage = [buildMessage(0), buildMessage(1)];
    const latestPage = [buildMessage(2), buildMessage(3)];
    const messages = new Map([[SESSION_A, latestPage]]);
    const { result, store, container } = await mountSession(messages, rafQueue, { hasMore: true, total: 4 });
    store.fetchMore.mockImplementation(async () => {
      messages.set(SESSION_A, [...olderPage, ...latestPage]);
      return { slot: { fetchedAt: 1, status: 'idle' as const, total: 4, hasMore: false, offset: 4 }, prependedCount: 2 };
    });

    container.element.scrollTop = 500;
    await act(async () => { await result.current.handleScroll(); });
    container.element.scrollTop = 50;
    await act(async () => { await result.current.handleScroll(); });

    expect(store.fetchMore).toHaveBeenCalledTimes(1);
    expect(result.current.chatMessages).toHaveLength(4);
    expect(result.current.isUserScrolledUp).toBe(true);
    expect(result.current.hasNewMessagesBelow).toBe(false);
  });

  it('follows a streaming reply at the bottom with at most one scroll write per frame', async () => {
    const first = buildMessage(0);
    const reply = buildMessage(1, 'He');
    const messages = new Map([[SESSION_A, [first, reply]]]);
    const { result, rerender, unmount, container, session } = await mountSession(messages, rafQueue);
    const stableScrollToBottom = result.current.scrollToBottom;

    for (const text of ['Hel', 'Hell', 'Hello']) {
      messages.set(SESSION_A, [first, { ...reply, content: text } as NormalizedMessage]);
      act(() => { rerender({ activeSession: session, isActive: true }); });
    }
    expect(rafQueue.raf).toHaveBeenCalledTimes(1);
    expect(container.writes).toEqual([]);

    act(() => { rafQueue.flushFrame(); });
    expect(container.writes).toEqual([SCROLL_HEIGHT]);
    expect(result.current.scrollToBottom).toBe(stableScrollToBottom);

    messages.set(SESSION_A, [first, { ...reply, content: 'Hello!' } as NormalizedMessage]);
    act(() => { rerender({ activeSession: session, isActive: true }); });
    const pendingFrameId = rafQueue.raf.mock.results[1]?.value;
    unmount();
    expect(rafQueue.cancelRaf).toHaveBeenCalledWith(pendingFrameId);
  });
});
