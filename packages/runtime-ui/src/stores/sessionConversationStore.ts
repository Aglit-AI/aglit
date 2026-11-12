import { useRemoteScopeStore } from './remoteScopeStore';
import { useWebChatDockStore } from './webChatDockStore';
import { taskAssignmentSignature, taskMessageSignature } from '../utils/taskAssignmentSignature';
import type { SessionConversation, SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';
import { create } from 'zustand';
import { persistRecentChatSnapshots } from '../utils/recentChatSnapshotCache';

import {
  dedupeSessionMessages,
  getExplicitMessageId,
  getMessageIdentityKeys,
} from './dedupeSessionMessages';
import { reconcileAuthoritativeApprovalClear } from './reconcileAuthoritativeApprovalClear';
import { resolveConversationEmployeeIdentity } from './resolveConversationEmployeeIdentity';
import { resolveMessageTimelineSequence, sortMessagesByCausalOrder } from './sessionMessageOrder';

type SessionContext = SessionConversation['sessionContext'];
type LastDialogKind = SessionContext['lastDialogKind'];

export type ConversationScope = {
  deviceId?: string | null;
  employeeId?: string | null;
};

export const scopedConversationKey = (sessionId: string, scope: ConversationScope): string =>
  JSON.stringify([
    scope.deviceId ?? null,
    scope.employeeId ?? null,
    sessionId,
  ]);

const readConversationScope = (conversation: SessionConversation): ConversationScope => ({
  deviceId: conversation.sessionContext?.deviceId as string | undefined,
  employeeId: conversation.employeeId,
});

export const selectScopedConversation = (
  conversations: Record<string, SessionConversation>,
  sessionId: string,
  scope: ConversationScope
): SessionConversation | null => {
  const key = scopedConversationKey(sessionId, scope);
  const scoped = conversations[key];
  if (
    scoped?.id === sessionId &&
    scopedConversationKey(sessionId, readConversationScope(scoped)) === key
  )
    return scoped;
  const legacy = conversations[sessionId];
  // Unknown legacy ownership requires hydration, never retargeting.
  return legacy?.id === sessionId &&
    scopedConversationKey(sessionId, readConversationScope(legacy)) === key
    ? legacy
    : null;
};

export const selectEmployeeConversation = (
  conversations: Record<string, SessionConversation>,
  sessionId: string,
  scope: Pick<ConversationScope, 'deviceId'>
): SessionConversation | null => {
  if (!scope.deviceId) return null;
  const candidates = new Map<string, SessionConversation>();
  for (const conversation of Object.values(conversations)) {
    const owner = readConversationScope(conversation);
    if (
      conversation.id === sessionId &&
      owner.deviceId === scope.deviceId &&
      owner.employeeId
    ) {
      candidates.set(scopedConversationKey(sessionId, owner), conversation);
    }
  }
  return candidates.size === 1 ? [...candidates.values()][0] : null;
};

const canExposeLegacyConversation = (
  conversations: Record<string, SessionConversation>,
  conversation: SessionConversation
): boolean => {
  const identities = new Set<string>();
  for (const cached of Object.values(conversations)) {
    if (cached.id === conversation.id)
      identities.add(scopedConversationKey(cached.id, readConversationScope(cached)));
  }
  for (const chat of useWebChatDockStore.getState().chats) {
    if (chat.sessionId === conversation.id)
      identities.add(scopedConversationKey(chat.sessionId, chat));
  }
  if (identities.size > 1) return false;
  // An unscoped remote reader cannot establish its intended owner, even when only
  // one snapshot is cached. Remote readers must supply the explicit identity.
  return !useRemoteScopeStore.getState().enabled;
};

const removeUnsafeLegacyAliases = (
  conversations: Record<string, SessionConversation>
): Record<string, SessionConversation> =>
  Object.fromEntries(
    Object.entries(conversations).filter(
      ([key, conversation]) =>
        key !== conversation.id || canExposeLegacyConversation(conversations, conversation)
    )
  );

const conversationDeviceId = (conversation?: SessionConversation | null): string | undefined => {
  const value = (conversation?.sessionContext as Record<string, unknown> | undefined)?.deviceId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};
const belongsToChatDevice = (conversation: SessionConversation): boolean => {
  const scope = useRemoteScopeStore.getState();
  if (!scope.enabled) return true;
  // The dock spans employees. Its saved owner, rather than the page selection,
  // determines which device may hydrate this session's transcript.
  const identity = readConversationScope(conversation);
  const owned = useWebChatDockStore
    .getState()
    .chats.some(
      chat =>
        chat.sessionId === conversation.id &&
        chat.employeeId === identity.employeeId &&
        chat.deviceId === identity.deviceId
    );
  return (
    owned ||
    (!scope.deviceId || identity.deviceId === scope.deviceId)
  );
};

const MAX_CACHED_CONVERSATIONS = 16;
const MAX_PERSISTED_CONVERSATIONS = MAX_CACHED_CONVERSATIONS;
const MAX_PERSISTED_MESSAGES = 24;
// v3 drops the unbounded v2 sessionStorage payload that JSON.stringified every
// live transcript on the chat/stream tab and eventually overflowed the stack.
const CONVERSATION_CACHE_STORAGE_KEY = 'aglit:session-conversation-cache:v4:';
const conversationCacheStorageKey = (): string | null => {
  const account = useWebChatDockStore.getState().accountScopeKey;
  return account ? CONVERSATION_CACHE_STORAGE_KEY + account : null;
};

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
    messages: sortMessagesByCausalOrder(messages),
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
    const storageKey = conversationCacheStorageKey();
    const raw = storageKey ? window.sessionStorage.getItem(storageKey) : null;
    if (!raw) {
      return { conversations: {}, hydratedAtBySessionId: {} };
    }
    const parsed = JSON.parse(raw) as PersistedConversationCache;
    const conversations: Record<string, SessionConversation> = {};
    Object.entries(parsed.conversations ?? {}).forEach(([sessionId, conversation]) => {
      const revived = reviveConversation(conversation);
      if (revived && belongsToChatDevice(revived)) {
        conversations[sessionId] = revived;
        const owner = readConversationScope(revived);
        if (owner.deviceId && owner.employeeId) {
          conversations[scopedConversationKey(revived.id, owner)] = revived;
        }
      }
    });
    const safeConversations = removeUnsafeLegacyAliases(conversations);
    const hydratedAtBySessionId: Record<string, number> = {};
    Object.entries(parsed.hydratedAtBySessionId ?? {}).forEach(([sessionId, timestamp]) => {
      if (
        typeof timestamp === 'number' &&
        Number.isFinite(timestamp) &&
        safeConversations[sessionId]
      ) {
        hydratedAtBySessionId[sessionId] = timestamp;
      }
    });
    return { conversations: safeConversations, hydratedAtBySessionId };
  } catch {
    return { conversations: {}, hydratedAtBySessionId: {} };
  }
};

