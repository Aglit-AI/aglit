import {
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
} from '../config/api-auth-storage';
import {
  normalizeExamplePhraseList,
  type SessionConversation,
  type RuntimeApi,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { resolveConversationDisplayTitle } from '../utils/conversationDisplayTitle';
import { projectCanonicalSessionMetadata } from '../utils/sessionMetadataProjection';
import { RemoteRequestGate } from '../utils/remoteRequestGate';

const viewedUpdateRequests = new RemoteRequestGate();
const STORAGE_KEY_PREFIX = 'aglit:web-chat-dock:v2:';
const ATTENTION_STATE_STORAGE_KEY_PREFIX = 'aglit:web-chat-dock-attention:v2:';
const MAX_ATTENTION_RECEIPTS = 128;
export const MAX_OPEN_DOCK_CHATS = 50;

export type MiniChatParticipant = {
  id: string;
  name: string;
  imageUrl?: string | null;
  isActive?: boolean;
};

export type MiniChatReturnView = 'tasks' | 'new-chat';
export type MiniChatAttentionOpenOutcome = 'opened' | 'duplicate' | 'dismissed' | 'invalid';

export type MiniChatDescriptor = {
  sessionId: string;
  employeeId: string;
  title: string;
  participants: MiniChatParticipant[];
  requestedByEmail?: string | null;
  // explicit: opened in this page. restored: loaded from this browser's saved layout;
  // its content waits for an authorized read, but it stays open like any other card.
  // attention: an unsaved pop-up. Only the person's own close removes a saved card.
  openReason?: 'explicit' | 'attention' | 'restored';
  taskId?: string | null;
  ticketLabel?: string | null;
  deviceId?: string | null;
  hasExplicitTitle?: boolean;
  returnView?: MiniChatReturnView;
  minimized?: boolean;
  retainMinimizedBody?: boolean;
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
};

const readContextRecord = (sessionContext: unknown): Record<string, unknown> | null =>
  sessionContext && typeof sessionContext === 'object'
    ? (sessionContext as Record<string, unknown>)
    : null;

export const resolveExplicitMiniChatTitle = (
  title: string | null | undefined,
  sessionContext: unknown
): string => {
  const context = readContextRecord(sessionContext);
  return context?.titleSource === 'explicit' ? title?.trim() || '' : '';
};

export const resolveMiniChatTitle = (
  title: string | null | undefined,
  sessionContext: unknown,
  options?: {
    taskId?: string | null;
    fallback?: string | null;
    messages?: SessionConversation['messages'];
  }
): { title: string; hasExplicitTitle: boolean } => {
  const resolved = projectCanonicalSessionMetadata({
    sessionId: '',
    title,
    messages: options?.messages,
    sessionContext: sessionContext as SessionConversation['sessionContext'],
    taskId: options?.taskId,
    fallbackTitle: options?.fallback,
  });
  if (resolved.title) {
    return {
      title: resolved.title,
      hasExplicitTitle: resolved.hasExplicitTitle,
    };
  }
  const explicitTitle = resolveExplicitMiniChatTitle(title, sessionContext);
  if (explicitTitle) {
    return { title: explicitTitle, hasExplicitTitle: true };
  }
  return { title: '', hasExplicitTitle: false };
};

const resolveReturnView = (value: unknown): MiniChatReturnView | undefined =>
  value === 'tasks' || value === 'new-chat' ? value : undefined;

export type MiniChatIdentity = Pick<
  MiniChatDescriptor,
  'deviceId' | 'employeeId' | 'sessionId' | 'taskId'
>;

export const miniChatIdentityKey = (chat: MiniChatIdentity): string =>
  JSON.stringify([chat.deviceId ?? null, chat.employeeId, chat.sessionId]);

export const viewedUpdateScopeKey = miniChatIdentityKey;

const sameChat = (left: MiniChatIdentity, right: MiniChatIdentity): boolean =>
  miniChatIdentityKey(left) === miniChatIdentityKey(right);

// Old callers may supply only a session ID. Never choose an owner when it is ambiguous.
const resolveChat = (chats: MiniChatDescriptor[], identity: string | MiniChatIdentity) => {
  const matches = chats.filter(chat =>
    typeof identity === 'string' ? chat.sessionId === identity : sameChat(chat, identity)
  );
  return matches.length === 1 ? matches[0] : undefined;
};

const requireViewedUpdateScope = (chat: MiniChatDescriptor) => {
  if (!chat.deviceId?.trim()) {
    throw new Error('Explicit device required');
  }
  return {
    sessionId: chat.sessionId,
    employeeId: chat.employeeId,
    deviceId: chat.deviceId,
  };
};

type WebChatDockState = {
  accountScopeKey: string | null;
  chatRevealRequest: { identityKey: string; highlight?: boolean } | null;
  acknowledgeChatReveal: (request: { identityKey: string }) => void;
  setAccountScope: (accountScopeKey: string | null) => void;
  chats: MiniChatDescriptor[];
  toggleChatBodies: () => void;
  replaceSavedChats: (chats: MiniChatDescriptor[]) => void;
  removeAutomaticChat: (chat: MiniChatDescriptor) => void;
  // Presentation cache only. Device receipt persistence is authoritative.
  viewedUpdates: Record<string, RuntimeApi.ChatViewedUpdateState>;
  viewedUpdateEpoch: number;
  invalidateViewedUpdates: () => void;
  refreshViewedUpdate: (chat: MiniChatDescriptor) => Promise<RuntimeApi.ChatViewedUpdateState>;
  viewChatUpdate: (chat: MiniChatDescriptor) => Promise<boolean>;

  openChat: (chat: MiniChatDescriptor, options?: { authenticatedOwner?: boolean; highlight?: boolean }) => void;
  openChats: (chats: MiniChatDescriptor[]) => void;
  openAttentionChat: (
    chat: MiniChatDescriptor,
    attention: { eventKey: string; occurredAt: number; reveal?: boolean }
  ) => MiniChatAttentionOpenOutcome;
  updateChat: (identity: string | MiniChatIdentity, patch: Partial<MiniChatDescriptor>) => void;
  replaceChat: (identity: MiniChatIdentity, next: MiniChatDescriptor) => void;
  restoreChatDevice: (account: string, chat: MiniChatDescriptor, deviceId: string) => void;
  closeChat: (sessionId: string, descriptor?: MiniChatDescriptor) => Promise<boolean>;
};

type PersistedAttentionState = {
  dismissedAtBySessionId: Record<string, number>;
  handledAtByEventKey: Record<string, number>;
};

export const buildWebChatDockAccountScopeKey = (
  email: string | null | undefined,
  userId?: string | null
): string | null => {
  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail?.includes('@')) return `email:${normalizedEmail}`;
  const normalizedUserId = userId?.trim();
  return normalizedUserId ? `user:${normalizedUserId}` : null;
};

