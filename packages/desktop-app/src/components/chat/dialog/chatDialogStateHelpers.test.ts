jest.mock('../../../analytics', () => ({
  analytics: {
    track: jest.fn(),
    identify: jest.fn(),
    reset: jest.fn(),
  },
}));

jest.mock('../../../hooks/internal/sessionEventsManager', () => ({
  sessionEventsManager: {
    registerSessionHandler: jest.fn(),
    unregisterSessionHandler: jest.fn(),
    addSessionEvent: jest.fn(),
    getSessionEvents: jest.fn(() => []),
    clearSessionEvents: jest.fn(),
  },
}));

jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_SESSION_DEBUG_LOGS: false,
  sessionDebugLog: jest.fn(),
}));

const {
  isTransientCapacityMessage,
  isTerminalCapacityMessage,
  resolveCompletionApprovalStatus,
  isPendingApprovalExecution,
  isResolvedApprovalExecution,
  hasAnyAssistantMessage,
  hasAssistantThoughtAfterLastUser,
  isConversationHistoryFullyHydrated,
  getUnprocessedSessionEventStartIndex,
  shouldSuppressSlowTextFillers,
  snapshotToLiveStreamEvent,
  toAgentSummary,
  shouldSkipSessionHydrationFetch,
  releaseApprovalRunStateIfInactive,
  shouldReleaseApprovalRunState,
  resolveAuthoritativePausedAction,
  hasPersistedPendingApproval,
  createChatStreamEventOwnerId,
} = require('./chatDialogStateHelpers');
const {
  shouldQueueTextInputForPendingApproval,
  isStalePendingApprovalError,
} = require('./useToolApproval');
const { sanitizeConversationUserMessages } = require('./chatDialogStateText');
const { resolveToolDialogUpdate } = require('./chatDialogStateText');

describe('composer delivery dialog text', () => {
  it('does not replace filler with internal delivery reasons', () => {
    expect(
      resolveToolDialogUpdate({
        id: 'delivery',
        toolName: 'p1_chat',
        arguments: {
          action: 'queue_message',
          __userInitiated: true,
          x_aglit_ai_tool_reason: 'UI: Deliver chat turn with durable follow-up',
        },
      })
    ).toBeNull();
  });
});

describe('createChatStreamEventOwnerId', () => {
  it('uses the runtime UUID implementation when available', () => {
    expect(
      createChatStreamEventOwnerId(
        { randomUUID: () => 'runtime-uuid' },
        () => 1,
        () => 0.5
      )
    ).toBe('runtime-uuid');
  });

  it('creates a stable-shape fallback when randomUUID is unavailable', () => {
    expect(
      createChatStreamEventOwnerId(
        {},
        () => 123,
        () => 0.5
      )
    ).toBe('chat-stream-3f-i');
  });
});

describe('resolveAuthoritativePausedAction', () => {
  it('turns an omitted or null hydrated approval snapshot into an authoritative clear', () => {
    expect(resolveAuthoritativePausedAction({})).toBeNull();
    expect(resolveAuthoritativePausedAction({ pausedAction: null })).toBeNull();
  });

  it('preserves the exact pending approval identity supplied by chat history', () => {
    const pausedAction = { id: 'approval-123', status: 'pending' };
    expect(resolveAuthoritativePausedAction({ pausedAction })).toBe(pausedAction);
  });
});