let persistConversationCacheTimer: ReturnType<typeof setTimeout> | null = null;
let pendingConversationCache: PersistedConversationCache | null = null;

const persistConversationCache = (
  conversations: Record<string, SessionConversation>,
  hydratedAtBySessionId: Record<string, number>
): void => {
  if (typeof window === 'undefined' || !conversationCacheStorageKey()) {
    return;
  }
  const account = useWebChatDockStore.getState().accountScopeKey;
  if (account) void persistRecentChatSnapshots(account, Object.values(conversations));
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
    persistedConversations[sessionId] = stripConversationHeavyToolData(
      stripConversationSnapshots({
        ...conversation,
        messages: (conversation.messages ?? []).slice(-MAX_PERSISTED_MESSAGES),
        toolExecutions: (conversation.toolExecutions ?? []).slice(-MAX_PERSISTED_MESSAGES),
      })
    );
    const hydratedAt = hydratedAtBySessionId[sessionId];
    if (typeof hydratedAt === 'number' && Number.isFinite(hydratedAt)) {
      persistedHydratedAt[sessionId] = hydratedAt;
    }
  });
  try {
    window.sessionStorage.setItem(
      conversationCacheStorageKey()!,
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
  pendingConversationCache = { conversations, hydratedAtBySessionId };
  // Continuous token/tool events must not postpone the checkpoint indefinitely.
  // Coalesce writes while retaining the newest snapshot, rather than resetting
  // the deadline on every event.
  if (persistConversationCacheTimer) return;
  persistConversationCacheTimer = setTimeout(() => {
    persistConversationCacheTimer = null;
    const pending = pendingConversationCache;
    pendingConversationCache = null;
    if (pending) {
      persistConversationCache(pending.conversations, pending.hydratedAtBySessionId);
    }
  }, 250);
};

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (persistConversationCacheTimer) clearTimeout(persistConversationCacheTimer);
    persistConversationCacheTimer = null;
    const pending = pendingConversationCache;
    pendingConversationCache = null;
    if (pending) {
      persistConversationCache(pending.conversations, pending.hydratedAtBySessionId);
    }
  });
}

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

