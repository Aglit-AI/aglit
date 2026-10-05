/// <reference types="jest" />

import type { ActiveSessionSnapshot, SessionPausedAction } from '@aglit-ai/types';

const sessionEventStores = new Map<string, any[]>();
const refreshHistoryMock = jest.fn();
const loadRecentConversationsMock = jest.fn();
const sessionEventsManagerMock = {
  getSessionEvents: jest.fn((sessionId: string) => sessionEventStores.get(sessionId) ?? []),
  subscribe: jest.fn(() => () => {}),
  injectEvent: jest.fn((sessionId: string, event: any) => {
    const events = sessionEventStores.get(sessionId) ?? [];
    events.push(event);
    sessionEventStores.set(sessionId, events);
  }),
  isSubscribed: jest.fn(() => false),
  subscribeToSession: jest.fn(() => Promise.resolve()),
  unsubscribeFromSession: jest.fn((sessionId: string) => {
    sessionEventStores.delete(sessionId);
  }),
};

jest.mock('./sessionEventsManager', () => ({
  sessionEventsManager: sessionEventsManagerMock,
}));

jest.mock('../../api/runtime-api', () => ({
  runtimeAPI: {
    instance: {
      setAgentId: jest.fn(),
    },
    getActiveSessionsStreamUrl: jest.fn(() => '/chats/active'),
    getContext: jest.fn(() => 'desktop'),
    getRequestHeaders: jest.fn(() => Promise.resolve({})),
    securityUrlNeedsSigning: jest.fn(() => false),
    signSecurityUrl: jest.fn((url: string) => Promise.resolve(url)),
    isSecurityEncryptedEnvelope: jest.fn(() => false),
    decryptSecurityPayloadWithAesKeyBase64: jest.fn(),
    tryGetSecurityDerivedAesKeyBase64: jest.fn(() => Promise.resolve(null)),
    isTransientRemoteTunnelError: jest.fn(() => false),
  },
}));

jest.mock('../../config/api', () => ({
  clearRemoteSessionToken: jest.fn(),
  setRemoteSessionId: jest.fn(),
}));

jest.mock('../../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: jest.fn(() => ({
      enabled: false,
      workspaceId: null,
      deviceId: null,
    })),
  },
}));

jest.mock('../../config/remote-route-paths', () => ({
  isRemoteDeviceRoutePath: jest.fn(() => false),
  isRemoteDeviceOnlySurfaceRoutePath: jest.fn(() => false),
}));

jest.mock('../../stores/sessionHistoryStore', () => ({
  useSessionHistoryStore: {
    getState: jest.fn(() => ({
      refreshHistory: refreshHistoryMock,
      loadRecentConversations: loadRecentConversationsMock,
    })),
  },
}));

jest.mock('../../stores/agentStore', () => ({
  useAgentStore: {
    getState: jest.fn(() => ({
      refreshAgents: jest.fn(),
    })),
  },
}));

jest.mock('../useAgents', () => ({
  agentKeys: {
    lists: jest.fn(() => ['agents']),
    detail: jest.fn((agentId: string) => ['agents', agentId]),
  },
}));

import { sseSubscriptionManager } from './sseSubscriptionManager';
import { deriveChatInputRuntimeState } from '../../components/chat/dialog/chatInputRuntimeState';
import { deriveSessionActivityState } from '../../stores/sessionActivityState';

const manager = sseSubscriptionManager as any;

const makeSnapshot = (
  sessionId: string,
  overrides: Partial<ActiveSessionSnapshot> = {}
): ActiveSessionSnapshot => ({
  streamId: overrides.streamId ?? `stream-${sessionId}`,
  sessionId,
  agentId: overrides.agentId ?? 'agent-1',
  startTime: overrides.startTime ?? 1000,
  lastActivity: overrides.lastActivity ?? 2000,
  status: overrides.status ?? 'active',
  ...overrides,
});

const makePausedAction = (sessionId: string): SessionPausedAction => ({
  id: 'approval-1',
  type: 'tool',
  status: 'pending',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  agentId: 'agent-1',
  sessionId,
  tool: {
    name: 'p1_desktop',
    arguments: {},
  },
});

