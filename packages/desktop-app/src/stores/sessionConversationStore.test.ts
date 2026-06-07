/// <reference types="jest" />
/**
 * sessionConversationStore.test.ts
 *
 * Unit tests for session conversation store merge behavior.
 */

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
    useSessionConversationStore.setState({ conversations: {} });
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

    const incoming = makeConversation(sessionId, []);
    useSessionConversationStore.getState().updateConversation(sessionId, incoming);

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Hello world');
  });

  it('avoids duplicating local client messages when server message matches', () => {
    const sessionId = 'session-2';
    const localMessage: SessionMessage = {
      role: 'user',
      content: 'Same content',
      timestamp: new Date(),
      clientMessageId: 'client-2',
    };
    const serverMessage: SessionMessage = {
      role: 'user',
      content: 'Same content',
      timestamp: new Date(),
    };

    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, [localMessage]),
      },
    });

    const incoming = makeConversation(sessionId, [serverMessage]);
    useSessionConversationStore.getState().updateConversation(sessionId, incoming);

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Same content');
  });

  it('deduplicates appended user messages by client message id', () => {
    const sessionId = 'session-append-client-id';
    const timestamp = new Date('2026-01-26T19:18:23.636Z');
    const queuedMessage: SessionMessage = {
      role: 'user',
      content: 'Send this once',
      timestamp,
      clientMessageId: 'client-append-1',
      status: 'queued',
    };
    const sentMessage: SessionMessage = {
      ...queuedMessage,
      status: 'sent',
    };

    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, []),
      },
    });

    useSessionConversationStore.getState().appendMessage(sessionId, queuedMessage);
    useSessionConversationStore.getState().appendMessage(sessionId, sentMessage);

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Send this once');
    expect(updated.messages?.[0].clientMessageId).toBe('client-append-1');
    expect(updated.messages?.[0].status).toBe('sent');
    expect(updated.messages?.[0].timestamp).toBe(timestamp);
  });

  it('deduplicates appended queued messages by matching signature', () => {
    const sessionId = 'session-append-signature';
    const timestamp = new Date('2026-01-26T19:18:23.636Z');
    const firstMessage: SessionMessage = {
      role: 'user',
      content: 'Queued without a client id',
      timestamp,
      status: 'queued',
    };
    const duplicateMessage: SessionMessage = {
      role: 'user',
      content: 'Queued without a client id',
      timestamp: new Date(timestamp.getTime() + 500),
      status: 'queued',
    };

    useSessionConversationStore.setState({
      conversations: {
        [sessionId]: makeConversation(sessionId, []),
      },
    });

    useSessionConversationStore.getState().appendMessage(sessionId, firstMessage);
    useSessionConversationStore.getState().appendMessage(sessionId, duplicateMessage);

    const updated = useSessionConversationStore.getState().conversations[sessionId];
    expect(updated.messages?.length).toBe(1);
    expect(updated.messages?.[0].content).toBe('Queued without a client id');
    expect(updated.messages?.[0].status).toBe('queued');
    expect(updated.messages?.[0].timestamp).toBe(timestamp);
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
});
