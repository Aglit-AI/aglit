/// <reference types="jest" />
/**
 * Unit tests for session conversation store merge behavior.
 */
import type { SessionConversation, SessionMessage } from '@aglit-ai/types';
jest.mock('./webChatDockStore', () => ({
  useWebChatDockStore: {
    getState: () => ({ chats: [], accountScopeKey: 'email:cache-test@aglit.ai' }),
    subscribe: jest.fn(),
  },
}));

let useSessionConversationStore: typeof import('./sessionConversationStore').useSessionConversationStore;

const makeConversation = (sessionId: string, messages: SessionMessage[]): SessionConversation => {
  const now = new Date();
  return {
    id: sessionId,
    agentId: 'agent-1',
    agentName: 'Agent',
    sessionPath: '',
    startTime: now,
    lastActivity: now,
    title: 'Test Session',
    messages,
    toolExecutions: [],
    sessionContext: {},
  };
};

describe('sessionConversationStore', () => {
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
    ({ useSessionConversationStore } = await import('./sessionConversationStore'));
  });

  beforeEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.sessionStorage.clear();
    useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('preserves local client messages when server conversation is empty', () => {
    const sessionId = 'session-1';
    const localMessage: SessionMessage = {
      role: 'user',
      content: 'Hello world',
      timestamp: new Date(),
      clientMessageId: 'client-1',
    };

    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, [localMessage]),
      },
    });

    useSessionConversationStore
      .getState()
      .updateConversation(sessionId, makeConversation(sessionId, []));

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Hello world');
  });

  it('avoids duplicating local client messages when server message matches', () => {
    const sessionId = 'session-2';
    const timestamp = new Date('2026-06-12T16:00:00.000Z');
    const localMessage: SessionMessage = {
      role: 'user',
      content: 'Same content',
      timestamp,
      clientMessageId: 'client-2',
      status: 'sent',
    };
    const serverMessage: SessionMessage = {
      id: 'client-2',
      role: 'user',
      content: 'Same content',
      timestamp: new Date(timestamp.getTime() + 250),
      clientMessageId: 'client-2',
    };

    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, [localMessage]),
      },
    });

    useSessionConversationStore
      .getState()
      .updateConversation(sessionId, makeConversation(sessionId, [serverMessage]));

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Same content');
    expect(updated.messages?.[0].clientMessageId).toBe('client-2');
  });

  it('preserves repeated incoming user messages when the backend omitted identity', () => {
    const sessionId = 'session-duplicate-incoming';
    const firstTimestamp = new Date('2026-06-12T16:00:00.000Z');
    const messages: SessionMessage[] = [
      {
        role: 'user',
        content: 'Also I see my same message rendered 3 times',
        timestamp: firstTimestamp,
      },
      {
        role: 'user',
        content: 'Also I see my same message rendered 3 times',
        timestamp: new Date(firstTimestamp.getTime() + 250),
      },
      {
        role: 'user',
        content: 'Also I see my same message rendered 3 times',
        timestamp: new Date(firstTimestamp.getTime() + 500),
      },
    ];

    useSessionConversationStore
      .getState()
      .updateConversation(sessionId, makeConversation(sessionId, messages));

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(3);
  });

  it('keeps intentional repeated user messages', () => {
    const sessionId = 'session-intentional-repeat';
    const firstTimestamp = new Date('2026-06-12T16:00:00.000Z');
    const messages: SessionMessage[] = [
      {
        role: 'user',
        content: 'ping',
        timestamp: firstTimestamp,
      },
      {
        role: 'user',
        content: 'ping',
        timestamp: new Date(firstTimestamp.getTime() + 20_000),
      },
    ];

    useSessionConversationStore
      .getState()
      .updateConversation(sessionId, makeConversation(sessionId, messages));

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(2);
  });

  it('preserves distinct assistant events instead of collapsing them by content or time', () => {
    const sessionId = 'session-triple-final';
    const firstTimestamp = new Date('2026-08-28T03:52:00.000Z');
    const messages: SessionMessage[] = [
      {
        role: 'user',
        content: 'Show the blank mini chat suggestions',
        timestamp: firstTimestamp,
      },
      {
        role: 'assistant',
        content: 'Implemented and pushed as `522e7f180` with files changed.',
        timestamp: new Date(firstTimestamp.getTime() + 1000),
        messageType: 'message',
        metadata: { source: 'respond_to_user' },
      },
      {
        role: 'assistant',
        content:
          'Implemented and pushed as `522e7f180` (`feat(chat): show prompts in blank mini chats`).',
        timestamp: new Date(firstTimestamp.getTime() + 2000),
        messageType: 'message',
        metadata: { source: 'respond_to_user' },
      },
      {
        role: 'assistant',
        content: 'Implemented and pushed in commit `522e7f180`.',
        timestamp: new Date(firstTimestamp.getTime() + 3000),
        messageType: 'message',
        metadata: { providerExitAutoFinalized: true, messageType: 'message' },
      },
    ];

    useSessionConversationStore
      .getState()
      .updateConversation(sessionId, makeConversation(sessionId, messages));

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    const assistantMessages =
      updated.messages?.filter(message => message.role === 'assistant') ?? [];
    expect(assistantMessages).toHaveLength(3);
    expect(assistantMessages.map(message => message.content)).toEqual([
      'Implemented and pushed as `522e7f180` with files changed.',
      'Implemented and pushed as `522e7f180` (`feat(chat): show prompts in blank mini chats`).',
      'Implemented and pushed in commit `522e7f180`.',
    ]);
  });

  it('preserves assistant message timestamp when updating content', () => {
    const sessionId = 'session-3';
    const originalTimestamp = new Date('2026-01-26T19:18:23.636Z');
    const assistantMessage: SessionMessage = {
      role: 'assistant',
      content: 'Initial response',
      timestamp: originalTimestamp,
    };

    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, [assistantMessage]),
      },
    });

    useSessionConversationStore
      .getState()
      .updateLastAssistantMessage(sessionId, 'Updated response');

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Updated response');
    expect(updated.messages?.[0].timestamp).toBe(originalTimestamp);
  });

  it('persists a newly appended stream message without waiting for full hydration', () => {
    jest.useFakeTimers();
    const sessionId = 'session-stream-cache';

    useSessionConversationStore.getState().appendMessage(sessionId, {
      role: 'assistant',
      content: 'Fresh streamed response',
      timestamp: new Date('2026-08-28T20:00:00.000Z'),
    });
    jest.advanceTimersByTime(251);

    const cached = JSON.parse(
      window.sessionStorage.getItem(
        'aglit:session-conversation-cache:v4:email:cache-test@aglit.ai'
      ) || '{}'
    ) as { conversations?: Record<string, SessionConversation> };
    expect(cached.conversations?.[sessionId]?.messages?.[0]?.content).toBe(
      'Fresh streamed response'
    );
  });

  it('persists incremental assistant text updates from stream events', () => {
    jest.useFakeTimers();
    const sessionId = 'session-stream-update-cache';
    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, [
          {
            role: 'assistant',
            content: 'Partial',
            timestamp: new Date('2026-08-28T20:00:00.000Z'),
          },
        ]),
      },
      hydratedAtBySessionId: {},
    });

    useSessionConversationStore
      .getState()
      .updateLastAssistantMessage(sessionId, 'Partial response completed');
    jest.advanceTimersByTime(251);

    const cached = JSON.parse(
      window.sessionStorage.getItem(
        'aglit:session-conversation-cache:v4:email:cache-test@aglit.ai'
      ) || '{}'
    ) as { conversations?: Record<string, SessionConversation> };
    expect(cached.conversations?.[sessionId]?.messages?.[0]?.content).toBe(
      'Partial response completed'
    );
  });

  it('does not notify subscribers for an equivalent conversation rebuild', () => {
    const sessionId = 'session-idempotent-rebuild';
    const original = makeConversation(sessionId, [
      {
        id: `${sessionId}:agent-1:message:1`,
        role: 'assistant',
        content: 'Already rendered',
        timestamp: new Date('2026-08-30T17:00:00.000Z'),
        metadata: { timelineSequence: 1 },
      },
    ]);
    useSessionConversationStore.getState().updateConversation(sessionId, original);
    const listener = jest.fn();
    const unsubscribe = useSessionConversationStore.subscribe(listener);

    useSessionConversationStore.getState().updateConversation(sessionId, {
      ...original,
      startTime: new Date(original.startTime),
      lastActivity: new Date(original.lastActivity),
      messages: original.messages.map(message => ({
        ...message,
        timestamp: new Date(message.timestamp),
        metadata: { ...(message.metadata as Record<string, unknown>) },
      })),
      sessionContext: { ...original.sessionContext },
    });

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('does not overflow or notify for equivalent deeply nested cyclic metadata', () => {
    const sessionId = 'session-deep-cyclic-rebuild';
    const buildMetadata = () => {
      const root: Record<string, unknown> = {};
      let cursor = root;
      for (let depth = 0; depth < 12_000; depth += 1) {
        const next: Record<string, unknown> = { depth };
        cursor.next = next;
        cursor = next;
      }
      cursor.root = root;
      return root;
    };
    const original = makeConversation(sessionId, [
      {
        id: `${sessionId}:agent-1:message:1`,
        role: 'assistant',
        content: 'Already rendered',
        timestamp: new Date('2026-08-31T19:00:00.000Z'),
        metadata: buildMetadata(),
      },
    ]);
    const equivalent = makeConversation(sessionId, [
      {
        id: `${sessionId}:agent-1:message:1`,
        role: 'assistant',
        content: 'Already rendered',
        timestamp: new Date('2026-08-31T19:00:00.000Z'),
        metadata: buildMetadata(),
      },
    ]);
    equivalent.startTime = new Date(original.startTime);
    equivalent.lastActivity = new Date(original.lastActivity);

    useSessionConversationStore.getState().updateConversation(sessionId, original);
    const listener = jest.fn();
    const unsubscribe = useSessionConversationStore.subscribe(listener);

    expect(() =>
      useSessionConversationStore.getState().updateConversation(sessionId, equivalent)
    ).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('does not throw when a conversation carries a host-object snapshot during update', () => {
    const sessionId = 'session-host-snapshot';
    const snapshot: Record<string, unknown> = { kind: 'webrtc' };
    Object.setPrototypeOf(snapshot, {
      get track() {
        return snapshot;
      },
    });
    const original = makeConversation(sessionId, [
      {
        id: `${sessionId}:agent-1:message:1`,
        role: 'assistant',
        content: 'Live',
        timestamp: new Date('2026-09-05T06:00:00.000Z'),
      },
    ]);
    (original as SessionConversation & { liveStreamSnapshots?: unknown }).liveStreamSnapshots =
      snapshot;

    expect(() =>
      useSessionConversationStore.getState().updateConversation(sessionId, original)
    ).not.toThrow();
    expect(useSessionConversationStore.getState().conversations[sessionId]?.id).toBe(sessionId);
  });

  it('orders a final reply after older reasoning by canonical timeline sequence', () => {
    const sessionId = 'session-causal-final';
    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [
        {
          id: `${sessionId}:agent-1:message:11`,
          role: 'assistant',
          content: 'Final reply to the user',
          timestamp: new Date('2026-08-30T17:00:00.000Z'),
          messageType: 'message',
          metadata: { timelineSequence: 11, source: 'respond_to_user' },
        },
        {
          id: `${sessionId}:agent-1:message:10`,
          role: 'assistant',
          content: 'Older thinking text',
          timestamp: new Date('2026-08-30T17:00:01.000Z'),
          messageType: 'thought',
          metadata: { timelineSequence: 10 },
        },
      ])
    );

    const messages = useSessionConversationStore.getState().conversations[sessionId].messages;
    expect(messages.map(message => message.content)).toEqual([
      'Older thinking text',
      'Final reply to the user',
    ]);
    expect(messages.at(-1)?.metadata).toMatchObject({ source: 'respond_to_user' });
  });

  it('keeps historical messages before a follow-up whose provider sequence restarted', () => {
    const sessionId = 'session-resumed-sequence-reset';
    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [
        {
          id: `${sessionId}:agent-1:message:1`,
          role: 'user',
          content: 'Original request',
          timestamp: new Date('2026-09-01T23:08:50.000Z'),
          metadata: { timelineSequence: 1 },
        },
        {
          id: `${sessionId}:agent-1:message:31`,
          role: 'assistant',
          content: 'Historical progress',
          timestamp: new Date('2026-09-01T23:11:48.000Z'),
          messageType: 'thought',
          metadata: { timelineSequence: 31 },
        },
        {
          id: `${sessionId}:agent-1:message:430`,
          role: 'assistant',
          content: 'Historical final reply',
          timestamp: new Date('2026-09-02T01:32:56.000Z'),
          messageType: 'message',
          metadata: { timelineSequence: 430, source: 'respond_to_user' },
        },
        {
          id: `${sessionId}:agent-1:message:3`,
          role: 'user',
          content: 'Resumed follow-up',
          timestamp: new Date('2026-09-02T11:14:27.000Z'),
          metadata: { timelineSequence: 3, source: 'queued_user_message' },
        },
      ])
    );

    const messages = useSessionConversationStore.getState().conversations[sessionId].messages;
    expect(messages.map(message => message.content)).toEqual([
      'Original request',
      'Historical progress',
      'Historical final reply',
      'Resumed follow-up',
    ]);
    expect(messages.map(message => new Date(message.timestamp).toISOString())).toEqual([
      '2026-09-01T23:08:50.000Z',
      '2026-09-01T23:11:48.000Z',
      '2026-09-02T01:32:56.000Z',
      '2026-09-02T11:14:27.000Z',
    ]);
  });

  it('does not let late stale hydration replace a cached terminal reply', () => {
    const sessionId = 'session-terminal-wins-over-stale-hydration';
    const terminal = makeConversation(sessionId, [
      {
        id: `${sessionId}:agent-1:message:20`,
        role: 'assistant',
        content: 'Terminal reply reached last night',
        timestamp: new Date('2026-08-30T06:00:00.000Z'),
        messageType: 'message',
        metadata: { timelineSequence: 20, source: 'respond_to_user' },
      },
    ]);
    useSessionConversationStore.getState().updateConversation(sessionId, terminal);

    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [
        {
          id: `${sessionId}:agent-1:message:19`,
          role: 'assistant',
          content: 'Earlier reasoning state',
          timestamp: new Date('2026-08-30T06:00:01.000Z'),
          messageType: 'thought',
          metadata: { timelineSequence: 19 },
        },
      ])
    );

    const refreshed = useSessionConversationStore.getState().conversations[sessionId];
    expect(refreshed.messages.at(-1)?.content).toBe('Terminal reply reached last night');
    expect(refreshed.messages.at(-1)?.metadata).toMatchObject({
      timelineSequence: 20,
      source: 'respond_to_user',
    });
    expect(refreshed.lastActivity).toEqual(terminal.lastActivity);
  });
});
