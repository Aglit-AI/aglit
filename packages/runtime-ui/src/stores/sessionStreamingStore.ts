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

import {
  type ActiveSessionSnapshot,
  isNativeApprovalPausedAction,
  type P1ChatConversationSummary,
  type SessionPausedAction,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { sessionEventsManager } from '../hooks/internal/sessionEventsManager';
import { sseSubscriptionManager, ActiveSession } from '../hooks/internal/sseSubscriptionManager';
import { crossWindowSync } from './crossWindowSync';
import { useRemoteScopeStore } from './remoteScopeStore';
import { deriveSessionActivityState, hasPendingNativeUserInput, type SessionActivityState } from './sessionActivityState';

export { deriveSessionActivityState } from './sessionActivityState';
export type { SessionActivityState } from './sessionActivityState';

// ============================================================================
// Types
// ============================================================================

interface ActiveSessionMetadata {
  deviceId?: string;
  employeeId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
  streamId?: string | null;
  recentStopAt?: number;
  streamingOutput?: string | null;
  streamingUpdatedAt?: number;
  isStreaming?: boolean;
  providerProcessAlive?: boolean;
  turnEnded?: boolean;
  hasPendingApproval?: boolean;
  prewarm?: boolean;
  /** Why a started turn has produced nothing yet, in plain words. */
  startupStatus?: ActiveSessionSnapshot['startupStatus'] | null;
  showInRecentConversations?: boolean;
  awaitingUserMessage?: boolean;
  pausedAction?: SessionPausedAction | null;
  status?: 'active' | 'stopped' | 'ended';
  executionStatus?:
    | 'running'
    | 'queued'
    | 'resuming'
    | 'interrupted'
    | 'unfinished'
    | 'blocked'
    | 'completed'
    | string;
  recentPreviewFramePath?: string | null;
  previewFramePath?: string | null;
  screenshotPath?: string | null;
}

export interface ActiveSessionEntry extends ActiveSessionMetadata {
  startedAt: number;
}

// ============================================================================
// Store State Interface
// ============================================================================

interface SessionStreamingState {
  // Session state - updated by SSE subscription
  activeSessions: Record<string, ActiveSessionEntry>;
  endedSessions: Record<string, boolean>;
  eventRevision: number;

  // Session status check
  isActive: (sessionId: string) => boolean;
  getActivityState: (
    sessionId: string,
    options?: { optimisticRunActive?: boolean }
  ) => SessionActivityState;
  markSessionActive: (
    sessionId: string,
    metadata?: Partial<Omit<ActiveSessionEntry, 'startedAt' | 'status'>> & {
      startedAt?: number;
    }
  ) => void;

  // Fresh history is reconciled at the data boundary, never by a mounted view.
  reconcileHistorySummaries: (summaries: P1ChatConversationSummary[]) => void;
  reconcileSessionSnapshot: (
    snapshot: ActiveSessionSnapshot,
    scope?: { deviceId: string }
  ) => void;

  // Session lifecycle
  markSessionEnded: (sessionId: string, options?: { confirmedTurnEnd?: boolean }) => void;
  markSessionStoppedLocally: (sessionId: string, options?: { suppressEnded?: boolean }) => void;

  // Approval state
  clearPausedAction: (sessionId: string, expectedActionId?: string) => void;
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
  const pausedAction = isStopped ? null : (session.pausedAction ?? null);
  const hasNativePendingApproval =
    !isStopped &&
    session.hasPendingApproval === true &&
    (pausedAction == null || isNativeApprovalPausedAction(pausedAction));
  return {
    startedAt: session.startTime,
    employeeId: session.employeeId,
    agentName: session.agentName,
    title: session.title,
    provider: session.provider,
    providerProcessAlive: session.providerProcessAlive,
    turnEnded: session.turnEnded,
    lastActivity: session.lastActivity,
    streamId: session.streamId,
    status: session.status,
    executionStatus: session.executionStatus,
    recentStopAt: session.recentStopAt,
    // These fields don't exist on ActiveSession but are expected by old code
    streamingOutput: null,
    streamingUpdatedAt: session.lastActivity,
    // Tool presentation is independent of lifecycle. Only the model message stream contributes
    // to this presentation flag; authoritative status owns whether the run is active.
    isStreaming: !isStopped && Boolean(session.messageStreamActive),
    // Use hasPendingApproval from backend SSE data
    hasPendingApproval: hasNativePendingApproval,
    prewarm: session.prewarm ?? false,
    showInRecentConversations: false,
    awaitingUserMessage:
      !isStopped && (session.awaitingUserMessage === true ||
        (pausedAction?.type === 'manual' && pausedAction.status === 'pending')),
    pausedAction,
    recentPreviewFramePath: session.recentPreviewFramePath ?? null,
    previewFramePath: session.previewFramePath ?? null,
    screenshotPath: session.screenshotPath ?? null,
  };
};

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
      (
        window as typeof window & {
          __AGLIT_SESSION_STREAMING_DEBUG_LOGS__?: boolean;
        }
      ).__AGLIT_SESSION_STREAMING_DEBUG_LOGS__ === true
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
    executionStatus: entry.executionStatus ?? null,
    employeeId: entry.employeeId ?? null,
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
  };
};

