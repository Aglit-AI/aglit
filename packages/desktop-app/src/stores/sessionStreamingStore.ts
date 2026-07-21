/**
 * Session Streaming Store
 *
 * Zustand store for active session state management.
 * Proxies to SSESubscriptionManager for real-time session updates.
 *
 * NOTE: Live stream state has been moved to liveStreamStore.ts.
 * This store only handles session lifecycle (active/ended) state.
 *
 * Cross-window sync: This store uses crossWindowSync to share session state
 * across multiple Electron windows (main window + session overlays). The main
 * window runs the SSE subscription and updates the store; overlay windows
 * receive updates via BroadcastChannel.
 */

import type { SessionPausedAction } from '@aglit-ai/types';
import { create } from 'zustand';

import { sessionEventsManager } from '../hooks/internal/sessionEventsManager';
import { sseSubscriptionManager, ActiveSession } from '../hooks/internal/sseSubscriptionManager';
import { crossWindowSync } from './crossWindowSync';
import { useRemoteScopeStore } from './remoteScopeStore';

// ============================================================================
// Types
// ============================================================================

interface ActiveSessionMetadata {
  agentId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
  streamId?: string | null;
  recentStopAt?: number;
  streamingOutput?: string | null;
  streamingUpdatedAt?: number;
  isStreaming?: boolean;
  hasPendingApproval?: boolean;
  prewarm?: boolean;
  showInRecentConversations?: boolean;
  awaitingUserMessage?: boolean;
  pausedAction?: SessionPausedAction | null;
  status?: 'active' | 'stopped' | 'ended';
  recentPreviewFramePath?: string | null;
  previewFramePath?: string | null;
  screenshotPath?: string | null;
  /** Timestamp for a locally accepted send awaiting authoritative runtime activity. */
  localDispatchAt?: number;
}

export interface ActiveSessionEntry extends ActiveSessionMetadata {
  startedAt: number;
}

export interface SessionActivityState {
  hasSessionRecord: boolean;
  isStopped: boolean;
  isEnded: boolean;
  isAwaitingUserMessage: boolean;
  isRunActive: boolean;
  canShowRunControls: boolean;
}

// ============================================================================
// Store State Interface
// ============================================================================

interface SessionStreamingState {
  // Session state - updated by SSE subscription
  activeSessions: Record<string, ActiveSessionEntry>;
  endedSessions: Record<string, boolean>;

  // Session status check
  isActive: (sessionId: string) => boolean;
  getActivityState: (
    sessionId: string,
    options?: { optimisticRunActive?: boolean }
  ) => SessionActivityState;
  markSessionActive: (
    sessionId: string,
    metadata?: Partial<Omit<ActiveSessionEntry, 'startedAt' | 'status'>> & { startedAt?: number }
  ) => void;

  // Session lifecycle
  markSessionEnded: (sessionId: string) => void;
  markSessionStoppedLocally: (sessionId: string, options?: { suppressEnded?: boolean }) => void;

  // Approval state
  clearPausedAction: (sessionId: string) => void;
  // Local stop override
  clearLocalStoppedSession: (sessionId: string) => void;