describe('hasPersistedPendingApproval', () => {
  const staleApproval = {
    id: 'approval-stale',
    status: 'pending',
    type: 'tool',
  };

  it('lets an authoritative null pausedAction clear stale props and tool records', () => {
    expect(
      hasPersistedPendingApproval({
        authoritativeConversation: {
          id: 'session-1',
          pausedAction: null,
          toolExecutions: [
            {
              id: 'approval-stale',
              requiresApproval: true,
              approvalStatus: 'pending',
            },
          ],
        },
        authoritativeHydratedAt: 123,
        fallbackConversations: [
          {
            id: 'session-1',
            pausedAction: staleApproval,
            sessionContext: { hasPendingApproval: true },
          },
        ],
      })
    ).toBe(false);
  });

  it('preserves the exact authoritative pending approval', () => {
    expect(
      hasPersistedPendingApproval({
        authoritativeConversation: { id: 'session-1', pausedAction: staleApproval },
        authoritativeHydratedAt: 123,
        fallbackConversations: [],
      })
    ).toBe(true);
  });

  it('does not classify a raw user-input waiter as a persisted approval', () => {
    expect(
      hasPersistedPendingApproval({
        authoritativeConversation: {
          id: 'session-1',
          pausedAction: {
            id: 'clarification-1',
            status: 'pending',
            type: 'manual',
          },
        },
        authoritativeHydratedAt: 123,
        fallbackConversations: [],
      })
    ).toBe(false);
  });

  it('uses persisted fallback signals only before authoritative hydration completes', () => {
    expect(
      hasPersistedPendingApproval({
        authoritativeConversation: { id: 'session-1', pausedAction: null },
        authoritativeHydratedAt: 0,
        fallbackConversations: [{ id: 'session-1', sessionContext: { hasPendingApproval: true } }],
      })
    ).toBe(true);
  });
});

describe('isTerminalCapacityMessage', () => {
  it('returns true for terminal capacity indicators', () => {
    expect(isTerminalCapacityMessage('TerminalQuotaError: capacity reached')).toBe(true);
    expect(isTerminalCapacityMessage('Terminal quota exceeded')).toBe(true);
    expect(isTerminalCapacityMessage('terminal capacity limit hit')).toBe(true);
  });

  it('returns false for generic capacity or 429 errors', () => {
    expect(isTerminalCapacityMessage('You have exhausted your capacity on this model.')).toBe(
      false
    );
    expect(isTerminalCapacityMessage('HTTP 429 Too Many Requests')).toBe(false);
  });
});

describe('snapshotToLiveStreamEvent', () => {
  it('preserves backend stream presentation metadata from snapshots', () => {
    const stream = snapshotToLiveStreamEvent(
      {
        streamId: 'stream-1',
        appId: 'desktop',
        appName: 'Desktop',
        windowName: 'Display 1',
        displayName: 'Main Display',
        alias: 'primary-display',
        status: 'running',
      },
      'session-1',
      'agent-1'
    );

    expect(stream?.displayName).toBe('Main Display');
    expect(stream?.alias).toBe('primary-display');
  });
});

describe('isTransientCapacityMessage', () => {
  it('returns true for gemini retryable capacity wording', () => {
    expect(
      isTransientCapacityMessage(
        'You have exhausted your capacity on this model. Your quota will reset after 5s.'
      )
    ).toBe(true);
    expect(isTransientCapacityMessage('RetryableQuotaError: capacity throttling')).toBe(true);
  });

  it('returns false for hard plan/upgrade wording', () => {
    expect(
      isTransientCapacityMessage(
        "You've used up your limits for Google for model gemini-2.5-flash. Upgrade your plan."
      )
    ).toBe(false);
  });
});

