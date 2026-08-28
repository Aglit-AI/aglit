/**
 * Session Conversation Store
 *
 * Session-scoped conversation cache for the current window.
 * Heavy conversation payloads are hydrated per window instead of being
 * broadcast across BrowserWindows.
 */
import type { SessionConversation, SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';
import { create } from 'zustand';

type SessionContext = SessionConversation['sessionContext'];
type LastDialogKind = SessionContext['lastDialogKind'];

const MAX_CACHED_CONVERSATIONS = 24;
const MAX_PERSISTED_CONVERSATIONS = 12;
const MAX_PERSISTED_MESSAGES = 40;
const CONVERSATION_CACHE_STORAGE_KEY = 'aglit:session-conversation-cache:v1';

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

const reviveDate = (value: unknown, fallback = new Date()): Date => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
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
  return fallback;
};

const reviveConversation = (value: unknown): SessionConversation | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as SessionConversation;
  const sessionId = typeof record.id === 'string' ? record.id.trim() : '';
  if (!sessionId) {
    return null;
  }
  const messages = Array.isArray(record.messages)
    ? record.messages
        .filter(message => message && typeof message === 'object')
        .map(message => ({
          ...message,
          timestamp: reviveDate(message.timestamp),
        }))
        .slice(-MAX_PERSISTED_MESSAGES)
    : [];
  const toolExecutions = Array.isArray(record.toolExecutions)
    ? record.toolExecutions
        .filter(execution => execution && typeof execution === 'object')
        .map(execution =>
          stripToolExecutionFullData({
            ...execution,
            timestamp: reviveDate(execution.timestamp),
          })
        )
        .slice(-MAX_PERSISTED_MESSAGES)
    : [];
  return {
    ...record,
    id: sessionId,
    startTime: reviveDate(record.startTime),
    lastActivity: reviveDate(record.lastActivity),
    messages,
    toolExecutions,
  };
};

type PersistedConversationCache = {
  conversations: Record<string, SessionConversation>;
  hydratedAtBySessionId: Record<string, number>;
};

const readPersistedConversationCache = (): PersistedConversationCache => {
  if (typeof window === 'undefined') {
    return { conversations: {}, hydratedAtBySessionId: {} };
  }
  try {
    const raw = window.sessionStorage.getItem(CONVERSATION_CACHE_STORAGE_KEY);
    if (!raw) {
      return { conversations: {}, hydratedAtBySessionId: {} };
    }
    const parsed = JSON.parse(raw) as PersistedConversationCache;
    const conversations: Record<string, SessionConversation> = {};
    Object.entries(parsed.conversations ?? {}).forEach(([sessionId, conversation]) => {
      const revived = reviveConversation(conversation);
      if (revived) {
        conversations[sessionId] = revived;
      }
    });
    const hydratedAtBySessionId: Record<string, number> = {};
    Object.entries(parsed.hydratedAtBySessionId ?? {}).forEach(([sessionId, timestamp]) => {
      if (typeof timestamp === 'number' && Number.isFinite(timestamp) && conversations[sessionId]) {
        hydratedAtBySessionId[sessionId] = timestamp;
      }
    });
    return { conversations, hydratedAtBySessionId };
  } catch {
    return { conversations: {}, hydratedAtBySessionId: {} };
  }
};

let persistConversationCacheTimer: ReturnType<typeof setTimeout> | null = null;

const persistConversationCache = (
  conversations: Record<string, SessionConversation>,
  hydratedAtBySessionId: Record<string, number>
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const rankedSessionIds = Object.keys(conversations)
    .filter(sessionId => (conversations[sessionId]?.messages?.length ?? 0) > 0)
    .sort(
      (left, right) =>
        getConversationActivityTimestamp(conversations[right]) -
        getConversationActivityTimestamp(conversations[left])
    )
    .slice(0, MAX_PERSISTED_CONVERSATIONS);
  const persistedConversations: Record<string, SessionConversation> = {};
  const persistedHydratedAt: Record<string, number> = {};
  rankedSessionIds.forEach(sessionId => {
    const conversation = conversations[sessionId];
    if (!conversation) {
      return;
    }
    persistedConversations[sessionId] = {
      ...conversation,
      messages: (conversation.messages ?? []).slice(-MAX_PERSISTED_MESSAGES),
      toolExecutions: (conversation.toolExecutions ?? [])
        .map(execution => stripToolExecutionFullData(execution))
        .slice(-MAX_PERSISTED_MESSAGES),
    };
    const hydratedAt = hydratedAtBySessionId[sessionId];
    if (typeof hydratedAt === 'number' && Number.isFinite(hydratedAt)) {
      persistedHydratedAt[sessionId] = hydratedAt;
    }
  });
  try {
    window.sessionStorage.setItem(
      CONVERSATION_CACHE_STORAGE_KEY,
      JSON.stringify({
        conversations: persistedConversations,
        hydratedAtBySessionId: persistedHydratedAt,
      })
    );
  } catch {
    // Session persistence is best-effort; in-memory cache remains usable.
  }
};