const isDurablyUnfinishedExecutionStatus = (value: unknown): boolean => {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (
    normalized === 'running' ||
    normalized === 'queued' ||
    normalized === 'resuming' ||
    normalized === 'interrupted' ||
    normalized === 'unfinished' ||
    normalized === 'blocked'
  );
};

const isDurableExecutionStatus = (value: unknown): boolean =>
  isDurablyUnfinishedExecutionStatus(value) ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'completed');

const debugSessionStreamingStore = (source: string, payload: Record<string, unknown>): void => {
  if (!isSessionStreamingDebugLoggingEnabled()) {
    return;
  }
  console.debug(`[SessionStreamingStore] ${source}`, payload);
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
    // Browser tabs each own their authenticated subscription. A full snapshot
    // from another tab can overwrite its active and ended session state.
    desktopOnly: true,
    // Only sync data state, exclude functions
    include: ['activeSessions', 'endedSessions', 'eventRevision'],
    debounceMs: 16, // Single-frame sync for instant sidebar updates
  })((set, get) => ({
    // Session state - updated by SSE subscription
    activeSessions: {},
    endedSessions: {},
    eventRevision: 0,

    isActive: (sessionId: string) => {
      // First check local store state (synced from main window)
      const localSession = get().activeSessions[sessionId];
      const locallyEnded = get().endedSessions[sessionId] === true;
      const localActivity = deriveSessionActivityState(
        localSession || locallyEnded
          ? {
              ...localSession,
              status: locallyEnded ? 'ended' : localSession?.status,
            }
          : undefined
      );
      // A durable unfinished execution status is authoritative over a stale transient
      // ended marker. This is common after a runtime handoff or renderer replacement.
      if (localActivity.isRunActive) {
        return true;
      }
      if (localActivity.hasSessionRecord) {
        return false;
      }
      // Fall back to SSE manager (only has data in main window)
      const session = sseSubscriptionManager.getSession(sessionId);
      if (
        session?.awaitingUserMessage === true &&
        session?.pausedAction?.type !== 'tool' &&
        session?.pausedAction?.type !== 'permission' &&
        session?.hasPendingApproval !== true
      ) {
        return false;
      }
      if (
        (session?.status === 'active' && session?.prewarm !== true) ||
        session?.messageStreamActive ||
        session?.hasPendingApproval
      ) {
        return true;
      }
      return false;
    },
    getActivityState: (sessionId, options) => {
      const localSession = get().activeSessions[sessionId];
      const locallyEnded = get().endedSessions[sessionId] === true;
      const localActivity = deriveSessionActivityState(
        localSession || locallyEnded
          ? {
              ...localSession,
              status: locallyEnded ? 'ended' : localSession?.status,
            }
          : undefined,
        options
      );
      if (localActivity.isRunActive || localActivity.hasSessionRecord) {
        return localActivity;
      }
      const session = sseSubscriptionManager.getSession(sessionId);
      const waitingForClarification =
        session?.awaitingUserMessage === true &&
        session?.pausedAction?.type !== 'tool' &&
        session?.pausedAction?.type !== 'permission' &&
        session?.hasPendingApproval !== true;
      const managerRunActive = Boolean(
        !waitingForClarification &&
        ((session?.status === 'active' && session?.prewarm !== true) ||
          session?.messageStreamActive ||
          session?.hasPendingApproval)
      );
      return deriveSessionActivityState(undefined, {
        optimisticRunActive: options?.optimisticRunActive === true || managerRunActive,
      });
    },
    markSessionActive: (sessionId: string, metadata) => {
      if (!sessionId) return;
      const hasAuthoritativeUnfinishedStatus = isDurablyUnfinishedExecutionStatus(
        metadata?.executionStatus
      );
      const hasAuthoritativeDurableStatus = isDurableExecutionStatus(metadata?.executionStatus);
      if (
        sseSubscriptionManager.hasLocalStoppedSession(sessionId) &&
        !hasAuthoritativeDurableStatus
      ) {
        debugSessionStreamingStore('mark-active-skipped-local-stop', {
          sessionId,
          metadata,
        });
        return;
      }
      const now = Date.now();
      set(state => {
        const existing = state.activeSessions[sessionId];
        const completed = metadata?.executionStatus === 'completed';
        const startingNewTurn =
          metadata?.executionStatus === undefined &&
          existing?.executionStatus === 'completed' &&
          metadata?.isStreaming === true;
        const shouldForceActive =
          hasAuthoritativeUnfinishedStatus ||
          metadata?.isStreaming === true ||
          metadata?.hasPendingApproval === true ||
          metadata?.awaitingUserMessage === true ||
          metadata?.pausedAction != null;
        const nextStatus: ActiveSessionEntry['status'] = completed
          ? 'ended'
          : shouldForceActive
            ? 'active'
            : (existing?.status ?? 'ended');
        const entry: ActiveSessionEntry = {
          startedAt: metadata?.startedAt ?? existing?.startedAt ?? now,
          employeeId: metadata?.employeeId ?? existing?.employeeId,
          deviceId: metadata?.deviceId ?? existing?.deviceId,
          agentName: metadata?.agentName ?? existing?.agentName,
          title: metadata?.title ?? existing?.title,
          provider: metadata?.provider ?? existing?.provider,
          providerProcessAlive: metadata?.providerProcessAlive ?? existing?.providerProcessAlive,
          turnEnded: completed
            ? true
            : (metadata?.turnEnded ??
              (metadata?.isStreaming === true ? false : existing?.turnEnded)),
          lastActivity: metadata?.lastActivity ?? now,
          streamId: metadata?.streamId ?? existing?.streamId ?? null,
          status: nextStatus,
          executionStatus: startingNewTurn
            ? undefined
            : (metadata?.executionStatus ?? existing?.executionStatus),
          streamingOutput: existing?.streamingOutput ?? null,
          streamingUpdatedAt: now,
          isStreaming: completed
            ? false
            : (metadata?.isStreaming ?? existing?.isStreaming ?? shouldForceActive),
          hasPendingApproval: completed
            ? false
            : (metadata?.hasPendingApproval ?? existing?.hasPendingApproval ?? false),
          prewarm: metadata?.prewarm ?? existing?.prewarm ?? false,
          showInRecentConversations:
            metadata?.showInRecentConversations ?? existing?.showInRecentConversations ?? false,
          awaitingUserMessage: completed
            ? false
            : (metadata?.awaitingUserMessage ?? existing?.awaitingUserMessage ?? false),
          pausedAction: completed
            ? null
            : metadata?.pausedAction !== undefined
              ? metadata.pausedAction
              : (existing?.pausedAction ?? null),
          recentPreviewFramePath:
            metadata?.recentPreviewFramePath ?? existing?.recentPreviewFramePath ?? null,
          previewFramePath: metadata?.previewFramePath ?? existing?.previewFramePath ?? null,
          screenshotPath: metadata?.screenshotPath ?? existing?.screenshotPath ?? null,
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

    reconcileSessionSnapshot: (snapshot, scope) => {
      const sessionId = snapshot.sessionId;
      if (!sessionId || !snapshot.employeeId || !snapshot.streamId) return;
      const existing = get().activeSessions[sessionId];
      if (existing?.employeeId && existing.employeeId !== snapshot.employeeId) return;
      if (
        existing?.deviceId &&
        scope &&
        existing.deviceId !== scope.deviceId
      )
        return;
      // Reconnect is not an explicit resume. Preserve a local Stop for the same invocation.
      if (
        sseSubscriptionManager.hasLocalStoppedSession(sessionId) &&
        (!existing?.streamId || existing.streamId === snapshot.streamId)
      )
        return;
      const active = snapshot.status === 'active' || snapshot.status === 'starting';
      if (!active && snapshot.status !== 'stopped' && snapshot.status !== 'ended') return;
      // 'ended' means the device recorded a terminal reason: the turn finished and nothing
      // waits on the user. Older runtimes still send their idle resident's awaiting flag.
      const awaitingUserMessage = hasPendingNativeUserInput(snapshot.pausedAction) ||
        (snapshot.status !== 'ended' && snapshot.awaitingUserMessage === true);
      if (active && sseSubscriptionManager.hasLocalStoppedSession(sessionId)) {
        sseSubscriptionManager.clearLocalStoppedSession(sessionId);
      }
      get().markSessionActive(sessionId, {
        ...scope,
        employeeId: snapshot.employeeId,
        streamId: snapshot.streamId,
        startedAt: snapshot.startTime,
        lastActivity: Math.max(
          snapshot.lastActivity ?? snapshot.startTime,
          existing?.lastActivity ?? 0
        ),
        executionStatus:
          snapshot.executionStatus ??
          (active
            ? 'running'
            : awaitingUserMessage
              ? 'blocked'
              : (existing?.executionStatus ?? 'completed')),
        providerProcessAlive: snapshot.providerProcessAlive === true,
        turnEnded: !active && !awaitingUserMessage,
        isStreaming: false,
        hasPendingApproval: snapshot.hasPendingApproval === true,
        pausedAction: snapshot.pausedAction ?? null,
        awaitingUserMessage,
        prewarm: snapshot.prewarm === true,
        startupStatus: active ? (snapshot.startupStatus ?? null) : null,
      });
      if (!active) {
        set(state => ({
          activeSessions: {
            ...state.activeSessions,
            [sessionId]: {
              ...state.activeSessions[sessionId],
              status: snapshot.status as 'stopped' | 'ended',
            },
          },
        }));
      }
    },

    reconcileHistorySummaries: summaries => {
      for (const summary of summaries) {
        const context = summary.sessionContext as Record<string, unknown> | undefined;
        const executionStatus =
          summary.executionStatus ??
          (typeof context?.executionStatus === 'string' ? context.executionStatus : undefined);
        if (!isDurableExecutionStatus(executionStatus)) continue;
        const lastActivity = new Date(summary.lastActivity).getTime();
        // A history row is a snapshot, not evidence of a new turn. Never invent freshness.
        if (!Number.isFinite(lastActivity)) continue;
        const existing = get().activeSessions[summary.id];
        if (existing && lastActivity < (existing.lastActivity ?? existing.startedAt)) continue;
        // Provider liveness is authoritative even when durable history reports completion.
        if (
          (executionStatus === 'completed' || executionStatus === 'interrupted') &&
          existing?.providerProcessAlive === true &&
          existing.turnEnded !== true
        )
          continue;
        const awaitingUserMessage =
          summary.awaitingUserMessage === true || context?.awaitingUserMessage === true;
        const interrupted = executionStatus === 'interrupted';
        get().markSessionActive(summary.id, {
          // Global history reads bind this owner through the target's verified channel.
          deviceId: typeof context?.deviceId === 'string' && context.deviceId.trim()
            ? context.deviceId.trim() : undefined,
          executionStatus,
          employeeId: summary.employeeId,
          agentName: summary.agentName,
          title: summary.title,
          lastActivity,
          hasPendingApproval: !interrupted && summary.hasPendingApproval === true,
          awaitingUserMessage: !interrupted && awaitingUserMessage,
          // Interrupted work remains unfinished, but its provider turn has stopped.
          // Reopening history must not retain cached text/tool/approval activity.
          ...(interrupted ? { turnEnded: true, pausedAction: null } : {}),
          // Durable task state must not manufacture model text streaming.
          isStreaming: interrupted || awaitingUserMessage ? false : (existing?.isStreaming ?? false),
          showInRecentConversations: true,
        });
        if (executionStatus === 'completed') get().markSessionEnded(summary.id);
      }
    },

    markSessionEnded: (sessionId: string, options) => {
      if (!sessionId) {
        return;
      }
      const existing = get().activeSessions[sessionId];
      const unfinished = isDurablyUnfinishedExecutionStatus(existing?.executionStatus);
      if (existing && options?.confirmedTurnEnd) {
        // An explicit turn end clears live activity, even while a task is unfinished.
        // Keep the last activity timestamp from the server so history can reconcile.
        set(state => ({
          activeSessions: {
            ...state.activeSessions,
            [sessionId]: {
              ...existing,
              status: unfinished ? 'stopped' : 'ended',
              turnEnded: true,
              isStreaming: false,
              streamingOutput: null,
              hasPendingApproval: false,
              awaitingUserMessage: false,
              pausedAction: null,
            },
          },
          endedSessions: unfinished ? state.endedSessions : { ...state.endedSessions, [sessionId]: true },
        }));
        return;
      }
      if (unfinished) {
        debugSessionStreamingStore('mark-ended-skipped-durable-unfinished', {
          sessionId,
          existing: summarizeSessionEntryForDebug(existing),
        });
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
          deviceId: existing?.deviceId,
          startedAt: existing?.startedAt ?? Date.now(),
          employeeId: existing?.employeeId,
          agentName: existing?.agentName,
          title: existing?.title,
          provider: existing?.provider,
          lastActivity: Date.now(),
          streamId: existing?.streamId ?? null,
          recentStopAt: Date.now(),
          status: 'stopped',
          turnEnded: true,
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

    clearPausedAction: (sessionId: string, expectedActionId?: string) => {
      if (!sessionId) {
        return;
      }
      set(state => {
        const existing = state.activeSessions[sessionId];
        if (
          !existing ||
          (expectedActionId !== undefined && existing.pausedAction?.id !== expectedActionId) ||
          (!existing.pausedAction && !existing.hasPendingApproval && !existing.awaitingUserMessage)
        ) {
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
              turnEnded: false,
              recentStopAt: undefined,
            },
          },
        };
      });
      sseSubscriptionManager.clearLocalStoppedSession(sessionId);
    },

    applySseSnapshot: (nextActiveSessions, recentlyEnded = []) => {
      set(currentState => {
        const remoteScope = useRemoteScopeStore.getState();
        const nextEnded = { ...currentState.endedSessions };
        const reconciledActiveSessions = { ...nextActiveSessions };
        if (remoteScope.enabled && remoteScope.deviceId) {
          for (const [sessionId, entry] of Object.entries(reconciledActiveSessions)) {
            reconciledActiveSessions[sessionId] = {
              ...entry,
              deviceId: remoteScope.deviceId,
            };
          }
        }

        // Provider snapshots describe transient process/turn state. Preserve the durable task
        // execution state supplied by recent-chat reconciliation so a tool-level session_stop or
        // a provider handoff cannot make unfinished work disappear from the Tasks UI.
        for (const [sessionId, existing] of Object.entries(currentState.activeSessions)) {
          if (
            remoteScope.enabled &&
            existing.deviceId &&
            existing.deviceId !== remoteScope.deviceId &&
            !reconciledActiveSessions[sessionId]
          ) {
            // This complete snapshot belongs to the selected employee, not every docked chat.
            reconciledActiveSessions[sessionId] = existing;
            continue;
          }
          if (!isDurablyUnfinishedExecutionStatus(existing.executionStatus)) {
            if (
              !reconciledActiveSessions[sessionId] &&
              deriveSessionActivityState(existing).isEnded
            ) {
              nextEnded[sessionId] = true;
            }
            continue;
          }
          const snapshot = reconciledActiveSessions[sessionId];
          if (snapshot) {
            if (!isDurableExecutionStatus(snapshot.executionStatus)) {
              reconciledActiveSessions[sessionId] = {
                ...snapshot,
                executionStatus: existing.executionStatus,
              };
            }
            continue;
          }
          const turnIsMissing =
            existing.executionStatus === 'running' &&
            !existing.hasPendingApproval &&
            !isNativeApprovalPausedAction(existing.pausedAction) &&
            !existing.awaitingUserMessage &&
            !hasPendingNativeUserInput(existing.pausedAction);
          reconciledActiveSessions[sessionId] = {
            ...existing,
            status: existing.status === 'ended' ? 'active' : existing.status,
            isStreaming: false,
            // Keep task progress, but never carry cached provider activity beyond a terminal
            // snapshot. The manager preserves explicit pending sends in its active map.
            ...(turnIsMissing || recentlyEnded.includes(sessionId)
              ? {
                  status: 'stopped' as const,
                  providerProcessAlive: false,
                  turnEnded: true,
                  hasPendingApproval: false,
                  awaitingUserMessage: false,
                  pausedAction: null,
                }
              : {}),
          };
        }

        const snapshotSessionIds = Object.keys(reconciledActiveSessions);
        const currentSessionIds = Object.keys(currentState.activeSessions);

        for (const [sessionId, entry] of Object.entries(reconciledActiveSessions)) {
          if (isDurablyUnfinishedExecutionStatus(entry.executionStatus)) {
            delete nextEnded[sessionId];
            continue;
          }
          if (entry.status === 'ended') {
            nextEnded[sessionId] = true;
          } else if (entry.status === 'active' || entry.status === 'stopped') {
            if (nextEnded[sessionId]) {
              delete nextEnded[sessionId];
            }
          }
        }

        for (const sessionId of recentlyEnded) {
          if (
            isDurablyUnfinishedExecutionStatus(reconciledActiveSessions[sessionId]?.executionStatus)
          ) {
            continue;
          }
          nextEnded[sessionId] = true;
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
        });

        return {
          ...currentState,
          // SSESubscriptionManager already reconciles local lifecycle events with backend
          // snapshots. This compatibility store is deliberately a direct projection; applying
          // a second timestamp/grace state machine here caused clients to disagree.
          activeSessions: reconciledActiveSessions,
          endedSessions: nextEnded,
          // Advance even when the normalized session fields are unchanged. Session events such
          // as proof-frame persistence and history refreshes still require task surfaces to
          // reload their durable summary projection.
          eventRevision: (currentState.eventRevision ?? 0) + 1,
        };
      });
    },

    clearAll: () => {
      set(state => ({
        activeSessions: {},
        endedSessions: {},
        eventRevision: (state.eventRevision ?? 0) + 1,
      }));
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
    cacheEpoch: state.cacheEpoch,
    authenticatedEmail: state.activeContext?.authenticatedEmail ?? null,
    deviceId: state.deviceId ?? state.activeContext?.deviceId ?? null,
  });

const subscribeRemoteScopeChanges = () => {
  const initial = useRemoteScopeStore.getState();
  let previousSignature = buildRemoteScopeSignature(initial);
  let previousEnabled = initial.enabled;
  let previousEpoch = initial.cacheEpoch;
  let authenticatedEmail = initial.activeContext?.authenticatedEmail ?? null;
  return useRemoteScopeStore.subscribe(state => {
    const nextSignature = buildRemoteScopeSignature(state);
    if (previousSignature === nextSignature) {
      return;
    }
    previousSignature = nextSignature;
    const email = state.activeContext?.authenticatedEmail ?? null;
    // Employee navigation temporarily removes resolved context. Only an actual
    // account/workspace boundary invalidates activity for all conversations.
    const invalidate =
      previousEnabled !== state.enabled ||
      previousEpoch !== state.cacheEpoch ||
      Boolean(email && authenticatedEmail && email !== authenticatedEmail);
    previousEnabled = state.enabled;
    previousEpoch = state.cacheEpoch;
    if (email) authenticatedEmail = email;
    if (invalidate) useSessionStreamingStore.getState().clearAll();
    sseSubscriptionManager.forceReconnectForScopeChange(!invalidate);
    sessionEventsManager.reconnectForScopeChange(invalidate, state.authReady ? state.deviceId : null);
  });
};

let storeSubscriberCount = 0;
let sseManagerUnsubscribe: (() => void) | null = null;
let remoteScopeUnsubscribe: (() => void) | null = null;

export const acquireActiveSessionsStoreSubscription = (_employeeId?: string | null): (() => void) => {
  if (typeof window === 'undefined') {
    return () => {};
  }

  storeSubscriberCount += 1;
  sseSubscriptionManager.setPreferredEmployeeId(null);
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