describe('shouldReleaseApprovalRunState', () => {
  it('releases stale chat activity only when the approval response confirms no provider is active', () => {
    expect(shouldReleaseApprovalRunState(false)).toBe(true);
    expect(shouldReleaseApprovalRunState(true)).toBe(false);
    expect(shouldReleaseApprovalRunState(undefined)).toBe(false);
  });

  it('releases the stale send latch exactly once before the next follow-up', () => {
    const release = jest.fn();

    expect(releaseApprovalRunStateIfInactive(false, release)).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(releaseApprovalRunStateIfInactive(true, release)).toBe(false);
    expect(releaseApprovalRunStateIfInactive(undefined, release)).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('resolveCompletionApprovalStatus', () => {
  it('marks previously pending approvals as approved on successful completion', () => {
    expect(
      resolveCompletionApprovalStatus({
        completionApprovalStatus: undefined,
        previousApprovalStatus: 'pending',
        isError: false,
      })
    ).toBe('approved');
  });

  it('marks previously pending approvals as rejected on error completion', () => {
    expect(
      resolveCompletionApprovalStatus({
        completionApprovalStatus: undefined,
        previousApprovalStatus: 'pending',
        isError: true,
      })
    ).toBe('rejected');
  });

  it('prefers explicit completion approval status when provided', () => {
    expect(
      resolveCompletionApprovalStatus({
        completionApprovalStatus: 'approved',
        previousApprovalStatus: 'pending',
        isError: true,
      })
    ).toBe('approved');
  });
});

describe('isPendingApprovalExecution', () => {
  const buildExecution = (overrides = {}) => ({
    id: 'tool-1',
    toolName: 'custom_web_chatgpt',
    arguments: {},
    result: null,
    isError: false,
    timestamp: new Date(),
    filePath: '',
    metadata: {},
    ...overrides,
  });

  it('does not treat resolved top-level approval as pending even if metadata is stale', () => {
    const execution = buildExecution({
      approvalStatus: 'approved',
      metadata: {
        approvalStatus: 'pending',
      },
    });
    expect(isPendingApprovalExecution(execution)).toBe(false);
  });

  it('treats execution as pending when only metadata reports pending', () => {
    const execution = buildExecution({
      approvalStatus: undefined,
      metadata: {
        approvalStatus: 'pending',
      },
    });
    expect(isPendingApprovalExecution(execution)).toBe(true);
  });

  it('treats an approved execution that later failed as resolved', () => {
    const execution = buildExecution({
      approvalStatus: 'approved',
      isError: true,
      metadata: {
        approvalStatus: 'pending',
        status: 'error',
        errorText: 'Terminal attached but emitted no initial shell output',
      },
    });
    expect(isResolvedApprovalExecution(execution)).toBe(true);
    expect(isPendingApprovalExecution(execution)).toBe(false);
  });

  it('does not resurrect a stale top-level pending status over rejected metadata', () => {
    const execution = buildExecution({
      approvalStatus: 'pending',
      result: 'PENDING_APPROVAL',
      requiresApproval: true,
      metadata: {
        approvalStatus: 'rejected',
        status: 'rejected',
      },
    });
    expect(isResolvedApprovalExecution(execution)).toBe(true);
    expect(isPendingApprovalExecution(execution)).toBe(false);
  });

  it.each(['request_clarification', 'respond_to_user'])(
    'does not rebuild a %s input waiter as an approval',
    action => {
      const execution = buildExecution({
        toolName: 'p1_system',
        arguments: { action },
        approvalStatus: 'pending',
        result: 'PENDING_APPROVAL',
        requiresApproval: true,
      });
      expect(isPendingApprovalExecution(execution)).toBe(false);
    }
  );
});

describe('shouldQueueTextInputForPendingApproval', () => {
  it('returns true only for pending approvals', () => {
    expect(shouldQueueTextInputForPendingApproval('pending')).toBe(true);
    expect(shouldQueueTextInputForPendingApproval('approved')).toBe(false);
    expect(shouldQueueTextInputForPendingApproval('rejected')).toBe(false);
    expect(shouldQueueTextInputForPendingApproval(null)).toBe(false);
  });
});

describe('shouldSuppressSlowTextFillers', () => {
  it('suppresses fillers while an approval is pending', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: 'pending',
        sessionHasPendingApproval: false,
      })
    ).toBe(true);
  });

  it('suppresses fillers when the session still reports a pending approval', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: null,
        sessionHasPendingApproval: true,
      })
    ).toBe(true);
  });

  it('allows fillers when there is no pending approval state', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: 'approved',
        sessionHasPendingApproval: false,
      })
    ).toBe(false);
  });

  it('suppresses fillers for gemini chat turns to avoid synthetic thought text', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: 'approved',
        sessionHasPendingApproval: false,
        chatProvider: 'gemini',
      })
    ).toBe(true);
  });

  it('does not suppress fillers for non-gemini providers when no approvals are pending', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: 'approved',
        sessionHasPendingApproval: false,
        chatProvider: 'openai',
      })
    ).toBe(false);
  });
});