  // Utility methods
  applySseSnapshot: (
    activeSessions: Record<string, ActiveSessionEntry>,
    recentlyEnded?: string[]
  ) => void;
  clearAll: () => void;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Convert SSE manager ActiveSession to store ActiveSessionEntry.
 */
const toActiveSessionEntry = (session: ActiveSession): ActiveSessionEntry => {
  const isStopped = session.status === 'stopped' || session.status === 'ended';
  return {
    startedAt: session.startTime,
    agentId: session.agentId,
    agentName: session.agentName,
    title: session.title,
    provider: session.provider,
    lastActivity: session.lastActivity,
    streamId: session.streamId,
    status: session.status,
    recentStopAt: session.recentStopAt,
    // These fields don't exist on ActiveSession but are expected by old code
    streamingOutput: null,
    streamingUpdatedAt: session.lastActivity,
    // Use messageStreamActive + toolExecutionActive to track actual activity
    isStreaming: !isStopped && Boolean(session.messageStreamActive || session.toolExecutionActive),
    // Use hasPendingApproval from backend SSE data
    hasPendingApproval: !isStopped && (session.hasPendingApproval ?? false),
    prewarm: session.prewarm ?? false,
    showInRecentConversations: false,
    awaitingUserMessage: !isStopped && (session.awaitingUserMessage ?? false),
    pausedAction: isStopped ? null : (session.pausedAction ?? null),
    recentPreviewFramePath: session.recentPreviewFramePath ?? null,
    previewFramePath: session.previewFramePath ?? null,
    screenshotPath: session.screenshotPath ?? null,
  };
};

const LOCAL_ACTIVE_SSE_GRACE_MS = 5_000;
const LOCAL_DISPATCH_SSE_GRACE_MS = 15_000;

const isSessionStreamingDebugLoggingEnabled = (): boolean => {
  if (process.env.NODE_ENV === 'development') {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return (
      window.localStorage?.getItem('aglit:session-streaming-debug') === '1' ||
      window.localStorage?.getItem('aglit:live-stream-debug') === '1' ||
      (window as typeof window & { __AGLIT_SESSION_STREAMING_DEBUG_LOGS__?: boolean })
        .__AGLIT_SESSION_STREAMING_DEBUG_LOGS__ === true
    );
  } catch {
    return false;
  }
};

const summarizeSessionEntryForDebug = (entry: ActiveSessionEntry | undefined | null) => {
  if (!entry) {
    return null;
  }
  return {
    status: entry.status ?? null,
    agentId: entry.agentId ?? null,
    agentName: entry.agentName ?? null,
    streamId: entry.streamId ?? null,
    startedAt: entry.startedAt ?? null,
    lastActivity: entry.lastActivity ?? null,
    recentStopAt: entry.recentStopAt ?? null,
    isStreaming: entry.isStreaming ?? null,
    hasPendingApproval: entry.hasPendingApproval ?? null,
    awaitingUserMessage: entry.awaitingUserMessage ?? null,
    showInRecentConversations: entry.showInRecentConversations ?? null,
    recentPreviewFramePath: entry.recentPreviewFramePath ?? null,
    pausedAction: entry.pausedAction ? entry.pausedAction.type : null,
    localDispatchAt: entry.localDispatchAt ?? null,
  };
};

const debugSessionStreamingStore = (
  source: string,
  payload: Record<string, unknown>
): void => {
  if (!isSessionStreamingDebugLoggingEnabled()) {
    return;
  }
  console.debug(`[SessionStreamingStore] ${source}`, payload);
};

const INACTIVE_AWAITING_SYSTEM_ACTIONS = new Set([
  'reply_to_user',
  'respond_to_user',
  'request_clarification',
]);

const isInactiveAwaitingUserAction = (pausedAction: SessionPausedAction | null | undefined) => {
  const tool = pausedAction?.tool;
  if (!tool || tool.name !== 'p1_system') {
    return false;
  }
  const args = tool.arguments;
  const action = typeof args?.action === 'string' ? args.action : null;
  const hasFinalMessage = typeof args?.finalMessage === 'string' && args.finalMessage.length > 0;
  return Boolean(
    (action && INACTIVE_AWAITING_SYSTEM_ACTIONS.has(action)) ||
      (!action && hasFinalMessage)
  );
};

export const deriveSessionActivityState = (
  entry: ActiveSessionEntry | undefined,
  options?: { optimisticRunActive?: boolean }
): SessionActivityState => {
  const isStopped = entry?.status === 'stopped';
  const isEnded = entry?.status === 'ended';
  const canShowRunControls = options?.optimisticRunActive === true || (!isStopped && !isEnded);
  const hasInactiveAwaitingUserState =
    entry?.awaitingUserMessage === true &&
    entry?.isStreaming !== true &&
    entry?.hasPendingApproval !== true &&
    (entry.pausedAction == null || isInactiveAwaitingUserAction(entry.pausedAction));
  const hasActiveStatus =
    entry?.status === 'active' && entry?.prewarm !== true && !hasInactiveAwaitingUserState;
  const hasActivePausedAction =
    entry?.pausedAction != null && !isInactiveAwaitingUserAction(entry.pausedAction);
  const isRunActive =
    canShowRunControls &&
    Boolean(
        options?.optimisticRunActive === true ||
        hasActiveStatus ||
        entry?.isStreaming === true ||
        entry?.hasPendingApproval === true ||
        hasActivePausedAction
    );

  return {
    hasSessionRecord: Boolean(entry),
    isStopped,
    isEnded,
    isAwaitingUserMessage: !isStopped && !isEnded && entry?.awaitingUserMessage === true,
    isRunActive,
    canShowRunControls,
  };
};

// ============================================================================
// Store Implementation
// ============================================================================

/**
 * Zustand store that proxies to SSESubscriptionManager.
 * This is a compatibility layer - new code should use hooks directly.
 *
 * Uses crossWindowSync to share session state across multiple windows.
 * The main window runs the SSE subscription; overlay windows receive
 * state updates via BroadcastChannel.
 */
export const useSessionStreamingStore = create<SessionStreamingState>()(
  crossWindowSync<SessionStreamingState>('session-streaming-store', {
    // Only sync data state, exclude functions
    include: ['activeSessions', 'endedSessions'],
    debounceMs: 16, // Single-frame sync for instant sidebar updates
  })((set, get) => ({
    // Session state - updated by SSE subscription
    activeSessions: {},
    endedSessions: {},

    isActive: (sessionId: string) => {
      if (get().endedSessions[sessionId]) {
        return false;
      }
      // First check local store state (synced from main window)
      const localSession = get().activeSessions[sessionId];
      if (localSession && deriveSessionActivityState(localSession).isRunActive) {
        return true;
      }
      // Fall back to SSE manager (only has data in main window)
      const session = sseSubscriptionManager.getSession(sessionId);
      if (
        (session?.status === 'active' && session?.prewarm !== true) ||
        session?.messageStreamActive ||
        session?.toolExecutionActive ||
        session?.hasPendingApproval
      ) {
        return true;
      }
      return false;
    },
    getActivityState: (sessionId, options) => {
      const localSession = get().activeSessions[sessionId];
      const localActivity = deriveSessionActivityState(localSession, options);
      if (localActivity.isRunActive || localActivity.hasSessionRecord) {
        return localActivity;
      }
      const session = sseSubscriptionManager.getSession(sessionId);
      const managerRunActive = Boolean(
        (session?.status === 'active' && session?.prewarm !== true) ||
          session?.messageStreamActive ||
          session?.toolExecutionActive ||
          session?.hasPendingApproval
      );
      return deriveSessionActivityState(undefined, {
        optimisticRunActive: options?.optimisticRunActive === true || managerRunActive,
      });
    },
    markSessionActive: (sessionId: string, metadata) => {
      if (!sessionId) return;
      if (sseSubscriptionManager.hasLocalStoppedSession(sessionId)) {
        debugSessionStreamingStore('mark-active-skipped-local-stop', {
          sessionId,
          metadata,
        });
        return;
      }
      const now = Date.now();
      set(state => {
        const existing = state.activeSessions[sessionId];
        const shouldForceActive =
          metadata?.isStreaming === true ||
          metadata?.hasPendingApproval === true ||
          metadata?.awaitingUserMessage === true ||
          metadata?.pausedAction != null;
        const nextStatus: ActiveSessionEntry['status'] = shouldForceActive
          ? 'active'
          : (existing?.status ?? 'active');
        const entry: ActiveSessionEntry = {
          startedAt: metadata?.startedAt ?? existing?.startedAt ?? now,
          agentId: metadata?.agentId ?? existing?.agentId,
          agentName: metadata?.agentName ?? existing?.agentName,
          title: metadata?.title ?? existing?.title,
          provider: metadata?.provider ?? existing?.provider,
          lastActivity: metadata?.lastActivity ?? now,
          streamId: metadata?.streamId ?? existing?.streamId ?? null,
          status: nextStatus,
          streamingOutput: existing?.streamingOutput ?? null,
          streamingUpdatedAt: now,
          isStreaming: metadata?.isStreaming ?? existing?.isStreaming ?? shouldForceActive,
          hasPendingApproval: metadata?.hasPendingApproval ?? existing?.hasPendingApproval ?? false,
          prewarm: metadata?.prewarm ?? existing?.prewarm ?? false,
          showInRecentConversations:
            metadata?.showInRecentConversations ?? existing?.showInRecentConversations ?? false,
          awaitingUserMessage:
            metadata?.awaitingUserMessage ?? existing?.awaitingUserMessage ?? false,
          pausedAction: metadata?.pausedAction ?? existing?.pausedAction ?? null,
          recentPreviewFramePath:
            metadata?.recentPreviewFramePath ?? existing?.recentPreviewFramePath ?? null,
          previewFramePath: metadata?.previewFramePath ?? existing?.previewFramePath ?? null,
          screenshotPath: metadata?.screenshotPath ?? existing?.screenshotPath ?? null,
          localDispatchAt:
            metadata?.isStreaming === false
              ? undefined
              : (metadata?.localDispatchAt ?? existing?.localDispatchAt),
        };
        const nextEnded = { ...state.endedSessions };
        if (nextStatus === 'active' && nextEnded[sessionId]) {
          delete nextEnded[sessionId];
        }
        debugSessionStreamingStore('mark-active', {
          sessionId,
          metadata,
          existing: summarizeSessionEntryForDebug(existing),
          next: summarizeSessionEntryForDebug(entry),
          removedEndedFlag: nextStatus === 'active' && Boolean(state.endedSessions[sessionId]),
        });
        return {
          activeSessions: { ...state.activeSessions, [sessionId]: entry },
          endedSessions: nextEnded,
        };
      });
    },

    markSessionEnded: (sessionId: string) => {
      if (!sessionId) {
        return;
      }
      const current = get().endedSessions;
      if (current[sessionId]) {
        debugSessionStreamingStore('mark-ended-noop', { sessionId });
        return;
      }
      debugSessionStreamingStore('mark-ended', {
        sessionId,
        existing: summarizeSessionEntryForDebug(get().activeSessions[sessionId]),
      });
      set({ endedSessions: { ...current, [sessionId]: true } });
    },

    markSessionStoppedLocally: (sessionId: string, options) => {
      if (!sessionId) {
        return;
      }
      set(state => {
        const existing = state.activeSessions[sessionId];
        const nextEnded = { ...state.endedSessions };
        if (!options?.suppressEnded) {
          nextEnded[sessionId] = true;
        }
        const stoppedEntry: ActiveSessionEntry = {
          startedAt: existing?.startedAt ?? Date.now(),
          agentId: existing?.agentId,
          agentName: existing?.agentName,
          title: existing?.title,
          provider: existing?.provider,
          lastActivity: Date.now(),
          streamId: existing?.streamId ?? null,
          recentStopAt: Date.now(),
          status: 'stopped',
          streamingOutput: existing?.streamingOutput ?? null,
          streamingUpdatedAt: Date.now(),
          isStreaming: false,
          hasPendingApproval: false,
          prewarm: existing?.prewarm ?? false,
          showInRecentConversations: existing?.showInRecentConversations ?? false,
          awaitingUserMessage: false,
          pausedAction: null,
          recentPreviewFramePath: existing?.recentPreviewFramePath ?? null,
          previewFramePath: existing?.previewFramePath ?? null,
          screenshotPath: existing?.screenshotPath ?? null,
          localDispatchAt: undefined,
        };
        debugSessionStreamingStore('mark-stopped-locally', {
          sessionId,
          suppressEnded: options?.suppressEnded === true,
          existing: summarizeSessionEntryForDebug(existing),
          next: summarizeSessionEntryForDebug(stoppedEntry),
        });
        return {
          ...state,
          activeSessions: {
            ...state.activeSessions,
            [sessionId]: stoppedEntry,
          },
          endedSessions: nextEnded,
        };
      });
      sseSubscriptionManager.markSessionStoppedLocally(sessionId, options);
    },

    clearPausedAction: (sessionId: string) => {
      if (!sessionId) {
        return;
      }
      set(state => {
        const existing = state.activeSessions[sessionId];
        if (!existing || (!existing.pausedAction && !existing.hasPendingApproval)) {
          return state;
        }
        return {
          ...state,
          activeSessions: {
            ...state.activeSessions,
            [sessionId]: {
              ...existing,
              pausedAction: null,
              hasPendingApproval: false,
              awaitingUserMessage: false,
            },
          },
        };
      });
    },

    clearLocalStoppedSession: (sessionId: string) => {
      if (!sessionId) {
        return;
      }
      set(state => {
        const existing = state.activeSessions[sessionId];
        if (!existing) {
          return state;
        }
        return {
          ...state,
          activeSessions: {
            ...state.activeSessions,
            [sessionId]: {
              ...existing,
              status: 'active',
              recentStopAt: undefined,
            },
          },
        };
      });
      sseSubscriptionManager.clearLocalStoppedSession(sessionId);
    },

    applySseSnapshot: (nextActiveSessions, recentlyEnded = []) => {
      set(currentState => {
        const nextEnded = { ...currentState.endedSessions };
        const snapshotSessionIds = Object.keys(nextActiveSessions);
        const currentSessionIds = Object.keys(currentState.activeSessions);
        const recentlyEndedSessionIds = new Set(recentlyEnded);
        const decisions: Array<Record<string, unknown>> = [];

        for (const [sessionId, entry] of Object.entries(nextActiveSessions)) {
          if (entry.status === 'ended') {
            nextEnded[sessionId] = true;
          } else if (entry.status === 'active' || entry.status === 'stopped') {
            if (nextEnded[sessionId]) {
              delete nextEnded[sessionId];
            }
          }
        }

        for (const sessionId of recentlyEnded) {
          nextEnded[sessionId] = true;
        }

        // Merge with current state to preserve locally marked active sessions.
        // This prevents race conditions where markSessionActive is called and
        // SSE still reports a stale inactive snapshot for the same session.
        const mergedActiveSessions = { ...nextActiveSessions };
        for (const [sessionId, localEntry] of Object.entries(currentState.activeSessions)) {
          const sseEntry = nextActiveSessions[sessionId];
          // Preserve local active status if local state is recent and either:
          // 1) SSE doesn't have this session yet, or
          // 2) SSE has a stale inactive snapshot older than local activity.
          const isLocalRecent =
            localEntry.lastActivity &&
            Date.now() - localEntry.lastActivity < LOCAL_ACTIVE_SSE_GRACE_MS;
          const isLocalActive = deriveSessionActivityState(localEntry).isRunActive;
          const isSseMissing = !sseEntry;
          const isSseStoppedOrEnded =
            sseEntry?.status === 'stopped' || sseEntry?.status === 'ended';
          const isSseActive = !!sseEntry && deriveSessionActivityState(sseEntry).isRunActive;
          const hasAuthoritativeSseRunSignal = Boolean(
            sseEntry &&
              sseEntry.status !== 'stopped' &&
              sseEntry.status !== 'ended' &&
              (sseEntry.isStreaming === true ||
                sseEntry.hasPendingApproval === true ||
                sseEntry.pausedAction != null)
          );
          const localLastActivity = localEntry.lastActivity ?? 0;
          const sseLastActivity = sseEntry?.lastActivity ?? 0;
          const isSseStaleInactive =
            !!sseEntry && !isSseActive && localLastActivity > sseLastActivity;
          const isRecentLocalDispatch = localEntry.isStreaming === true && isLocalRecent;
          const isPendingLocalDispatch = Boolean(
            localEntry.isStreaming === true &&
              localEntry.localDispatchAt &&
              Date.now() - localEntry.localDispatchAt < LOCAL_DISPATCH_SSE_GRACE_MS
          );
          const isStaleTerminalSnapshot =
            isRecentLocalDispatch &&
            isSseStoppedOrEnded &&
            localLastActivity > sseLastActivity;
          const isStaleRecentlyEnded =
            isRecentLocalDispatch &&
            recentlyEndedSessionIds.has(sessionId) &&
            (!sseEntry || localLastActivity > sseLastActivity);

          const isSseStaleWeaker =
            !!sseEntry &&
            localLastActivity > sseLastActivity &&
            ((localEntry.isStreaming === true && sseEntry.isStreaming !== true) ||
              (localEntry.hasPendingApproval === true && sseEntry.hasPendingApproval !== true) ||
              (localEntry.awaitingUserMessage === true && sseEntry.awaitingUserMessage !== true) ||
              (localEntry.pausedAction != null && sseEntry.pausedAction == null) ||
              (localEntry.showInRecentConversations === true &&
                sseEntry.showInRecentConversations !== true));

          if (isPendingLocalDispatch && !hasAuthoritativeSseRunSignal) {
            // Persisting the user message can produce a newer backend snapshot before the
            // provider/runtime has flipped its stream-active bit. That transitional snapshot is
            // not evidence that the accepted send stopped. Keep the explicit local dispatch
            // until an active runtime snapshot arrives, a local/error path clears it, or the
            // bounded dispatch grace expires.
            delete nextEnded[sessionId];
            mergedActiveSessions[sessionId] = localEntry;
            decisions.push({
              sessionId,
              decision: 'preserve-pending-local-dispatch',
              local: summarizeSessionEntryForDebug(localEntry),
              sse: summarizeSessionEntryForDebug(sseEntry),
            });
          } else if (isStaleTerminalSnapshot || isStaleRecentlyEnded) {
            // A send marks the session streaming before the backend round trip. An older
            // terminal snapshot can still be queued at that point, so keep the newer local
            // dispatch. Equal/newer backend terminal timestamps continue to win below.
            delete nextEnded[sessionId];
            mergedActiveSessions[sessionId] = localEntry;
            decisions.push({
              sessionId,
              decision: 'preserve-newer-local-dispatch',
              isStaleTerminalSnapshot,
              isStaleRecentlyEnded,
              local: summarizeSessionEntryForDebug(localEntry),
              sse: summarizeSessionEntryForDebug(sseEntry),
            });
          } else if (
            (isLocalActive || localEntry.awaitingUserMessage === true) &&
            isLocalRecent &&
            !nextEnded[sessionId] &&
            !isSseStoppedOrEnded &&
            (isSseMissing || isSseStaleInactive || isSseStaleWeaker)
          ) {
            mergedActiveSessions[sessionId] = localEntry;
            decisions.push({
              sessionId,
              decision: 'preserve-local-active',
              isSseMissing,
              isSseStaleInactive,
              isSseStaleWeaker,
              local: summarizeSessionEntryForDebug(localEntry),
              sse: summarizeSessionEntryForDebug(sseEntry),
            });
          } else if (sseEntry || nextEnded[sessionId] || isSseMissing) {
            decisions.push({
              sessionId,
              decision: isSseMissing
                ? 'drop-or-omit-local'
                : nextEnded[sessionId]
                  ? 'mark-ended'
                  : 'accept-sse',
              isSseMissing,
              isSseStoppedOrEnded,
              isSseActive,
              local: summarizeSessionEntryForDebug(localEntry),
              sse: summarizeSessionEntryForDebug(sseEntry),
              ended: Boolean(nextEnded[sessionId]),
            });
          }
        }

        debugSessionStreamingStore('apply-sse-snapshot', {
          snapshotSessionIds,
          currentSessionIds,
          recentlyEnded,
          endedSessionIds: Object.keys(nextEnded),
          nextActiveSessions: Object.fromEntries(
            Object.entries(nextActiveSessions).map(([sessionId, entry]) => [
              sessionId,
              summarizeSessionEntryForDebug(entry),
            ])
          ),
          decisions,
        });

        return {
          ...currentState,
          activeSessions: mergedActiveSessions,
          endedSessions: nextEnded,
        };
      });
    },

    clearAll: () => {
      set({ activeSessions: {}, endedSessions: {} });
    },
  }))
);

// ============================================================================
// SSE Subscription Management
// ============================================================================

// Debounce Zustand updates to reduce re-renders
// Use a short debounce (16ms = ~1 frame) for fast UI updates while still batching rapid events
let debounceTimer: number | null = null;
const ZUSTAND_UPDATE_DEBOUNCE_MS = 16;

// Helper to perform the actual state update
const performStateUpdate = () => {
  const sessionsMap = sseSubscriptionManager.getSessionsMap();

  // Convert SSE manager sessions to ActiveSessionEntry format
  const activeSessions: Record<string, ActiveSessionEntry> = {};
  for (const [sessionId, session] of Object.entries(sessionsMap)) {
    activeSessions[sessionId] = toActiveSessionEntry(session);
  }

  // Update Zustand state with new sessions data and track ended sessions
  // Use store action (not setState) so cross-window sync broadcasts updates
  const applySseSnapshot = useSessionStreamingStore.getState().applySseSnapshot;
  const recentlyEnded = sseSubscriptionManager.getRecentlyEndedSessionIds();
  applySseSnapshot(activeSessions, recentlyEnded);
};

const subscribeStoreToSseManager = () => {
  return sseSubscriptionManager.subscribe((immediate?: boolean) => {
    if (immediate) {
      console.log('⚡ [SessionStreamingStore] Immediate state update triggered (session stop/end)');
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      performStateUpdate();
      return;
    }

    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }

    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      performStateUpdate();
    }, ZUSTAND_UPDATE_DEBOUNCE_MS);
  });
};