const schedulePersistConversationCache = (
  conversations: Record<string, SessionConversation>,
  hydratedAtBySessionId: Record<string, number>
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  if (persistConversationCacheTimer) {
    clearTimeout(persistConversationCacheTimer);
  }
  persistConversationCacheTimer = setTimeout(() => {
    persistConversationCacheTimer = null;
    persistConversationCache(conversations, hydratedAtBySessionId);
  }, 250);
};

const pruneHydratedAt = (
  conversations: Record<string, SessionConversation>,
  hydratedAtBySessionId: Record<string, number>
): Record<string, number> => {
  const next: Record<string, number> = {};
  Object.entries(hydratedAtBySessionId).forEach(([sessionId, timestamp]) => {
    if (conversations[sessionId] && typeof timestamp === 'number' && Number.isFinite(timestamp)) {
      next[sessionId] = timestamp;
    }
  });
  return next;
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

const getExplicitMessageId = (message: SessionMessage): string => {
  return typeof (message as { id?: unknown }).id === 'string'
    ? ((message as { id?: string }).id ?? '').trim()
    : '';
};

const buildMessageMergeKey = (message: SessionMessage): string => {
  const clientMessageId =
    typeof message.clientMessageId === 'string' ? message.clientMessageId.trim() : '';
  if (clientMessageId) {
    return `client:${clientMessageId}`;
  }
  const explicitId = getExplicitMessageId(message);
  if (explicitId) {
    return `id:${explicitId}`;
  }
  const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId.trim() : '';
  const timestamp = normalizeDialogTimestamp(message.timestamp);
  const content = extractMessageText(message).trim();
  return `${message.role}:${message.messageType ?? ''}:${toolUseId}:${timestamp}:${content}`;
};

const preferMessageForDuplicate = (
  existing: SessionMessage,
  candidate: SessionMessage
): SessionMessage => {
  let preferred = existing;
  if (existing.status === 'queued' && candidate.status !== 'queued') {
    preferred = candidate;
  } else if (getExplicitMessageId(candidate) && !getExplicitMessageId(existing)) {
    preferred = candidate;
  } else if (existing.clientMessageId && !candidate.clientMessageId && candidate.role === 'user') {
    preferred = candidate;
  }
  const explicitId = getExplicitMessageId(candidate) || getExplicitMessageId(existing);
  const clientMessageId =
    (typeof existing.clientMessageId === 'string' && existing.clientMessageId.trim()) ||
    (typeof candidate.clientMessageId === 'string' && candidate.clientMessageId.trim()) ||
    '';
  return {
    ...preferred,
    ...(explicitId ? { id: explicitId } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
    status:
      preferred.status === 'queued' && candidate.status !== 'queued'
        ? candidate.status
        : preferred.status,
  };
};

const USER_ECHO_COLLAPSE_WINDOW_MS = 5 * 60 * 1000;
const CLIENT_ECHO_SOURCE_VALUES = new Set([
  'queued_user_message',
  'local_optimistic_text_send',
  'remote_new_chat_handoff',
  'remote_scoped_launch',
  'hidden_queued_user_message',
]);

const getUserMessageSource = (message: SessionMessage): string => {
  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : null;
  return typeof metadata?.source === 'string' ? metadata.source.trim() : '';
};

const looksLikeClientEchoId = (value: string): boolean =>
  value.startsWith('local-optimistic-') || value.startsWith('remote-new-chat-');

const isClientEchoPlaceholder = (message: SessionMessage): boolean => {
  if (message.role !== 'user') {
    return false;
  }
  if (message.status === 'queued') {
    return true;
  }
  if (CLIENT_ECHO_SOURCE_VALUES.has(getUserMessageSource(message))) {
    return true;
  }
  return (
    looksLikeClientEchoId(getExplicitMessageId(message)) ||
    looksLikeClientEchoId(
      typeof message.clientMessageId === 'string' ? message.clientMessageId.trim() : ''
    )
  );
};

const isWeakUserDelivery = (message: SessionMessage): boolean => {
  if (message.role !== 'user') {
    return false;
  }
  if (isClientEchoPlaceholder(message)) {
    return true;
  }
  return !getExplicitMessageId(message);
};

const userMessagesAreClose = (left: SessionMessage, right: SessionMessage): boolean => {
  const leftTimestamp = normalizeDialogTimestamp(left.timestamp);
  const rightTimestamp = normalizeDialogTimestamp(right.timestamp);
  if (!Number.isFinite(leftTimestamp) || !Number.isFinite(rightTimestamp)) {
    return true;
  }
  return Math.abs(leftTimestamp - rightTimestamp) <= USER_ECHO_COLLAPSE_WINDOW_MS;
};

const collapseEquivalentUserDeliveries = (messages: SessionMessage[]): SessionMessage[] => {
  const collapsed: SessionMessage[] = [];
  for (const message of messages) {
    if (message.role !== 'user') {
      collapsed.push(message);
      continue;
    }
    const content = extractMessageText(message).trim();
    const incomingId = getExplicitMessageId(message);
    const incomingClient =
      typeof message.clientMessageId === 'string' ? message.clientMessageId.trim() : '';
    const matchIndex = collapsed.findIndex(existing => {
      if (existing.role !== 'user') {
        return false;
      }
      if (extractMessageText(existing).trim() !== content) {
        return false;
      }
      const existingId = getExplicitMessageId(existing);
      const existingClient =
        typeof existing.clientMessageId === 'string' ? existing.clientMessageId.trim() : '';
      const echo = isClientEchoPlaceholder(existing) || isClientEchoPlaceholder(message);
      const closeEnough = echo ? userMessagesAreClose(existing, message) : true;
      if (existingId && incomingId && existingId !== incomingId && !(echo && closeEnough)) {
        return false;
      }
      if (
        existingClient &&
        incomingClient &&
        existingClient !== incomingClient &&
        !(echo && closeEnough)
      ) {
        return false;
      }
      return echo || isWeakUserDelivery(existing) || isWeakUserDelivery(message);
    });
    if (matchIndex === -1) {
      collapsed.push(message);
      continue;
    }
    collapsed[matchIndex] = preferMessageForDuplicate(collapsed[matchIndex], message);
  }
  return collapsed;
};

const dedupeSessionMessages = (messages: SessionMessage[]): SessionMessage[] => {
  const deduped: SessionMessage[] = [];
  const mergeKeyIndexes = new Map<string, number>();

  for (const message of messages) {
    const mergeKey = buildMessageMergeKey(message);
    const exactIndex = mergeKeyIndexes.get(mergeKey);
    if (exactIndex !== undefined) {
      deduped[exactIndex] = preferMessageForDuplicate(deduped[exactIndex], message);
      continue;
    }

    mergeKeyIndexes.set(mergeKey, deduped.length);
    deduped.push(message);
  }

  return collapseEquivalentAssistantDeliveries(collapseEquivalentUserDeliveries(deduped));
};

const normalizeComparableMessageText = (message: SessionMessage): string =>
  extractMessageText(message).replace(/\s+/g, ' ').trim();

const assistantTextsOverlap = (left: string, right: string): boolean => {
  if (!left || !right) {
    return false;
  }
  if (left === right) {
    return true;
  }
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  if (shorter.length < 24) {
    return false;
  }
  return longer.startsWith(shorter);
};

const asMessageMetadata = (message: SessionMessage): Record<string, unknown> =>
  message.metadata && typeof message.metadata === 'object'
    ? (message.metadata as Record<string, unknown>)
    : {};

const isAssistantTurnFinalMessage = (message: SessionMessage): boolean => {
  if (message.role !== 'assistant') {
    return false;
  }
  const metadata = asMessageMetadata(message);
  const metadataMessageType =
    typeof metadata.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
  if (
    message.messageType === 'thought' ||
    metadataMessageType === 'thought' ||
    metadata.isReasoning === true
  ) {
    return false;
  }
  return (
    message.messageType === 'message' ||
    metadataMessageType === 'message' ||
    metadata.fromRespondToUserTool === true ||
    metadata.providerExitAutoFinalized === true ||
    metadata.source === 'respond_to_user'
  );
};

const assistantDeliveryRank = (message: SessionMessage): number => {
  const metadata = asMessageMetadata(message);
  if (metadata.source === 'respond_to_user' || metadata.fromRespondToUserTool === true) {
    return 3;
  }
  if (message.messageType === 'thought') {
    return 0;
  }
  if (metadata.providerExitAutoFinalized === true) {
    return 1;
  }
  if (message.messageType === 'message') {
    return 2;
  }
  return 1;
};

const preferAssistantDelivery = (
  existing: SessionMessage,
  incoming: SessionMessage
): SessionMessage => {
  const existingRank = assistantDeliveryRank(existing);
  const incomingRank = assistantDeliveryRank(incoming);
  const existingText = normalizeComparableMessageText(existing);
  const incomingText = normalizeComparableMessageText(incoming);
  const preferred =
    incomingRank === existingRank
      ? incomingText.length >= existingText.length
        ? incoming
        : existing
      : incomingRank > existingRank
        ? incoming
        : existing;
  const merged = preferMessageForDuplicate(
    preferred === existing ? existing : incoming,
    preferred === existing ? incoming : existing
  );
  const preferredId = getExplicitMessageId(preferred);
  return {
    ...merged,
    ...preferred,
    ...(preferredId ? { id: preferredId } : {}),
  };
};

const collapseEquivalentAssistantDeliveries = (messages: SessionMessage[]): SessionMessage[] => {
  const collapsed: SessionMessage[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') {
      collapsed.push(message);
      continue;
    }
    const content = normalizeComparableMessageText(message);
    if (!content) {
      collapsed.push(message);
      continue;
    }
    const overlapIndex = collapsed.findIndex(existing => {
      if (existing.role !== 'assistant') {
        return false;
      }
      const existingContent = normalizeComparableMessageText(existing);
      if (!assistantTextsOverlap(existingContent, content)) {
        return false;
      }
      return userMessagesAreClose(existing, message);
    });
    if (overlapIndex !== -1) {
      collapsed[overlapIndex] = preferAssistantDelivery(collapsed[overlapIndex]!, message);
      continue;
    }
    const previous = collapsed[collapsed.length - 1];
    if (previous && isAssistantTurnFinalMessage(previous) && isAssistantTurnFinalMessage(message)) {
      collapsed[collapsed.length - 1] = preferAssistantDelivery(previous, message);
      continue;
    }
    collapsed.push(message);
  }
  return collapsed;
};

const buildToolExecutionMergeKey = (execution: ToolExecutionRecord): string => {
  const explicitId = typeof execution.id === 'string' ? execution.id.trim() : '';
  if (explicitId) {
    return `id:${explicitId}`;
  }
  const toolName = typeof execution.toolName === 'string' ? execution.toolName.trim() : '';
  return `fallback:${toolName}:${normalizeDialogTimestamp(execution.timestamp)}`;
};

const mergeToolExecutionRecord = (
  existing: ToolExecutionRecord,
  incoming: ToolExecutionRecord
): ToolExecutionRecord => ({
  ...existing,
  ...incoming,
  arguments:
    incoming.arguments && Object.keys(incoming.arguments).length > 0
      ? incoming.arguments
      : existing.arguments,
  result: incoming.result ?? existing.result,
  presentation: incoming.presentation ?? existing.presentation,
  metadata: {
    ...(existing.metadata ?? {}),
    ...(incoming.metadata ?? {}),
  },
});

/**
 * Session history and live event payloads are intentionally paginated/sparse. Merge tool
 * executions monotonically by their backend execution ID so a message-only refresh cannot
 * temporarily remove already-rendered tool pills. A matching incoming record remains
 * authoritative for lifecycle fields while retaining richer data omitted by compact snapshots.
 */
const mergeSessionToolExecutions = (
  existing: ToolExecutionRecord[],
  incoming: ToolExecutionRecord[]
): ToolExecutionRecord[] => {
  const merged = new Map<string, ToolExecutionRecord>();
  for (const execution of existing) {
    merged.set(buildToolExecutionMergeKey(execution), execution);
  }
  for (const execution of incoming) {
    const key = buildToolExecutionMergeKey(execution);
    const current = merged.get(key);
    merged.set(key, current ? mergeToolExecutionRecord(current, execution) : execution);
  }
  return [...merged.values()].sort((left, right) => {
    const timestampDelta =
      normalizeDialogTimestamp(left.timestamp) - normalizeDialogTimestamp(right.timestamp);
    return timestampDelta !== 0
      ? timestampDelta
      : buildToolExecutionMergeKey(left).localeCompare(buildToolExecutionMergeKey(right));
  });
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
      messages: dedupeSessionMessages(sanitizedConversation.messages ?? []),
      ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
    };
  }

  const nextMessages = dedupeSessionMessages(sanitizedConversation.messages ?? []);
  const existingMessages = existing.messages ?? [];
  const incomingKeys = new Set(nextMessages.map(buildMessageMergeKey));
  const incomingClientIds = new Set<string>();
  nextMessages.forEach(message => {
    if (message.clientMessageId) {
      incomingClientIds.add(message.clientMessageId);
    }
  });

  const incomingTimestamps = nextMessages
    .map(message => normalizeDialogTimestamp(message.timestamp))
    .filter(timestamp => timestamp > 0);
  const incomingWindowStart = incomingTimestamps.length > 0 ? Math.min(...incomingTimestamps) : 0;
  const incomingWindowEnd = incomingTimestamps.length > 0 ? Math.max(...incomingTimestamps) : 0;
  const incomingIsPartialNewestPage = hasPartialMessageWindow(sanitizedConversation);
  const shouldPreserveExistingMessages =
    existingMessages.length > nextMessages.length || incomingIsPartialNewestPage;
  const preservedMessages = existingMessages.filter(message => {
    if (message.clientMessageId && incomingClientIds.has(message.clientMessageId)) {
      return false;
    }
    if (incomingKeys.has(buildMessageMergeKey(message))) {
      return false;
    }
    if (message.status === 'queued' || (message.role === 'user' && message.clientMessageId)) {
      return true;
    }
    if (!shouldPreserveExistingMessages) {
      return false;
    }
    if (!incomingIsPartialNewestPage || incomingWindowEnd <= 0) {
      return true;
    }
    const timestamp = normalizeDialogTimestamp(message.timestamp);
    // A newest-page snapshot is authoritative inside its window. Keep older already-loaded
    // history and live messages that arrived after the snapshot; drop stale copies from a
    // previous newest page that would freeze the transcript at an earlier point.
    return timestamp < incomingWindowStart || timestamp > incomingWindowEnd;
  });
  const mergedMessages = dedupeSessionMessages(
    preservedMessages.length === 0
      ? nextMessages
      : [...nextMessages, ...preservedMessages]
          .map((message, index) => ({ message, index }))
          .sort((left, right) => {
            const leftTimestamp = normalizeDialogTimestamp(left.message.timestamp);
            const rightTimestamp = normalizeDialogTimestamp(right.message.timestamp);
            if (leftTimestamp !== rightTimestamp) {
              return leftTimestamp - rightTimestamp;
            }
            const resolveSequence = (message: SessionMessage): number | null => {
              const metadata = message.metadata as Record<string, unknown> | undefined;
              const explicitSequence = metadata?.timelineSequence ?? metadata?.sequence;
              if (typeof explicitSequence === 'number' && Number.isFinite(explicitSequence)) {
                return Math.trunc(explicitSequence);
              }
              const messageId = getExplicitMessageId(message);
              const match = messageId.match(/:message:(\d+)$/);
              return match ? Number.parseInt(match[1]!, 10) : null;
            };
            const leftSequence = resolveSequence(left.message);
            const rightSequence = resolveSequence(right.message);
            if (leftSequence !== null && rightSequence !== null && leftSequence !== rightSequence) {
              return leftSequence - rightSequence;
            }
            return left.index - right.index;
          })
          .map(entry => entry.message)
  );
  const mergedToolExecutions = mergeSessionToolExecutions(
    existing.toolExecutions ?? [],
    sanitizedConversation.toolExecutions ?? []
  );

  const incomingAgentId =
    typeof sanitizedConversation.agentId === 'string' ? sanitizedConversation.agentId.trim() : '';
  const existingAgentId = typeof existing.agentId === 'string' ? existing.agentId.trim() : '';
  const incomingAgentName =
    typeof sanitizedConversation.agentName === 'string'
      ? sanitizedConversation.agentName.trim()
      : '';
  const existingAgentName = typeof existing.agentName === 'string' ? existing.agentName.trim() : '';

  return {
    ...sanitizedConversation,
    agentId: incomingAgentId || existingAgentId,
    agentName: incomingAgentName || existingAgentName,
    messages: mergedMessages,
    toolExecutions: mergedToolExecutions,
    ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
  };
};