export const requiresDockChatRead = (chat: MiniChatDescriptor): boolean =>
  chat.openReason === 'restored' || chat.openReason === 'attention';

export const filterUniversalDockChats = (
  chats: MiniChatDescriptor[],
  options?: {
    excludeIdentity?: MiniChatIdentity | null;
    authorizedChatKeys?: string[];
  }
): MiniChatDescriptor[] => {
  return chats.filter(
    chat =>
      (!options?.excludeIdentity || !sameDockEntry(chat, options.excludeIdentity)) &&
      (!requiresDockChatRead(chat) || Boolean(options?.authorizedChatKeys?.includes(miniChatIdentityKey(chat))))
  );
};

const dockTaskKey = (chat: MiniChatIdentity): string | null =>
  chat.taskId && chat.deviceId
    ? JSON.stringify([chat.deviceId, chat.employeeId, chat.taskId])
    : null;

const sameDockEntry = (left: MiniChatIdentity, right: MiniChatIdentity): boolean =>
  sameChat(left, right) || Boolean(dockTaskKey(left) && dockTaskKey(left) === dockTaskKey(right));

// A task's coordination and run sessions share one window within their owner scope.
// A saved layout can also contain repeated descriptors. Presentation deduplication must
// retain the complete authenticated target, never infer an owner from a session ID.
const uniqueDockChats = (chats: MiniChatDescriptor[]): MiniChatDescriptor[] => {
  const seen = new Set<string>();
  const seenTasks = new Set<string>();
  const unique = chats.filter(chat => {
    const key = miniChatIdentityKey(chat);
    const taskKey = dockTaskKey(chat);
    const duplicate = seen.has(key) || Boolean(taskKey && seenTasks.has(taskKey));
    seen.add(key);
    if (taskKey) seenTasks.add(taskKey);
    return !duplicate;
  });
  // Dock entries are presentation state, not conversation history. Keep the
  // newest windows while leaving older sessions available through Recent Chats.
  // Unsaved attention pop-ups go first: they must never push out a chat the
  // person opened, which would also drop it from the saved layout.
  let excess = unique.length - MAX_OPEN_DOCK_CHATS;
  if (excess <= 0) return unique;
  const kept = unique.filter(chat => !(chat.openReason === 'attention' && excess-- > 0));
  return kept.slice(-MAX_OPEN_DOCK_CHATS);
};