const upsertConversation = (
  conversations: Record<string, SessionConversation>,
  sessionId: string,
  conversation: SessionConversation
): Record<string, SessionConversation> => {
  const scope = readConversationScope(conversation);
  const explicitScope = Boolean(scope.deviceId && scope.employeeId);
  const key = explicitScope ? scopedConversationKey(conversation.id, scope) : sessionId;
  const nextConversations: Record<string, SessionConversation> = {
    ...conversations,
    [key]: conversation,
  };
  // Preserve the previous owner when migrating a legacy-only cache entry.
  const alias = conversations[conversation.id];
  if (alias) {
    const previousScope = readConversationScope(alias);
    const previousKey = scopedConversationKey(alias.id, previousScope);
    if (
      previousScope.deviceId &&
      previousScope.employeeId &&
      previousKey !== key
    ) {
      nextConversations[previousKey] = alias;
    }
  }
  if (canExposeLegacyConversation(nextConversations, conversation)) {
    nextConversations[conversation.id] = conversation;
  } else {
    delete nextConversations[conversation.id];
  }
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
  spoken: 5,
  assistant: 4,
  reasoning: 2,
  tool: 1,
  system: 0,
  other: 0,
};

const getDialogKindPriority = (kind?: LastDialogKind | null): number => {
  if (!kind) {
    return -1;
  }
  return dialogKindPriority[kind] ?? 0;
};

const minNumber = (values: number[], fallback = 0): number => {
  if (values.length === 0) {
    return fallback;
  }
  let min = values[0]!;
  for (let index = 1; index < values.length; index += 1) {
    if (values[index]! < min) {
      min = values[index]!;
    }
  }
  return min;
};

const maxNumber = (values: number[], fallback = 0): number => {
  if (values.length === 0) {
    return fallback;
  }
  let max = values[0]!;
  for (let index = 1; index < values.length; index += 1) {
    if (values[index]! > max) {
      max = values[index]!;
    }
  }
  return max;
};

const conversationMessageKey = (message: SessionMessage | undefined): string => {
  if (!message) {
    return '';
  }
  const contentLength = typeof message.content === 'string' ? message.content.length : 0;
  return [
    getExplicitMessageId(message),
    message.clientMessageId?.trim() ?? '',
    message.role,
    message.messageType ?? '',
    String(contentLength),
  ].join(':');
};

const conversationMessageFallbackKey = (message: SessionMessage): string => {
  const identities = getMessageIdentityKeys(message);
  if (identities.length > 0) {
    return identities.slice().sort().join('|');
  }
  return [
    message.role,
    message.messageType ?? '',
    String(normalizeDialogTimestamp(message.timestamp)),
    conversationMessageKey(message),
  ].join(':');
};

/** A live event can arrive without the ID later assigned by session history. */
const isSameMessageAcrossSnapshots = (
  existing: SessionMessage,
  incoming: SessionMessage
): boolean => {
  if (existing.role !== incoming.role || existing.content !== incoming.content) return false;
  if (existing.messageType && incoming.messageType && existing.messageType !== incoming.messageType)
    return false;
  const existingAuthor = (existing.metadata as { author?: { id?: string } } | undefined)?.author
    ?.id;
  const incomingAuthor = (incoming.metadata as { author?: { id?: string } } | undefined)?.author
    ?.id;
  if (existingAuthor && incomingAuthor && existingAuthor !== incomingAuthor) return false;

  const existingSequence = resolveMessageTimelineSequence(existing);
  const incomingSequence = resolveMessageTimelineSequence(incoming);
  const existingTimestamp = normalizeDialogTimestamp(existing.timestamp);
  const incomingTimestamp = normalizeDialogTimestamp(incoming.timestamp);
  if (
    existingSequence !== null &&
    incomingSequence !== null &&
    existingSequence === incomingSequence &&
    existingTimestamp > 0 &&
    Math.abs(existingTimestamp - incomingTimestamp) <= 1_000
  )
    return true;
  if (getExplicitMessageId(existing) && getExplicitMessageId(incoming)) return false;
  return existingTimestamp > 0 && existingTimestamp === incomingTimestamp;
};

const messageSpeakerSignature = (message: SessionMessage | undefined): string => {
  const value = message?.metadata?.author;
  if (!value || typeof value !== 'object') return '';
  return JSON.stringify(
    [value.kind, value.id, value.displayName, value.role].map(field =>
      typeof field === 'string' ? field : ''
    )
  );
};

// Reload hydration can change readiness and pagination without adding transcript rows.
// Compare only the scalar contract; never traverse arbitrary or cyclic tool payloads.
const hydrationContextFields = [
  'awaitingUserMessage',
  'hiddenUntilUserMessage',
  'hasPendingApproval',
  'hasError',
  '__aglitPlaceholderSnapshot',
  'loadedMessageCount',
  'totalMessages',
  'hasOlderMessages',
  'nextMessageOffset',
  'loadedToolExecutionCount',
  'totalToolCalls',
  'hasOlderToolExecutions',
  'nextToolExecutionOffset',
] as const satisfies readonly (keyof SessionContext)[];