export type SessionConversationIdentity = {
  agentId?: string | null;
  agentName?: string | null;
};

interface SessionConversationState {
  conversations: Record<string, SessionConversation>;
  hydratedAtBySessionId: Record<string, number>;
  updateConversation: (sessionId: string, conversation: SessionConversation) => void;
  appendMessage: (
    sessionId: string,
    message: SessionMessage,
    identity?: SessionConversationIdentity
  ) => void;
  updateLastAssistantMessage: (sessionId: string, content: string) => void;
  setLastDialogContent: (
    sessionId: string,
    content: string,
    options?: { kind?: LastDialogKind; updatedAt?: number; audioPath?: string | null }
  ) => void;
  clearConversation: (sessionId: string) => void;
  getConversation: (sessionId: string) => SessionConversation | null;
  markConversationHydrated: (sessionId: string, hydratedAt?: number) => void;
  markMessageAsSent: (sessionId: string, clientMessageId: string) => void;
  hasQueuedMessages: (sessionId: string) => boolean;
  getQueuedMessageCount: (sessionId: string) => number;
  removeQueuedAssistantMessages: (sessionId: string) => void;
}

const buildMinimalConversation = (
  sessionId: string,
  messages: SessionMessage[],
  sessionContext?: SessionContext,
  identity?: SessionConversationIdentity
): SessionConversation => ({
  id: sessionId,
  agentId: identity?.agentId?.trim() || '',
  agentName: identity?.agentName?.trim() || '',
  sessionPath: '',
  startTime: new Date(),
  lastActivity: new Date(),
  title: '',
  messages,
  toolExecutions: [],
  sessionContext: sessionContext ?? {},
});

