import { act, fireEvent, render, waitFor } from '@testing-library/react';

import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import {
  WebChatDock,
  chat,
  mockDock,
  resetWebChatDockTestState,
} from './WebChatDock.test-fixtures';

describe('WebChatDock runtime lifecycle and workload', () => {
  beforeEach(resetWebChatDockTestState);

  it('passes the optimistic first turn to the window before history hydration resolves', () => {
    mockDock.mockConversation = {
      id: chat.sessionId,
      agentId: chat.agentId,
      messages: [{ role: 'user', content: 'Show this immediately', status: 'queued' }],
    };
    mockDock.mockGetChat.mockImplementation(() => new Promise(() => {}));
    const { getByTestId } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(getByTestId('chat-dialog-probe').textContent).toContain('Show this immediately');
    expect(getByTestId('chat-dialog-probe').getAttribute('data-windowed')).toBe('true');
    expect(mockDock.mockAutoLaunchCount).toBe(0);
  });

  it('atomically consumes a launch and does not replay it after restore or expansion', () => {
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: chat.sessionId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId ?? null,
      message: 'send this once',
      attachments: null,
      clientMessageId: `remote-new-chat-${chat.sessionId}`,
      dispatchState: 'retryable',
      createdAt: Date.now(),
    });

    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(mockDock.mockAutoLaunchCount).toBe(1);
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId)).toBeNull();
    expect(
      window.sessionStorage.getItem(`aglit:remote-new-chat-launch:${chat.sessionId}`)
    ).toBeNull();

    rerender(
      <WebChatDock
        chats={[{ ...chat, minimized: true }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockDock.mockAutoLaunchCount).toBe(1);

    fireEvent.click(getByRole('button', { name: 'Expand Persistent stream chat' }));
    expect(mockDock.mockAutoLaunchCount).toBe(1);
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId)).toBeNull();
    expect(
      window.sessionStorage.getItem(`aglit:remote-new-chat-launch:${chat.sessionId}`)
    ).toBeNull();
  });

  it('keeps a persisted-only launch snapshot referentially stable across rerenders', () => {
    const persistedLaunch = {
      sessionId: chat.sessionId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId ?? null,
      message: 'restore this once',
      attachments: null,
      clientMessageId: `remote-new-chat-${chat.sessionId}`,
      dispatchState: 'retryable' as const,
      createdAt: Date.now(),
    };
    window.sessionStorage.setItem(
      `aglit:remote-new-chat-launch:${chat.sessionId}`,
      JSON.stringify(persistedLaunch)
    );
    const first = useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId);
    const second = useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId);

    expect(first).toBe(second);

    const { rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    rerender(<WebChatDock chats={[{ ...chat }]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockDock.mockAutoLaunchCount).toBe(1);
  });

  it('keeps independently visible mini chats mounted for simultaneous clients', async () => {
    mockDock.mockGetChat.mockImplementation((id: string, agentId: string) =>
      Promise.resolve({
        success: true,
        conversation: { id, agentId, agentName: 'Agent', messages: [] },
      })
    );
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getAllByTestId } = render(
      <WebChatDock chats={[chat, secondChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    await waitFor(() => expect(getAllByTestId('chat-dialog-probe')).toHaveLength(2));
    expect(mockDock.mockDialogMountCount).toBe(2);
  });

  it('keeps up to 20 chat runtimes mounted without viewport virtualization', async () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalIntersectionObserver = window.IntersectionObserver;
    const observe = jest.fn();
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      disconnect = jest.fn();
      observe = observe;
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 20 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(observe).not.toHaveBeenCalled();
      expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(3);
      expect(view.container.querySelectorAll('[data-chat-runtime-mounted="true"]')).toHaveLength(
        20
      );
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('virtualizes chat runtimes only when more than 20 chats are open', async () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalIntersectionObserver = window.IntersectionObserver;
    const observed: Array<{
      callback: IntersectionObserverCallback;
      target: Element;
    }> = [];
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      disconnect = jest.fn();
      observe = (target: Element) => {
        observed.push({ callback: this.callback, target });
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 21 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(observed).toHaveLength(42);
      expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(0);

      act(() => {
        observed[2].callback(
          [{ isIntersecting: true, target: observed[2].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });

      await waitFor(() => expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(1));
      expect(
        view.container
          .querySelector('[aria-label="Persistent stream chat"]')
          ?.getAttribute('data-chat-runtime-mounted')
      ).toBe('false');
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('keeps an offscreen chat runtime mounted while it has a pending approval', async () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockDock.mockActiveSessions = {
      'session-1': { hasPendingApproval: true },
    };
    const originalIntersectionObserver = window.IntersectionObserver;
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      disconnect = jest.fn();
      observe = (target: Element) => {
        this.callback([{ isIntersecting: false, target } as IntersectionObserverEntry], this);
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      await waitFor(() => expect(view.getByTestId('chat-dialog-probe')).toBeTruthy());
      expect(
        view.container
          .querySelector('[aria-label="Persistent stream chat"]')
          ?.getAttribute('data-chat-runtime-mounted')
      ).toBe('true');
      expect(mockDock.mockGetChat).toHaveBeenCalledWith(
        'session-1',
        'agent-1',
        expect.objectContaining({ includeMessages: true }),
        'workspace-1',
        'device-1'
      );
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('rehydrates an already-open offscreen chat for approval and keeps its active continuation mounted', async () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockDock.mockGetChat.mockResolvedValue({
      success: true,
      conversation: mockDock.mockConversation,
    });
    const originalIntersectionObserver = window.IntersectionObserver;
    let observerCallback: IntersectionObserverCallback | null = null;
    let observedTarget: Element | null = null;
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
      }
      disconnect = jest.fn();
      observe = (target: Element) => {
        observedTarget = target;
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      act(() => {
        observerCallback?.(
          [{ isIntersecting: true, target: observedTarget! } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1));

      act(() => {
        observerCallback?.(
          [{ isIntersecting: false, target: observedTarget! } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      mockDock.mockActiveSessions = { 'session-1': { hasPendingApproval: true } };
      view.rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

      await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(2));
      expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();

      mockDock.mockActiveSessions = { 'session-1': { hasPendingApproval: false } };
      mockDock.mockSessionRunActive = true;
      view.rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
      expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('prefetches nearby chats without mounting them or fetching distant chats', async () => {
    mockDock.mockGetChat.mockImplementation((id: string, agentId: string) =>
      Promise.resolve({
        success: true,
        conversation: { id, agentId, agentName: 'Agent', messages: [] },
      })
    );
    const originalIntersectionObserver = window.IntersectionObserver;
    const observed: Array<{
      callback: IntersectionObserverCallback;
      target: Element;
      rootMargin: string;
    }> = [];
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin: string;
      readonly thresholds = [0];
      constructor(
        private readonly callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit
      ) {
        this.rootMargin = options?.rootMargin ?? '0px';
      }
      disconnect = jest.fn();
      observe = (target: Element) => {
        observed.push({ callback: this.callback, target, rootMargin: this.rootMargin });
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 21 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
      title: `Chat ${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(observed).toHaveLength(42);
      expect(mockDock.mockGetChat).not.toHaveBeenCalled();

      const nearby = observed.filter(entry => entry.rootMargin === '0px 1600px');
      const runtime = observed.filter(entry => entry.rootMargin === '0px 1200px');
      expect(nearby).toHaveLength(21);
      expect(runtime).toHaveLength(21);
      act(() => {
        nearby[11].callback(
          [{ isIntersecting: true, target: nearby[11].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });

      await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1));
      expect(mockDock.mockGetChat.mock.calls[0]?.[0]).toBe('session-12');
      expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(0);

      act(() => {
        nearby[11].callback(
          [{ isIntersecting: false, target: nearby[11].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
        runtime[11].callback(
          [{ isIntersecting: true, target: runtime[11].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      await waitFor(() => expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(1));
      expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('keeps hidden browser tabs cache-only until the document becomes visible', async () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(mockDock.mockGetChat).not.toHaveBeenCalled();
      expect(view.queryByTestId('chat-dialog-probe')).toBeNull();
      expect(
        view.container
          .querySelector('[aria-label="Persistent stream chat"]')
          ?.getAttribute('data-chat-runtime-mounted')
      ).toBe('false');

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      act(() => document.dispatchEvent(new Event('visibilitychange')));

      await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(view.getByTestId('chat-dialog-probe')).toBeTruthy());
    } finally {
      view.unmount();
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      }
    }
  });

  it('preserves visible runtimes among dozens of chats across repeated browser tab switches', async () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const originalIntersectionObserver = window.IntersectionObserver;
    const observed: Array<{
      callback: IntersectionObserverCallback;
      target: Element;
    }> = [];
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      disconnect = jest.fn();
      observe = (target: Element) => {
        observed.push({ callback: this.callback, target });
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 21 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      const visibleEntries = [observed[0], observed[2], observed[4]];
      const notifyVisibleChats = (isIntersecting: boolean) => {
        visibleEntries.forEach(({ callback, target }) => {
          callback(
            [{ isIntersecting, target } as IntersectionObserverEntry],
            {} as IntersectionObserver
          );
        });
      };
      act(() => notifyVisibleChats(true));
      await waitFor(() => expect(view.getAllByTestId('chat-dialog-probe')).toHaveLength(3));
      const originalDialogs = view.getAllByTestId('chat-dialog-probe');

      for (let tabSwitch = 0; tabSwitch < 3; tabSwitch += 1) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        // Exercise delivery both before React receives visibilitychange and after it.
        act(() => {
          notifyVisibleChats(false);
          document.dispatchEvent(new Event('visibilitychange'));
        });
        act(() => notifyVisibleChats(false));
        expect(view.getAllByTestId('chat-dialog-probe')).toEqual(originalDialogs);

        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        });
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        expect(view.getAllByTestId('chat-dialog-probe')).toEqual(originalDialogs);
        expect(mockDock.mockDialogMountCount).toBe(3);
        expect(mockDock.mockDialogUnmountCount).toBe(0);
        expect(observed).toHaveLength(42);
      }

      // Actual foreground scrolling must still virtualize a card that leaves the viewport.
      act(() => {
        observed[0].callback(
          [{ isIntersecting: false, target: observed[0].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });

      await waitFor(() => expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(2));
      expect(mockDock.mockDialogUnmountCount).toBe(1);
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      }
    }
  });

  it('restores the horizontal dock scroll after a refresh remount', () => {
    const first = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    const dock = first.getByRole('region', { name: 'Open chats' });
    dock.scrollLeft = 420;
    fireEvent.scroll(dock);
    expect(
      window.sessionStorage.getItem('aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai')
    ).toBe('420');

    first.unmount();
    const restored = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(restored.getByRole('region', { name: 'Open chats' }).scrollLeft).toBe(420);
  });

  it('restores saved scroll when chats appear after the dock mounts', () => {
    window.sessionStorage.setItem('aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai', '320');
    const view = render(<WebChatDock chats={[]} onClose={jest.fn()} onExpand={jest.fn()} />);
    view.rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    expect(view.getByRole('region', { name: 'Open chats' }).scrollLeft).toBe(320);
  });

  it('keeps horizontal dock scroll separate for each signed-in user', () => {
    const first = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    const firstDock = first.getByRole('region', { name: 'Open chats' });
    firstDock.scrollLeft = 420;
    fireEvent.scroll(firstDock);
    first.unmount();

    mockDock.mockAccountScopeKey = 'email:brian@aglit.ai';
    const second = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    const secondDock = second.getByRole('region', { name: 'Open chats' });
    expect(secondDock.scrollLeft).toBe(0);
    secondDock.scrollLeft = 180;
    fireEvent.scroll(secondDock);
    second.unmount();

    mockDock.mockAccountScopeKey = 'email:allen@aglit.ai';
    const restored = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(restored.getByRole('region', { name: 'Open chats' }).scrollLeft).toBe(420);
  });

  it('reveals a newly appended chat at the right edge of the dock', () => {
    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollWidth', { configurable: true, value: 760 });
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(
      <WebChatDock
        chats={[chat, { ...chat, sessionId: 'session-2', title: 'New empty chat' }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );

    expect(scrollTo).toHaveBeenCalledWith({ left: 760, behavior: 'smooth' });
  });

  it.each([
    { left: -360, right: 0, expected: 40 },
    { left: 900, right: 1260, expected: 860 },
    { left: 20, right: 380, expected: null },
  ])('reveals a selected existing chat in place: %p', bounds => {
    const second = { ...chat, deviceId: 'another-device' };
    const view = render(
      <WebChatDock chats={[chat, second]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = view.getByRole('region', { name: 'Open chats' });
    const cards = view.container.querySelectorAll<HTMLElement>('[data-chat-identity]');
    dock.scrollLeft = 400;
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    jest.spyOn(dock, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 800 } as DOMRect);
    jest
      .spyOn(cards[0], 'getBoundingClientRect')
      .mockReturnValue({ left: bounds.left, right: bounds.right } as DOMRect);
    jest
      .spyOn(cards[1], 'getBoundingClientRect')
      .mockReturnValue({ left: 1800, right: 2160 } as DOMRect);
    for (let click = 0; click < 2; click += 1) {
      const request = { identityKey: cards[0].dataset.chatIdentity! };
      mockDock.mockChatRevealRequest = request;
      view.rerender(
        <WebChatDock
          chats={[chat, second]}
          reservePendingPositions
          onClose={jest.fn()}
          onExpand={jest.fn()}
        />
      );
      expect(mockDock.mockAcknowledgeChatReveal).toHaveBeenLastCalledWith(request);
    }
    if (bounds.expected === null) expect(scrollTo).not.toHaveBeenCalled();
    else {
      expect(scrollTo).toHaveBeenCalledTimes(2);
      expect(scrollTo).toHaveBeenLastCalledWith({ left: bounds.expected, behavior: 'smooth' });
    }
    expect(mockDock.mockDialogUnmountCount).toBe(0);
    expect(Array.from(view.container.querySelectorAll('[data-chat-identity]'))).toEqual(
      Array.from(cards)
    );
  });

  it('reveals an existing chat when reopening moves it to the right edge', () => {
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat, secondChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollWidth', { configurable: true, value: 760 });
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(<WebChatDock chats={[secondChat, chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(scrollTo).toHaveBeenCalledWith({ left: 760, behavior: 'smooth' });
  });

  it('reveals an offscreen collapsed chat when restored without changing its order', () => {
    const other = { ...chat, sessionId: 'session-2' };
    const { container, rerender } = render(
      <WebChatDock
        chats={[other, { ...chat, minimized: true }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const dock = container.querySelector('section')!;
    const card = container.querySelector('[data-chat-session-id="session-1"]')!;
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    jest.spyOn(dock, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 800 } as DOMRect);
    jest
      .spyOn(card, 'getBoundingClientRect')
      .mockReturnValue({ left: 900, right: 1260 } as DOMRect);
    rerender(
      <WebChatDock
        chats={[other, { ...chat, minimized: false }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(scrollTo).toHaveBeenCalledWith({ left: 460, behavior: 'smooth' });
  });

  it('does not scroll the dock when chats are only updated or removed', () => {
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat, secondChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(
      <WebChatDock
        chats={[chat, { ...secondChat, title: 'Updated title' }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('saved layout presentation across employee selection and authorization restore', () => {
  beforeEach(resetWebChatDockTestState);
  it('keeps scroll fixed as saved windows return from route exclusion and permission checks', () => {
    const second = { ...chat, sessionId: 'session-2' };
    const third = { ...chat, sessionId: 'session-3' };
    const layout = [chat, second, third];
    const view = render(
      <WebChatDock chats={[second]} layoutChats={layout} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = view.getByRole('region', { name: 'Open chats' });
    dock.scrollLeft = 240;
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    view.rerender(
      <WebChatDock
        chats={[chat, second]}
        layoutChats={layout}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    view.rerender(
      <WebChatDock chats={layout} layoutChats={layout} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(scrollTo).not.toHaveBeenCalled();
    expect(dock.scrollLeft).toBe(240);
  });
  it('presents thirty saved window shells together before any access check completes', () => {
    const layout = Array.from({ length: 30 }, (_, index) => ({
      ...chat,
      sessionId: `restore-${index}`,
      title: `Private saved title ${index}`,
    }));
    window.sessionStorage.setItem(
      'aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai',
      '3600'
    );
    const view = render(
      <WebChatDock
        chats={[]}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const dock = view.getByRole('region', { name: 'Open chats' });
    const row = dock.firstElementChild!;
    expect(row.children).toHaveLength(30);
    expect(view.getAllByLabelText('Loading saved chat')).toHaveLength(30);
    expect(view.queryByText('Private saved title 0')).toBeNull();
    expect(view.queryByTestId('chat-dialog-probe')).toBeNull();
    expect(row.children[0].className).toContain('h-[min(480px,calc(100dvh-96px))]');
    expect(dock.scrollLeft).toBe(3600);
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    // Browser-generated clamping events during restore must not replace the old viewport.
    dock.scrollLeft = 0;
    fireEvent.scroll(dock);
    expect(
      window.sessionStorage.getItem('aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai')
    ).toBe('3600');
    view.rerender(
      <WebChatDock
        chats={[layout[10]]}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(row.children).toHaveLength(30);
    expect(view.getAllByLabelText('Loading saved chat')).toHaveLength(29);
    const firstVerifiedWindow = row.children[10];
    expect(firstVerifiedWindow.getAttribute('data-chat-identity')).toContain('restore-10');
    expect(dock.scrollLeft).toBe(3600);
    view.rerender(
      <WebChatDock chats={layout} layoutChats={layout} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(row.children).toHaveLength(30);
    expect(row.children[10]).toBe(firstVerifiedWindow);
    expect(view.queryByLabelText('Loading saved chat')).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(dock.scrollLeft).toBe(3600);
  });

  it('lets an intentional scroll replace the saved viewport while checks are pending', () => {
    window.sessionStorage.setItem(
      'aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai',
      '3600'
    );
    const layout = Array.from({ length: 30 }, (_, index) => ({
      ...chat,
      sessionId: `saved-${index}`,
    }));
    const view = render(
      <WebChatDock
        chats={[]}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const dock = view.getByRole('region', { name: 'Open chats' });
    fireEvent.wheel(dock, { deltaX: 100 });
    dock.scrollLeft = 3700;
    fireEvent.scroll(dock);
    view.rerender(
      <WebChatDock
        chats={[layout[0]]}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(dock.scrollLeft).toBe(3700);
    expect(
      window.sessionStorage.getItem('aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai')
    ).toBe('3700');
  });

  it('does not treat a later saved account snapshot as thirty new open actions', () => {
    const layout = Array.from({ length: 30 }, (_, index) => ({
      ...chat,
      sessionId: `saved-${index}`,
    }));
    const view = render(
      <WebChatDock
        chats={[chat]}
        layoutChats={[chat]}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const dock = view.getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    view.rerender(
      <WebChatDock
        chats={[layout[0]]}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(dock.firstElementChild!.children).toHaveLength(30);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('reserves pending positions without mounting their runtime, then fills the same slot', () => {
    const second = { ...chat, sessionId: 'session-2' };
    const layout = [chat, second];
    const view = render(
      <WebChatDock
        chats={[second]}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const row = view.getByRole('region', { name: 'Open chats' }).firstElementChild!;
    expect(row.children[0].getAttribute('data-pending-chat-position')).toBe('true');
    expect(row.children[0].hasAttribute('data-chat-identity')).toBe(false);
    const mountedSecond = row.children[1];
    expect(mountedSecond.getAttribute('data-chat-identity')).toContain('session-2');
    view.rerender(
      <WebChatDock
        chats={layout}
        layoutChats={layout}
        reservePendingPositions
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(row.children[1]).toBe(mountedSecond);
    expect(row.children[0].getAttribute('data-pending-chat-position')).toBeNull();
  });
  it('still reveals an explicitly opened new window with a filtered layout', () => {
    const second = { ...chat, sessionId: 'session-2' };
    const third = { ...chat, sessionId: 'session-3' };
    const view = render(
      <WebChatDock
        chats={[second]}
        layoutChats={[chat, second]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const dock = view.getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollWidth', { configurable: true, value: 900 });
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    view.rerender(
      <WebChatDock
        chats={[second, third]}
        layoutChats={[chat, second, third]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(scrollTo).toHaveBeenCalledWith({ left: 900, behavior: 'smooth' });
  });
});
