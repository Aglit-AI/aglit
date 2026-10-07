jest.mock('./webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: [] }) },
}));

import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

import { resolveMessageSenderLabel } from '../components/chat/text/messageAuthor';

import {
  areConversationsEquivalent,
  mergeConversationPreservingLocalState,
  useSessionConversationStore,
} from './sessionConversationStore';

const buildTool = (id: string, overrides: Partial<ToolExecutionRecord> = {}): ToolExecutionRecord =>
  ({
    id,
    toolName: 'p1_desktop',
    displayName: 'Desktop Click',
    arguments: { action: 'click' },
    result: null,
    isError: false,
    timestamp: new Date('2026-07-21T12:00:00.000Z'),
    filePath: '',
    metadata: { isExecuting: true },
    ...overrides,
  }) as ToolExecutionRecord;

const buildConversation = (
  toolExecutions: ToolExecutionRecord[],
  overrides: Partial<SessionConversation> = {}
): SessionConversation =>
  ({
    id: 'session-1',
    agentId: 'agent-1',
    agentName: 'Agent',
    sessionPath: '/sessions/session-1',
    startTime: new Date('2026-07-21T12:00:00.000Z'),
    lastActivity: new Date('2026-07-21T12:00:00.000Z'),
    title: 'Session',
    messages: [],
    toolExecutions,
    sessionContext: {},
    ...overrides,
  }) as SessionConversation;