describe('isStalePendingApprovalError', () => {
  it('returns true for stale approval not-found errors', () => {
    expect(
      isStalePendingApprovalError('Tool execution ID "abc" not found in pending approvals.')
    ).toBe(true);
  });

  it('returns true for no-pending-approvals errors', () => {
    expect(isStalePendingApprovalError('No pending tool approvals to approve.')).toBe(true);
  });

  it('returns false for unrelated approval failures', () => {
    expect(isStalePendingApprovalError('Touch ID is required to approve tools.')).toBe(false);
  });
});

describe('toAgentSummary', () => {
  it('preserves the exact agent name when a managed suffix is present', () => {
    const summary = toAgentSummary({
      id: 'handshake-lucas-agent',
      name: 'Handy (Handshake)',
      managedSource: {
        companyName: 'Handshake',
        companyId: 'joinhandshake.com',
        slug: 'handshake-aglit',
      },
    });

    expect(summary?.name).toBe('Handy (Handshake)');
  });

  it('keeps trailing parenthetical when it is not a managed company suffix', () => {
    const summary = toAgentSummary({
      id: 'handshake-lucas-agent',
      name: 'Handy (Preview)',
      managedSource: {
        companyName: 'Handshake',
        companyId: 'joinhandshake.com',
        slug: 'handshake-aglit',
      },
    });

    expect(summary?.name).toBe('Handy (Preview)');
  });

  it('preserves the exact legacy agent name without managedSource metadata', () => {
    const summary = toAgentSummary({
      id: 'import123_handshake-lucas-agent',
      name: 'Handy (Handshake)',
    });

    expect(summary?.name).toBe('Handy (Handshake)');
  });
});

describe('isConversationHistoryFullyHydrated', () => {
  it('returns false for cached conversations without pagination metadata', () => {
    expect(
      isConversationHistoryFullyHydrated({
        id: 'session-1',
        agentId: 'root-agent',
        agentName: 'Assistant',
        sessionPath: '',
        startTime: new Date(),
        lastActivity: new Date(),
        title: 'Session',
        messages: [{ role: 'user', content: 'hello', timestamp: new Date() }],
        toolExecutions: [],
        sessionContext: {},
      })
    ).toBe(false);
  });

  it('returns false when the server says older history is still available', () => {
    expect(
      isConversationHistoryFullyHydrated({
        id: 'session-2',
        agentId: 'root-agent',
        agentName: 'Assistant',
        sessionPath: '',
        startTime: new Date(),
        lastActivity: new Date(),
        title: 'Session',
        messages: [{ role: 'user', content: 'hello', timestamp: new Date() }],
        toolExecutions: [],
        sessionContext: {
          totalMessages: 100,
          loadedMessageCount: 40,
          hasOlderMessages: true,
          totalToolCalls: 0,
          loadedToolExecutionCount: 0,
          hasOlderToolExecutions: false,
        },
      })
    ).toBe(false);
  });

  it('returns true when both messages and tools are fully loaded', () => {
    expect(
      isConversationHistoryFullyHydrated({
        id: 'session-3',
        agentId: 'root-agent',
        agentName: 'Assistant',
        sessionPath: '',
        startTime: new Date(),
        lastActivity: new Date(),
        title: 'Session',
        messages: [{ role: 'assistant', content: 'done', timestamp: new Date() }],
        toolExecutions: [],
        sessionContext: {
          totalMessages: 1,
          loadedMessageCount: 1,
          hasOlderMessages: false,
          totalToolCalls: 0,
          loadedToolExecutionCount: 0,
          hasOlderToolExecutions: false,
        },
      })
    ).toBe(true);
  });
});