const resetManager = () => {
  manager.disconnect?.();
  if (manager.recentHistoryRefreshTimer != null) {
    window.clearTimeout(manager.recentHistoryRefreshTimer);
    manager.recentHistoryRefreshTimer = null;
  }
  manager.sessions?.clear();
  manager.recentlyEndedSessions?.clear();
  manager.localStoppedSessions?.clear();
  manager.localPendingTurns?.clear();
  manager.toolExecutionIds?.clear();
  manager.toolExecutionAnonCounts?.clear();
  manager.listeners?.clear();
  sessionEventStores.clear();
  jest.clearAllMocks();
};

describe('sseSubscriptionManager session lifecycle state', () => {
  it.each(['session_stop', 'session_finalized'])(
    'clears Stop for a %s event with a resident provider and stale loading flags',
    eventType => {
      manager.updateSessions([
        makeSnapshot('terminal-turn', {
          executionStatus: 'running',
          providerProcessAlive: true,
        }),
      ]);
      manager.handleGlobalSessionEvent('terminal-turn', { type: eventType }, 'agent-1');
      const entry = manager.getSession('terminal-turn');
      expect(deriveSessionActivityState(entry)).toMatchObject({
        isStopped: true,
        isUnfinished: true,
        isRunActive: false,
        canShowRunControls: false,
      });
      expect(
        deriveChatInputRuntimeState({
          loading: true,
          hasExecutingToolExecution: true,
          awaitingUserMessage: false,
          isChatActive: true,
          wasManuallyStoppedSession: false,
          effectivePendingApprovalPending: false,
          isVoiceMode: false,
          message: '',
          isVisiblePendingApprovalPending: false,
          canSend: true,
          hasPendingApprovalForMessage: false,
          activeSessionEntry: entry,
        }).stopAvailable
      ).toBe(false);
      manager.updateSessions([
        makeSnapshot('terminal-turn', {
          lastActivity: Date.now() + 1,
          executionStatus: 'running',
          providerProcessAlive: true,
        }),
      ]);
      expect(deriveSessionActivityState(manager.getSession('terminal-turn')).isRunActive).toBe(
        false
      );
      manager.handleGlobalSessionEvent('terminal-turn', { type: 'follow_up_received' }, 'agent-1');
      expect(deriveSessionActivityState(manager.getSession('terminal-turn')).isRunActive).toBe(
        true
      );
    }
  );

  it.each(['session_stop', 'session_finalized', 'session_end'])(
    'clears Stop through the dedicated %s stream before another snapshot',
    eventType => {
      manager.updateSessions([
        makeSnapshot('dedicated-terminal', {
          executionStatus: 'running',
          providerProcessAlive: true,
        }),
      ]);
      sessionEventStores.set('dedicated-terminal', [{ type: eventType }]);
      manager.handleSessionEvent('dedicated-terminal');
      expect(deriveSessionActivityState(manager.getSession('dedicated-terminal')).isRunActive).toBe(
        false
      );
    }
  );

  it('ignores a late authentication failure from an aborted employee connection', async () => {
    const previousFetch = globalThis.fetch;
    let respond!: (response: unknown) => void;
    globalThis.fetch = jest.fn(
      () =>
        new Promise(resolve => {
          respond = resolve;
        })
    ) as never;
    const authFailure = jest.spyOn(manager, 'handleAuthFailure');
    const reconnect = jest.spyOn(manager, 'scheduleReconnect');
    try {
      manager.connectHTTP();
      await Promise.resolve();
      await Promise.resolve();
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      manager.abortController.abort();
      respond({
        ok: false,
        status: 401,
        text: async () => '{"error":"unauthorized"}',
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(authFailure).not.toHaveBeenCalled();
      expect(reconnect).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = previousFetch;
      authFailure.mockRestore();
      reconnect.mockRestore();
    }
  });
  it('reconciles absence only for the employee that owns the snapshot', () => {
    manager.updateSessions([makeSnapshot('miki-chat')], 'workspace:miki');
    manager.updateSessions([makeSnapshot('agle-chat')], 'workspace:agle');
    expect(manager.getSession('miki-chat')?.status).toBe('active');
    manager.updateSessions([], 'workspace:agle');
    expect(manager.getSession('agle-chat')).toBeUndefined();
    expect(manager.getSession('miki-chat')?.status).toBe('active');
    manager.updateSessions([], 'workspace:miki');
    expect(manager.getSession('miki-chat')).toBeUndefined();
  });

  it('preserves pending sends and stopped state across employee navigation', () => {
    manager.updateSessions([makeSnapshot('switch-follow-up', { status: 'stopped' })]);
    manager.beginLocalTurn('switch-follow-up', 'agent-1');
    const reconnect = jest.spyOn(manager, 'forceReconnect').mockImplementation(() => {});
    manager.forceReconnectForScopeChange(true);
    expect(manager.localPendingTurns.has('switch-follow-up')).toBe(true);
    expect(manager.getSession('switch-follow-up')?.status).toBe('active');
    manager.forceReconnectForScopeChange();
    expect(manager.getSession('switch-follow-up')).toBeUndefined();
    expect(manager.localPendingTurns.size).toBe(0);
    reconnect.mockRestore();
  });
  it('keeps a sent follow-up active across old terminal and absent snapshots', () => {
    const sessionId = 'optimistic-follow-up';
    manager.updateSessions([
      makeSnapshot(sessionId, {
        status: 'stopped',
        executionStatus: 'completed',
      }),
    ]);
    manager.beginLocalTurn(sessionId, 'agent-1');
    expect(manager.getSession(sessionId)?.status).toBe('active');
    expect(manager.getSession(sessionId)?.executionStatus).toBeUndefined();
    manager.updateSessions([makeSnapshot(sessionId, { status: 'ended' })]);
    manager.updateSessions([]);
    expect(manager.getSession(sessionId)?.status).toBe('active');
    expect(manager.getRecentlyEndedSessionIds()).not.toContain(sessionId);
    manager.handleGlobalSessionEvent(sessionId, { type: 'follow_up_received' }, 'agent-1');
    expect(manager.localPendingTurns.has(sessionId)).toBe(false);
    manager.handleGlobalSessionEvent(sessionId, { type: 'session_finalized' }, 'agent-1');
    manager.updateSessions([]);
    expect(manager.getSession(sessionId)).toBeUndefined();
  });

  it('restores a stopped chat on delivery failure without undoing a newer Stop', () => {
    const sessionId = 'failed-follow-up';
    manager.updateSessions([makeSnapshot(sessionId, { status: 'stopped' })]);
    const rollback = manager.beginLocalTurn(sessionId, 'agent-1');
    rollback();
    expect(manager.getSession(sessionId)?.status).toBe('stopped');
    manager.updateSessions([makeSnapshot(sessionId)]);
    expect(manager.getSession(sessionId)?.status).not.toBe('active');
    const lateRollback = manager.beginLocalTurn(sessionId, 'agent-1');
    manager.markSessionStoppedLocally(sessionId);
    lateRollback();
    expect(manager.getSession(sessionId)?.status).toBe('stopped');
  });

  it('expires an unconfirmed local send and preserves active approval state when queueing', () => {
    const sessionId = 'unconfirmed-follow-up';
    manager.updateSessions([makeSnapshot(sessionId, { status: 'stopped' })]);
    manager.beginLocalTurn(sessionId, 'agent-1');
    manager.localPendingTurns.get(sessionId).startedAt = Date.now() - 180_001;
    manager.updateSessions([]);
    expect(manager.getSession(sessionId)).toBeUndefined();
    manager.updateSessions([makeSnapshot(sessionId, { hasPendingApproval: true })]);
    manager.beginLocalTurn(sessionId, 'agent-1');
    expect(manager.getSession(sessionId)?.hasPendingApproval).toBe(true);
    expect(manager.localPendingTurns.has(sessionId)).toBe(false);
  });
  beforeEach(() => {
    resetManager();
  });

  afterEach(() => {
    resetManager();
  });

  it('keeps the event transport active only during the shared background automation lease', () => {
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    jest.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    try {
      expect(manager.computeIsClientActive()).toBe(false);
      window.dispatchEvent(new Event('aglitBrowserAutomationActivity'));
      expect(manager.computeIsClientActive()).toBe(true);
      jest.advanceTimersByTime(30_001);
      expect(manager.computeIsClientActive()).toBe(false);
    } finally {
      if (originalVisibility)
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      else delete (document as any).visibilityState;
      jest.useRealTimers();
    }
  });

  it('distinguishes expired auth from a Cloudflare HTML tunnel failure', () => {
    expect(manager.resolveStreamAuthFailureReason(401, null)).toBe('public_session_expired');
    expect(
      manager.resolveStreamAuthFailureReason(403, {
        error: 'csrf_invalid',
        message: 'Invalid CSRF token',
      })
    ).toBe('csrf_invalid');
    expect(
      manager.resolveStreamAuthFailureReason(403, {
        error: 'remote_session_invalid',
      })
    ).toBe('remote_session_forbidden');
    expect(manager.resolveStreamAuthFailureReason(403, '<!DOCTYPE html>Cloudflare')).toBeNull();
    expect(
      manager.isTransientTunnelStreamFailure({
        message: 'Failed to connect to active sessions stream: 403',
        body: '<!DOCTYPE html><title>Cloudflare tunnel error</title>',
      })
    ).toBe(true);
  });

  it('preserves the actual approval when a pending waiter starts', () => {
    const sessionId = 'session-approval-waiter';
    const originalApproval = makePausedAction(sessionId);
    manager.updateSessions([
      makeSnapshot(sessionId, {
        hasPendingApproval: true,
        pausedAction: originalApproval,
      }),
    ]);

    manager.handleGlobalSessionEvent(
      sessionId,
      {
        type: 'tool_start',
        data: {
          id: 'waiter',
          toolName: 'p1_system',
          arguments: { action: 'wait', tool_execution_id: originalApproval.id },
          metadata: { status: 'pending' },
        },
      },
      'agent-1'
    );

    expect(manager.getSession(sessionId).hasPendingApproval).toBe(true);
    expect(manager.getSession(sessionId).pausedAction).toEqual(originalApproval);
  });

  it('clears streaming and pending approval state on global session_stop', () => {
    const sessionId = 'session-stop';
    manager.updateSessions([
      makeSnapshot(sessionId, {
        hasPendingApproval: true,
        pausedAction: makePausedAction(sessionId),
      }),
    ]);

    const session = manager.getSession(sessionId);
    session.messageStreamActive = true;
    session.toolExecutionActive = true;
    session.awaitingUserMessage = true;

    manager.handleGlobalSessionEvent(sessionId, { type: 'session_stop' }, 'agent-1');

    expect(manager.getSession(sessionId)).toMatchObject({
      status: 'stopped',
      messageStreamActive: false,
      toolExecutionActive: false,
      hasPendingApproval: false,
      awaitingUserMessage: false,
    });
    expect(manager.getSession(sessionId).pausedAction).toBeNull();
  });

  it('does not revive a locally stopped session from newer activity on the same stream', () => {
    const sessionId = 'session-stop-race';
    manager.updateSessions([
      makeSnapshot(sessionId, {
        streamId: 'stream-stop-race',
        lastActivity: 1000,
      }),
    ]);

    manager.markSessionStoppedLocally(sessionId, { suppressEnded: true });
    const stoppedAt = manager.localStoppedSessions.get(sessionId).stoppedAt;

    manager.updateSessions([
      makeSnapshot(sessionId, {
        streamId: 'stream-stop-race',
        lastActivity: stoppedAt + 5000,
        status: 'active',
      }),
    ]);

    expect(manager.hasLocalStoppedSession(sessionId)).toBe(true);
    expect(manager.getSession(sessionId)).toBeUndefined();
  });

  it('ignores late text events after a local stop', () => {
    const sessionId = 'session-stop-late-text';
    manager.updateSessions([makeSnapshot(sessionId)]);
    manager.markSessionStoppedLocally(sessionId, { suppressEnded: true });

    sessionEventsManagerMock.injectEvent(sessionId, {
      type: 'text_delta',
      text: 'too late',
    });
    manager.handleSessionEvent(sessionId);

    expect(manager.getSession(sessionId)).toMatchObject({
      status: 'stopped',
      messageStreamActive: false,
    });
  });

  it('refreshes recents and task queries when a title creates a task', () => {
    jest.useFakeTimers();
    const invalidateQueries = jest.fn();
    (globalThis as any).__reactQueryClient = { invalidateQueries };
    (globalThis as any).window = {
      location: { pathname: '/tasks' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    try {
      manager.handleGlobalSessionEvent(
        'session-new-task',
        {
          type: 'session_title_updated',
          title: 'New visible task',
          taskId: 'task-new',
          taskListChanged: true,
        },
        'agent-1'
      );

      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['tasks'] });
      jest.advanceTimersByTime(1_000);
      expect(refreshHistoryMock).toHaveBeenCalled();
    } finally {
      delete (globalThis as any).__reactQueryClient;
      delete (globalThis as any).window;
      jest.useRealTimers();
    }
  });

  it('clears pending approval state on per-session end events', () => {
    const sessionId = 'session-end';
    manager.updateSessions([
      makeSnapshot(sessionId, {
        hasPendingApproval: true,
        pausedAction: makePausedAction(sessionId),
      }),
    ]);

    const session = manager.getSession(sessionId);
    session.messageStreamActive = true;
    session.toolExecutionActive = true;
    session.awaitingUserMessage = true;

    sessionEventsManagerMock.injectEvent(sessionId, { type: 'session_end' });
    manager.handleSessionEvent(sessionId);

    expect(manager.getSession(sessionId)).toMatchObject({
      status: 'ended',
      messageStreamActive: false,
      toolExecutionActive: false,
      hasPendingApproval: false,
      awaitingUserMessage: false,
    });
    expect(manager.getSession(sessionId).pausedAction).toBeNull();
  });

  it('ignores stale active snapshots after backend stop event for the same stream', () => {
    const sessionId = 'session-stale-active';
    manager.updateSessions([
      makeSnapshot(sessionId, {
        streamId: 'stream-1',
        lastActivity: 2000,
      }),
    ]);

    manager.handleGlobalSessionEvent(sessionId, { type: 'session_stop' }, 'agent-1');
    manager.updateSessions([
      makeSnapshot(sessionId, {
        streamId: 'stream-1',
        lastActivity: 3000,
        status: 'active',
      }),
    ]);

    expect(manager.getSession(sessionId)).toBeUndefined();
    expect(manager.getRecentlyEndedSessionIds()).toContain(sessionId);
  });

  it('removes an invocation omitted from the authoritative backend snapshot', () => {
    const sessionId = 'session-no-longer-active';
    manager.updateSessions([makeSnapshot(sessionId)]);

    expect(manager.getSession(sessionId)?.status).toBe('active');

    manager.updateSessions([]);

    expect(manager.getSession(sessionId)).toBeUndefined();
    expect(manager.getRecentlyEndedSessionIds()).toContain(sessionId);
    expect(sessionEventsManagerMock.unsubscribeFromSession).toHaveBeenCalledWith(sessionId);
  });
  it.each(['respond_to_user', 'request_clarification', 'speak'])(
    'does not revive a finalized session when %s completes',
    action => {
      const sessionId = `session-finalized-${action}`;
      manager.updateSessions([makeSnapshot(sessionId)]);
      manager.handleGlobalSessionEvent(sessionId, { type: 'session_finalized' }, 'agent-1');

      manager.handleGlobalSessionEvent(
        sessionId,
        {
          type: 'tool_complete',
          data: { toolName: 'p1_system', arguments: { action } },
        },
        'agent-1'
      );

      expect(manager.getSession(sessionId)).toMatchObject({
        status: 'stopped',
        messageStreamActive: false,
        toolExecutionActive: false,
      });

      sessionEventsManagerMock.injectEvent(sessionId, {
        type: 'follow_up_received',
      });
      manager.handleSessionEvent(sessionId);
      expect(manager.getSession(sessionId)?.status).toBe('active');
    }
  );

  it('keeps clarification waiting until an explicit follow-up arrives', () => {
    const sessionId = 'session-clarification-waiting';
    manager.updateSessions([makeSnapshot(sessionId, { awaitingUserMessage: true })]);
    manager.handleGlobalSessionEvent(
      sessionId,
      {
        type: 'tool_complete',
        data: {
          toolName: 'p1_system',
          arguments: { action: 'request_clarification' },
        },
      },
      'agent-1'
    );
    expect(manager.getSession(sessionId)?.awaitingUserMessage).toBe(true);

    manager.updateSessions([
      makeSnapshot(sessionId, { status: 'stopped', awaitingUserMessage: true }),
    ]);
    expect(manager.getSession(sessionId)).toMatchObject({
      status: 'stopped',
      awaitingUserMessage: true,
    });

    sessionEventsManagerMock.injectEvent(sessionId, {
      type: 'follow_up_received',
    });
    manager.handleSessionEvent(sessionId);
    expect(manager.getSession(sessionId)).toMatchObject({
      status: 'active',
      awaitingUserMessage: false,
    });
  });

  it('does not transition session lifecycle when a tool pill completes', () => {
    const sessionId = 'session-tool-pill-lifecycle';
    manager.updateSessions([makeSnapshot(sessionId)]);
    manager.handleGlobalSessionEvent(
      sessionId,
      { type: 'tool_complete', data: { toolName: 'p1_file' } },
      'agent-1'
    );
    expect(manager.getSession(sessionId)?.status).toBe('active');
  });
});
