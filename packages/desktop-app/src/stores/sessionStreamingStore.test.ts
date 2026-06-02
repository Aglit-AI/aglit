/// <reference types="jest" />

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
      } as typeof BroadcastChannel;
    }

    ({ useSessionStreamingStore } = await import('./sessionStreamingStore'));
  });

  beforeEach(() => {
    useSessionStreamingStore.setState({
      activeSessions: {},
      endedSessions: {},
    });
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

  it('does not let a stale inactive snapshot replace recent local active resend state', () => {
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
      },
    });

    const current = useSessionStreamingStore.getState().activeSessions[sessionId];
    expect(current.isStreaming).toBe(true);
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(true);
  });

  it('does not resurrect an ended session from local active state', () => {
    const sessionId = 'session-ended';
    const now = Date.now();

    useSessionStreamingStore.getState().markSessionActive(sessionId, {
      startedAt: now,
      lastActivity: now,
      isStreaming: true,
    });

    useSessionStreamingStore.getState().applySseSnapshot({}, [sessionId]);

    expect(useSessionStreamingStore.getState().endedSessions[sessionId]).toBe(true);
    expect(useSessionStreamingStore.getState().activeSessions[sessionId]).toBeUndefined();
    expect(useSessionStreamingStore.getState().isActive(sessionId)).toBe(false);
  });
});
