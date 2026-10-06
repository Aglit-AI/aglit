/// <reference types="jest" />

import { hasActiveToolExecution } from '../components/chat/dialog/chatInputRuntimeState';
import { useRemoteScopeStore } from './remoteScopeStore';

const sseSubscriptionManagerMock = {
  clearLocalStoppedSession: jest.fn(),
  forceReconnectForScopeChange: jest.fn(),
  getRecentlyEndedSessionIds: jest.fn(() => []),
  getSession: jest.fn(() => undefined),
  getSessionsMap: jest.fn(() => ({})),
  hasLocalStoppedSession: jest.fn(() => false),
  markSessionStoppedLocally: jest.fn(),
  setPreferredAgentId: jest.fn(),
  subscribe: jest.fn(() => jest.fn()),
};

jest.mock('../hooks/internal/sessionEventsManager', () => ({
  sessionEventsManager: {
    forceReconnectAllForScopeChange: jest.fn(),
    unsubscribeFromSession: jest.fn(),
  },
}));

jest.mock('../hooks/internal/sseSubscriptionManager', () => ({
  sseSubscriptionManager: sseSubscriptionManagerMock,
}));

jest.mock('./remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: jest.fn(() => ({
      activeContext: null,
      authReady: false,
      deviceId: null,
      enabled: false,
      workspaceId: null,
    })),
    subscribe: jest.fn(() => jest.fn()),
  },
}));

let useSessionStreamingStore: typeof import('./sessionStreamingStore').useSessionStreamingStore;