describe('sanitizeConversationUserMessages', () => {
  const buildConversation = (messages: any[]) => ({
    id: 'session-1',
    agentId: 'root-agent',
    agentName: 'Assistant',
    sessionPath: '',
    startTime: new Date('2026-01-01T00:00:00.000Z'),
    lastActivity: new Date('2026-01-01T00:00:00.000Z'),
    title: 'Session',
    messages,
    toolExecutions: [],
    sessionContext: {},
  });

  it('dedupes a local user message when the server echoes the same text', () => {
    const conversation = buildConversation([
      {
        id: 'local-optimistic-session-1-a',
        clientMessageId: 'client-msg:1',
        role: 'user',
        content: 'hello',
        timestamp: new Date('2026-01-01T00:00:00.000Z'),
        metadata: { source: 'local_optimistic_text_send' },
      },
      {
        id: 'server-message-1',
        role: 'user',
        content: 'hello',
        timestamp: new Date('2026-01-01T00:00:01.000Z'),
      },
    ]);

    const sanitized = sanitizeConversationUserMessages(conversation);

    expect(sanitized.messages).toHaveLength(1);
    expect(sanitized.messages[0].id).toBe('server-message-1');
    expect(sanitized.messages[0].clientMessageId).toBe('client-msg:1');
  });

  it('dedupes user messages with the same client message id', () => {
    const conversation = buildConversation([
      {
        id: 'client-copy',
        clientMessageId: 'client-msg:shared',
        role: 'user',
        content: 'open notes',
        timestamp: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'server-copy',
        clientMessageId: 'client-msg:shared',
        role: 'user',
        content: 'open notes',
        timestamp: new Date('2026-01-01T00:00:01.000Z'),
      },
    ]);

    const sanitized = sanitizeConversationUserMessages(conversation);

    expect(sanitized.messages).toHaveLength(1);
    expect(sanitized.messages[0].id).toBe('server-copy');
  });

  it('dedupes launch, local optimistic, and server copies with distinct ids', () => {
    const conversation = buildConversation([
      {
        id: 'remote-new-chat-session-1',
        clientMessageId: 'remote-new-chat-session-1',
        role: 'user',
        content: 'hi there',
        timestamp: new Date('2026-08-22T22:49:11.000Z'),
        status: 'queued',
        metadata: { source: 'remote_new_chat_handoff' },
      },
      {
        id: 'local-optimistic-session-1-abc',
        clientMessageId: 'local-optimistic-session-1-abc',
        role: 'user',
        content: 'hi there',
        timestamp: new Date('2026-08-22T22:49:11.050Z'),
        status: 'sent',
        metadata: { source: 'local_optimistic_text_send' },
      },
      {
        id: 'session-1:aglit-agle-agent:message:5',
        role: 'user',
        content: 'hi there',
        timestamp: new Date('2026-08-22T22:49:11.109Z'),
      },
    ]);

    const sanitized = sanitizeConversationUserMessages(conversation);

    expect(sanitized.messages).toHaveLength(1);
    expect(sanitized.messages[0].id).toBe('session-1:aglit-agle-agent:message:5');
  });

  it('keeps repeated user messages when neither copy has client-side evidence', () => {
    const conversation = buildConversation([
      {
        id: 'server-message-1',
        role: 'user',
        content: 'hello',
        timestamp: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'server-message-2',
        role: 'user',
        content: 'hello',
        timestamp: new Date('2026-01-01T00:00:01.000Z'),
      },
    ]);

    const sanitized = sanitizeConversationUserMessages(conversation);

    expect(sanitized.messages).toHaveLength(2);
    expect(sanitized).toBe(conversation);
  });
});

describe('getUnprocessedSessionEventStartIndex', () => {
  it('reads only the newly appended tail when the event cursor advances', () => {
    expect(getUnprocessedSessionEventStartIndex(2500, 2600, 2597)).toBe(2497);
  });

  it('falls back to the full current buffer when trim exceeded the unprocessed window', () => {
    expect(getUnprocessedSessionEventStartIndex(2500, 5000, 2000)).toBe(0);
  });

  it('returns the buffer end when nothing new needs processing', () => {
    expect(getUnprocessedSessionEventStartIndex(2500, 5000, 5000)).toBe(2500);
  });
});