const buildRemoteScopeSignature = (
  state: ReturnType<typeof useRemoteScopeStore.getState>
): string =>
  JSON.stringify({
    enabled: state.enabled,
    authReady: state.authReady,
    workspaceId: state.workspaceId ?? state.activeContext?.workspaceId ?? null,
    deviceId: state.deviceId ?? state.activeContext?.deviceId ?? null,
    resolvedAgentId: state.activeContext?.resolvedAgentId ?? null,
  });

const subscribeRemoteScopeChanges = () => {
  let previousSignature = buildRemoteScopeSignature(useRemoteScopeStore.getState());
  return useRemoteScopeStore.subscribe(state => {
    const nextSignature = buildRemoteScopeSignature(state);
    if (previousSignature === nextSignature) {
      return;
    }
    previousSignature = nextSignature;
    useSessionStreamingStore.getState().clearAll();
    sseSubscriptionManager.forceReconnectForScopeChange();
    sessionEventsManager.forceReconnectAllForScopeChange();
  });
};

let storeSubscriberCount = 0;
let sseManagerUnsubscribe: (() => void) | null = null;
let remoteScopeUnsubscribe: (() => void) | null = null;

export const acquireActiveSessionsStoreSubscription = (_agentId?: string | null): (() => void) => {
  if (typeof window === 'undefined') {
    return () => {};
  }

  storeSubscriberCount += 1;
  sseSubscriptionManager.setPreferredAgentId(null);
  if (storeSubscriberCount === 1) {
    sseManagerUnsubscribe = subscribeStoreToSseManager();
    remoteScopeUnsubscribe = subscribeRemoteScopeChanges();
  }

  return () => {
    storeSubscriberCount = Math.max(0, storeSubscriberCount - 1);
    if (storeSubscriberCount === 0) {
      if (sseManagerUnsubscribe) {
        sseManagerUnsubscribe();
        sseManagerUnsubscribe = null;
      }
      if (remoteScopeUnsubscribe) {
        remoteScopeUnsubscribe();
        remoteScopeUnsubscribe = null;
      }
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    }
  };
};
