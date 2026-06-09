/**
 * Session Conversation Store
 *
 * Session-scoped conversation cache for the current window.
 * Heavy conversation payloads are hydrated per window instead of being
 * broadcast across BrowserWindows.
 */

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';
import { create } from 'zustand';

type SessionContext = SessionConversation['sessionContext'];
type LastDialogKind = SessionContext['lastDialogKind'];

const MAX_CACHED_CONVERSATIONS = 8;

const stripConversationSnapshots = (conversation: SessionConversation): SessionConversation => {
  const { liveStreamSnapshots: _liveStreamSnapshots, ...rest } = conversation;
  return rest as SessionConversation;
};

const stripToolExecutionFullData = <T>(execution: T): T => {
  if (!execution || typeof execution !== 'object' || !('fullToolData' in execution)) {
    return execution;
  }
  const { fullToolData: _fullToolData, ...rest } = execution as Record<string, unknown>;
  return rest as T;
};

const stripConversationHeavyToolData = (conversation: SessionConversation): SessionConversation => {
  if (!Array.isArray(conversation.toolExecutions) || conversation.toolExecutions.length === 0) {
    return conversation;
  }
  return {
    ...conversation,
    toolExecutions: conversation.toolExecutions.map(execution =>
      stripToolExecutionFullData(execution)
    ),
  };
};

const getConversationActivityTimestamp = (
  conversation: SessionConversation | undefined
): number => {
  if (!conversation) {
    return 0;
  }
  const lastDialogTimestamp = normalizeDialogTimestamp(
    conversation.sessionContext?.lastDialogUpdatedAt
  );
  if (lastDialogTimestamp > 0) {
    return lastDialogTimestamp;
  }
  return normalizeDialogTimestamp(conversation.lastActivity);
};

const upsertConversationWithLru = (
  conversations: Record<string, SessionConversation>,
  sessionId: string,
  conversation: SessionConversation
): Record<string, SessionConversation> => {
  const nextConversations: Record<string, SessionConversation> = {
    ...conversations,
    [sessionId]: conversation,
  };

  const sessionIds = Object.keys(nextConversations);
  if (sessionIds.length <= MAX_CACHED_CONVERSATIONS) {
    return nextConversations;
  }

  const removableSessionIds = sessionIds
    .filter(candidateSessionId => candidateSessionId !== sessionId)
    .sort((left, right) => {
      return (
        getConversationActivityTimestamp(nextConversations[left]) -
        getConversationActivityTimestamp(nextConversations[right])
      );
    });

  while (
    Object.keys(nextConversations).length > MAX_CACHED_CONVERSATIONS &&
    removableSessionIds.length > 0
  ) {
    const oldestSessionId = removableSessionIds.shift();
    if (!oldestSessionId) {
      break;
    }
    delete nextConversations[oldestSessionId];
  }

  return nextConversations;
};

const normalizeDialogTimestamp = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return 0;
};

const ensureMessageTimestamp = (value: unknown): Date => {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }
  return new Date();
};

const extractMessageText = (message: SessionMessage): string => {
  if (typeof message.content === 'string') {
    return message.content;
  }
  return '';
};

const resolveDialogKindFromMessage = (message: SessionMessage): LastDialogKind => {
  if (message.messageType === 'thought') {
    return 'reasoning';
  }
  const metadata = message.metadata as Record<string, unknown> | undefined;
  if (metadata?.isReasoning === true) {
    return 'reasoning';
  }
  return 'assistant';
};

const dialogKindPriority: Record<string, number> = {
  spoken: 4,
  tool: 3,
  reasoning: 2,
  assistant: 1,
  system: 0,
  other: 0,
};

const getDialogKindPriority = (kind?: LastDialogKind | null): number => {
  if (!kind) {
    return -1;
  }
  return dialogKindPriority[kind] ?? 0;
};