const mergeOpenedDockChat = (
  chats: MiniChatDescriptor[],
  next: MiniChatDescriptor,
  _authenticatedOwner = false
): MiniChatDescriptor[] => {
  const unique = uniqueDockChats(chats);
  const existing = unique.find(chat => sameDockEntry(chat, next));
  // Bulk opens can carry only session metadata. Retain the known task binding so
  // a later coordination/run-session open still reuses this task's window.
  const merged = existing
    ? {
        ...next,
        taskId: next.taskId || existing.taskId || null,
        ticketLabel: next.ticketLabel || existing.ticketLabel || null,
      }
    : next;
  return uniqueDockChats(
    existing
      ? unique.map(chat => (sameDockEntry(chat, next) ? merged : chat))
      : [...unique, merged]
  );
};

const normalizeChat = (value: unknown): MiniChatDescriptor | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<MiniChatDescriptor>;
  const sessionId = candidate.sessionId?.trim();
  const employeeId = candidate.employeeId?.trim();
  if (!sessionId || !employeeId) {
    return null;
  }
  const taskId = candidate.taskId?.trim() || null;
  const taskTitle = resolveConversationDisplayTitle({
    title: candidate.title,
    taskId,
  });
  const hasExplicitTitle = candidate.hasExplicitTitle === true || taskTitle.hasExplicitTitle;
  const title =
    candidate.hasExplicitTitle === true ? candidate.title?.trim() || '' : taskTitle.title;
  const participants = Array.isArray(candidate.participants)
    ? candidate.participants
        .filter((participant): participant is MiniChatParticipant =>
          Boolean(participant?.id?.trim() && participant?.name?.trim())
        )
        .map(participant => ({
          id: participant.id.trim(),
          name: participant.name.trim(),
          imageUrl: participant.imageUrl ?? null,
          ...(typeof participant.isActive === 'boolean' ? { isActive: participant.isActive } : {}),
        }))
    : [];
  return {
    sessionId,
    employeeId,
    title,
    participants:
      participants.length > 0 ? participants : [{ id: employeeId, name: 'Assistant', imageUrl: null }],
    requestedByEmail: candidate.requestedByEmail?.trim().toLowerCase() || null,
    taskId,
    ticketLabel: candidate.ticketLabel?.trim() || null,
    deviceId: candidate.deviceId?.trim() || null,
    hasExplicitTitle,
    returnView: resolveReturnView(candidate.returnView),
    minimized: candidate.minimized === true,
    ...(candidate.minimized && candidate.retainMinimizedBody ? { retainMinimizedBody: true } : {}),
    openReason: candidate.openReason === 'explicit' || candidate.openReason === 'attention' ? candidate.openReason : 'restored',
    examplePhrases: normalizeExamplePhraseList(candidate.examplePhrases),
  };
};

export const hasPersistedDockLayout = (accountScopeKey: string): boolean =>
  window.localStorage.getItem(STORAGE_KEY_PREFIX + accountScopeKey) !== null;

