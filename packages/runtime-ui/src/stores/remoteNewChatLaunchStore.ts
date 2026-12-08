import { create } from 'zustand';

import type { SendMessageAttachmentInput } from '../api/runtime-api';

export type PendingRemoteNewChatLaunch = {
  sessionId: string;
  employeeId: string | null;
  deviceId?: string | null;
  accountScopeKey?: string | null;
  projectId?: string;
  message: string;
  attachments?: SendMessageAttachmentInput[] | null;
  clientMessageId: string | null;
  dispatchState: 'dispatching' | 'retryable';
  createdAt: number;
};

export const getRetryableLaunchDraft = (
  launch: Pick<PendingRemoteNewChatLaunch, 'dispatchState' | 'message'> | null
): string => (launch?.dispatchState === 'retryable' ? launch.message : '');

export const hasRemoteNewChatLaunchContent = (
  launch: Pick<PendingRemoteNewChatLaunch, 'message' | 'attachments'>
): boolean => Boolean(launch.message.trim() || launch.attachments?.length);

// Presentation and retry state must remain in the selected account/device context.
const normalizeLaunchScopeId = (value: string | null | undefined): string | null =>
  typeof value === 'string' ? value.trim() || null : null;

export const matchesRemoteNewChatLaunchScope = (
  launch: PendingRemoteNewChatLaunch | null | undefined,
  scope: {
    sessionId: string;
    deviceId?: string | null;
    accountScopeKey?: string | null;
    employeeId?: string | null;
  }
): boolean => Boolean(
  launch &&
  normalizeLaunchScopeId(scope.sessionId) &&
  normalizeLaunchScopeId(launch.sessionId) === normalizeLaunchScopeId(scope.sessionId) &&
  normalizeLaunchScopeId(launch.deviceId) === normalizeLaunchScopeId(scope.deviceId) &&
  normalizeLaunchScopeId(launch.accountScopeKey) === normalizeLaunchScopeId(scope.accountScopeKey) &&
  normalizeLaunchScopeId(launch.employeeId) === normalizeLaunchScopeId(scope.employeeId)
);

type RemoteNewChatLaunchState = {
  pendingBySessionId: Record<string, PendingRemoteNewChatLaunch>;
  setPendingLaunch: (launch: PendingRemoteNewChatLaunch) => void;
  peekLaunch: (sessionId: string) => PendingRemoteNewChatLaunch | null;
  consumeLaunch: (sessionId: string) => PendingRemoteNewChatLaunch | null;
  clearLaunch: (sessionId: string) => void;
};

const STORAGE_KEY_PREFIX = 'aglit:remote-new-chat-launch:';
const PENDING_LAUNCH_TTL_MS = 5 * 60 * 1000;
const persistedPendingLaunchCache = new Map<
  string,
  { raw: string; launch: PendingRemoteNewChatLaunch }
>();

const storageForPendingLaunches = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.sessionStorage ?? null;
};

const storageKeyForSession = (sessionId: string): string => `${STORAGE_KEY_PREFIX}${sessionId}`;

const isFreshPendingLaunch = (launch: PendingRemoteNewChatLaunch): boolean =>
  Number.isFinite(launch.createdAt) &&
  Date.now() >= launch.createdAt &&
  Date.now() - launch.createdAt <= PENDING_LAUNCH_TTL_MS;

const persistPendingLaunch = (launch: PendingRemoteNewChatLaunch): void => {
  try {
    const raw = JSON.stringify(launch);
    storageForPendingLaunches()?.setItem(storageKeyForSession(launch.sessionId), raw);
    persistedPendingLaunchCache.set(launch.sessionId, { raw, launch });
  } catch {
    // In-memory store remains the primary path when WebView storage is unavailable.
  }
};

const readPersistedPendingLaunch = (sessionId: string): PendingRemoteNewChatLaunch | null => {
  try {
    const storage = storageForPendingLaunches();
    const raw = storage?.getItem(storageKeyForSession(sessionId));
    if (!raw) {
      persistedPendingLaunchCache.delete(sessionId);
      return null;
    }
    const cached = persistedPendingLaunchCache.get(sessionId);
    if (cached?.raw === raw && isFreshPendingLaunch(cached.launch)) {
      return cached.launch;
    }
    const parsed = JSON.parse(raw) as PendingRemoteNewChatLaunch;
    if (
      !parsed ||
      typeof parsed.sessionId !== 'string' ||
      parsed.sessionId !== sessionId ||
      typeof parsed.message !== 'string' ||
      !isFreshPendingLaunch(parsed)
    ) {
      storage?.removeItem(storageKeyForSession(sessionId));
      persistedPendingLaunchCache.delete(sessionId);
      return null;
    }
    const launch: PendingRemoteNewChatLaunch = {
      ...parsed,
      clientMessageId:
        typeof parsed.clientMessageId === 'string' && parsed.clientMessageId.trim()
          ? parsed.clientMessageId.trim()
          : parsed.message.trim()
            ? `remote-new-chat-${sessionId}`
            : null,
      dispatchState: parsed.dispatchState === 'retryable' ? 'retryable' : 'dispatching',
    };
    persistedPendingLaunchCache.set(sessionId, { raw, launch });
    return launch;
  } catch {
    persistedPendingLaunchCache.delete(sessionId);
    return null;
  }
};

const clearPersistedPendingLaunch = (sessionId: string): void => {
  persistedPendingLaunchCache.delete(sessionId);
  try {
    storageForPendingLaunches()?.removeItem(storageKeyForSession(sessionId));
  } catch {
    // Ignore storage failures.
  }
};

export const useRemoteNewChatLaunchStore = create<RemoteNewChatLaunchState>((set, get) => ({
  pendingBySessionId: {},
  setPendingLaunch: launch => {
    persistPendingLaunch(launch);
    set(current => ({
      pendingBySessionId: {
        ...current.pendingBySessionId,
        [launch.sessionId]: launch,
      },
    }));
  },
  peekLaunch: sessionId => {
    const launch = get().pendingBySessionId[sessionId] ?? readPersistedPendingLaunch(sessionId);
    if (launch && !isFreshPendingLaunch(launch)) {
      clearPersistedPendingLaunch(sessionId);
      return null;
    }
    return launch;
  },
  consumeLaunch: sessionId => {
    const current = get().peekLaunch(sessionId);
    if (!current) {
      return null;
    }
    clearPersistedPendingLaunch(sessionId);
    set(state => {
      const next = { ...state.pendingBySessionId };
      delete next[sessionId];
      return {
        pendingBySessionId: next,
      };
    });
    return current;
  },
  clearLaunch: sessionId =>
    set(state => {
      clearPersistedPendingLaunch(sessionId);
      if (!state.pendingBySessionId[sessionId]) {
        return state;
      }
      const next = { ...state.pendingBySessionId };
      delete next[sessionId];
      return {
        pendingBySessionId: next,
      };
    }),
}));
