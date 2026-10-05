import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';

import { runtimeAPI } from '../../../api/runtime-api';
import { sseSubscriptionManager } from '../../../hooks/internal/sseSubscriptionManager';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { resolveMessageSenderLabel } from '../text/messageAuthor';
import { isQueueSubmissionLatchStale, useChatInputQueue } from './useChatInputQueue';

jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    executeTool: jest.fn(),
    instance: { getChat: jest.fn() },
    hasScopedRemoteContext: jest.fn(() => false),
    isSharedRemoteContext: jest.fn(() => false),
    isTransientRemoteTunnelError: jest.fn(() => false),
  },
}));

jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: { getState: () => ({ agents: [] }) },
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({ clearLocalStoppedSession: jest.fn() }),
  },
}));

jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSessionStore: {
    getState: () => ({ sessions: {}, triggerQueuedMessageFiller: jest.fn() }),
  },
}));

jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: { getState: jest.fn() },
}));

describe('useChatInputQueue', () => {
  const rollbackLocalTurn = jest.fn();
  const beginLocalTurn = jest
    .spyOn(sseSubscriptionManager, 'beginLocalTurn')
    .mockReturnValue(rollbackLocalTurn);
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    jest.clearAllMocks();
    window.localStorage.clear();
    jest.mocked(runtimeAPI.instance.getChat).mockResolvedValue({ conversation: null } as never);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('attributes only caller-owned local voice echoes while preserving unattributed events', async () => {
    const sessionId = 'voice-local-echo';
    const messages: SessionMessage[] = [];
    const conversation = { id: sessionId, agentId: 'agle', messages, toolExecutions: [] };
    const appendMessage = jest.fn((_id: string, message: SessionMessage) => messages.push(message));
    jest.mocked(useSessionConversationStore.getState).mockReturnValue({
      getConversation: () => conversation,
      appendMessage,
      markMessageAsSent: jest.fn(),
    } as never);
    let appendQueuedMessageLocally: ReturnType<
      typeof useChatInputQueue
    >['appendQueuedMessageLocally'];
    const Harness = () => {
      ({ appendQueuedMessageLocally } = useChatInputQueue({
        currentSession: conversation,
        sessionId,
        sessionIdRef: { current: sessionId },
        lastQueuedMessageRef: { current: {} },
        pendingClientMessagesRef: { current: {} },
        queuedMessageStartRef: { current: {} },
        appendMessageToSessionEvents: jest.fn(),
        markSessionActive: jest.fn(),
      }));
      return null;
    };
    await act(async () => root.render(<Harness />));
    await act(async () => {
      appendQueuedMessageLocally('hello there', sessionId, { currentUser: true });
      appendQueuedMessageLocally('a server coordination event', sessionId);
    });
    expect(messages).toHaveLength(2);
    expect(resolveMessageSenderLabel({ message: messages[0], isAssistantMessage: false })).toBe(
      'You'
    );
    expect(resolveMessageSenderLabel({ message: messages[1], isAssistantMessage: false })).toBe(
      'Unknown sender'
    );
    expect(messages[0].clientMessageId).toMatch(/^local-optimistic-/);
    const hydrated = { ...messages[0], metadata: undefined };
    // A client ID without provenance must never impersonate its task requester.
    expect(resolveMessageSenderLabel({ message: hydrated, isAssistantMessage: false })).toBe(
      'Unknown sender'
    );
  });

  it('recovers only queue latches that outlive the delivery timeout grace period', () => {
    expect(isQueueSubmissionLatchStale(undefined, 25_000)).toBe(true);
    expect(isQueueSubmissionLatchStale(1_000, 20_500)).toBe(false);
    expect(isQueueSubmissionLatchStale(1_000, 21_001)).toBe(true);
  });

  it('rolls back the optimistic row and releases the latch when tool delivery fails', async () => {
    const sessionId = 'session-queue-rollback';
    const conversations = new Map<string, SessionConversation>();
    conversations.set(sessionId, {
      id: sessionId,
      agentId: 'agent-1',
      sessionContext: { deviceId: 'chat-owned-device' },
      messages: [],
      toolExecutions: [],
      lastActivity: new Date(),
    } as unknown as SessionConversation);
    const storeState = {
      getConversation: (id: string) => conversations.get(id),
      appendMessage: (id: string, message: SessionMessage) => {
        const existing = conversations.get(id);
        if (existing) {
          conversations.set(id, { ...existing, messages: [...existing.messages, message] });
        }
      },
      updateConversation: (id: string, conversation: SessionConversation) => {
        conversations.set(id, conversation);
      },
      removeMessageByClientId: (id: string, clientMessageId: string) => {
        const existing = conversations.get(id);
        if (existing) {
          conversations.set(id, {
            ...existing,
            messages: existing.messages.filter(
              message => message.clientMessageId !== clientMessageId
            ),
          });
        }
      },
      markMessageAsSent: jest.fn(),
    };
    jest.mocked(useSessionConversationStore.getState).mockReturnValue(storeState as never);
    jest.mocked(runtimeAPI.instance.getChat).mockImplementation(
      async () =>
        ({
          conversation: { ...conversations.get(sessionId), messages: [] },
        }) as never
    );
    jest.mocked(runtimeAPI.executeTool).mockResolvedValue({
      jsonrpc: '2.0',
      id: 'queue-error',
      result: {
        isError: true,
        content: [{ text: 'remote scope unavailable' }],
      },
    } as never);

    const queueSubmittingRef = { current: {} as Record<string, boolean> };
    const pendingClientMessagesRef = {
      current: {} as Record<string, SessionMessage[]>,
    };
    const queuedMessageStartRef = { current: {} as Record<string, number> };
    const lastQueuedMessageRef = {
      current: {} as Record<string, { message: string; timestamp: number }>,
    };
    const setMessage = jest.fn();
    const setQueueSubmitting = jest.fn();
    const removeMessageFromSessionEvents = jest.fn();
    const onDeliveryFailure = jest.fn();
    let queueMessageToSession: ReturnType<typeof useChatInputQueue>['queueMessageToSession'];

    const Harness = () => {
      ({ queueMessageToSession } = useChatInputQueue({
        resolvedAgent: { id: 'agent-2', name: 'Agent Two' },
        agentId: 'agent-2',
        deviceId: 'other-selected-device',
        currentSession: { ...conversations.get(sessionId), agentId: 'agent-2' },
        resolvedApiAgent: null,
        sessionId,
        sessionIdRef: { current: sessionId },
        showError: jest.fn(),
        info: jest.fn(),
        markSessionActive: jest.fn(),
        updateAwaitingUserMessageState: jest.fn(),
        updateLocalSessionContext: jest.fn(),
        appendMessageToSessionEvents: jest.fn(),
        removeMessageFromSessionEvents,
        pendingClientMessagesRef,
        queuedMessageStartRef,
        lastQueuedMessageRef,
        queueSubmittingRef,
        setCurrentSession: jest.fn(),
        setMessage,
        setQueueSubmitting,
      }));
      return null;
    };

    await act(async () => root.render(<Harness />));

    let delivered = true;
    await act(async () => {
      delivered = await queueMessageToSession('follow up', {
        sessionId,
        agentId: 'agent-2',
        clearInput: true,
        toolReason: 'test pre-request rollback',
        onDeliveryFailure,
      });
    });

    expect(delivered).toBe(false);
    expect(beginLocalTurn).toHaveBeenCalledWith(sessionId, 'agent-1');
    expect(rollbackLocalTurn).toHaveBeenCalledTimes(1);
    expect(runtimeAPI.executeTool).toHaveBeenCalledTimes(1);
    expect(runtimeAPI.executeTool).toHaveBeenCalledWith(
      expect.anything(),
      'agent-1',
      'chat-owned-device',
      expect.anything()
    );
    expect(conversations.get(sessionId)?.messages).toEqual([]);
    expect(removeMessageFromSessionEvents).toHaveBeenCalledTimes(1);
    expect(pendingClientMessagesRef.current[sessionId]).toBeUndefined();
    expect(queuedMessageStartRef.current[sessionId]).toBeUndefined();
    expect(lastQueuedMessageRef.current[sessionId]).toBeUndefined();
    expect(queueSubmittingRef.current[sessionId]).toBe(false);
    expect(setQueueSubmitting.mock.calls).toEqual([[true], [false]]);
    expect(onDeliveryFailure).toHaveBeenCalledTimes(1);

    const restoreInput = setMessage.mock.calls.at(-1)?.[0];
    expect(typeof restoreInput).toBe('function');
    expect(restoreInput('')).toBe('follow up');
  });

  it('clears the composer optimistically without erasing a newer draft after acknowledgement', async () => {
    const sessionId = 'session-queue-clear';
    const conversations = new Map<string, SessionConversation>();
    conversations.set(sessionId, {
      id: sessionId,
      agentId: 'agent-1',
      messages: [],
      toolExecutions: [],
      lastActivity: new Date(),
    } as unknown as SessionConversation);
    const storeState = {
      getConversation: (id: string) => conversations.get(id),
      appendMessage: (id: string, message: SessionMessage) => {
        const existing = conversations.get(id);
        if (existing) {
          conversations.set(id, { ...existing, messages: [...existing.messages, message] });
        }
      },
      updateConversation: (id: string, conversation: SessionConversation) => {
        conversations.set(id, conversation);
      },
      markMessageAsSent: jest.fn(),
    };
    jest.mocked(useSessionConversationStore.getState).mockReturnValue(storeState as never);

    let acknowledge: ((value: unknown) => void) | undefined;
    jest.mocked(runtimeAPI.executeTool).mockReturnValue(
      new Promise(resolve => {
        acknowledge = resolve;
      }) as never
    );

    const queueSubmittingRef = { current: {} as Record<string, boolean> };
    const pendingClientMessagesRef = {
      current: {} as Record<string, SessionMessage[]>,
    };
    const queuedMessageStartRef = { current: {} as Record<string, number> };
    const lastQueuedMessageRef = {
      current: {} as Record<string, { message: string; timestamp: number }>,
    };
    let messageValue = 'follow up';
    const setMessage = jest.fn((next: string | ((current: string) => string)) => {
      messageValue = typeof next === 'function' ? next(messageValue) : next;
    });
    let queueMessageToSession: ReturnType<typeof useChatInputQueue>['queueMessageToSession'];

    const Harness = () => {
      ({ queueMessageToSession } = useChatInputQueue({
        resolvedAgent: { id: 'agent-1', name: 'Agent One' },
        agentId: 'agent-1',
        currentSession: conversations.get(sessionId),
        resolvedApiAgent: null,
        sessionId,
        sessionIdRef: { current: sessionId },
        showError: jest.fn(),
        info: jest.fn(),
        markSessionActive: jest.fn(),
        updateAwaitingUserMessageState: jest.fn(),
        updateLocalSessionContext: jest.fn(),
        appendMessageToSessionEvents: jest.fn(),
        removeMessageFromSessionEvents: jest.fn(),
        pendingClientMessagesRef,
        queuedMessageStartRef,
        lastQueuedMessageRef,
        queueSubmittingRef,
        setCurrentSession: jest.fn(),
        setMessage,
        setQueueSubmitting: jest.fn(),
      }));
      return null;
    };

    await act(async () => root.render(<Harness />));

    let delivery: Promise<boolean>;
    act(() => {
      delivery = queueMessageToSession('follow up', {
        sessionId,
        clearInput: true,
        toolReason: 'test optimistic composer clear',
      });
    });

    expect(messageValue).toBe('');
    expect(beginLocalTurn).toHaveBeenCalledWith(sessionId, 'agent-1');
    expect(rollbackLocalTurn).not.toHaveBeenCalled();
    expect(setMessage).toHaveBeenCalledTimes(1);

    messageValue = 'newer draft';
    acknowledge?.({ jsonrpc: '2.0', id: 'queue-test', result: { isError: false } });
    await act(async () => {
      await delivery!;
    });

    expect(messageValue).toBe('newer draft');
    expect(setMessage).toHaveBeenCalledTimes(1);
    expect(runtimeAPI.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          name: 'p1_chat',
          arguments: expect.objectContaining({
            action: 'queue_message',
            session_id: sessionId,
            message: 'follow up',
            resume_inactive_session: true,
            __userInitiated: true,
          }),
        }),
      }),
      'agent-1',
      null,
      expect.any(Object)
    );
  });

  it.each(['transport', 'unconfirmed rejection'])(
    'retains a durable pending turn after %s without a receipt',
    async failure => {
      jest.useFakeTimers();
      const sessionId = 'session-queue-unconfirmed';
      const conversations = new Map<string, SessionConversation>();
      conversations.set(sessionId, {
        id: sessionId,
        agentId: 'agent-1',
        messages: [],
        toolExecutions: [],
        lastActivity: new Date(),
      } as unknown as SessionConversation);
      const markMessageAsSent = jest.fn();
      jest.mocked(useSessionConversationStore.getState).mockReturnValue({
        getConversation: (id: string) => conversations.get(id),
        appendMessage: (id: string, message: SessionMessage) => {
          const existing = conversations.get(id);
          if (existing) {
            conversations.set(id, { ...existing, messages: [...existing.messages, message] });
          }
        },
        updateConversation: (id: string, conversation: SessionConversation) => {
          conversations.set(id, conversation);
        },
        markMessageAsSent,
      } as never);
      if (failure === 'transport') {
        jest.mocked(runtimeAPI.executeTool).mockRejectedValue(new Error('connection closed'));
      } else {
        jest.mocked(runtimeAPI.executeTool).mockResolvedValue({
          result: { isError: true, content: [{ text: 'Backend error after delivery' }] },
        } as never);
      }

      const showError = jest.fn();
      let queueMessageToSession: ReturnType<typeof useChatInputQueue>['queueMessageToSession'];
      const Harness = () => {
        ({ queueMessageToSession } = useChatInputQueue({
          resolvedAgent: { id: 'agent-1', name: 'Agent One' },
          agentId: 'agent-1',
          currentSession: conversations.get(sessionId),
          resolvedApiAgent: null,
          sessionId,
          sessionIdRef: { current: sessionId },
          showError,
          info: jest.fn(),
          markSessionActive: jest.fn(),
          updateAwaitingUserMessageState: jest.fn(),
          updateLocalSessionContext: jest.fn(),
          appendMessageToSessionEvents: jest.fn(),
          removeMessageFromSessionEvents: jest.fn(),
          pendingClientMessagesRef: { current: {} },
          queuedMessageStartRef: { current: {} },
          lastQueuedMessageRef: { current: {} },
          queueSubmittingRef: { current: {} },
          setCurrentSession: jest.fn(),
          setMessage: jest.fn(),
          setQueueSubmitting: jest.fn(),
        }));
        return null;
      };

      await act(async () => root.render(<Harness />));
      await act(async () => {
        await expect(
          queueMessageToSession('follow up', {
            sessionId,
            clearInput: true,
            toolReason: 'test unconfirmed acknowledgement',
          })
        ).resolves.toBe(true);
      });
      await act(async () => {
        await jest.runAllTimersAsync();
      });

      expect(runtimeAPI.executeTool).toHaveBeenCalledTimes(6);
      // A lost acknowledgement must reuse the original idempotency key on every retry.
      const attempts = jest.mocked(runtimeAPI.executeTool).mock.calls;
      expect(new Set(attempts.map(([request]) => request.id)).size).toBe(1);
      expect(
        new Set(
          attempts.map(
            ([request]) =>
              (request.params.arguments as { client_message_id: string }).client_message_id
          )
        ).size
      ).toBe(1);
      expect(markMessageAsSent).not.toHaveBeenCalled();
      expect(
        JSON.parse(window.localStorage.getItem('aglit:queued-message-outbox:v1') ?? '[]')
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ sessionId, message: 'follow up' })])
      );
      expect(showError).not.toHaveBeenCalled();
      jest.useRealTimers();
    }
  );
});