export const mergeSessionContext = (
  existing?: SessionContext | null,
  incoming?: Partial<SessionContext> | null
): SessionContext | undefined => {
  if (!existing && !incoming) {
    return undefined;
  }

  if (!existing) {
    return incoming ? { ...incoming } : undefined;
  }

  if (!incoming) {
    return { ...existing };
  }

  const existingUpdatedAt = normalizeDialogTimestamp(existing.lastDialogUpdatedAt);
  const incomingUpdatedAt = normalizeDialogTimestamp(incoming.lastDialogUpdatedAt);
  const hasIncomingDialog = typeof incoming.lastDialogContent === 'string';
  const hasExistingDialog = typeof existing.lastDialogContent === 'string';
  const existingDialogContent = hasExistingDialog ? (existing.lastDialogContent?.trim() ?? '') : '';
  const incomingDialogContent = hasIncomingDialog ? (incoming.lastDialogContent?.trim() ?? '') : '';
  const hasSameDialogContent =
    Boolean(existingDialogContent) &&
    Boolean(incomingDialogContent) &&
    existingDialogContent === incomingDialogContent;

  let resolvedDialogContent = existing.lastDialogContent;
  let resolvedDialogKind = existing.lastDialogKind;
  let resolvedDialogUpdatedAt = existing.lastDialogUpdatedAt;
  let resolvedDialogAudioPath = existing.lastDialogAudioPath;

  if (hasIncomingDialog || hasExistingDialog) {
    if (!hasExistingDialog) {
      resolvedDialogContent = incoming.lastDialogContent ?? null;
      resolvedDialogKind = incoming.lastDialogKind ?? undefined;
      resolvedDialogUpdatedAt = incoming.lastDialogUpdatedAt ?? undefined;
      resolvedDialogAudioPath = incoming.lastDialogAudioPath ?? null;
    } else if (!hasIncomingDialog) {
      resolvedDialogContent = existing.lastDialogContent ?? null;
      resolvedDialogKind = existing.lastDialogKind ?? undefined;
      resolvedDialogUpdatedAt = existing.lastDialogUpdatedAt ?? undefined;
      resolvedDialogAudioPath = existing.lastDialogAudioPath ?? null;
    } else if (incomingUpdatedAt >= existingUpdatedAt) {
      resolvedDialogContent = incoming.lastDialogContent ?? null;
      resolvedDialogKind = incoming.lastDialogKind ?? undefined;
      resolvedDialogUpdatedAt = incoming.lastDialogUpdatedAt ?? undefined;
      resolvedDialogAudioPath = incoming.lastDialogAudioPath ?? null;
    }
  }

  if (hasSameDialogContent) {
    const existingKind = existing.lastDialogKind ?? null;
    const incomingKind = incoming.lastDialogKind ?? null;
    const existingPriority = getDialogKindPriority(existingKind);
    const incomingPriority = getDialogKindPriority(incomingKind);
    if (incomingPriority > existingPriority) {
      resolvedDialogKind = incomingKind ?? resolvedDialogKind;
    } else if (existingPriority >= incomingPriority) {
      resolvedDialogKind = existingKind ?? resolvedDialogKind;
    }
  }

  return {
    ...existing,
    ...incoming,
    ...(resolvedDialogContent !== undefined && { lastDialogContent: resolvedDialogContent }),
    ...(resolvedDialogKind !== undefined && { lastDialogKind: resolvedDialogKind }),
    ...(resolvedDialogUpdatedAt !== undefined && { lastDialogUpdatedAt: resolvedDialogUpdatedAt }),
    ...(resolvedDialogAudioPath !== undefined && { lastDialogAudioPath: resolvedDialogAudioPath }),
  };
};

const buildMessageMergeKey = (message: SessionMessage): string => {
  const clientMessageId =
    typeof message.clientMessageId === 'string' ? message.clientMessageId.trim() : '';
  if (clientMessageId) {
    return `client:${clientMessageId}`;
  }

  const explicitId =
    typeof (message as { id?: unknown }).id === 'string'
      ? ((message as { id?: string }).id ?? '').trim()
      : '';
  if (explicitId) {
    return `id:${explicitId}`;
  }

  const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId.trim() : '';
  const timestamp = normalizeDialogTimestamp(message.timestamp);
  const content = extractMessageText(message).trim();
  return `${message.role}:${message.messageType ?? ''}:${toolUseId}:${timestamp}:${content}`;
};

