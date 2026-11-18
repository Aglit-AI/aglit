import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WebChatDock } from './WebChatDock';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import type { PendingRemoteNewChatLaunch } from '../../../stores/remoteNewChatLaunchStore';

let mockTaskMetadata: unknown;
let mockDocumentVisible = true;
let mockWarmHistory = false;
let mockWarmInvalidation = 0;
let mockPendingLaunch: PendingRemoteNewChatLaunch | null = null;
const mockWarmSubscribers = new Set<() => void>();
const mockRead = jest.fn();
const mockRemove = jest.fn();
const mockUpdate = jest.fn();
const mockViewedUpdate = jest.fn((_chat: unknown, enabled: boolean) =>
  enabled ? { viewed: false } : null);
const mockDockState = {
  accountScopeKey: 'email:allen@aglit.ai',
  openChat: jest.fn(), updateChat: jest.fn(), removeAutomaticChat: mockRemove,
  viewChatUpdate: jest.fn(), acknowledgeChatReveal: jest.fn(),
};
jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: Object.assign((select: any) => select(mockDockState), { getState: () => mockDockState }),
  miniChatIdentityKey: (chat: any) => chat.sessionId,
  resolveMiniChatTitle: () => ({ title: 'Task chat', hasExplicitTitle: true }),
}));
jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskMetadata: () => ({ data: mockTaskMetadata }),
}));
jest.mock('@tanstack/react-query', () => ({ useQuery: () => ({}) }));
jest.mock('../../../generated/tool-client', () => ({ p1_systemTools: {} }));
jest.mock('../../../api/runtime-api', () => ({ getRuntimeAPI: () => ({ getChat: mockRead }) }));
jest.mock('../../../api/customer-host-transport', () => ({ customerHostChatDeviceMatches: () => true }));
jest.mock('../../../utils/chatRouteSessionRead', () => ({
  warmChatHistorySnapshot: () => mockWarmHistory ? {} : null,
}));
jest.mock('../../../utils/warmChatRead', () => ({
  subscribeWarmChatReads: (listener: () => void) => {
    mockWarmSubscribers.add(listener);
    return () => mockWarmSubscribers.delete(listener);
  },
  warmChatReadRevision: () => 0,
  warmChatReadInvalidation: () => mockWarmInvalidation, revokeWarmChatRead: jest.fn(),
}));
jest.mock('../../../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: (select: any) => select({ cacheEpoch: 0 }),
}));
jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSessionStore: (select: any) => select({ sessions: {} }),
}));
jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: (select: any) => select({ agents: [] }),
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (select: any) => select({ activeSessions: {} }),
  deriveSessionActivityState: () => ({ isRunActive: false }),
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: Object.assign((select: any) => select({ conversations: {} }), {
    getState: () => ({
      getConversation: () => null, updateConversation: mockUpdate,
      markConversationHydrated: jest.fn(),
    }),
  }),
  selectScopedConversation: () => null,
  scopedConversationKey: (id: string) => id,
}));
jest.mock('../../../stores/remoteNewChatLaunchStore', () => ({
  useRemoteNewChatLaunchStore: Object.assign(
    (select: any) => select({ pendingBySessionId: {}, peekLaunch: () => mockPendingLaunch }),
    { getState: () => ({ peekLaunch: () => mockPendingLaunch, clearLaunch: jest.fn() }) }
  ),
  matchesRemoteNewChatLaunchScope: (launch: PendingRemoteNewChatLaunch | null) => launch !== null,
  getRetryableLaunchDraft: () => '',
}));
jest.mock('../../../hooks/useChatViewedUpdate', () => ({
  useChatViewedUpdate: (chat: unknown, enabled: boolean) => mockViewedUpdate(chat, enabled),
}));

jest.mock('../../../constants/responsiveLayout', () => ({ isFloatingChatViewport: () => true }));
jest.mock('../live-stream/useAssignedStreamDevices', () => ({
  useAssignedStreamDevices: () => ({ participants: [] }),
}));
jest.mock('../dialog/ChatDialog', () => ({ ChatDialog: () => <div>Loaded conversation</div> }));
jest.mock('../live-stream/CollapsedStreamPreview', () => ({ CollapsedStreamPreview: () => null }));
jest.mock('./CompactChatHeader', () => ({
  CompactChatHeader: ({ attention, onRestore }: { attention: string | null; onRestore?: () => void }) =>
    <header
      data-attention={attention}
      role={onRestore ? 'button' : undefined}
      aria-label={onRestore ? 'Restore chat' : undefined}
      onClick={onRestore}
    >Task chat</header>,
}));
jest.mock('./miniChatNavigation', () => ({ selectMiniChatDesktop: jest.fn() }));