export const areConversationsEquivalent = (
  left: SessionConversation | null | undefined,
  right: SessionConversation | null | undefined
): boolean => {
  if (left === right) {
    return true;
  }
  if (!left || !right || left.id !== right.id) {
    return false;
  }
  if (
    hydrationContextFields.some(
      field => left.sessionContext?.[field] !== right.sessionContext?.[field]
    )
  ) {
    return false;
  }
  const leftMessages = left.messages ?? [];
  const rightMessages = right.messages ?? [];
  if (leftMessages.length !== rightMessages.length) {
    return false;
  }
  // Equal row counts and text lengths do not imply equal hydrated messages.
  if (
    leftMessages.some((message, index) => {
      const other = rightMessages[index];
      return (
        conversationMessageKey(message) !== conversationMessageKey(other) ||
        message.content !== other?.content ||
        message.status !== other?.status ||
        JSON.stringify(message.attachments ?? []) !== JSON.stringify(other?.attachments ?? []) ||
        messageSpeakerSignature(message) !== messageSpeakerSignature(other)
      );
    })
  ) {
    return false;
  }
  const leftTools = left.toolExecutions ?? [];
  const rightTools = right.toolExecutions ?? [];
  if (leftTools.length !== rightTools.length) {
    return false;
  }
  if (
    leftTools.some((tool, index) => {
      const other = rightTools[index];
      return (
        tool.id !== other?.id ||
        tool.isError !== other?.isError ||
        tool.toolExecutionContext?.status !== other?.toolExecutionContext?.status ||
        tool.metadata?.isExecuting !== other?.metadata?.isExecuting ||
        tool.metadata?.status !== other?.metadata?.status ||
        tool.approvalStatus !== other?.approvalStatus ||
        taskAssignmentSignature(tool.metadata?.employeeTask) !==
          taskAssignmentSignature(other?.metadata?.employeeTask) ||
        taskMessageSignature(tool.metadata?.taskMessage, tool.metadata?.navigation) !==
          taskMessageSignature(other?.metadata?.taskMessage, other?.metadata?.navigation)
      );
    })
  ) {
    return false;
  }
  if (Boolean(left.pausedAction) !== Boolean(right.pausedAction)) {
    return false;
  }
  if (
    (left.sessionContext?.lastDialogContent ?? '') !==
    (right.sessionContext?.lastDialogContent ?? '')
  ) {
    return false;
  }
  return (
    conversationMessageKey(leftMessages[0]) === conversationMessageKey(rightMessages[0]) &&
    conversationMessageKey(leftMessages[leftMessages.length - 1]) ===
      conversationMessageKey(rightMessages[rightMessages.length - 1]) &&
    (leftTools[leftTools.length - 1]?.id ?? '') === (rightTools[rightTools.length - 1]?.id ?? '')
  );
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
    } else if (
      incomingUpdatedAt > existingUpdatedAt ||
      (incomingUpdatedAt === existingUpdatedAt &&
        getDialogKindPriority(incoming.lastDialogKind) >=
          getDialogKindPriority(existing.lastDialogKind))
    ) {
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

const preferMessageForDuplicate = (
  existing: SessionMessage,
  candidate: SessionMessage
): SessionMessage => {
  let preferred = existing;
  const previousLifecycle = existing.metadata?.taskLifecycle as Record<string, unknown> | undefined;
  const incomingLifecycle = candidate.metadata?.taskLifecycle as Record<string, unknown> | undefined;
  const sameDelegatedCompletion = existing.metadata?.reportedTaskCompletion === true &&
    candidate.metadata?.reportedTaskCompletion === true &&
    existing.metadata.source === 'task_lifecycle' && candidate.metadata.source === 'task_lifecycle' &&
    getExplicitMessageId(existing) === getExplicitMessageId(candidate) &&
    previousLifecycle?.eventId === incomingLifecycle?.eventId &&
    previousLifecycle?.taskId === incomingLifecycle?.taskId &&
    JSON.stringify(previousLifecycle?.navigation) === JSON.stringify(incomingLifecycle?.navigation);
  if (sameDelegatedCompletion && typeof incomingLifecycle?.ticketId === 'string' &&
      /^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(incomingLifecycle.ticketId) &&
      (!previousLifecycle?.ticketId || previousLifecycle.ticketId === incomingLifecycle.ticketId)) {
    preferred = candidate;
  }
  const sameSpeechItem = existing.metadata?.source === 'native_voice_transcript' &&
    candidate.metadata?.source === 'native_voice_transcript' &&
    existing.metadata.nativeThreadId === candidate.metadata.nativeThreadId &&
    getExplicitMessageId(existing) === getExplicitMessageId(candidate);
  if (sameSpeechItem && existing.metadata?.nativeVoicePartial === true &&
      (candidate.metadata?.nativeVoicePartial !== true ||
        typeof candidate.content === 'string' && typeof existing.content === 'string' &&
        candidate.content.length >= existing.content.length)) {
    // Transcript items retain their identity while growing, then accept the
    // authoritative completed text, including recognition corrections.
    preferred = candidate;
  } else if (existing.status === 'queued' && candidate.status !== 'queued') {
    preferred = candidate;
  } else if (getExplicitMessageId(candidate) && !getExplicitMessageId(existing)) {
    preferred = candidate;
  } else if (existing.clientMessageId && !candidate.clientMessageId && candidate.role === 'user') {
    preferred = candidate;
  }
  const explicitId = getExplicitMessageId(candidate) || getExplicitMessageId(existing);
  const clientMessageId = explicitId
    ? (typeof existing.clientMessageId === 'string' && existing.clientMessageId.trim()) ||
      (typeof candidate.clientMessageId === 'string' && candidate.clientMessageId.trim()) ||
      ''
    : typeof preferred.clientMessageId === 'string'
      ? preferred.clientMessageId.trim()
      : '';
  const resolvedStatus =
    preferred.status === 'queued' && candidate.status !== 'queued'
      ? candidate.status
      : preferred.status;
  // Snapshot identity can match before sender metadata is hydrated. Keeping the
  // existing row for optimistic/status reconciliation must not discard its verified
  // incoming author; sparse later events must also retain already hydrated identity.
  const hydratedAuthor = candidate.metadata?.author ?? existing.metadata?.author;
  // Receipts and stream replays may omit media already attached to this message.
  // Hydrated durable URLs must also replace optimistic blob previews even when
  // text/status preference keeps the existing row.
  const attachments = candidate.attachments?.length ? candidate.attachments : existing.attachments;
  return {
    ...preferred,
    ...(attachments?.length ? { attachments } : {}),
    ...(hydratedAuthor ? { metadata: { ...preferred.metadata, author: hydratedAuthor } } : {}),
    ...(explicitId ? { id: explicitId } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
    ...(resolvedStatus !== undefined ? { status: resolvedStatus } : {}),
  };
};

const dedupeMessages = (messages: SessionMessage[]): SessionMessage[] =>
  dedupeSessionMessages(messages, preferMessageForDuplicate);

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

const hasCompleteAuthoritativeMessageWindow = (conversation: SessionConversation): boolean => {
  const context = conversation.sessionContext ?? {};
  const loadedCount =
    typeof context.loadedMessageCount === 'number' && Number.isFinite(context.loadedMessageCount)
      ? context.loadedMessageCount
      : undefined;
  const totalCount =
    typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
      ? context.totalMessages
      : undefined;
  return Boolean(
    context.hasOlderMessages === false &&
    typeof loadedCount === 'number' &&
    typeof totalCount === 'number' &&
    loadedCount >= totalCount
  );
};

const mergeConversationPreservingLocalStateUnsafe = (
  existing: SessionConversation | null | undefined,
  incoming: SessionConversation
): SessionConversation => {
  const sanitizedConversation = stripConversationHeavyToolData(
    stripConversationSnapshots(incoming)
  );
  const incomingDevice = conversationDeviceId(incoming);
  const existingDevice = conversationDeviceId(existing);
  if (incomingDevice && existingDevice && incomingDevice !== existingDevice) {
    return sanitizedConversation;
  }
  const incomingIsPlaceholder =
    (sanitizedConversation.sessionContext as { __aglitPlaceholderSnapshot?: boolean } | undefined)
      ?.__aglitPlaceholderSnapshot === true;
  const existingHasTimelineActivity = Boolean(
    existing &&
    ((existing.messages?.length ?? 0) > 0 ||
      (existing.toolExecutions?.length ?? 0) > 0 ||
      existing.pausedAction ||
      existing.sessionContext?.lastDialogContent?.trim())
  );
  // A reconnect placeholder is a paint hint, not a server update. Never let it relabel or
  // repersist an already hydrated transcript; the authoritative follow-up hydrate will merge next.
  if (existing && incomingIsPlaceholder && existingHasTimelineActivity) {
    return existing;
  }
  if (!existing) {
    const mergedSessionContext = mergeSessionContext(
      undefined,
      sanitizedConversation.sessionContext
    );
    return {
      ...sanitizedConversation,
      messages: sortMessagesByCausalOrder(dedupeMessages(sanitizedConversation.messages ?? [])),
      ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
    };
  }

  let nextMessages = sortMessagesByCausalOrder(
    dedupeMessages(sanitizedConversation.messages ?? [])
  );
  const existingMessages = existing.messages ?? [];
  const maxSequence = (messages: SessionMessage[]): number | null =>
    messages.reduce<number | null>((highest, message) => {
      const sequence = resolveMessageTimelineSequence(message);
      return sequence !== null && (highest === null || sequence > highest) ? sequence : highest;
    }, null);
  const incomingMaxSequence = maxSequence(nextMessages);
  const existingMaxSequence = maxSequence(existingMessages);
  const incomingSnapshotPrecedesExisting =
    incomingMaxSequence !== null &&
    existingMaxSequence !== null &&
    incomingMaxSequence < existingMaxSequence;
  const incomingIsCompleteAuthoritativeWindow =
    hasCompleteAuthoritativeMessageWindow(sanitizedConversation);
  const mergedSessionContext =
    incomingSnapshotPrecedesExisting && !incomingIsCompleteAuthoritativeWindow
      ? mergeSessionContext(sanitizedConversation.sessionContext, existing.sessionContext)
      : mergeSessionContext(existing.sessionContext, sanitizedConversation.sessionContext);
  if (mergedSessionContext && !incomingIsPlaceholder) {
    // The placeholder marker is client-only and must disappear as soon as any real runtime
    // snapshot arrives, even when that runtime omits the marker rather than setting it to false.
    delete (mergedSessionContext as SessionContext & { __aglitPlaceholderSnapshot?: boolean })
      .__aglitPlaceholderSnapshot;
  }
  const incomingKeys = new Set(nextMessages.flatMap(getMessageIdentityKeys));

  const incomingTimestamps = nextMessages
    .map(message => normalizeDialogTimestamp(message.timestamp))
    .filter(timestamp => timestamp > 0);
  const incomingWindowStart = minNumber(incomingTimestamps);
  const incomingWindowEnd = maxNumber(incomingTimestamps);
  const incomingFallbackKeys = new Set(nextMessages.map(conversationMessageFallbackKey));
  const incomingIsPartialNewestPage = hasPartialMessageWindow(sanitizedConversation);
  const shouldPreserveExistingMessages =
    !incomingIsCompleteAuthoritativeWindow || incomingIsPartialNewestPage;
  const preservedMessages = existingMessages.filter(message => {
    const messageIdentities = getMessageIdentityKeys(message);
    if (messageIdentities.some(identity => incomingKeys.has(identity))) {
      const matchingIndex = nextMessages.findIndex(candidate => {
        const candidateIdentities = new Set(getMessageIdentityKeys(candidate));
        return messageIdentities.some(identity => candidateIdentities.has(identity));
      });
      if (matchingIndex >= 0) {
        nextMessages = nextMessages.map((candidate, index) =>
          index === matchingIndex ? preferMessageForDuplicate(message, candidate) : candidate
        );
      }
      return false;
    }
    const sameSnapshotIndex = nextMessages.findIndex(candidate =>
      isSameMessageAcrossSnapshots(message, candidate)
    );
    if (sameSnapshotIndex >= 0) {
      nextMessages = nextMessages.map((candidate, index) =>
        index === sameSnapshotIndex ? preferMessageForDuplicate(message, candidate) : candidate
      );
      return false;
    }
    if (incomingFallbackKeys.has(conversationMessageFallbackKey(message))) {
      return false;
    }
    if (message.status === 'queued' || (message.role === 'user' && message.clientMessageId)) {
      return true;
    }
    const metadata =
      message.metadata && typeof message.metadata === 'object'
        ? (message.metadata as Record<string, unknown>)
        : {};
    const isPrimaryCard =
      message.role === 'user' ||
      message.messageType === 'message' ||
      metadata.fromRespondToUserTool === true ||
      metadata.fromRequestClarificationTool === true ||
      metadata.fromSpeakTool === true ||
      metadata.fromTodoCompletedTool === true ||
      metadata.source === 'todo_completed' ||
      metadata.source === 'respond_to_user' ||
      metadata.source === 'request_clarification' ||
      metadata.source === 'speak';
    // Primary-card pages never include reasoning. Keep already-rendered thought cards even when
    // the incoming primary window is complete, so a message-only hydrate cannot wipe live work.
    if (!isPrimaryCard) {
      return true;
    }
    // A complete authoritative hydrate replaces stale browser-cache rows even when the cache is
    // longer. Length is not freshness: a session id can outlive a dev-data reset, and keeping the
    // larger snapshot would permanently render the previous conversation for that id. Optimistic
    // queued/client messages were handled above; partial or causally older snapshots still merge.
    if (!shouldPreserveExistingMessages) {
      return false;
    }
    if (!incomingIsPartialNewestPage || incomingWindowEnd <= 0) {
      return true;
    }
    const timestamp = normalizeDialogTimestamp(message.timestamp);
    return timestamp < incomingWindowStart || timestamp > incomingWindowEnd;
  });
  const mergedMessages = sortMessagesByCausalOrder(
    dedupeMessages(
      preservedMessages.length === 0 ? nextMessages : [...nextMessages, ...preservedMessages]
    )
  );
  const mergedToolExecutions = mergeSessionToolExecutions(
    existing.toolExecutions ?? [],
    sanitizedConversation.toolExecutions ?? []
  );
  const reconciledApprovalState = reconcileAuthoritativeApprovalClear(
    existing,
    sanitizedConversation,
    mergedSessionContext,
    mergedToolExecutions
  );

  return {
    ...sanitizedConversation,
    ...(incomingSnapshotPrecedesExisting && !incomingIsCompleteAuthoritativeWindow
      ? { lastActivity: existing.lastActivity }
      : {}),
    ...resolveConversationEmployeeIdentity(existing, sanitizedConversation),
    messages: mergedMessages,
    toolExecutions: reconciledApprovalState.toolExecutions,
    ...(reconciledApprovalState.sessionContext
      ? { sessionContext: reconciledApprovalState.sessionContext }
      : {}),
  };
};

export const mergeConversationPreservingLocalState = (
  existing: SessionConversation | null | undefined,
  incoming: SessionConversation
): SessionConversation => {
  try {
    return mergeConversationPreservingLocalStateUnsafe(existing, incoming);
  } catch {
    return stripConversationHeavyToolData(stripConversationSnapshots(incoming));
  }
};

export type SessionConversationIdentity = ConversationScope & {
  employeeId?: string | null;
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
    options?: {
      kind?: LastDialogKind;
      updatedAt?: number;
      audioPath?: string | null;
      scope?: ConversationScope;
    }
  ) => void;
  clearConversation: (sessionId: string) => void;
  getConversation: (sessionId: string, scope?: ConversationScope) => SessionConversation | null;
  markConversationHydrated: (sessionId: string, hydratedAt?: number) => void;
  markMessageAsSent: (sessionId: string, clientMessageId: string) => void;
  removeMessageByClientId: (sessionId: string, clientMessageId: string) => void;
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
  employeeId: identity?.employeeId?.trim() || '',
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
    // Reject stale responses from another device, while retaining explicitly owned dock chats.
    if (conversationDeviceId(conversation) && !belongsToChatDevice(conversation)) return;
    set(state => {
      try {
        const scope = readConversationScope(conversation);
        const explicitScope = Boolean(scope.deviceId && scope.employeeId);
        const key = explicitScope ? scopedConversationKey(sessionId, scope) : sessionId;
        const existing = explicitScope
          ? selectScopedConversation(state.conversations, sessionId, scope)
          : state.conversations[sessionId];
        const nextConversation = mergeConversationPreservingLocalState(existing, conversation);
        if (existing && areConversationsEquivalent(existing, nextConversation)) {
          return state;
        }
        const conversations = upsertConversation(state.conversations, key, nextConversation);
        const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
        schedulePersistConversationCache(conversations, hydratedAtBySessionId);
        return { conversations, hydratedAtBySessionId };
      } catch (error) {
        console.warn('[sessionConversationStore] updateConversation failed', error);
        return state;
      }
    });
  },
  removeMessageByClientId: (sessionId, clientMessageId) => {
    set(state => {
      const existing = state.conversations[sessionId];
      if (!existing || !clientMessageId) return state;
      const messages = (existing.messages ?? []).filter(
        message => message.clientMessageId !== clientMessageId
      );
      if (messages.length === (existing.messages ?? []).length) return state;
      // Explicit rollback must bypass hydration's monotonic merge, which preserves local rows.
      const conversations = upsertConversation(state.conversations, sessionId, {
        ...existing,
        messages,
      });
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return { conversations, hydratedAtBySessionId };
    });
  },
  appendMessage: (sessionId, message, identity) => {
    const scoped = Boolean(identity?.deviceId && identity?.employeeId);
    const cacheKey = scoped ? scopedConversationKey(sessionId, identity!) : sessionId;
    set(state => {
      const existing = scoped
        ? selectScopedConversation(state.conversations, sessionId, identity!)
        : state.conversations[sessionId];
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
      const nextEmployeeId = identity?.employeeId?.trim() || '';
      const nextAgentName = identity?.agentName?.trim() || '';

      if (!existing) {
        const nextConversation = buildMinimalConversation(
          sessionId,
          [normalizedMessage],
          mergeSessionContext({}, dialogPatch) ?? {},
          identity
        );
        if (scoped)
          nextConversation.sessionContext = {
            ...nextConversation.sessionContext,
            deviceId: identity!.deviceId!,
          };
        const conversations = upsertConversation(state.conversations, cacheKey, nextConversation);
        const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
        schedulePersistConversationCache(conversations, hydratedAtBySessionId);
        return {
          conversations,
          hydratedAtBySessionId,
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
        ...(nextEmployeeId && !existing.employeeId?.trim() ? { employeeId: nextEmployeeId } : {}),
        ...(nextAgentName && !existing.agentName?.trim() ? { agentName: nextAgentName } : {}),
        messages: dedupeMessages(nextMessages),
        lastActivity: new Date(),
        ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
      };
      const conversations = upsertConversation(state.conversations, cacheKey, nextConversation);
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return {
        conversations,
        hydratedAtBySessionId,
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
        const conversations = upsertConversation(state.conversations, sessionId, nextConversation);
        const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
        schedulePersistConversationCache(conversations, hydratedAtBySessionId);
        return {
          conversations,
          hydratedAtBySessionId,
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
      const conversations = upsertConversation(state.conversations, sessionId, nextConversation);
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return {
        conversations,
        hydratedAtBySessionId,
      };
    });
  },
  setLastDialogContent: (sessionId, content, options) => {
    const trimmed = typeof content === 'string' ? content.trim() : '';
    if (!sessionId || !trimmed) {
      return;
    }
    set(state => {
      const cacheKey = options?.scope ? scopedConversationKey(sessionId, options.scope) : sessionId;
      const existing = options?.scope
        ? selectScopedConversation(state.conversations, sessionId, options.scope)
        : state.conversations[sessionId];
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
        const conversations = upsertConversation(state.conversations, cacheKey, nextConversation);
        const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
        schedulePersistConversationCache(conversations, hydratedAtBySessionId);
        return {
          conversations,
          hydratedAtBySessionId,
        };
      }
      const mergedSessionContext = mergeSessionContext(existing.sessionContext, dialogPatch);
      const nextConversation = {
        ...existing,
        lastActivity: new Date(),
        ...(mergedSessionContext ? { sessionContext: mergedSessionContext } : {}),
      };
      const conversations = upsertConversation(state.conversations, cacheKey, nextConversation);
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return {
        conversations,
        hydratedAtBySessionId,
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
  getConversation: (sessionId, scope) => {
    return scope
      ? selectScopedConversation(get().conversations, sessionId, scope)
      : (() => {
          const alias = get().conversations[sessionId];
          return alias && canExposeLegacyConversation(get().conversations, alias) ? alias : null;
        })();
  },
  markConversationHydrated: (sessionId, hydratedAt = Date.now()) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    set(state => {
      const conversation = state.conversations[normalizedSessionId];
      const scope = conversation ? readConversationScope(conversation) : null;
      const hydratedAtBySessionId = {
        ...state.hydratedAtBySessionId,
        [normalizedSessionId]: hydratedAt,
        ...(scope?.deviceId && scope.employeeId
          ? { [scopedConversationKey(conversation!.id, scope)]: hydratedAt }
          : {}),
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
      const conversations = upsertConversation(state.conversations, sessionId, {
        ...existing,
        messages,
      });
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return {
        conversations,
        hydratedAtBySessionId,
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
      const conversations = upsertConversation(state.conversations, sessionId, {
        ...existing,
        messages,
      });
      const hydratedAtBySessionId = pruneHydratedAt(conversations, state.hydratedAtBySessionId);
      schedulePersistConversationCache(conversations, hydratedAtBySessionId);
      return {
        conversations,
        hydratedAtBySessionId,
      };
    });
  },
}));

useRemoteScopeStore.subscribe((scope, previous) => {
  if (
    !scope.enabled ||
    (scope.enabled === previous.enabled &&
      scope.deviceId === previous.deviceId)
  )
    return;
  const current = useSessionConversationStore.getState();
  const conversations = removeUnsafeLegacyAliases(
    Object.fromEntries(
      Object.entries(current.conversations).filter(([, conversation]) =>
        belongsToChatDevice(conversation)
      )
    )
  );
  const hydratedAtBySessionId = pruneHydratedAt(conversations, current.hydratedAtBySessionId);
  useSessionConversationStore.setState({ conversations, hydratedAtBySessionId });
  schedulePersistConversationCache(conversations, hydratedAtBySessionId);
});

// Account switches invalidate both scoped snapshots and pending persistence work.
useWebChatDockStore.subscribe?.((state, previous) => {
  if (state.accountScopeKey === previous.accountScopeKey) {
    const identityChanged =
      state.chats.length !== previous.chats.length ||
      state.chats.some((chat, index) => {
        const old = previous.chats[index];
        return (
          !old ||
          scopedConversationKey(chat.sessionId, chat) !== scopedConversationKey(old.sessionId, old)
        );
      });
    if (!identityChanged) return;
    const current = useSessionConversationStore.getState();
    const conversations = removeUnsafeLegacyAliases(current.conversations);
    if (Object.keys(conversations).length === Object.keys(current.conversations).length) return;
    const hydratedAtBySessionId = pruneHydratedAt(conversations, current.hydratedAtBySessionId);
    useSessionConversationStore.setState({ conversations, hydratedAtBySessionId });
    schedulePersistConversationCache(conversations, hydratedAtBySessionId);
    return;
  }
  if (persistConversationCacheTimer) clearTimeout(persistConversationCacheTimer);
  persistConversationCacheTimer = null;
  pendingConversationCache = null;
  useSessionConversationStore.setState(readPersistedConversationCache());
});
