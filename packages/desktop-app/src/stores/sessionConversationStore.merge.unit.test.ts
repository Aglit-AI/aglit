/** @jest-environment jsdom */
import type { SessionConversation, SessionMessage } from '@aglit-ai/types';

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

describe('live and persisted session message reconciliation', () => {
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
    window.sessionStorage.clear();
    useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
  });

  it('shows one Brian message when history adds an ID to the live event', () => {
    const sessionId = 'demo-24';
    const timestamp = new Date('2026-09-29T22:52:27.262Z');
    const content = 'The challenge shows “Success”; I’ll submit the IDs one by one.';
    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [{ role: 'assistant', content, timestamp }])
    );

    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [
        { id: 'persisted-brian-message', role: 'assistant', content, timestamp },
      ])
    );

    const messages = useSessionConversationStore.getState().conversations[sessionId].messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].id).toBe('persisted-brian-message');
  });

  it('keeps different authors when their content and timestamps match', () => {
    const sessionId = 'distinct-authors';
    const timestamp = new Date('2026-09-29T22:52:27.262Z');
    const content = 'Done';
    const brian: SessionMessage = {
      role: 'assistant',
      content,
      timestamp,
      metadata: { author: { kind: 'agent', id: 'brian', displayName: 'Brian' } },
    };
    const milly: SessionMessage = {
      id: 'persisted-milly-message',
      role: 'assistant',
      content,
      timestamp,
      metadata: { author: { kind: 'agent', id: 'milly', displayName: 'Milly' } },
    };
    useSessionConversationStore.getState().updateConversation(
      sessionId, makeConversation(sessionId, [brian])
    );
    useSessionConversationStore.getState().updateConversation(
      sessionId, makeConversation(sessionId, [milly])
    );
    expect(useSessionConversationStore.getState().conversations[sessionId].messages).toHaveLength(2);
  });

  it('keeps the same text in separate turns when provider sequence resets', () => {
    const sessionId = 'sequence-reset';
    const firstTimestamp = new Date('2026-09-29T22:52:27.262Z');
    const secondTimestamp = new Date(firstTimestamp.getTime() + 120_000);
    const content = 'Checking the task';
    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [
        { role: 'assistant', content, timestamp: firstTimestamp, metadata: { sequence: 1 } },
      ])
    );
    useSessionConversationStore.getState().updateConversation(
      sessionId,
      makeConversation(sessionId, [
        {
          id: 'later-message',
          role: 'assistant',
          content,
          timestamp: secondTimestamp,
          metadata: { sequence: 1 },
        },
      ])
    );
    expect(useSessionConversationStore.getState().conversations[sessionId].messages).toHaveLength(2);
  });
});