const chat: MiniChatDescriptor = {
  sessionId: 'session', employeeId: 'employee', deviceId: 'device', taskId: 'task',
  title: 'Task chat', participants: [], openReason: 'attention',
};

it('refreshes unread attention for a minimized chat without loading its transcript', () => {
  const minimizedChat = { ...chat, minimized: true, openReason: 'explicit' as const };
  render(<WebChatDock chats={[minimizedChat]} onClose={jest.fn()} onExpand={jest.fn()} />);
  expect(mockViewedUpdate).toHaveBeenCalledWith(minimizedChat, true);
  expect(screen.getByText('Task chat').getAttribute('data-attention')).toBe('reply');
  expect(mockRead).not.toHaveBeenCalled();
});

it('clears the dark border and acknowledges the reply once when restoring a minimized chat', async () => {
  const item = { ...chat, minimized: true, openReason: 'explicit' as const };
  const props = { onClose: jest.fn(), onExpand: jest.fn() };
  const view = render(<WebChatDock {...props} chats={[item]} />);
  const card = screen.getByRole('article', { name: 'Task chat' });
  expect(card.classList.contains('border-neutral-950')).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'Restore chat' }));
  expect(mockDockState.viewChatUpdate).toHaveBeenCalledTimes(1);
  expect(mockDockState.viewChatUpdate).toHaveBeenCalledWith(item);

  view.rerender(<WebChatDock {...props} chats={[{ ...item, minimized: false }]} />);
  await act(async () => observers.filter(observer => !observer.disconnected && observer.targets.length).forEach(observer =>
    observer.callback(
      [{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
      {} as IntersectionObserver
    )));
  expect(card.classList.contains('border-neutral-950')).toBe(false);
});