const buildMessageContentSignature = (message: SessionMessage): string => {
  const content = extractMessageText(message).trim();
  return `${message.role}:${message.messageType ?? ''}:${content}`;
};

const hasPartialMessageWindow = (conversation: SessionConversation): boolean => {
  const context = conversation.sessionContext ?? {};
  const loadedCount =
    typeof context.loadedMessageCount === 'number' && Number.isFinite(context.loadedMessageCount)
      ? context.loadedMessageCount
      : typeof context.nextMessageOffset === 'number' && Number.isFinite(context.nextMessageOffset)
        ? context.nextMessageOffset
        : (conversation.messages?.length ?? 0);
  const totalCount =
    typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
      ? context.totalMessages
      : undefined;
  return Boolean(
    context.hasOlderMessages === true ||
    (typeof totalCount === 'number' && loadedCount < totalCount)
  );
};

export const mergeConversationPreservingLocalState = (
  existing: SessionConversation | null | undefined,
  incoming: SessionConversation
): SessionConversation => {
  const sanitizedConversation = stripConversationHeavyToolData(
    stripConversationSnapshots(incoming)
  );
  const mergedSessionContext = mergeSessionContext(
    existing?.sessionContext,
    sanitizedConversation.sessionContext
  );

  if (!existing) {
    return {
      ...sanitizedConversation,
      ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
    };
  }

  const nextMessages = sanitizedConversation.messages ?? [];
  const existingMessages = existing.messages ?? [];
  const incomingKeys = new Set(nextMessages.map(buildMessageMergeKey));
  const incomingContentSignatures = new Set(nextMessages.map(buildMessageContentSignature));
  const incomingClientIds = new Set<string>();
  nextMessages.forEach(message => {
    if (message.clientMessageId) {
      incomingClientIds.add(message.clientMessageId);
    }
  });

  const shouldPreserveExistingMessages =
    existingMessages.length > nextMessages.length || hasPartialMessageWindow(sanitizedConversation);

  const preservedMessages = existingMessages.filter(message => {
    if (message.clientMessageId && incomingClientIds.has(message.clientMessageId)) {
      return false;
    }
    if (incomingKeys.has(buildMessageMergeKey(message))) {
      return false;
    }
    if (incomingContentSignatures.has(buildMessageContentSignature(message))) {
      return false;
    }
    if (message.status === 'queued' || (message.role === 'user' && message.clientMessageId)) {
      return true;
    }
    return shouldPreserveExistingMessages;
  });

  const mergedMessages =
    preservedMessages.length === 0
      ? nextMessages
      : [...nextMessages, ...preservedMessages].sort((left, right) => {
          const leftTimestamp = normalizeDialogTimestamp(left.timestamp);
          const rightTimestamp = normalizeDialogTimestamp(right.timestamp);
          if (leftTimestamp !== rightTimestamp) {
            return leftTimestamp - rightTimestamp;
          }
          return buildMessageMergeKey(left).localeCompare(buildMessageMergeKey(right));
        });

  return {
    ...sanitizedConversation,
    messages: mergedMessages,
    ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
  };
};

interface SessionConversationState {
  // Map of sessionId -> conversation state
  conversations: Record<string, SessionConversation>;

  // Actions
  updateConversation: (sessionId: string, conversation: SessionConversation) => void;
  appendMessage: (sessionId: string, message: SessionMessage) => void;
  updateLastAssistantMessage: (sessionId: string, content: string) => void;
  setLastDialogContent: (
    sessionId: string,
    content: string,
    options?: { kind?: LastDialogKind; updatedAt?: number; audioPath?: string | null }
  ) => void;
  clearConversation: (sessionId: string) => void;
  getConversation: (sessionId: string) => SessionConversation | null;
  /**
   * Mark a queued message as sent by its clientMessageId.
   * Called when the queued message is actually sent to the agent.
   */
  markMessageAsSent: (sessionId: string, clientMessageId: string) => void;
  /**
   * Check if a session has any queued messages waiting to be sent.
   */
  hasQueuedMessages: (sessionId: string) => boolean;
  /**
   * Get the count of queued messages for a session.
   */
  getQueuedMessageCount: (sessionId: string) => number;
  /**
   * Remove all queued assistant messages (placeholders) for a session.
   * Called when the real response starts streaming.
   */
  removeQueuedAssistantMessages: (sessionId: string) => void;
}