const readPersistedChats = (accountScopeKey: string | null): MiniChatDescriptor[] => {
  if (typeof window === 'undefined' || !accountScopeKey) {
    return [];
  }
  try {
    const value = JSON.parse(
      window.localStorage.getItem(STORAGE_KEY_PREFIX + accountScopeKey) || '[]'
    );
    if (!Array.isArray(value)) {
      return [];
    }
    const chats = value.map(normalizeChat)
      .filter((chat): chat is MiniChatDescriptor => Boolean(chat && chat.openReason !== 'attention'));
    return uniqueDockChats(filterDismissedSavedChats(chats, accountScopeKey))
      .map(chat => ({ ...chat, openReason: 'restored' as const }));
  } catch {
    return [];
  }
};

const persistChats = (chats: MiniChatDescriptor[], accountScopeKey: string | null): void => {
  if (typeof window === 'undefined' || !accountScopeKey) {
    return;
  }
  try {
    window.localStorage.setItem(
      STORAGE_KEY_PREFIX + accountScopeKey,
      JSON.stringify(filterDismissedSavedChats(chats.filter(chat => chat.openReason !== 'attention'), accountScopeKey)
        .map(({ retainMinimizedBody: _retainMinimizedBody, ...chat }) => chat))
    );
  } catch {
    // Local persistence is best effort; in-memory chat state remains usable.
  }
};

const emptyAttentionState = (): PersistedAttentionState => ({
  dismissedAtBySessionId: {},
  handledAtByEventKey: {},
});

const readAttentionState = (accountScopeKey: string | null): PersistedAttentionState => {
  if (typeof window === 'undefined' || !accountScopeKey) {
    return emptyAttentionState();
  }
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(ATTENTION_STATE_STORAGE_KEY_PREFIX + accountScopeKey) || '{}'
    ) as {
      dismissedAtBySessionId?: unknown;
      handledAtByEventKey?: unknown;
    };
    const readTimestamps = (value: unknown): Record<string, number> => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      return Object.fromEntries(
        Object.entries(value).filter(
          ([key, timestamp]) =>
            Boolean(key.trim()) && typeof timestamp === 'number' && Number.isFinite(timestamp)
        )
      );
    };
    return {
      dismissedAtBySessionId: readTimestamps(parsed.dismissedAtBySessionId),
      handledAtByEventKey: readTimestamps(parsed.handledAtByEventKey),
    };
  } catch {
    return emptyAttentionState();
  }
};

const persistAttentionState = (
  state: PersistedAttentionState,
  accountScopeKey: string | null
): void => {
  if (typeof window === 'undefined' || !accountScopeKey) return;
  try {
    window.localStorage.setItem(
      ATTENTION_STATE_STORAGE_KEY_PREFIX + accountScopeKey,
      JSON.stringify(state)
    );
  } catch {
    // Attention replay protection is best effort when storage is unavailable.
  }
};

const pruneTimestampRecord = (value: Record<string, number>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(value)
      .sort((left, right) => right[1] - left[1])
      .slice(0, MAX_ATTENTION_RECEIPTS)
  );

const filterDismissedSavedChats = (
  chats: MiniChatDescriptor[],
  accountScopeKey: string | null
): MiniChatDescriptor[] => {
  const { dismissedAtBySessionId } = readAttentionState(accountScopeKey);
  return chats.filter(chat => !dismissedAtBySessionId[miniChatIdentityKey(chat)]);
};

const clearChatDismissal = (chat: MiniChatDescriptor, accountScopeKey: string | null): void => {
  const attentionState = readAttentionState(accountScopeKey);
  const key = miniChatIdentityKey(chat);
  if (!attentionState.dismissedAtBySessionId[key]) return;
  delete attentionState.dismissedAtBySessionId[key];
  persistAttentionState(attentionState, accountScopeKey);
};