it('keeps saved positions visible and offers retry after a failed authorization read', () => {
  const retry = jest.fn();
  const props = { chats: [], layoutChats: [chat], reservePendingPositions: true,
    onClose: jest.fn(), onExpand: jest.fn(), onRetryRestore: retry };
  const view = render(<WebChatDock {...props} restoringSavedChats />);
  expect(screen.getByLabelText('Loading saved chat')).toBeTruthy();
  expect(screen.queryByText('Loaded conversation')).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  view.rerender(<WebChatDock {...props} restoringSavedChats={false} />);
  expect(screen.getByLabelText('Saved chat unavailable')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry opening saved chats' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(mockRead).not.toHaveBeenCalled();
});
const observers: Array<{ callback: IntersectionObserverCallback; targets: Element[]; disconnected: boolean }> = [];
const originalObserver = window.IntersectionObserver;
const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
beforeEach(() => {
  jest.clearAllMocks();
  mockTaskMetadata = undefined;
  mockWarmHistory = false;
  mockWarmInvalidation = 0;
  mockPendingLaunch = null;
  mockDocumentVisible = true;
  observers.length = 0;
  window.IntersectionObserver = class {
    record: typeof observers[number];
    constructor(callback: IntersectionObserverCallback) {
      this.record = { callback, targets: [], disconnected: false };
      observers.push(this.record);
    }
    observe(target: Element) { this.record.targets.push(target); }
    disconnect() { this.record.disconnected = true; }
    unobserve() {}
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;
  mockRead.mockResolvedValue({
    success: true,
    conversation: { id: 'session', employeeId: 'employee', messages: [], sessionContext: { deviceId: 'device' } },
  });
});
afterEach(() => {
  window.IntersectionObserver = originalObserver;
  if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
  else delete (document as unknown as Record<string, unknown>).visibilityState;
});

it('starts loading an automatic task chat after delayed participant metadata reveals its card', async () => {
  const props = { chats: [chat], onClose: jest.fn(), onExpand: jest.fn() };
  const view = render(<WebChatDock {...props} />);
  expect(screen.queryByText('Task chat')).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  mockTaskMetadata = { participantEmails: ['allen@aglit.ai'], title: 'Task chat' };
  view.rerender(<WebChatDock {...props} chats={[{ ...chat }]} />);
  expect(screen.queryByText('Loaded conversation')).toBeNull();
  const active = observers.filter(observer => !observer.disconnected && observer.targets.length);
  expect(active).toHaveLength(1);
  act(() => active.forEach(observer => observer.callback(
    [{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
    {} as IntersectionObserver
  )));
  await waitFor(() => expect(screen.getByText('Loaded conversation')).toBeTruthy());
  expect(mockRead).toHaveBeenCalledTimes(1);
  expect(mockRead).toHaveBeenCalledWith(
    'session', 'employee',
    expect.objectContaining({ includeMessages: true, includeToolExecutions: true }),
    'device', { revalidateAuthorization: true, timeoutMs: 15_000 }
  );
  expect(mockUpdate).toHaveBeenCalled();
  const transcript = screen.getByText('Loaded conversation');
  view.rerender(<WebChatDock {...props} chats={[{ ...chat, title: 'Updated title' }]} />);
  expect(screen.getByText('Loaded conversation')).toBe(transcript);
  expect(screen.queryByText('Loading chat…')).toBeNull();
  expect(mockRead).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(active.every(observer => observer.disconnected)).toBe(true);
});

it('reattaches visibility observers when a background-loaded page becomes visible', async () => {
  mockDocumentVisible = false;
  const props = { chats: [{ ...chat, openReason: 'explicit' as const }], onClose: jest.fn(), onExpand: jest.fn() };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => mockDocumentVisible ? 'visible' : 'hidden' });
  const view = render(<WebChatDock {...props} />);
  const initial = observers.filter(observer => !observer.disconnected && observer.targets.length);
  expect(initial).toHaveLength(1);
  act(() => initial.forEach(observer => observer.callback(
    [{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
    {} as IntersectionObserver
  )));
  expect(mockRead).not.toHaveBeenCalled();
  act(() => {
    mockDocumentVisible = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const active = observers.filter(observer => !observer.disconnected && observer.targets.length);
  expect(active).toHaveLength(1);
  // The shared observer reobserves its cards on visibilitychange; browsers
  // deliver a fresh initial entry even when the intersection is unchanged.
  act(() => active.forEach(observer => observer.callback(
    [{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
    {} as IntersectionObserver
  )));
  await waitFor(() => expect(screen.getByText('Loaded conversation')).toBeTruthy());
  expect(mockRead).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('keeps another requester’s automatic task hidden without loading its history', () => {
  mockTaskMetadata = { participantEmails: ['someone@aglit.ai'] };
  const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
  expect(screen.queryByText('Task chat')).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockRemove).toHaveBeenCalledWith(chat);
  view.unmount();
});

it('preserves the dock position when a saved chat arrives or reorders without an explicit reveal', () => {
  const first = { ...chat, openReason: 'explicit' as const };
  const second = { ...first, sessionId: 'second' };
  const props = { onClose: jest.fn(), onExpand: jest.fn() };
  const view = render(<WebChatDock {...props} chats={[first]} />);
  const dock = screen.getByRole('region', { name: 'Open chats' });
  const scrollTo = jest.fn();
  Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
  Object.defineProperty(dock, 'scrollWidth', { configurable: true, value: 1500 });
  dock.scrollLeft = 120;
  view.rerender(<WebChatDock {...props} chats={[first, second]} />);
  expect(scrollTo).not.toHaveBeenCalled();
  expect(dock.scrollLeft).toBe(120);
  view.rerender(<WebChatDock {...props} chats={[second, first]} />);
  expect(scrollTo).not.toHaveBeenCalled();
  expect(dock.scrollLeft).toBe(120);
  view.unmount();
});

it('retains a loaded transcript while its previously warm transport is revalidated', async () => {
  mockWarmHistory = true;
  mockRead.mockImplementation(() => new Promise(() => {}));
  const item = { ...chat, openReason: 'explicit' as const };
  const props = { onClose: jest.fn(), onExpand: jest.fn() };
  const view = render(<WebChatDock {...props} chats={[item]} />);
  act(() => observers.filter(observer => !observer.disconnected && observer.targets.length).forEach(observer =>
    observer.callback(
      [{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
      {} as IntersectionObserver
    )));
  const transcript = screen.getByText('Loaded conversation');
  expect(mockRead).not.toHaveBeenCalled();
  mockWarmHistory = false;
  view.rerender(<WebChatDock {...props} chats={[{ ...item }]} />);
  await waitFor(() => expect(mockRead).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Loaded conversation')).toBe(transcript);

  mockWarmInvalidation++;
  view.rerender(<WebChatDock {...props} chats={[{ ...item }]} />);
  expect(screen.queryByText('Loaded conversation')).toBeNull();
});

it('keeps a visible transcript mounted and refreshes it on foreground', async () => {
  const item = { ...chat, openReason: 'explicit' as const };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => mockDocumentVisible ? 'visible' : 'hidden' });
  const view = render(<WebChatDock chats={[item]} onClose={jest.fn()} onExpand={jest.fn()} />);
  act(() => observers.filter(observer => !observer.disconnected && observer.targets.length).forEach(observer =>
    observer.callback(
      [{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
      {} as IntersectionObserver
    )));
  const transcript = await screen.findByText('Loaded conversation');
  act(() => {
    mockDocumentVisible = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(transcript.isConnected).toBe(true);
  expect(mockRead).toHaveBeenCalledTimes(1);
  act(() => {
    mockDocumentVisible = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(screen.getByText('Loaded conversation')).toBe(transcript);
  await waitFor(() => expect(mockRead).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Loaded conversation')).toBe(transcript);
  view.unmount();
});

it('retries launch-time 404s after the launch marker clears and the tab becomes visible', async () => {
  jest.useFakeTimers();
  try {
    const item = { ...chat, openReason: 'explicit' as const };
    mockPendingLaunch = {
      sessionId: item.sessionId, employeeId: item.employeeId, deviceId: item.deviceId,
      message: '', clientMessageId: null, dispatchState: 'dispatching', createdAt: Date.now(),
    };
    const missing = Object.assign(new Error('Chat not found'), { status: 404 });
    for (let attempt = 0; attempt < 4; attempt++) mockRead.mockRejectedValueOnce(missing);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true, get: () => mockDocumentVisible ? 'visible' : 'hidden',
    });
    const props = { chats: [item], onClose: jest.fn(), onExpand: jest.fn() };
    const view = render(<WebChatDock {...props} />);
    try {
      await act(async () => {
        observers.filter(observer => !observer.disconnected && observer.targets.length).forEach(observer =>
          observer.callback([{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
            {} as IntersectionObserver));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(mockRead).toHaveBeenCalledTimes(1);
      mockPendingLaunch = null;
      act(() => {
        mockDocumentVisible = false;
        document.dispatchEvent(new Event('visibilitychange'));
        view.rerender(<WebChatDock {...props} chats={[{ ...item }]} />);
      });
      await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
      expect(mockRead).toHaveBeenCalledTimes(1);
      act(() => {
        mockDocumentVisible = true;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => { await jest.advanceTimersByTimeAsync(999); });
      expect(mockRead).toHaveBeenCalledTimes(1);
      for (const delay of [1, 2_500, 5_000, 10_000]) {
        await act(async () => { await jest.advanceTimersByTimeAsync(delay); });
      }
      expect(mockRead).toHaveBeenCalledTimes(5);
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Loaded conversation')).toBeTruthy();
    } finally {
      view.unmount();
    }
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  { status: 503, retryAfterMs: 5_000 },
  { status: 401, code: 'scoped_chat_session_rejected' },
])('reconnects a visible chat after a recoverable $status without surfacing an error', async failure => {
  jest.useFakeTimers();
  try {
    mockRead.mockImplementationOnce(async () => {
      if (failure.status === 401) {
        mockWarmInvalidation++;
        mockWarmSubscribers.forEach(listener => listener());
      }
      throw Object.assign(new Error('Request rejected'), failure);
    });
    const item = { ...chat, openReason: 'explicit' as const };
    const view = render(<WebChatDock chats={[item]} onClose={jest.fn()} onExpand={jest.fn()} />);
    try {
      await act(async () => {
        observers.filter(observer => !observer.disconnected && observer.targets.length).forEach(observer =>
          observer.callback([{ isIntersecting: true, intersectionRatio: 1, target: observer.targets[0] } as IntersectionObserverEntry],
            {} as IntersectionObserver));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(mockRead).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Couldn't load this chat.")).toBeNull();
      expect(screen.queryByText('Loaded conversation')).toBeNull();
      await act(async () => { await jest.advanceTimersByTimeAsync(5_099); });
      expect(mockRead).toHaveBeenCalledTimes(1);
      await act(async () => { await jest.advanceTimersByTimeAsync(1); });
      expect(mockRead).toHaveBeenCalledTimes(2);
      expect(mockRead.mock.calls[1][4]).toMatchObject({ revalidateAuthorization: true, silentReconnect: true });
      expect(screen.getByText('Loaded conversation')).toBeTruthy();
    } finally {
      view.unmount();
    }
  } finally {
    jest.useRealTimers();
  }
});