export const useSessionConversationStore = create<SessionConversationState>()((set, get) => ({
  conversations: {},

  updateConversation: (sessionId, conversation) => {
    set(state => {
      const existing = state.conversations[sessionId];
      const nextConversation = mergeConversationPreservingLocalState(existing, conversation);
      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, nextConversation),
      };
    });
  },

  appendMessage: (sessionId, message) => {
    set(state => {
      const existing = state.conversations[sessionId];
      const normalizedMessage: SessionMessage = {
        ...message,
        timestamp: ensureMessageTimestamp(message.timestamp),
      };
      const messageText = extractMessageText(normalizedMessage).trim();
      const shouldUpdateDialog =
        normalizedMessage.role === 'assistant' &&
        messageText.length > 0 &&
        normalizedMessage.hidden !== true;
      const dialogPatch = shouldUpdateDialog
        ? {
            lastDialogContent: messageText,
            lastDialogKind: resolveDialogKindFromMessage(normalizedMessage),
            lastDialogUpdatedAt: normalizeDialogTimestamp(normalizedMessage.timestamp),
          }
        : null;
      if (!existing) {
        const nextConversation = {
          id: sessionId,
          agentId: '',
          agentName: '',
          sessionPath: '',
          startTime: new Date(),
          lastActivity: new Date(),
          title: '',
          messages: [normalizedMessage],
          toolExecutions: [],
          sessionContext: mergeSessionContext({}, dialogPatch) ?? {},
        };
        // Create a minimal conversation if none exists
        return {
          conversations: upsertConversationWithLru(
            state.conversations,
            sessionId,
            nextConversation
          ),
        };
      }
      const mergedSessionContext = mergeSessionContext(existing.sessionContext, dialogPatch);
      const existingMessages = existing.messages ?? [];
      const nextTimestamp = normalizeDialogTimestamp(normalizedMessage.timestamp);
      const lastTimestamp = normalizeDialogTimestamp(
        existingMessages[existingMessages.length - 1]?.timestamp
      );
      let nextMessages: SessionMessage[];
      if (existingMessages.length === 0 || lastTimestamp <= nextTimestamp) {
        nextMessages = [...existingMessages, normalizedMessage];
      } else {
        let insertAt = 0;
        for (let idx = existingMessages.length - 1; idx >= 0; idx -= 1) {
          const existingTimestamp = normalizeDialogTimestamp(existingMessages[idx]?.timestamp);
          if (existingTimestamp <= nextTimestamp) {
            insertAt = idx + 1;
            break;
          }
        }
        nextMessages = [
          ...existingMessages.slice(0, insertAt),
          normalizedMessage,
          ...existingMessages.slice(insertAt),
        ];
      }
      const nextConversation = {
        ...existing,
        messages: nextMessages,
        lastActivity: new Date(),
        ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
      };
      // Append to existing conversation
      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, nextConversation),
      };
    });
  },

  updateLastAssistantMessage: (sessionId, content) => {
    set(state => {
      const existing = state.conversations[sessionId];
      if (!existing) {
        const nextConversation = {
          id: sessionId,
          agentId: '',
          agentName: '',
          sessionPath: '',
          startTime: new Date(),
          lastActivity: new Date(),
          title: '',
          messages: [{ role: 'assistant' as const, content, timestamp: new Date() }],
          toolExecutions: [],
          sessionContext:
            mergeSessionContext(
              {},
              {
                lastDialogContent: content,
                lastDialogKind: 'assistant',
                lastDialogUpdatedAt: Date.now(),
              }
            ) ?? {},
        };
        // Create a minimal conversation with an assistant message
        return {
          conversations: upsertConversationWithLru(
            state.conversations,
            sessionId,
            nextConversation
          ),
        };
      }

      const messages = [...(existing.messages ?? [])];
      const lastIdx = messages.length - 1;
      let dialogTimestamp = Date.now();

      // If last message is from assistant, update it; otherwise append new assistant message.
      // Preserve the original timestamp so streaming updates don't reorder the timeline.
      if (lastIdx >= 0 && messages[lastIdx].role === 'assistant') {
        const existingTimestamp = messages[lastIdx].timestamp;
        dialogTimestamp = normalizeDialogTimestamp(existingTimestamp);
        messages[lastIdx] = {
          ...messages[lastIdx],
          content,
          timestamp: existingTimestamp ?? new Date(),
        };
      } else {
        messages.push({ role: 'assistant' as const, content, timestamp: new Date() });
      }
      const mergedSessionContext = mergeSessionContext(existing.sessionContext, {
        lastDialogContent: content,
        lastDialogKind: 'assistant',
        lastDialogUpdatedAt: dialogTimestamp,
      });

      const nextConversation = {
        ...existing,
        messages,
        lastActivity: new Date(),
        ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
      };
      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, nextConversation),
      };
    });
  },

  setLastDialogContent: (sessionId, content, options) => {
    const trimmed = typeof content === 'string' ? content.trim() : '';
    if (!sessionId || !trimmed) {
      return;
    }
    set(state => {
      const existing = state.conversations[sessionId];
      if (existing?.sessionContext) {
        const expectedKind = options?.kind ?? 'assistant';
        const sameContent = existing.sessionContext.lastDialogContent === trimmed;
        const sameKind = (existing.sessionContext.lastDialogKind ?? 'assistant') === expectedKind;
        const sameAudio =
          options?.audioPath === undefined ||
          (existing.sessionContext.lastDialogAudioPath ?? null) === options.audioPath;
        if (sameContent && sameKind && sameAudio) {
          return state;
        }
      }
      const dialogPatch: Partial<SessionContext> = {
        lastDialogContent: trimmed,
        lastDialogKind: options?.kind ?? 'assistant',
        lastDialogUpdatedAt: options?.updatedAt ?? Date.now(),
        ...(options?.audioPath !== undefined ? { lastDialogAudioPath: options.audioPath } : {}),
      };

      if (!existing) {
        const nextConversation = {
          id: sessionId,
          agentId: '',
          agentName: '',
          sessionPath: '',
          startTime: new Date(),
          lastActivity: new Date(),
          title: '',
          messages: [],
          toolExecutions: [],
          sessionContext: mergeSessionContext({}, dialogPatch) ?? {},
        };
        return {
          conversations: upsertConversationWithLru(
            state.conversations,
            sessionId,
            nextConversation
          ),
        };
      }

      const mergedSessionContext = mergeSessionContext(existing.sessionContext, dialogPatch);
      const nextConversation = {
        ...existing,
        lastActivity: new Date(),
        ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
      };
      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, nextConversation),
      };
    });
  },

  clearConversation: sessionId => {
    set(state => {
      const { [sessionId]: _, ...rest } = state.conversations;
      return { conversations: rest };
    });
  },

  getConversation: sessionId => {
    return get().conversations[sessionId] ?? null;
  },

  markMessageAsSent: (sessionId, clientMessageId) => {
    set(state => {
      const existing = state.conversations[sessionId];
      if (!existing?.messages) return state;

      const messages = existing.messages.map(msg => {
        if (msg.clientMessageId === clientMessageId && msg.status === 'queued') {
          return { ...msg, status: 'sent' as const };
        }
        return msg;
      });

      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, {
          ...existing,
          messages,
        }),
      };
    });
  },

  hasQueuedMessages: sessionId => {
    const conversation = get().conversations[sessionId];
    if (!conversation?.messages) return false;
    return conversation.messages.some(msg => msg.status === 'queued');
  },

  getQueuedMessageCount: sessionId => {
    const conversation = get().conversations[sessionId];
    if (!conversation?.messages) return 0;
    return conversation.messages.filter(msg => msg.status === 'queued').length;
  },

  removeQueuedAssistantMessages: sessionId => {
    set(state => {
      const existing = state.conversations[sessionId];
      if (!existing?.messages) return state;

      // Filter out assistant messages with status 'queued' (placeholders)
      const messages = existing.messages.filter(
        msg => !(msg.role === 'assistant' && msg.status === 'queued')
      );

      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, {
          ...existing,
          messages,
        }),
      };
    });
  },
}));