export const useWebChatDockStore = create<WebChatDockState>((set, get) => ({
  accountScopeKey: null,
  chatRevealRequest: null,
  acknowledgeChatReveal: request =>
    set(state => (state.chatRevealRequest === request ? { chatRevealRequest: null } : state)),
  setAccountScope: accountScopeKey =>
    set(state => {
      if (state.accountScopeKey === accountScopeKey && (accountScopeKey || state.chats.length === 0)) {
        return state;
      }
      const chats = readPersistedChats(accountScopeKey);
      return {
        accountScopeKey,
        chatRevealRequest: null,
        chats,
        viewedUpdates: {},
        viewedUpdateEpoch: state.viewedUpdateEpoch + 1,
      };
    }),
  chats: [],
  toggleChatBodies: () => set(state => {
    if (state.chats.length === 0) return state;
    const minimize = state.chats.some(chat => !chat.minimized);
    const chats = state.chats.map(chat => ({
      ...chat,
      minimized: minimize,
      retainMinimizedBody: minimize && (!chat.minimized || chat.retainMinimizedBody === true) ? true : undefined,
    }));
    persistChats(chats, state.accountScopeKey);
    return { chats };
  }),
  removeAutomaticChat: chat => set(state => {
    const existing = state.chats.find(candidate => sameChat(candidate, chat));
    // Only an unsaved attention pop-up is automatic; saved cards were opened by the person.
    if (!existing || existing.openReason !== 'attention') return state;
    const chats = state.chats.filter(candidate => !sameChat(candidate, chat));
    persistChats(chats, state.accountScopeKey);
    return { chats };
  }),
  replaceSavedChats: candidates =>
    set(state => {
      const chats = uniqueDockChats(
        // A saved account layout can lag a close, including after the short-lived
        // layout acknowledgement expires. Restoration is not new chat activity.
        filterDismissedSavedChats(
          candidates.map(normalizeChat).filter((chat): chat is MiniChatDescriptor => Boolean(chat)),
          state.accountScopeKey
        )
          .map(chat => {
            const existing = state.chats.find(current => sameChat(current, chat));
            return {
              ...chat,
              taskId: chat.taskId || existing?.taskId || null,
              ticketLabel: chat.ticketLabel || existing?.ticketLabel || null,
            };
          })
      );
      persistChats(chats, state.accountScopeKey);
      return { chats };
    }),
  viewedUpdates: {},
  viewedUpdateEpoch: 0,
  invalidateViewedUpdates: () =>
    set(state => ({ viewedUpdates: {}, viewedUpdateEpoch: state.viewedUpdateEpoch + 1 })),
  refreshViewedUpdate: chat => {
    const epoch = get().viewedUpdateEpoch;
    const key = viewedUpdateScopeKey(chat);
    return viewedUpdateRequests.run(JSON.stringify(['read', epoch, key]), async () => {
      const { getRuntimeAPI } = await import('../api/runtime-api');
      if (get().viewedUpdateEpoch !== epoch) throw new Error('Participant changed');
      const result = await getRuntimeAPI().getChatViewedUpdate(requireViewedUpdateScope(chat));
      if (get().viewedUpdateEpoch !== epoch) throw new Error('Participant changed');
      const current = get().viewedUpdates[key];
      // A read started before the acknowledgement can return after it. The same
      // revision cannot become unread again for this participant.
      if (current?.viewed && !result.viewed &&
          current.participantKey === result.participantKey &&
          current.latestRevision === result.latestRevision) {
        return current;
      }
      set(state => ({
        viewedUpdates: { ...state.viewedUpdates, [key]: result },
      }));
      return result;
    });
  },
  viewChatUpdate: async chat => {
    // Acknowledge only the revision already displayed when the user clicked.
    const epoch = get().viewedUpdateEpoch;
    const key = viewedUpdateScopeKey(chat);
    const observed = get().viewedUpdates[key];
    if (!observed) return false;
    if (observed.viewed && !observed.closed) return true;
    try {
      return await viewedUpdateRequests.run(
        JSON.stringify(['view', epoch, key, observed.latestRevision, observed.participantKey]),
        async () => {
          const { getRuntimeAPI } = await import('../api/runtime-api');
          if (get().viewedUpdateEpoch !== epoch) return false;
          const result = await getRuntimeAPI().updateChatViewedUpdate(requireViewedUpdateScope(chat), {
            action: 'view',
            revision: observed.latestRevision,
            expectedParticipantKey: observed.participantKey,
          });
          if (get().viewedUpdateEpoch !== epoch) return false;
          set(state => ({ viewedUpdates: { ...state.viewedUpdates, [key]: result } }));
          return result.viewed;
        }
      );
    } catch (error) {
      // A conflict means a new revision can be shown. A denied write needs no follow-up read.
      const failure = error as { status?: number; httpStatus?: number } | null;
      if (get().viewedUpdateEpoch === epoch && (failure?.status ?? failure?.httpStatus) === 409) {
        await get().refreshViewedUpdate(chat).catch(() => undefined);
      }
      return false;
    }
  },
  openChat: (chat, options) => {
    // Reopening must clear this person's device close receipt. After a reload the
    // receipt is not loaded yet; leaving it made the next reload close the chat again.
    const observed = get().viewedUpdates[viewedUpdateScopeKey(chat)];
    if (observed?.closed) {
      void get().viewChatUpdate(chat);
    } else if (!observed && chat.deviceId?.trim()) {
      void get().refreshViewedUpdate(chat)
        .then(result => { if (result.closed) void get().viewChatUpdate(chat); })
        .catch(() => undefined);
    }
    set(state => {
      const normalized = normalizeChat(chat);
      if (
        !normalized ||
        (options?.authenticatedOwner && !normalized.deviceId)
      ) {
        return state;
      }
      const existing = state.chats.find(item => sameDockEntry(item, normalized));
      const next = {
        ...normalized,
        openReason: 'explicit' as const,
        // Reopening descriptors may identify only the owner, not the full roster.
        // Keep the authenticated participant inventory already loaded for this chat.
        participants: existing?.participants.length
          ? existing.participants
          : normalized.participants,
        ...(existing?.hasExplicitTitle === true
          ? { title: existing.title, hasExplicitTitle: true }
          : {}),
        returnView: normalized.returnView ?? existing?.returnView,
        ticketLabel: normalized.ticketLabel || existing?.ticketLabel || null,
        taskId: normalized.taskId || existing?.taskId || null,
        deviceId: normalized.deviceId || existing?.deviceId || null,
        minimized: false,
      };
      clearChatDismissal(next, state.accountScopeKey);
      const chats = mergeOpenedDockChat(state.chats, next, options?.authenticatedOwner === true);
      persistChats(chats, state.accountScopeKey);
      // Opening is an explicit navigation request even when the saved order is unchanged.
      return {
        chats,
        chatRevealRequest: {
          identityKey: miniChatIdentityKey(next),
          ...(options?.highlight ? { highlight: true } : {}),
        },
      };
    });
  },
  openChats: candidates =>
    set(state => {
      const normalized = candidates
        .map(normalizeChat)
        .filter((chat): chat is MiniChatDescriptor => Boolean(chat));
      if (normalized.length === 0) {
        return state;
      }
      normalized.forEach(chat => clearChatDismissal(chat, state.accountScopeKey));
      const chats = normalized.reduce(
        (opened, chat) => mergeOpenedDockChat(opened, { ...chat, minimized: false }),
        state.chats
      );
      persistChats(chats, state.accountScopeKey);
      return { chats };
    }),
  openAttentionChat: (chat, attention) => {
    let outcome: MiniChatAttentionOpenOutcome = 'invalid';
    set(state => {
      const normalized = normalizeChat(chat);
      const eventKey = attention.eventKey.trim();
      if (!state.accountScopeKey || !normalized || !eventKey || !Number.isFinite(attention.occurredAt)) {
        return state;
      }
      const attentionState = readAttentionState(state.accountScopeKey);
      if (attentionState.handledAtByEventKey[eventKey]) {
        outcome = 'duplicate';
        return state;
      }
      persistAttentionState(
        {
          dismissedAtBySessionId: attentionState.dismissedAtBySessionId,
          handledAtByEventKey: pruneTimestampRecord({
            ...attentionState.handledAtByEventKey,
            [eventKey]: Date.now(),
          }),
        },
        state.accountScopeKey
      );
      const dismissedAt =
        attentionState.dismissedAtBySessionId[miniChatIdentityKey(normalized)] ?? 0;
      if (dismissedAt >= attention.occurredAt) {
        outcome = 'dismissed';
        return state;
      }
      clearChatDismissal(normalized, state.accountScopeKey);
      const existing = state.chats.find(item => sameDockEntry(item, normalized));
      const next = {
        ...normalized,
        openReason: existing?.openReason ?? 'attention',
        // An attention event carries its speaker, not a replacement participant inventory.
        // A background event must not switch a task window away from the session being read.
        sessionId: existing?.sessionId ?? normalized.sessionId,
        participants: existing?.participants.length
          ? existing.participants
          : normalized.participants,
        ...(existing?.hasExplicitTitle === true
          ? { title: existing.title, hasExplicitTitle: true }
          : {}),
        returnView: normalized.returnView ?? existing?.returnView,
        ticketLabel: normalized.ticketLabel || existing?.ticketLabel || null,
        taskId: normalized.taskId || existing?.taskId || null,
        deviceId: normalized.deviceId || existing?.deviceId || null,
        // Notifications may suggest a minimized state for a newly opened chat,
        // but never change the user's presentation choice for an existing one.
        minimized: existing?.minimized ?? normalized.minimized === true,
      };
      const chats = mergeOpenedDockChat(state.chats, next);
      persistChats(chats, state.accountScopeKey);
      outcome = 'opened';
      return {
        chats,
        ...(attention.reveal ? { chatRevealRequest: { identityKey: miniChatIdentityKey(next), highlight: true } } : {}),
      };
    });
    return outcome;
  },
  updateChat: (identity, patch) =>
    set(state => {
      const unique = uniqueDockChats(state.chats);
      const target = resolveChat(unique, identity);
      if (!target) return state;
      const chats = unique.map(chat => {
        if (!sameChat(chat, target)) {
          return chat;
        }
        return (
          normalizeChat({
            ...chat,
            ...patch,
            sessionId: chat.sessionId,
            employeeId: chat.employeeId,
            deviceId: chat.deviceId,
          }) ?? chat
        );
      });
      const deduplicated = uniqueDockChats(chats);
      // A no-op patch must not rewrite storage: every write is a cross-tab event.
      if (deduplicated.length === state.chats.length &&
          JSON.stringify(deduplicated) === JSON.stringify(state.chats)) return state;
      // Scrolling mounts cards and refreshes their titles and rosters. A background
      // tab may still have an older layout, so never publish it for a metadata read.
      if (patch.minimized !== undefined && target.minimized !== patch.minimized) {
        persistChats(deduplicated, state.accountScopeKey);
      }
      return { chats: deduplicated };
    }),
  restoreChatDevice: (account, chat, deviceId) => set(state => {
    if (state.accountScopeKey !== account || chat.deviceId || !deviceId.trim() ||
        !state.chats.some(current => current === chat)) return state;
    // This changes a layout hint, never grants visibility. Keep the original read requirement.
    const chats = uniqueDockChats(state.chats.map(current => current === chat ? { ...current, deviceId } : current));
    persistChats(chats, state.accountScopeKey);
    return { chats };
  }),
  replaceChat: (identity, next) =>
    set(state => {
      const previous = resolveChat(state.chats, identity);
      if (!previous || sameChat(previous, next)) return state;
      // The old link can be reopened while its destination is already visible.
      // Keep the destination's position and never minimize an open window when
      // a delayed forwarding read finishes. Each owner gets its own component.
      const existing = state.chats.find(chat => chat !== previous && sameDockEntry(chat, next));
      const replacement = normalizeChat({
        ...next,
        minimized: existing ? Boolean(existing.minimized && previous.minimized) : previous.minimized,
        returnView: existing?.returnView ?? previous.returnView,
        ticketLabel: next.ticketLabel ?? existing?.ticketLabel ?? previous.ticketLabel,
        openReason: 'explicit',
      });
      if (!replacement?.deviceId) return state;
      const chats = uniqueDockChats(state.chats
        .filter(chat => !existing || chat !== previous)
        .map(chat => chat === (existing ?? previous) ? replacement : chat));
      clearChatDismissal(replacement, state.accountScopeKey);
      persistChats(chats, state.accountScopeKey);
      const request = state.chatRevealRequest;
      const reveal = request
        ? request.identityKey === miniChatIdentityKey(previous) ||
          (existing && request.identityKey === miniChatIdentityKey(existing))
        : existing && previous.openReason === 'explicit' && !previous.minimized;
      if (!reveal) return { chats };
      return { chats, chatRevealRequest: { ...request, identityKey: miniChatIdentityKey(replacement) } };
    }),
  closeChat: async (sessionId, descriptor) => {
    const epoch = get().viewedUpdateEpoch;
    const chat = resolveChat(get().chats, descriptor ?? sessionId);
    if (!chat) return false;
    const key = viewedUpdateScopeKey(chat);
    const observed = get().viewedUpdates[key];
    // Closing is an explicit acknowledgment, never a permission-dependent UI control.
    // Restore the original local dismissal immediately and retain the conversation history.
    set(current => {
      const chats = current.chats.filter(candidate => viewedUpdateScopeKey(candidate) !== key);
      const attentionState = readAttentionState(current.accountScopeKey);
      persistAttentionState(
        {
          dismissedAtBySessionId: pruneTimestampRecord({
            ...attentionState.dismissedAtBySessionId,
            [key]: Date.now(),
          }),
          handledAtByEventKey: attentionState.handledAtByEventKey,
        },
        current.accountScopeKey
      );
      persistChats(chats, current.accountScopeKey);
      return { chats };
    });
    // Acknowledge only the revision captured at click time, for this participant.
    // An unavailable receipt endpoint cannot trap the card or acknowledge a newer reply.
    if (observed) {
      void (async () => {
        try {
          const { getRuntimeAPI } = await import('../api/runtime-api');
          if (get().viewedUpdateEpoch !== epoch) return;
          const result = await getRuntimeAPI().updateChatViewedUpdate(
            requireViewedUpdateScope(chat),
            {
              action: 'close',
              revision: observed.latestRevision,
              expectedParticipantKey: observed.participantKey,
            }
          );
          if (get().viewedUpdateEpoch !== epoch) return;
          set(current => ({ viewedUpdates: { ...current.viewedUpdates, [key]: result } }));
        } catch {
          // Preserve the authoritative unread state if persistence fails.
        }
      })();
    }
    return true;
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
    const state = useWebChatDockStore.getState();
    if (!state.accountScopeKey) return;
    if (event.key !== null && event.key !== STORAGE_KEY_PREFIX + state.accountScopeKey) return;
    // Storage only synchronizes presentation. Restored identities still require the same
    // authenticated server checks as a fresh page; never infer access from a saved descriptor.
    const currentByIdentity = new Map(state.chats.map(chat => [miniChatIdentityKey(chat), chat]));
    const chats = readPersistedChats(state.accountScopeKey).map(chat => {
      const current = currentByIdentity.get(miniChatIdentityKey(chat));
      // Only layout crosses tabs. Each tab derives titles and participants from its
      // own hydration; adopting another tab's values re-runs that hydration, which
      // writes back and ping-pongs storage between tabs indefinitely. A mounted chat
      // also keeps its openReason so a handoff is never downgraded.
      return current
        ? { ...current, minimized: chat.minimized, retainMinimizedBody: chat.minimized ? current.retainMinimizedBody : undefined, returnView: chat.returnView }
        : chat;
    });
    if (JSON.stringify(chats) !== JSON.stringify(state.chats)) {
      useWebChatDockStore.setState({ chats });
    }
  });
  window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, event => {
    const key = (event as CustomEvent<{ key?: string }>).detail?.key;
    // These credentials rotate for the selected connection. Receipt reads
    // authorize on the chat's own device and don't depend on that selection.
    if (key && (key === REMOTE_SESSION_TOKEN_STORAGE_KEY || key === REMOTE_SESSION_ID_STORAGE_KEY)) return;
    useWebChatDockStore.getState().invalidateViewedUpdates();
  });
}
