import { act, renderHook } from '@testing-library/react';

import { useSessionPreludeEvents } from './useSessionPreludeEvents';

const reconcileSessionSnapshot = jest.fn();
const getActivityState = jest.fn(() => ({ isRunActive: true }));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({ reconcileSessionSnapshot, getActivityState }),
  },
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: { getState: jest.fn() },
}));
jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_SESSION_DEBUG_LOGS: false,
  sessionDebugLog: jest.fn(),
}));

const snapshot = {
  sessionId: 'chat',
  agentId: 'agent',
  streamId: 'invocation',
  startTime: 1000,
  status: 'active' as const,
  providerProcessAlive: true,
};

const makeParams = () => ({
  agentId: 'agent',
  deviceId: 'other-employee',
  workspaceId: 'workspace',
  sessionId: 'chat',
  currentSession: null,
  followUpReceivedAtRef: { current: {} },
  awaitingUserMessageRef: { current: {} },
  sessionIdRef: { current: 'chat' },
  queuedMessageStartRef: { current: {} },
  sessionEndedRef: { current: true },
  updateAwaitingUserMessageState: jest.fn(),
  markSessionActive: jest.fn(),
  setCurrentSession: jest.fn(),
  setQueuedMessages: jest.fn(),
  setQueuedPendingCount: jest.fn(),
  queuedTodoRefreshCache: new Map(),
  setSlowTextFillerPending: jest.fn(),
  setSlowTextFillerText: jest.fn(),
  setLoading: jest.fn(),
});

describe('per-chat activity restoration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getActivityState.mockReturnValue({ isRunActive: true });
  });

  it('adopts the reconnect snapshot using the chat owner instead of page scope', () => {
    const params = makeParams();
    const { result } = renderHook(() => useSessionPreludeEvents(params));
    act(() =>
      result.current.handleSessionPreludeEvent(
        {
          type: 'session_activity',
          sessionId: 'chat',
          snapshot,
        },
        'session_activity',
        'chat'
      )
    );
    expect(reconcileSessionSnapshot).toHaveBeenCalledWith(snapshot, {
      deviceId: 'other-employee',
      workspaceId: 'workspace',
    });
    expect(params.sessionEndedRef.current).toBe(false);
    expect(params.markSessionActive).not.toHaveBeenCalled();
  });

  it.each([
    { ...snapshot, sessionId: 'different-chat' },
    { ...snapshot, agentId: 'different-agent' },
  ])('ignores a snapshot for a different owner', other => {
    const params = makeParams();
    const { result } = renderHook(() => useSessionPreludeEvents(params));
    act(() =>
      result.current.handleSessionPreludeEvent(
        {
          type: 'session_activity',
          sessionId: 'chat',
          snapshot: other,
        },
        'session_activity',
        'chat'
      )
    );
    expect(reconcileSessionSnapshot).not.toHaveBeenCalled();
    expect(params.sessionEndedRef.current).toBe(true);
  });

  it('retains the local stopped latch when reconciliation rejects a stale snapshot', () => {
    getActivityState.mockReturnValue({ isRunActive: false });
    const params = makeParams();
    const { result } = renderHook(() => useSessionPreludeEvents(params));
    act(() =>
      result.current.handleSessionPreludeEvent(
        {
          type: 'session_activity',
          sessionId: 'chat',
          snapshot,
        },
        'session_activity',
        'chat'
      )
    );
    expect(params.sessionEndedRef.current).toBe(true);
  });
});