describe('assistant text detection', () => {
  it('ignores hidden assistant output after the latest user', () => {
    expect(
      hasAssistantThoughtAfterLastUser([
        { role: 'user', content: 'help' },
        { role: 'assistant', content: 'hidden prewarm', hidden: true },
      ])
    ).toBe(false);
  });

  it('keeps the current turn boundary across hidden user context', () => {
    expect(
      hasAssistantThoughtAfterLastUser([
        { role: 'user', content: 'help' },
        { role: 'assistant', content: 'Working on it', messageType: 'thought' },
        { role: 'user', content: 'system context', hidden: true },
      ])
    ).toBe(true);
  });

  it('does not treat an empty assistant chunk as a response', () => {
    expect(
      hasAssistantThoughtAfterLastUser([
        { role: 'user', content: 'help' },
        { role: 'assistant', content: '' },
      ])
    ).toBe(false);
  });

  it('allows filler for a new turn after an earlier assistant reply', () => {
    const messages = [
      { role: 'assistant', content: 'Earlier response', messageType: 'message' },
      { role: 'user', content: 'hello again' },
    ];
    expect(hasAnyAssistantMessage(messages)).toBe(true);
    expect(hasAssistantThoughtAfterLastUser(messages)).toBe(false);
  });

  it('treats a final assistant message after the last user as enough to suppress filler', () => {
    const messages = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'done', messageType: 'message' },
    ];
    expect(hasAnyAssistantMessage(messages)).toBe(true);
    expect(hasAssistantThoughtAfterLastUser(messages)).toBe(true);
  });

  it('treats structured assistant content as a real message', () => {
    const messages = [
      { role: 'user', content: 'hello' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Structured final response' },
          { type: 'tool_result', content: 'ignored for detection' },
        ],
      },
    ];
    expect(hasAnyAssistantMessage(messages)).toBe(true);
    expect(hasAssistantThoughtAfterLastUser(messages)).toBe(true);
  });

  it('treats tool-only assistant messages as a real response', () => {
    const messages = [
      { role: 'user', content: 'open chrome' },
      {
        role: 'assistant',
        content: '',
        tools: [{ toolName: 'p1_browser', arguments: { action: 'navigate' } }],
      },
    ];
    expect(hasAnyAssistantMessage(messages)).toBe(true);
    expect(hasAssistantThoughtAfterLastUser(messages)).toBe(true);
  });
});

describe('shouldSkipSessionHydrationFetch', () => {
  it('reuses a recently hydrated timeline instead of refetching', () => {
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 4,
        lastHydratedAt: 20_000,
        now: 30_000,
        ttlMs: 20_000,
      })
    ).toBe(true);
  });

  it('does not treat a local cache as permanently hydrated', () => {
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 40,
        lastHydratedAt: 1_000,
        now: 130_000,
      })
    ).toBe(false);
  });

  it('keeps a cached timeline for two minutes before refetching', () => {
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 4,
        lastHydratedAt: 1_000,
        now: 60_000,
      })
    ).toBe(true);
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 4,
        lastHydratedAt: 1_000,
        now: 130_000,
      })
    ).toBe(false);
  });

  it('refetches when the cached timeline is empty or stale', () => {
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 0,
        lastHydratedAt: 20_000,
        now: 21_000,
      })
    ).toBe(false);
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 4,
        lastHydratedAt: 0,
        now: 21_000,
      })
    ).toBe(false);
    expect(
      shouldSkipSessionHydrationFetch({
        cachedMessageCount: 4,
        lastHydratedAt: 1_000,
        now: 30_000,
        ttlMs: 20_000,
      })
    ).toBe(false);
  });
});