describe('mergeConversationPreservingLocalState tool executions', () => {
  it('preserves existing tool pills when a sparse refresh omits tool executions', () => {
    const existing = buildConversation([buildTool('execution-1')]);
    const incoming = buildConversation([], {
      lastActivity: new Date('2026-07-21T12:00:01.000Z'),
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);

    expect(merged.toolExecutions).toHaveLength(1);
    expect(merged.toolExecutions?.[0]?.id).toBe('execution-1');
  });

  it('updates a matching execution without discarding rich existing fields', () => {
    const existing = buildConversation([
      buildTool('execution-1', {
        result: { content: [{ type: 'text', text: 'proof' }] } as ToolExecutionRecord['result'],
        metadata: { isExecuting: true, screenshotPath: '/proof.png' },
      }),
    ]);
    const incoming = buildConversation([
      buildTool('execution-1', {
        arguments: {},
        result: null,
        metadata: { isExecuting: false, status: 'completed' },
      }),
    ]);

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const execution = merged.toolExecutions?.[0];

    expect(execution?.arguments).toEqual({ action: 'click' });
    expect(execution?.result).toEqual({ content: [{ type: 'text', text: 'proof' }] });
    expect(execution?.metadata).toMatchObject({
      isExecuting: false,
      screenshotPath: '/proof.png',
      status: 'completed',
    });
  });

  it('removes only the exact stale pending execution cleared by authoritative pausedAction', () => {
    const existing = buildConversation(
      [
        buildTool('approval-stale', {
          requiresApproval: true,
          approvalStatus: 'pending',
        }),
        buildTool('historical-execution', {
          metadata: { isExecuting: false, status: 'completed' },
        }),
      ],
      {
        pausedAction: {
          id: 'approval-stale',
          status: 'pending',
          type: 'tool',
        },
        sessionContext: { hasPendingApproval: true },
      }
    );
    const incoming = buildConversation([], {
      pausedAction: null,
      sessionContext: {},
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);

    expect(merged.pausedAction).toBeNull();
    expect(merged.sessionContext?.hasPendingApproval).toBe(false);
    expect(merged.toolExecutions?.map(execution => execution.id)).toEqual(['historical-execution']);
  });
});

describe('mergeConversationPreservingLocalState agent identity', () => {
  it('fills an empty optimistic agentId from a hydrated conversation', () => {
    const existing = buildConversation([], { agentId: '', agentName: '' });
    const incoming = buildConversation([], {
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);

    expect(merged.agentId).toBe('aglit-agle-agent');
    expect(merged.agentName).toBe('Agle');
  });

  it('does not let an empty incoming agentId clobber a known session agent', () => {
    const existing = buildConversation([], {
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
    });
    const incoming = buildConversation([], { agentId: '', agentName: '' });

    const merged = mergeConversationPreservingLocalState(existing, incoming);

    expect(merged.agentId).toBe('aglit-agle-agent');
    expect(merged.agentName).toBe('Agle');
  });
});

describe('mergeConversationPreservingLocalState newest-page windows', () => {
  it('does not let a reconnect placeholder relabel a hydrated transcript', () => {
    const existing = buildConversation([], {
      messages: [
        {
          role: 'assistant',
          content: 'durable reply',
          timestamp: new Date('2026-09-02T21:49:50.108Z'),
          messageType: 'message',
        },
      ],
      sessionContext: { hasOlderMessages: false, loadedMessageCount: 1, totalMessages: 1 },
    });
    const placeholder = buildConversation([], {
      messages: [],
      sessionContext: {
        __aglitPlaceholderSnapshot: true,
        hasOlderMessages: false,
        loadedMessageCount: 0,
        totalMessages: 0,
      } as SessionConversation['sessionContext'],
    });

    const merged = mergeConversationPreservingLocalState(existing, placeholder);

    expect(merged).toBe(existing);
    expect(merged.sessionContext).not.toHaveProperty('__aglitPlaceholderSnapshot', true);
    expect(merged.sessionContext?.loadedMessageCount).toBe(1);
  });

  it('clears the client placeholder marker when the runtime hydrate arrives', () => {
    const placeholder = buildConversation([], {
      sessionContext: {
        __aglitPlaceholderSnapshot: true,
      } as SessionConversation['sessionContext'],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          role: 'user',
          content: 'hi',
          timestamp: new Date('2026-09-02T21:49:33.664Z'),
        },
      ],
      sessionContext: { hasOlderMessages: false, loadedMessageCount: 1, totalMessages: 1 },
    });

    const merged = mergeConversationPreservingLocalState(placeholder, incoming);

    expect((merged.messages ?? []).map(message => message.content)).toEqual(['hi']);
    expect(merged.sessionContext).not.toHaveProperty('__aglitPlaceholderSnapshot');
  });

  it('lets a complete authoritative hydrate replace a larger stale cache', () => {
    const existing = buildConversation([], {
      messages: [
        {
          role: 'user',
          content: 'old task request',
          timestamp: new Date('2026-08-28T03:06:55.000Z'),
          metadata: { timelineSequence: 100 },
        },
        {
          role: 'assistant',
          content: 'old task proof',
          timestamp: new Date('2026-08-28T04:48:20.000Z'),
          messageType: 'message',
          metadata: { timelineSequence: 101 },
        },
      ],
      sessionContext: { hasOlderMessages: false, loadedMessageCount: 2, totalMessages: 2 },
    });
    const incoming = buildConversation([], {
      messages: [
        {
          role: 'user',
          content: 'hi',
          timestamp: new Date('2026-09-02T21:49:33.664Z'),
          metadata: { timelineSequence: 1 },
        },
      ],
      sessionContext: { hasOlderMessages: false, loadedMessageCount: 1, totalMessages: 1 },
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);

    expect((merged.messages ?? []).map(message => message.content)).toEqual(['hi']);
  });

  it('drops stale copies that sit inside a newer page window', () => {
    const existing = buildConversation([], {
      messages: [
        {
          role: 'assistant',
          content: 'stale in-window copy',
          timestamp: new Date('2026-08-28T03:36:16.000Z'),
          messageType: 'thought',
        },
      ],
      sessionContext: { hasOlderMessages: true, loadedMessageCount: 1, totalMessages: 20 },
    });
    const incoming = buildConversation([], {
      messages: [
        {
          role: 'assistant',
          content: 'later progress',
          timestamp: new Date('2026-08-28T03:27:03.000Z'),
          messageType: 'thought',
        },
        {
          role: 'assistant',
          content: 'current tail',
          timestamp: new Date('2026-08-28T04:48:20.000Z'),
          messageType: 'thought',
        },
      ],
      sessionContext: { hasOlderMessages: true, loadedMessageCount: 2, totalMessages: 20 },
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const contents = (merged.messages ?? []).map(message => message.content);

    expect(contents).toEqual(['later progress', 'stale in-window copy', 'current tail']);
  });

  it('keeps already loaded older history below a newest-page snapshot', () => {
    const existing = buildConversation([], {
      messages: [
        {
          role: 'user',
          content: 'original request',
          timestamp: new Date('2026-08-28T03:06:55.000Z'),
        },
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          role: 'assistant',
          content: 'current tail',
          timestamp: new Date('2026-08-28T04:48:20.000Z'),
          messageType: 'thought',
        },
      ],
      sessionContext: { hasOlderMessages: true, loadedMessageCount: 1, totalMessages: 20 },
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const contents = (merged.messages ?? []).map(message => message.content);

    expect(contents).toEqual(['original request', 'current tail']);
  });

  it('keeps live thought cards when a complete primary-card hydrate omits them', () => {
    const existing = buildConversation([], {
      messages: [
        {
          role: 'user',
          content: 'original request',
          timestamp: new Date('2026-09-04T12:00:00.000Z'),
        },
        {
          role: 'assistant',
          content: 'live thought',
          timestamp: new Date('2026-09-04T12:00:05.000Z'),
          messageType: 'thought',
        },
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          role: 'user',
          content: 'original request',
          timestamp: new Date('2026-09-04T12:00:00.000Z'),
        },
        {
          role: 'assistant',
          content: 'The rollout is complete.',
          timestamp: new Date('2026-09-04T12:00:10.000Z'),
          messageType: 'message',
          metadata: { source: 'respond_to_user' },
        },
      ],
      sessionContext: { hasOlderMessages: false, loadedMessageCount: 2, totalMessages: 2 },
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const contents = (merged.messages ?? []).map(message => message.content);

    expect(contents).toEqual(['original request', 'live thought', 'The rollout is complete.']);
  });
});

describe('mergeConversationPreservingLocalState user messages', () => {
  it('uses the canonical message id even when only one copy has a client message id', () => {
    const canonicalId = 'session-1:aglit-agle-agent:message:1';
    const content = 'one exact event';
    const merged = mergeConversationPreservingLocalState(
      buildConversation([], {
        messages: [
          {
            id: canonicalId,
            clientMessageId: 'remote-new-chat-session-1',
            role: 'user',
            content,
            timestamp: new Date('2026-08-29T09:59:46.251Z'),
          },
        ],
      }),
      buildConversation([], {
        messages: [
          {
            id: canonicalId,
            role: 'user',
            content,
            timestamp: new Date('2026-08-29T09:59:46.251Z'),
          },
        ],
      })
    );

    expect(merged.messages).toHaveLength(1);
    expect(merged.messages?.[0]).toMatchObject({
      id: canonicalId,
      clientMessageId: 'remote-new-chat-session-1',
    });
  });

  it('collapses launch, live, and history copies of the same user turn', () => {
    const content =
      'can you debug why the other employees are not working? When I click on Milly, it just gets stuck on loading screen infinitely';
    const existing = buildConversation([], {
      messages: [
        {
          id: 'remote-new-chat-session-1',
          clientMessageId: 'remote-new-chat-session-1',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T07:42:59.800Z'),
          status: 'queued',
        },
        {
          id: 'remote-new-chat-session-1',
          clientMessageId: 'remote-new-chat-session-1',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T07:42:59.900Z'),
        },
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          id: 'remote-new-chat-session-1',
          clientMessageId: 'remote-new-chat-session-1',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T07:42:59.654Z'),
        },
        {
          clientMessageId: 'remote-new-chat-session-1',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T07:43:00.010Z'),
          status: 'queued',
        },
      ],
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const userMessages = (merged.messages ?? []).filter(message => message.role === 'user');

    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]?.id).toBe('remote-new-chat-session-1');
    expect(userMessages[0]?.clientMessageId).toBe('remote-new-chat-session-1');
    expect(userMessages[0]?.content).toBe(content);
  });

  it('preserves user turns that carry distinct ids', () => {
    const content = 'hi there';
    const existing = buildConversation([], {
      messages: [
        {
          id: 'remote-new-chat-session-1',
          clientMessageId: 'remote-new-chat-session-1',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T22:49:11.000Z'),
          status: 'queued',
          metadata: { source: 'remote_new_chat_handoff' },
        },
        {
          id: 'local-optimistic-session-1-abc',
          clientMessageId: 'local-optimistic-session-1-abc',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T22:49:11.050Z'),
          status: 'sent',
          metadata: { source: 'local_optimistic_text_send' },
        },
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          id: 'session-1:aglit-agle-agent:message:5',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T22:49:11.109Z'),
        },
      ],
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const userMessages = (merged.messages ?? []).filter(message => message.role === 'user');

    expect(userMessages).toHaveLength(3);
    expect(userMessages.map(message => message.id)).toEqual([
      'remote-new-chat-session-1',
      'local-optimistic-session-1-abc',
      'session-1:aglit-agle-agent:message:5',
    ]);
  });

  it('preserves assistant events with distinct identities instead of matching by text proximity', () => {
    const content = 'Hi Allen — good to see you.';
    const existing = buildConversation([], {
      messages: [
        {
          role: 'assistant',
          content,
          timestamp: new Date('2026-08-22T22:49:12.000Z'),
          messageType: 'thought',
        },
        {
          id: 'client-asst-1',
          role: 'assistant',
          content,
          timestamp: new Date('2026-08-22T22:49:12.200Z'),
        },
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          id: 'session-1:aglit-agle-agent:respond-to-user:tool-1',
          role: 'assistant',
          content: `${content} What can I help with?`,
          timestamp: new Date('2026-08-22T22:49:12.400Z'),
          messageType: 'message',
        },
      ],
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const assistantMessages = (merged.messages ?? []).filter(
      message => message.role === 'assistant'
    );

    expect(assistantMessages).toHaveLength(3);
    expect(assistantMessages.map(message => message.id ?? null)).toEqual([
      null,
      'client-asst-1',
      'session-1:aglit-agle-agent:respond-to-user:tool-1',
    ]);
  });

  it('keeps two intentional user sends with distinct client message ids', () => {
    const content = 'retry this';
    const existing = buildConversation([], {
      messages: [
        {
          clientMessageId: 'client-msg-1',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T07:42:59.000Z'),
        },
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          clientMessageId: 'client-msg-2',
          role: 'user',
          content,
          timestamp: new Date('2026-08-22T07:43:05.000Z'),
        },
      ],
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const userMessages = (merged.messages ?? []).filter(message => message.role === 'user');

    expect(userMessages).toHaveLength(2);
  });
});

describe('mergeConversationPreservingLocalState anonymous thoughts', () => {
  it('does not duplicate identity-less thought cards across repeated hydrates', () => {
    const thought = {
      role: 'assistant' as const,
      content: 'Working on the rollout',
      messageType: 'thought' as const,
      timestamp: new Date('2026-09-05T06:00:00.000Z'),
      metadata: { isReasoning: true },
    };
    const existing = buildConversation([], { messages: [thought] });
    const incoming = buildConversation([], { messages: [thought] });

    const mergedOnce = mergeConversationPreservingLocalState(existing, incoming);
    const mergedTwice = mergeConversationPreservingLocalState(mergedOnce, incoming);

    expect(mergedOnce.messages).toHaveLength(1);
    expect(mergedTwice.messages).toHaveLength(1);
  });

  it('keeps an already-rendered thought when a primary-card page omits reasoning', () => {
    const thought = {
      role: 'assistant' as const,
      content: 'Working on the rollout',
      messageType: 'thought' as const,
      timestamp: new Date('2026-09-05T06:00:00.000Z'),
      metadata: { isReasoning: true },
    };
    const existing = buildConversation([], {
      messages: [
        {
          id: 'session-1:agent-1:message:1',
          role: 'user',
          content: 'Ship it',
          timestamp: new Date('2026-09-05T05:59:00.000Z'),
        },
        thought,
      ],
    });
    const incoming = buildConversation([], {
      messages: [
        {
          id: 'session-1:agent-1:message:1',
          role: 'user',
          content: 'Ship it',
          timestamp: new Date('2026-09-05T05:59:00.000Z'),
        },
      ],
      sessionContext: {
        hasOlderMessages: false,
        loadedMessageCount: 1,
        totalMessages: 1,
      },
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    expect((merged.messages ?? []).map(message => message.messageType ?? message.role)).toEqual([
      'user',
      'thought',
    ]);
  });

  it('does not overflow when merging a large timestamp window', () => {
    const messages = Array.from({ length: 70_000 }, (_, index) => ({
      id: `session-1:agent-1:message:${index}`,
      role: 'assistant' as const,
      content: 'x',
      timestamp: new Date(Date.UTC(2026, 0, 1) + index * 1000),
    }));
    const incoming = buildConversation([], { messages });

    expect(() => mergeConversationPreservingLocalState(null, incoming)).not.toThrow();
  });
});

describe('areConversationsEquivalent', () => {
  it('adopts refreshed awaiting-user state even when the transcript is unchanged', () => {
    const cached = buildConversation([], { sessionContext: { awaitingUserMessage: false } });
    const refreshed = buildConversation([], { sessionContext: { awaitingUserMessage: true } });
    useSessionConversationStore.getState().clearConversation(cached.id);
    useSessionConversationStore.getState().updateConversation(cached.id, cached);

    useSessionConversationStore.getState().updateConversation(refreshed.id, refreshed);

    expect(useSessionConversationStore.getState().getConversation(cached.id)?.sessionContext
      .awaitingUserMessage).toBe(true);
  });

  it('adopts a completed tool after reconnect without adding another transcript row', () => {
    const cached = buildConversation([buildTool('execution-1')]);
    const refreshed = buildConversation([buildTool('execution-1', {
      metadata: { isExecuting: false, status: 'completed' },
    })]);
    useSessionConversationStore.getState().clearConversation(cached.id);
    useSessionConversationStore.getState().updateConversation(cached.id, cached);

    useSessionConversationStore.getState().updateConversation(refreshed.id, refreshed);

    const conversation = useSessionConversationStore.getState().getConversation(cached.id);
    expect(conversation?.toolExecutions).toHaveLength(1);
    expect(conversation?.toolExecutions[0].metadata?.isExecuting).toBe(false);
  });

  it('adopts corrected middle-message text of the same length during hydration', () => {
    const messages = ['first', 'before', 'last'].map((content, index) => ({
      id: `message-${index}`,
      role: 'assistant' as const,
      content,
      timestamp: new Date('2026-09-01T18:01:00.000Z'),
    }));
    const cached = buildConversation([], { messages });
    const refreshed = buildConversation([], {
      messages: messages.map((message, index) => index === 1
        ? { ...message, content: 'after!' } : message),
    });
    expect(areConversationsEquivalent(cached, refreshed)).toBe(false);
  });

  it('refreshes an unchanged transcript when hydration supplies a middle message sender', () => {
    const messages = ['first', 'middle', 'last'].map(id => ({
      id,
      role: 'user' as const,
      content: 'Same text',
      timestamp: new Date('2026-09-30T22:54:12.000Z'),
    }));
    const left = buildConversation([], { messages });
    const right = buildConversation([], {
      messages: messages.map((message, index) =>
        index === 1
          ? {
              ...message,
              metadata: { author: { kind: 'user', id: 'qa@example.com', displayName: 'QA' } },
            }
          : message
      ),
    });
    expect(areConversationsEquivalent(left, right)).toBe(false);
    expect(areConversationsEquivalent(right, { ...right })).toBe(true);
  });

  it('invalidates cached rendering when an older assignment gains its presentation', () => {
    const left = buildConversation([buildTool('assignment'), buildTool('later')]);
    const right = {
      ...left,
      toolExecutions: left.toolExecutions?.map((tool, index) =>
        index
          ? tool
          : {
              ...tool,
              metadata: {
                ...tool.metadata,
                employeeTask: {
                  handoff: { task_id: 'task', employee_name: 'Agle' },
                  employee: { chatPath: '/employees/agle/chats/task' },
                },
              },
            }
      ),
    };
    expect(areConversationsEquivalent(left, right)).toBe(false);
  });
  it('does not walk nested tool payloads or cyclic metadata', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const left = buildConversation(
      [
        buildTool('execution-1', {
          result: { nested: cyclic } as ToolExecutionRecord['result'],
        }),
      ],
      {
        messages: [
          {
            id: 'session-1:agent-1:message:1',
            role: 'assistant',
            content: 'Done',
            timestamp: new Date('2026-09-05T06:00:00.000Z'),
            metadata: cyclic,
          },
        ],
      }
    );
    const right = {
      ...left,
      lastActivity: new Date('2026-09-05T06:01:00.000Z'),
      toolExecutions: left.toolExecutions?.map(execution => ({ ...execution })),
      messages: left.messages?.map(message => ({ ...message })),
    };

    expect(() => areConversationsEquivalent(left, right)).not.toThrow();
    expect(areConversationsEquivalent(left, right)).toBe(true);
  });
});

describe('message sender hydration through snapshot merging', () => {
  it('keeps legacy coordination unknown when snapshots contain no sender provenance', () => {
    const message = {
      id: 'legacy-coordination',
      role: 'user' as const,
      content: 'Allen requested this task; Mike is the manager',
      timestamp: new Date('2026-07-21T12:00:00.000Z'),
      metadata: { source: 'manager_task_follow_up' },
    };
    const existing = buildConversation([], { messages: [message] });
    const incoming = buildConversation([], { messages: [{ ...message }] });
    const merged = mergeConversationPreservingLocalState(existing, incoming);
    expect(merged.messages[0].metadata?.author).toBeUndefined();
    expect(
      resolveMessageSenderLabel({
        message: merged.messages[0],
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Unknown sender');
  });

  it.each(['user', 'agent'] as const)(
    'hydrates a matching cached row with a verified %s author',
    kind => {
      const message = {
        id: 'persisted-row',
        role: 'user' as const,
        content: 'Please continue',
        timestamp: new Date('2026-07-21T12:00:00.000Z'),
        metadata: { source: 'manager_task_follow_up' },
      };
      const author = {
        kind,
        id: kind === 'user' ? 'qa@example.com' : 'qa-agent',
        displayName: 'QA',
      };
      const existing = buildConversation([], { messages: [message] });
      const incoming = buildConversation([], {
        messages: [{ ...message, metadata: { ...message.metadata, author } }],
      });
      const merged = mergeConversationPreservingLocalState(existing, incoming);
      expect(merged.messages).toHaveLength(1);
      expect(merged.messages[0].metadata?.author).toEqual(author);
      expect(areConversationsEquivalent(existing, merged)).toBe(false);
      expect(
        resolveMessageSenderLabel({ message: merged.messages[0], isAssistantMessage: false })
      ).toBe('QA');

      // A compact live event without speaker fields must not regress to Unknown sender.
      const sparse = mergeConversationPreservingLocalState(merged, existing);
      expect(sparse.messages[0].metadata?.author).toEqual(author);
      expect(
        resolveMessageSenderLabel({ message: sparse.messages[0], isAssistantMessage: false })
      ).toBe('QA');
    }
  );

  it('uses the newly verified speaker instead of a stale cached speaker', () => {
    const message = {
      id: 'persisted-row',
      role: 'user' as const,
      content: 'Continue',
      timestamp: new Date('2026-07-21T12:00:00.000Z'),
    };
    const existing = buildConversation([], {
      messages: [
        {
          ...message,
          metadata: { author: { kind: 'user', id: 'old@example.com', displayName: 'Old' } },
        },
      ],
    });
    const author = { kind: 'agent', id: 'qa-agent', displayName: 'QA' };
    const incoming = buildConversation([], { messages: [{ ...message, metadata: { author } }] });
    expect(
      mergeConversationPreservingLocalState(existing, incoming).messages[0].metadata?.author
    ).toEqual(author);
  });
});