describe('sessionStreamingStore', () => {
  beforeAll(async () => {
    if (typeof globalThis.BroadcastChannel === 'undefined') {
      globalThis.BroadcastChannel = class BroadcastChannelMock {
        name: string;
        onmessage: ((event: MessageEvent) => void) | null = null;
        constructor(name: string) {
          this.name = name;
        }
        postMessage() {}
        close() {}
      } as unknown as typeof BroadcastChannel;
    }

    ({ useSessionStreamingStore } = await import('./sessionStreamingStore'));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    useSessionStreamingStore.setState({
      activeSessions: {},
      endedSessions: {},
    });
  });

  const summary = (id: string, executionStatus: string, at: number) =>
    ({
      id,
      executionStatus,
      agentId: 'agent-1',
      lastActivity: new Date(at).toISOString(),
    }) as import('@aglit-ai/types').P1ChatConversationSummary;

  const remoteSnapshot = {
    sessionId: 'other-chat',
    agentId: 'other-agent',
    streamId: 'other-stream',
    startTime: 1000,
    lastActivity: 2000,
    status: 'active' as const,
    providerProcessAlive: true,
  };
  const otherScope = { deviceId: 'other-device', workspaceId: 'workspace' };

  it.each(['interrupted', 'completed'])(
    'restores a remote running invocation over stale %s history',
    status => {
      const store = useSessionStreamingStore.getState();
      store.reconcileHistorySummaries([
        { ...summary('other-chat', status, 1000), agentId: 'other-agent' },
      ]);
      store.reconcileSessionSnapshot(remoteSnapshot, otherScope);
      expect(store.getActivityState('other-chat')).toMatchObject({
        isRunActive: true,
        isStopped: false,
        isEnded: false,
      });
      expect(useSessionStreamingStore.getState().activeSessions['other-chat']).toMatchObject({
        executionStatus: 'running',
        turnEnded: false,
        isStreaming: false,
        ...otherScope,
      });
    }
  );

  it('keeps another employee running when the selected employee sends an empty snapshot', () => {
    (useRemoteScopeStore.getState as jest.Mock).mockReturnValueOnce({
      enabled: true,
      deviceId: 'selected-device',
      workspaceId: 'workspace',
    });
    const store = useSessionStreamingStore.getState();
    store.reconcileSessionSnapshot(remoteSnapshot, otherScope);
    store.applySseSnapshot({});
    expect(store.getActivityState('other-chat').isRunActive).toBe(true);
    store.clearAll();
    expect(store.getActivityState('other-chat').isRunActive).toBe(false);
  });

  it('retains the owner when global snapshots refresh a chat before employee navigation', () => {
    const getScope = useRemoteScopeStore.getState as jest.Mock;
    getScope.mockReturnValueOnce({ enabled: true, ...otherScope });
    const store = useSessionStreamingStore.getState();
    store.applySseSnapshot({
      'other-chat': {
        startedAt: 1000,
        agentId: 'other-agent',
        status: 'active',
        providerProcessAlive: true,
      },
    });
    getScope.mockReturnValueOnce({
      enabled: true,
      deviceId: 'selected-device',
      workspaceId: 'workspace',
    });
    store.applySseSnapshot({});
    expect(store.getActivityState('other-chat').isRunActive).toBe(true);
  });

  it('does not let interrupted history restore a pause over a live reconnect snapshot', () => {
    const store = useSessionStreamingStore.getState();
    store.reconcileSessionSnapshot(remoteSnapshot, otherScope);
    store.reconcileHistorySummaries([
      { ...summary('other-chat', 'interrupted', 3000), agentId: 'other-agent' },
    ]);
    expect(useSessionStreamingStore.getState().activeSessions['other-chat'].executionStatus).toBe(
      'running'
    );
  });

  it('does not revive a locally stopped stream on reconnect but accepts its replacement', () => {
    const store = useSessionStreamingStore.getState();
    store.reconcileSessionSnapshot(remoteSnapshot, otherScope);
    store.markSessionStoppedLocally('other-chat');
    sseSubscriptionManagerMock.hasLocalStoppedSession.mockReturnValue(true);
    store.reconcileSessionSnapshot(remoteSnapshot, otherScope);
    expect(store.getActivityState('other-chat').isRunActive).toBe(false);
    store.reconcileSessionSnapshot({ ...remoteSnapshot, streamId: 'replacement' }, otherScope);
    expect(store.getActivityState('other-chat').isRunActive).toBe(true);
    expect(sseSubscriptionManagerMock.clearLocalStoppedSession).toHaveBeenCalledWith('other-chat');
    sseSubscriptionManagerMock.hasLocalStoppedSession.mockReturnValue(false);
  });

  it('rejects a snapshot from a different cached owner', () => {
    const store = useSessionStreamingStore.getState();
    store.reconcileSessionSnapshot(remoteSnapshot, otherScope);
    store.markSessionStoppedLocally('other-chat');
    store.reconcileSessionSnapshot({ ...remoteSnapshot, agentId: 'wrong-agent' }, otherScope);
    expect(store.getActivityState('other-chat').isRunActive).toBe(false);
  });

  it('restores a clarification wait without showing Stop controls', () => {
    const store = useSessionStreamingStore.getState();
    store.reconcileSessionSnapshot(
      { ...remoteSnapshot, status: 'stopped', awaitingUserMessage: true },
      otherScope
    );
    expect(store.getActivityState('other-chat')).toMatchObject({
      isRunActive: false,
      isAwaitingUserMessage: true,
    });
  });

  it('hydrates durable status without a Recent Chats view or fabricated text streaming', () => {
    useSessionStreamingStore
      .getState()
      .reconcileHistorySummaries([
        summary('task-1', 'running', 1000),
        summary('task-2', 'completed', 1000),
      ]);
    expect(useSessionStreamingStore.getState().isActive('task-1')).toBe(true);
    expect(useSessionStreamingStore.getState().activeSessions['task-1'].isStreaming).toBe(false);
    expect(useSessionStreamingStore.getState().isActive('task-2')).toBe(false);
    expect(useSessionStreamingStore.getState().endedSessions['task-2']).toBe(true);
  });

  it('keeps activity during employee bootstrap and clears it at an authenticated boundary', async () => {
    const { useRemoteScopeStore } = await import('./remoteScopeStore');
    const initial = {
      enabled: true,
      authReady: true,
      cacheEpoch: 1,
      workspaceId: 'workspace',
      deviceId: 'miki',
      activeContext: {
        authenticatedEmail: 'user@example.com',
        workspaceId: 'workspace',
      },
    };
    (useRemoteScopeStore.getState as jest.Mock).mockReturnValueOnce(initial);
    const { acquireActiveSessionsStoreSubscription } = await import('./sessionStreamingStore');
    const release = acquireActiveSessionsStoreSubscription();
    const scopeChanged = (useRemoteScopeStore.subscribe as jest.Mock).mock.calls.at(-1)?.[0];
    useSessionStreamingStore.getState().markSessionActive('miki-chat', { isStreaming: true });
    scopeChanged({
      ...initial,
      deviceId: 'agle',
      workspaceId: null,
      activeContext: null,
    });
    scopeChanged({ ...initial, deviceId: 'agle', authReady: false });
    scopeChanged({ ...initial, deviceId: 'agle' });
    expect(useSessionStreamingStore.getState().isActive('miki-chat')).toBe(true);
    expect(sseSubscriptionManagerMock.forceReconnectForScopeChange).toHaveBeenLastCalledWith(true);
    scopeChanged({ ...initial, cacheEpoch: 2, activeContext: null });
    expect(useSessionStreamingStore.getState().activeSessions).toEqual({});
    expect(sseSubscriptionManagerMock.forceReconnectForScopeChange).toHaveBeenLastCalledWith(false);
    release();
  });

  it('does not let older completed history terminate a newer turn', () => {
    useSessionStreamingStore.getState().markSessionActive('new-turn', {
      lastActivity: 2000,
      isStreaming: true,
    });
    useSessionStreamingStore
      .getState()
      .reconcileHistorySummaries([summary('new-turn', 'completed', 1000)]);
    expect(useSessionStreamingStore.getState().isActive('new-turn')).toBe(true);
    expect(useSessionStreamingStore.getState().activeSessions['new-turn'].isStreaming).toBe(true);
  });

  it('does not resurrect a stopped session from older running history', () => {
    useSessionStreamingStore.getState().markSessionStoppedLocally('stopped');
    useSessionStreamingStore
      .getState()
      .reconcileHistorySummaries([summary('stopped', 'running', 1000)]);
    expect(useSessionStreamingStore.getState().isActive('stopped')).toBe(false);
    expect(useSessionStreamingStore.getState().activeSessions.stopped.status).toBe('stopped');
  });

  it('preserves authoritative live provider state over completed history', () => {
    useSessionStreamingStore.getState().applySseSnapshot({
      live: {
        startedAt: 1000,
        lastActivity: 1000,
        status: 'active',
        providerProcessAlive: true,
        isStreaming: false,
      },
    });
    useSessionStreamingStore
      .getState()
      .reconcileHistorySummaries([summary('live', 'completed', 2000)]);
    expect(useSessionStreamingStore.getState().isActive('live')).toBe(true);
    expect(useSessionStreamingStore.getState().activeSessions.live.providerProcessAlive).toBe(true);
  });

  it('clears cached provider activity after a missed terminal event and accepts completion', () => {
    const store = useSessionStreamingStore.getState();
    store.applySseSnapshot({
      finished: {
        startedAt: 1000,
        lastActivity: 1000,
        status: 'active',
        providerProcessAlive: true,
        executionStatus: 'running',
        isStreaming: true,
      },
    });
    store.applySseSnapshot({}, ['finished']);
    expect(store.getActivityState('finished')).toMatchObject({
      isRunActive: false,
      canShowRunControls: false,
      isUnfinished: true,
    });
    store.reconcileHistorySummaries([summary('finished', 'completed', 2000)]);
    expect(store.getActivityState('finished')).toMatchObject({
      isRunActive: false,
      isEnded: true,
      isUnfinished: false,
    });
    store.markSessionActive('finished', {
      isStreaming: true,
      lastActivity: 3000,
    });
    expect(store.getActivityState('finished').isRunActive).toBe(true);
  });

  it('honors a terminal snapshot while retaining unfinished task progress', () => {
    const store = useSessionStreamingStore.getState();
    store.applySseSnapshot({
      idle: {
        startedAt: 1000,
        status: 'stopped',
        executionStatus: 'running',
        providerProcessAlive: true,
        turnEnded: true,
      },
    });
    expect(store.getActivityState('idle')).toMatchObject({
      isRunActive: false,
      isStopped: true,
      isUnfinished: true,
    });
    store.reconcileHistorySummaries([summary('idle', 'running', 2000)]);
    expect(store.getActivityState('idle').isRunActive).toBe(false);
  });

  it('accepts fresh completion once the provider is gone', () => {
    useSessionStreamingStore.getState().applySseSnapshot({
      finished: {
        startedAt: 1000,
        lastActivity: 1000,
        status: 'active',
        providerProcessAlive: false,
        executionStatus: 'running',
        isStreaming: false,
      },
    });
    useSessionStreamingStore
      .getState()
      .reconcileHistorySummaries([summary('finished', 'completed', 2000)]);
    expect(useSessionStreamingStore.getState().isActive('finished')).toBe(false);
  });

  it('does not treat cached display status or malformed timestamps as execution evidence', () => {
    useSessionStreamingStore.getState().reconcileHistorySummaries([
      {
        ...summary('display-only', '', 1000),
        executionStatus: undefined,
        status: 'completed',
      },
      { ...summary('invalid-time', 'running', 1000), lastActivity: 'bad-date' },
    ]);
    expect(useSessionStreamingStore.getState().activeSessions).toEqual({});
  });

  it('clears streaming and pending approval state when a session is stopped locally', () => {
    const sessionId = 'session-stop-local';

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: 1000,
      agentId: 'agent-1',
      isStreaming: true,
      hasPendingApproval: true,
      awaitingUserMessage: true,
      pausedAction: {
        id: 'approval-1',
        type: 'tool',
        status: 'pending',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        agentId: 'agent-1',
        sessionId,
        tool: {
          name: 'p1_desktop',
          presentation: {
            resolvedToolId: 'p1_desktop',
            displayName: 'Desktop',
            actionLabel: 'View',
            appIcon: null,
            appId: null,
          },
          arguments: {},
        },
      },
    });

    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);

    useSessionStreamingStore.getState().markSessionStoppedLocally(sessionId);

    const stopped = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(stopped.status).toBe('stopped');
    expect(stopped.isStreaming).toBe(false);
    expect(stopped.hasPendingApproval).toBe(false);
    expect(stopped.awaitingUserMessage).toBe(false);
    expect(stopped.pausedAction).toBeNull();
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBe(true);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('projects an authoritative inactive snapshot over local optimistic state', () => {
    const sessionId = 'session-resend';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now - 10_000,
        streamId: 'stream-1',
        status: 'active',
        isStreaming: false,
        hasPendingApproval: false,
        awaitingUserMessage: true,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.isStreaming).toBe(false);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('projects a newer transitional snapshot without a client-side grace window', () => {
    const sessionId = 'session-newer-transitional-snapshot';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now + 1_000,
        streamId: 'stream-transitional',
        status: 'active',
        isStreaming: false,
        hasPendingApproval: false,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.isStreaming).toBe(false);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
  });

  it('retains active run controls across delayed tool snapshots without model text', () => {
    const sessionId = 'session-tool-gap';
    const startedAt = Date.now();
    const snapshot = {
      startedAt,
      streamId: 'stream-tool-gap',
      status: 'active' as const,
      executionStatus: 'running',
      isStreaming: false,
      hasPendingApproval: false,
    };

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: { ...snapshot, lastActivity: startedAt, isStreaming: true },
    });
    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: { ...snapshot, lastActivity: startedAt + 1 },
    });
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: { ...snapshot, lastActivity: startedAt + 2 },
    });
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        ...snapshot,
        lastActivity: startedAt + 3,
        status: 'ended',
        executionStatus: 'completed',
      },
    });
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(false);

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      lastActivity: startedAt + 4,
      executionStatus: 'running',
    });
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);
  });

  it('replaces a pending local dispatch when authoritative runtime activity arrives', () => {
    const sessionId = 'session-authoritative-runtime-active';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now,
        lastActivity: now + 1_000,
        streamId: 'stream-authoritative',
        status: 'active',
        isStreaming: true,
        hasPendingApproval: false,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.isStreaming).toBe(true);
    expect(current.streamId).toBe('stream-authoritative');
  });

  it('clears a pending local dispatch on an explicit local completion update', () => {
    const sessionId = 'session-local-dispatch-complete';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      lastActivity: now,
      isStreaming: true,
    });
    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      lastActivity: now + 1,
      isStreaming: false,
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.isStreaming).toBe(false);
  });

  it('reconciles a completed chat without retaining stale streaming activity', () => {
    const sessionId = 'session-completed-chat';
    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      executionStatus: 'running',
      isStreaming: true,
      hasPendingApproval: true,
    });

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      executionStatus: 'completed',
      lastActivity: Date.now(),
    });

    const completed = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(completed.status).toBe('ended');
    expect(completed.isStreaming).toBe(false);
    expect(completed.hasPendingApproval).toBe(false);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('keeps a completed session ended when a snapshot omits it and a tool event is delayed', () => {
    const sessionId = 'session-completed-tool-late';
    const store = useSessionStreamingStore.getState();
    store.markSessionActive(sessionId, { executionStatus: 'completed' });
    store.applySseSnapshot({});

    const activity = useSessionStreamingStore.getState().getActivityState(sessionId);
    expect(useSessionStreamingStore.getState().activeSessions[sessionId]).toBeUndefined();
    expect(activity.isEnded).toBe(true);
    expect(
      hasActiveToolExecution({
        awaitingUserMessage: false,
        sessionEnded: activity.isEnded,
        sessionStopped: activity.isStopped,
        executions: [{ toolExecutionContext: { status: 'executing' } }],
      })
    ).toBe(false);

    store.markSessionActive(sessionId, { isStreaming: true });
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);
  });

  it('shows a follow-up as active immediately after a completed chat', () => {
    const sessionId = 'session-follow-up';
    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      executionStatus: 'completed',
    });

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      isStreaming: true,
      lastActivity: Date.now(),
    });

    expect(
      useSessionStreamingStore.getState().activeSessions[sessionId].executionStatus
    ).toBeUndefined();
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
  });

  it('accepts an authoritative stopped snapshot over local optimistic state', () => {
    const sessionId = 'session-stale-stopped';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now - 1_000,
        streamId: 'stream-stale-stopped',
        status: 'stopped',
        isStreaming: false,
        hasPendingApproval: false,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.status).toBe('stopped');
    expect(current.isStreaming).toBe(false);
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBeUndefined();
  });

  it('clears local optimistic state when the authoritative snapshot marks it ended', () => {
    const sessionId = 'session-stale-recently-ended';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({}, [sessionId]);

    expect(useSessionStreamingStore.getState().activeSessions[sessionId]).toBeUndefined();
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBe(true);
  });

  it('keeps durable unfinished task state across transient stop and absent snapshots', () => {
    const sessionId = 'task-session-durable-running';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      executionStatus: 'running',
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot(
      {
        [sessionId]: {
          startedAt: now,
          lastActivity: now + 1,
          streamId: 'stream-durable-running',
          status: 'stopped',
          isStreaming: false,
          hasPendingApproval: false,
        },
      },
      [sessionId]
    );

    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBeUndefined();
    expect(useSessionStreamingStore.getState().activeSessions[sessionId]?.executionStatus).toBe(
      'running'
    );
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);

    useSessionStreamingStore.getState().applySseSnapshot({}, [sessionId]);

    expect(useSessionStreamingStore.getState().activeSessions[sessionId]?.executionStatus).toBe(
      'running'
    );
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBeUndefined();
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isUnfinished).toBe(true);
  });

  it('lets a durable completed projection end a previously unfinished task session', () => {
    const sessionId = 'task-session-durable-completed';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      lastActivity: now,
      executionStatus: 'interrupted',
    });
    useSessionStreamingStore.getState().markSessionEnded(sessionId);
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBeUndefined();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      lastActivity: now + 1,
      executionStatus: 'completed',
      isStreaming: false,
    });
    useSessionStreamingStore.getState().markSessionEnded(sessionId);

    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBe(true);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('accepts an equal or newer backend stop after a local send', () => {
    const sessionId = 'session-current-stopped';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now,
        lastActivity: now,
        streamId: 'stream-current-stopped',
        status: 'stopped',
        isStreaming: false,
        hasPendingApproval: false,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.status).toBe('stopped');
    expect(current.isStreaming).toBe(false);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('projects backend visibility metadata rather than retaining local metadata', () => {
    const sessionId = 'session-new-chat';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
      showInRecentConversations: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now - 10_000,
        streamId: 'stream-new-chat',
        status: 'active',
        isStreaming: false,
        hasPendingApproval: false,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.showInRecentConversations).toBeUndefined();
    expect(current.isStreaming).toBe(false);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
  });

  it('projects backend awaiting-user-message state', () => {
    const sessionId = 'session-awaiting-user';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: false,
      awaitingUserMessage: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now - 10_000,
        streamId: 'stream-awaiting-user',
        status: 'active',
        isStreaming: false,
        hasPendingApproval: false,
        awaitingUserMessage: false,
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.awaitingUserMessage).toBe(false);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);
  });

  it('treats backend status-active sessions as active before stream or tool flags arrive', () => {
    const sessionId = 'session-status-only';
    const now = Date.now();

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now - 1000,
        streamId: 'stream-1',
        status: 'active',
        isStreaming: false,
        hasPendingApproval: false,
        pausedAction: null,
      },
    });

    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);
  });

  it('does not treat prewarmed status-active sessions as active', () => {
    const sessionId = 'session-prewarm';
    const now = Date.now();

    useSessionStreamingStore.getState().applySseSnapshot({
      [sessionId]: {
        startedAt: now - 10_000,
        lastActivity: now - 1000,
        streamId: 'stream-prewarm',
        status: 'active',
        isStreaming: false,
        hasPendingApproval: false,
        pausedAction: null,
        prewarm: true,
      },
    });

    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(false);
  });

  it('derives optimistic run activity for a pending send before SSE confirms it', () => {
    const sessionId = 'session-pending-send';

    const activity = useSessionStreamingStore
      .getState()
      .getActivityState(sessionId, { optimisticRunActive: true });

    expect(activity.isRunActive).toBe(true);
    expect(activity.canShowRunControls).toBe(true);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('drops local active state when it ages out without backend confirmation', () => {
    const sessionId = 'session-aged-local';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now - 10_000,
      lastActivity: now - 6_000,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({});

    expect(useSessionStreamingStore.getState().activeSessions[sessionId]).toBeUndefined();
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('does not resurrect an ended session from local active state', () => {
    const sessionId = 'session-ended';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot(
      {
        [sessionId]: {
          startedAt: now,
          lastActivity: now,
          streamId: 'stream-ended',
          status: 'ended',
          isStreaming: false,
          hasPendingApproval: false,
        },
      },
      [sessionId]
    );

    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBe(true);
    expect(useSessionStreamingStore.getState().activeSessions[sessionId]?.status).toBe('ended');
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });

  it('reactivates a locally stopped session when a queued follow-up starts streaming', () => {
    const sessionId = 'session-queued-follow-up';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now - 1000,
      lastActivity: now - 1000,
      agentId: 'agent-1',
      isStreaming: true,
    });
    useSessionStreamingStore.getState().markSessionStoppedLocally(sessionId);

    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBe(true);

    useSessionStreamingStore.getState().clearLocalStoppedSession(sessionId);
    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      lastActivity: now,
      agentId: 'agent-1',
      isStreaming: true,
      awaitingUserMessage: false,
    });

    const reactivated = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(sseSubscriptionManagerMock.clearLocalStoppedSession).toHaveBeenCalledWith(sessionId);
    expect(reactivated.status).toBe('active');
    expect(reactivated.recentStopAt).toBeUndefined();
    expect(reactivated.isStreaming).toBe(true);
    expect(reactivated.awaitingUserMessage).toBe(false);
    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBeUndefined();
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
    expect(useSessionStreamingStore.getState().getActivityState(sessionId).isRunActive).toBe(true);
  });
});