const persistedConversationCache = readPersistedConversationCache();

export const useSessionConversationStore = create<SessionConversationState>()((set, get) => ({
  conversations: persistedConversationCache.conversations,
  hydratedAtBySessionId: persistedConversationCache.hydratedAtBySessionId,
  updateConversation: (sessionId, conversation) => {
    set(state => {
      const existing = state.conversations[sessionId];
      const nextConversation = mergeConversationPreservingLocalState(existing, conversation);
      const conversations = upsertConversationWithLru(
        state.conversations,
        sessionId,
        nextConversation
      );
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return { conversations, hydratedAtBySessionId };
    });
  },
  appendMessage: (sessionId, message, identity) => {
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
      const nextAgentId = identity?.agentId?.trim() || '';
      const nextAgentName = identity?.agentName?.trim() || '';

      if (!existing) {
        const nextConversation = buildMinimalConversation(
          sessionId,
          [normalizedMessage],
          mergeSessionContext({}, dialogPatch) ?? {},
          identity
        );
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
        ...(nextAgentId && !existing.agentId?.trim() ? { agentId: nextAgentId } : {}),
        ...(nextAgentName && !existing.agentName?.trim() ? { agentName: nextAgentName } : {}),
        messages: dedupeSessionMessages(nextMessages),
        lastActivity: new Date(),
        ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
      };
      return {
        conversations: upsertConversationWithLru(state.conversations, sessionId, nextConversation),
      };
    });
  },
  updateLastAssistantMessage: (sessionId, content) => {
    set(state => {
      const existing = state.conversations[sessionId];
      if (!existing) {
        const nextConversation = buildMinimalConversation(
          sessionId,
          [{ role: 'assistant' as const, content, timestamp: new Date() }],
          mergeSessionContext(
            {},
            {
              lastDialogContent: content,
              lastDialogKind: 'assistant',
              lastDialogUpdatedAt: Date.now(),
            }
          ) ?? {}
        );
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
        const nextConversation = buildMinimalConversation(
          sessionId,
          [],
          mergeSessionContext({}, dialogPatch) ?? {}
        );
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
      const { [sessionId]: _removed, ...conversations } = state.conversations;
      const { [sessionId]: _hydrated, ...hydratedAtBySessionId } = state.hydratedAtBySessionId;
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return { conversations, hydratedAtBySessionId };
    });
  },
  getConversation: sessionId => {
    return get().conversations[sessionId] ?? null;
  },
  markConversationHydrated: (sessionId, hydratedAt = Date.now()) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    set(state => {
      const hydratedAtBySessionId = {
        ...state.hydratedAtBySessionId,
        [normalizedSessionId]: hydratedAt,
      };
      schedulePersistConversationCache(state.conversations, hydratedAtBySessionId);
      return { hydratedAtBySessionId };
    });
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
