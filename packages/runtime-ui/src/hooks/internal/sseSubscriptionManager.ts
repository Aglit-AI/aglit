import { deviceFetch, largeUploadInFlight } from '../../api/device-channel';
import { mobileNativeRuntimeBridge } from '../../api/private-native-runtime';
import { isMobileAppBackgrounded } from '../../utils/mobileAppLifecycle';
import {isCustomerHostGuestView} from '../../api/customer-host-transport';
/* eslint-disable max-lines */
import {
  ActiveSessionSnapshot,
  createToolPresentation,
  SessionPausedAction,
} from '@aglit-ai/types';

import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../../api/runtime-api';
import { clearRemoteSessionToken, getRemoteSessionToken, setRemoteSessionId } from '../../config/api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { isRemoteDeviceOnlySurfaceRoutePath } from '../../config/remote-route-paths';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';
import { useAgentStore } from '../../stores/agentStore';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { agentKeys } from '../useAgents';
import { sessionEventsManager } from './sessionEventsManager';

const isRemoteSessionDebugLoggingEnabled = (() => {
  if (typeof window !== 'undefined') {
    try {
      const localValue = window.localStorage?.getItem('aglit.debugRemoteChat');
      return localValue === '1';
    } catch {
      /* ignore */
    }
  }
  return false;
})();

const debugLog = (...args: unknown[]): void => {
  if (isRemoteSessionDebugLoggingEnabled) {
    console.log(...args);
  }
};

const debugWarn = (...args: unknown[]): void => {
  if (isRemoteSessionDebugLoggingEnabled) {
    console.warn(...args);
  }
};

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeApprovalStatus = (value: unknown): string | null => {
  const normalized = toNonEmptyString(value);
  return normalized ? normalized.toLowerCase() : null;
};

const resolveIsPendingToolApproval = ({
  toolArgs,
  toolMeta,
  toolData,
}: {
  toolArgs: Record<string, any> | null | undefined;
  toolMeta: Record<string, any> | null | undefined;
  toolData?: Record<string, any> | null | undefined;
}): boolean => {
  const toolSource = typeof toolMeta?.source === 'string' ? toolMeta.source : null;
  const isUserInitiated = toolArgs?.__userInitiated === true || toolSource === 'user';
  if (isUserInitiated) {
    return false;
  }

  const executeToolsParentExecutionId =
    toNonEmptyString(toolMeta?.executeToolsParentExecutionId) ??
    toNonEmptyString(toolMeta?.parentExecutionId);
  const isExecuteToolsChildCall =
    executeToolsParentExecutionId !== null || toolMeta?.executeToolsChildCall === true;
  if (isExecuteToolsChildCall) {
    return false;
  }

  const approvalStatus = normalizeApprovalStatus(toolMeta?.approvalStatus);
  if (approvalStatus === 'pending' || approvalStatus === 'awaiting_approval') {
    return true;
  }
  if (
    approvalStatus === 'approved' ||
    approvalStatus === 'rejected' ||
    approvalStatus === 'not_required'
  ) {
    return false;
  }

  if (toolMeta?.pendingApproval === true || toolMeta?.isPendingApproval === true) {
    return true;
  }

  const metadataStatus = toNonEmptyString(toolMeta?.status)?.toLowerCase() ?? null;
  if (metadataStatus === 'awaiting_approval' || metadataStatus === 'pending_approval') {
    return true;
  }

  const responseStatus = toNonEmptyString(toolData?.response?.status)?.toLowerCase() ?? null;
  if (responseStatus === 'pending_approval') {
    return true;
  }

  // Configuration describes policy, not a live user decision. Completed tools also
  // have isExecuting=false, so only explicit pending-approval state may open controls.
  return false;
};

/**
 * ActiveSession represents a session managed by the backend.
 * This data comes from the backend SSE stream at /chats/active
 */
export interface ActiveSession {
  /** Authenticated overview scope that owns absence reconciliation. */
  sourceScope?: string;
  streamId: string;
  employeeId: string;
  sessionId?: string;
  startTime: number;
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
  lastActivity: number;
  recentStopAt?: number;
  agentName?: string;
  title?: string;
  provider?: string;
  providerProcessAlive?: boolean;
  turnEnded?: boolean;
  messageStreamActive?: boolean; // True when model is actively generating text
  toolExecutionActive?: boolean; // True when tools are executing (for loading state)
  hasPendingApproval?: boolean; // True when session is waiting for user approval
  prewarm?: boolean; // True when this is a prewarmed session awaiting first message
  awaitingUserMessage?: boolean; // True when the session has handed control back to the user
  pausedAction?: SessionPausedAction | null; // Pending approval details (if available)
  recentPreviewFramePath?: string | null;
  previewFramePath?: string | null;
  screenshotPath?: string | null;
}

function generateStreamId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `active-sessions:${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

export type SSEConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

const TRANSIENT_TUNNEL_RECONNECT_DELAYS_MS = [1500, 4000, 8000, 15000];

/**
 * SSESubscriptionManager maintains a single SSE connection to the backend
 * and provides the latest active sessions data to React hooks.
 *
 * This is the ONLY place where backend session state is stored on the frontend.
 * Components access this data through the useActiveSessions hook.
 */
class SSESubscriptionManager {
  private sessions: Map<string, ActiveSession> = new Map();
  private listeners: Set<(immediate?: boolean) => void> = new Set();
  private connectionStateListeners: Set<(state: SSEConnectionState) => void> = new Set();
  private abortController: AbortController | null = null;
  private electronUnsubscribe: (() => void) | null = null;
  private isConnecting = false;
  private isElectron = false;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private connectionState: SSEConnectionState = 'connecting';
  private readonly MIN_RETRY_DELAY_MS: number;
  private readonly MAX_RETRY_DELAY_MS = 30000;
  private recentHistoryRefreshTimer: number | null = null;
  private recentHistoryFollowUpTimer: number | null = null;
  private readonly RECENT_ENDED_TTL_MS = 5 * 60 * 1000;
  private recentlyEndedSessions: Map<string, number> = new Map();
  // Sessions that user has locally marked as stopped - persists until backend confirms or page refresh
  private localStoppedSessions: Map<string, { employeeId?: string; stoppedAt: number }> = new Map();
  private localPendingTurns = new Map<string, { startedAt: number; previous?: ActiveSession }>();
  private pageHideHandler: (() => void) | null = null;
  private pageShowHandler: (() => void) | null = null;
  private focusHandler: (() => void) | null = null;
  private mobileAppStateHandler: (() => void) | null = null;
  private lastVisibilityChange: number = 0;
  private lastEventTime: number = 0;
  private inactivityWatchdogTimer: number | null = null;
  // HTTP keepalives arrive every 30s. Allow two missed keepalives before recovery.
  private readonly INACTIVITY_TIMEOUT_MS = 90000;
  private toolExecutionIds: Map<string, Set<string>> = new Map();
  private toolExecutionAnonCounts: Map<string, number> = new Map();
  private clientActive = true;
  private preferredEmployeeId: string | null = null;

  constructor() {
    this.isElectron = typeof window !== 'undefined' && typeof (window as any).electronAPI?.agentSessions?.streamActiveSessions === 'function';
    // In browser/remote-chat mode, slow down reconnect attempts to avoid request floods when
    // the backend is unreachable (e.g., tunnel down or 401).
    this.MIN_RETRY_DELAY_MS = this.isElectron ? 1000 : 10000;

    // Subscribe to session events to track messageStreamActive
    sessionEventsManager.subscribe((sessionId: string) => {
      this.handleSessionEvent(sessionId);
    });

    // Switching web tabs should keep the lightweight chat feed alive. An actual
    // page lifecycle exit or native app background still releases its connection.
    if (typeof window !== 'undefined' && typeof document !== 'undefined' && !this.isElectron) {
      this.clientActive = this.computeIsClientActive();

      const updateClientActivity = (forceInactive: boolean = false) => {
        const nextActive = forceInactive ? false : this.computeIsClientActive();
        const wasActive = this.clientActive;
        this.clientActive = nextActive;
        if (!nextActive) {
          if (wasActive) this.disconnect();
          return;
        }

        if (document.visibilityState === 'hidden' || !this.listeners.size || this.isConnecting) return;
        const now = Date.now();
        const stale = this.connectionState !== 'connected' || now - this.lastEventTime >= this.INACTIVITY_TIMEOUT_MS;
        if (!stale || (wasActive && now - this.lastVisibilityChange < 2000)) return;
        this.lastVisibilityChange = now;
        this.forceReconnect();
      };

      this.pageHideHandler = () => {
        updateClientActivity(true);
      };
      this.pageShowHandler = () => {
        updateClientActivity(false);
      };
      this.focusHandler = () => {
        updateClientActivity(false);
      };
      this.mobileAppStateHandler = () => {
        updateClientActivity(false);
      };

      document.addEventListener('visibilitychange', this.focusHandler);
      window.addEventListener('pagehide', this.pageHideHandler);
      window.addEventListener('pageshow', this.pageShowHandler);
      window.addEventListener('focus', this.focusHandler);
      window.addEventListener(
        'aglitMobileAppStateChange',
        this.mobileAppStateHandler as unknown as EventListener
      );
    }
  }

  private computeIsClientActive(): boolean {
    // Only `background` releases the stream. iOS reports `inactive` for Face ID and passkey
    // sheets, Control Center and the app switcher while chat is still on screen; dropping
    // the stream then lost updates and forced a reconnect on every return.
    return !isMobileAppBackgrounded();
  }

  private isClientActive(): boolean {
    return this.isElectron ? true : this.clientActive;
  }

  private getErrorMessage(error: unknown): string {
    if (typeof error === 'string') {
      return error;
    }
    if (error instanceof Error) {
      return error.message;
    }
    if (error && typeof error === 'object' && 'message' in error) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === 'string') {
        return message;
      }
    }
    return '';
  }

  private isTransientTunnelStreamFailure(error: unknown): boolean {
    if (runtimeAPI.isTransientRemoteTunnelError(error)) {
      return true;
    }
    const message = this.getErrorMessage(error).trim().toLowerCase();
    const responseBody =
      error && typeof error === 'object' && 'body' in error
        ? String((error as { body?: unknown }).body ?? '').toLowerCase()
        : '';
    return (
      message.includes('tunnel_unreachable') ||
      message.includes('bad gateway') ||
      message.includes('gateway timeout') ||
      message.includes('active sessions stream: 502') ||
      message.includes('active sessions stream: 503') ||
      message.includes('active sessions stream: 504') ||
      (message.includes('active sessions stream: 403') &&
        (responseBody.includes('<!doctype html') ||
          responseBody.includes('cloudflare') ||
          responseBody.includes('tunnel_unreachable')))
    );
  }

  private resolveStreamAuthFailureReason(status: number, body: unknown): string | null {
    if (status === 401) {
      return 'public_session_expired';
    }
    if (status !== 403 || !body || typeof body !== 'object') {
      return null;
    }
    const record = body as Record<string, unknown>;
    const nestedError =
      record.error && typeof record.error === 'object'
        ? (record.error as Record<string, unknown>)
        : null;
    const reason = toNonEmptyString(
      record.reason ?? record.code ?? nestedError?.code ?? record.error
    );
    const normalizedReason = reason?.toLowerCase() ?? null;
    const message = toNonEmptyString(record.message ?? nestedError?.message)?.toLowerCase() ?? '';
    if (normalizedReason === 'csrf_invalid' || message.includes('invalid csrf')) {
      return 'csrf_invalid';
    }
    if (
      normalizedReason &&
      (normalizedReason.includes('session') ||
        normalizedReason.includes('auth') ||
        normalizedReason === 'forbidden')
    ) {
      return 'remote_session_forbidden';
    }
    return null;
  }

  private isTransientStreamLoadFailure(error: unknown): boolean {
    if (error && typeof error === 'object' && (error as { code?: unknown }).code === 'REMOTE_CHANNEL_INCOMPLETE') return true;
    if (this.isTransientTunnelStreamFailure(error)) {
      return true;
    }
    const message = this.getErrorMessage(error).trim().toLowerCase();
    if (!message) {
      return true;
    }
    return (
      message === 'native_crypto_stale_key_handle' ||
      message.includes('load failed') ||
      message.includes('failed to fetch') ||
      message.includes('network request failed') ||
      message.includes('network connection was lost') ||
      message.includes('cancelled') ||
      message.includes('canceled') ||
      message.includes('networkerror')
    );
  }

  private getToolExecutionCount(sessionId: string): number {
    const ids = this.toolExecutionIds.get(sessionId);
    const anon = this.toolExecutionAnonCounts.get(sessionId) ?? 0;
    return (ids?.size ?? 0) + anon;
  }

  private clearToolExecutionState(sessionId: string): void {
    if (!sessionId) {
      return;
    }
    this.toolExecutionIds.delete(sessionId);
    this.toolExecutionAnonCounts.delete(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) {
      session.toolExecutionActive = false;
    }
  }

  private markToolExecutionStart(sessionId: string, executionId?: string | null): void {
    if (!sessionId) {
      return;
    }
    const trimmedId = typeof executionId === 'string' ? executionId.trim() : '';
    if (trimmedId) {
      const set = this.toolExecutionIds.get(sessionId) ?? new Set<string>();
      if (!set.has(trimmedId)) {
        set.add(trimmedId);
        this.toolExecutionIds.set(sessionId, set);
      }
      return;
    }
    const anon = this.toolExecutionAnonCounts.get(sessionId) ?? 0;
    this.toolExecutionAnonCounts.set(sessionId, anon + 1);
  }

  private markToolExecutionEnd(sessionId: string, executionId?: string | null): void {
    if (!sessionId) {
      return;
    }
    const trimmedId = typeof executionId === 'string' ? executionId.trim() : '';
    if (trimmedId) {
      const set = this.toolExecutionIds.get(sessionId);
      if (set?.has(trimmedId)) {
        set.delete(trimmedId);
        if (set.size === 0) {
          this.toolExecutionIds.delete(sessionId);
        } else {
          this.toolExecutionIds.set(sessionId, set);
        }
        return;
      }
      // Fallback: tool_complete arrived with an ID that didn't match tool_start.
      // Clear one outstanding execution to avoid stuck loading.
      const anon = this.toolExecutionAnonCounts.get(sessionId) ?? 0;
      if (anon > 0) {
        if (anon > 1) {
          this.toolExecutionAnonCounts.set(sessionId, anon - 1);
        } else {
          this.toolExecutionAnonCounts.delete(sessionId);
        }
        return;
      }
      if (set && set.size > 0) {
        const [firstId] = set;
        if (firstId) {
          set.delete(firstId);
        }
        if (set.size === 0) {
          this.toolExecutionIds.delete(sessionId);
        } else {
          this.toolExecutionIds.set(sessionId, set);
        }
      }
      return;
    }
    const set = this.toolExecutionIds.get(sessionId);
    if (set && set.size > 0) {
      const [firstId] = set;
      if (firstId) {
        set.delete(firstId);
      }
      if (set.size === 0) {
        this.toolExecutionIds.delete(sessionId);
      } else {
        this.toolExecutionIds.set(sessionId, set);
      }
      return;
    }
    const anon = this.toolExecutionAnonCounts.get(sessionId) ?? 0;
    if (anon > 1) {
      this.toolExecutionAnonCounts.set(sessionId, anon - 1);
    } else {
      this.toolExecutionAnonCounts.delete(sessionId);
    }
  }

  private syncToolExecutionState(session: ActiveSession, sessionId: string): void {
    const activeCount = this.getToolExecutionCount(sessionId);
    session.toolExecutionActive = activeCount > 0;
  }

  /**
   * Start the inactivity watchdog timer.
   * If no events are received within the timeout, force a reconnect.
   * Works for both HTTP SSE and Electron IPC connections.
   */
  private startInactivityWatchdog(): void {
    this.stopInactivityWatchdog();
    this.lastEventTime = Date.now();

    const timeoutMs = this.isElectron ? 60000 : this.INACTIVITY_TIMEOUT_MS;

    this.inactivityWatchdogTimer = window.setInterval(() => {
      const timeSinceLastEvent = Date.now() - this.lastEventTime;
      if (timeSinceLastEvent >= timeoutMs) {
        debugLog(
          `⏰ [SSEManager] No events received in ${Math.round(timeSinceLastEvent / 1000)}s, forcing reconnect...`
        );
        this.forceReconnect();
      }
    }, 10000); // Check every 10 seconds
  }

  /**
   * Stop the inactivity watchdog timer.
   */
  private stopInactivityWatchdog(): void {
    if (this.inactivityWatchdogTimer !== null) {
      clearInterval(this.inactivityWatchdogTimer);
      this.inactivityWatchdogTimer = null;
    }
  }

  /**
   * Force a reconnection to refresh SSE data (e.g., after page visibility change
   * or inactivity watchdog timeout).
   */
  private forceReconnect(): void {
    // Clean up HTTP SSE connection
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    // Clean up Electron IPC subscription
    if (this.electronUnsubscribe) {
      this.electronUnsubscribe();
      this.electronUnsubscribe = null;
    }

    this.stopInactivityWatchdog();
    this.isConnecting = false;
    this.resetRetryState();

    // Small delay to let cleanup complete, then reconnect
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.listeners.size > 0) {
        this.connect();
      }
    }, 100);
  }

  setPreferredEmployeeId(employeeId?: string | null): void {
    const nextEmployeeId =
      typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
    if (this.preferredEmployeeId === nextEmployeeId) {
      return;
    }
    this.preferredEmployeeId = nextEmployeeId;
    if (nextEmployeeId) {
      runtimeAPI.instance.setEmployeeId(nextEmployeeId);
    }
    if (this.listeners.size > 0) {
      this.disconnect();
      this.connect();
    }
  }

  /**
   * Subscribe to session updates. Returns unsubscribe function.
   * Automatically starts SSE connection when first subscriber attaches.
   */
  subscribe(callback: (immediate?: boolean) => void, employeeId?: string | null): () => void {
    this.setPreferredEmployeeId(employeeId ?? null);
    this.listeners.add(callback);

    // Start connection when first subscriber attaches
    if (this.listeners.size === 1 && !this.isConnecting) {
      this.connect();
    }

    return () => {
      this.listeners.delete(callback);

      // Disconnect when last subscriber detaches
      if (this.listeners.size === 0) {
        this.disconnect();
      }
    };
  }

  /**
   * Subscribe to connection state changes. Returns unsubscribe function.
   */
  subscribeToConnectionState(callback: (state: SSEConnectionState) => void): () => void {
    this.connectionStateListeners.add(callback);
    callback(this.connectionState);
    return () => {
      this.connectionStateListeners.delete(callback);
    };
  }

  /**
   * Get current connection state
   */
  getConnectionState(): SSEConnectionState {
    return this.connectionState;
  }

  /**
   * Update connection state and notify listeners
   */
  private updateConnectionState(state: SSEConnectionState): void {
    if (this.connectionState === state) {
      return;
    }
    this.connectionState = state;
    for (const listener of this.connectionStateListeners) {
      try {
        listener(state);
      } catch (error) {
        debugWarn('⚠️ [SSEManager] Connection state listener error:', error);
      }
    }
  }

  /**
   * Get all active sessions as an array
   */
  getSessions(): ActiveSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get a specific session by sessionId (or streamId if no sessionId)
   */
  getSession(sessionId: string): ActiveSession | undefined {
    return this.sessions.get(sessionId);
  }

  hasLocalStoppedSession(sessionId: string): boolean {
    return this.localStoppedSessions.has(sessionId);
  }

  /**
   * Get all sessions as a Record (for components that need map access)
   */
  getSessionsMap(): Record<string, ActiveSession> {
    const map: Record<string, ActiveSession> = {};
    for (const [key, session] of this.sessions.entries()) {
      map[key] = session;
    }
    return map;
  }

  /**
   * Returns session IDs that recently ended so Zustand can mark them.
   * Entries automatically expire after a short TTL to avoid unbounded growth.
   */
  getRecentlyEndedSessionIds(): string[] {
    const now = Date.now();
    const ids: string[] = [];
    for (const [sessionId, timestamp] of this.recentlyEndedSessions.entries()) {
      if (now - timestamp <= this.RECENT_ENDED_TTL_MS) {
        ids.push(sessionId);
      } else {
        this.recentlyEndedSessions.delete(sessionId);
        this.localStoppedSessions.delete(sessionId);
      }
    }
    // Limit localStoppedSessions size to prevent unbounded growth
    const MAX_LOCAL_STOPPED_SESSIONS = 100;
    if (this.localStoppedSessions.size > MAX_LOCAL_STOPPED_SESSIONS) {
      const toDelete = this.localStoppedSessions.size - MAX_LOCAL_STOPPED_SESSIONS;
      const iterator = this.localStoppedSessions.keys();
      for (let i = 0; i < toDelete; i++) {
        const sessionId = iterator.next().value;
        if (sessionId) {
          this.localStoppedSessions.delete(sessionId);
        }
      }
    }
    return ids;
  }

  private markSessionEnded(sessionId: string): void {
    this.localPendingTurns.delete(sessionId);
    this.recentlyEndedSessions.set(sessionId, Date.now());
  }

  /**
   * Handle auth failures from stream endpoints by clearing remote session state
   * and notifying listeners to re-run 2FA if needed.
   */
  private handleAuthFailure(reason?: string): void {
    try {
      clearRemoteSessionToken();
      setRemoteSessionId(null);
    } catch {
      /* ignore */
    }

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('remoteSessionAuthRequired', {
            detail: {
              source: 'stream',
              reason,
            },
          })
        );
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Mark a session as stopped locally (optimistic update).
   * This creates a persistent override that ignores stale "active" SSE events.
   * The override clears only when backend confirms stop/end via SSE (or page refresh).
   */
  markSessionStoppedLocally(sessionId: string, options?: { suppressEnded?: boolean }): void {
    this.localPendingTurns.delete(sessionId);
    debugLog(`🛑 [SSEManager] Local stop requested for session: ${sessionId}`);

    const session = this.sessions.get(sessionId);
    const stoppedAt = Date.now();
    if (session) {
      session.status = 'stopped';
      session.turnEnded = true;
      session.messageStreamActive = false;
      session.recentStopAt = stoppedAt;
    }

    this.localStoppedSessions.set(sessionId, {
      employeeId: session?.employeeId,
      stoppedAt,
    });
    sessionEventsManager.unsubscribeFromSession(sessionId, { preserveRetained: true });
    if (!options?.suppressEnded) {
      this.markSessionEnded(sessionId);
    }
    this.notifyListeners(true); // immediate update
  }

  clearLocalStoppedSession(sessionId: string): void {
    if (!this.localStoppedSessions.has(sessionId)) {
      return;
    }
    this.localStoppedSessions.delete(sessionId);
    this.recentlyEndedSessions.delete(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = 'active';
      session.turnEnded = false;
    }
    this.notifyListeners(true);
  }

  /** An explicit send owns the optimistic transition until the runtime confirms the turn. */
  beginLocalTurn(sessionId: string, employeeId: string): () => void {
    const previous = this.sessions.get(sessionId);
    if (previous?.employeeId && previous.employeeId !== employeeId) return () => {};
    if (
      previous?.status === 'active' &&
      previous.executionStatus !== 'completed' &&
      !previous.awaitingUserMessage &&
      !previous.prewarm &&
      !this.localStoppedSessions.has(sessionId)
    )
      return () => {};
    if (this.localPendingTurns.has(sessionId)) return () => {};
    const pending = {
      startedAt: Date.now(),
      previous: previous ? { ...previous } : undefined,
    };
    this.localPendingTurns.set(sessionId, pending);
    this.localStoppedSessions.delete(sessionId);
    this.recentlyEndedSessions.delete(sessionId);
    this.sessions.set(sessionId, {
      ...previous,
      sessionId,
      employeeId,
      streamId: previous?.streamId ?? sessionId,
      startTime: previous?.startTime ?? pending.startedAt,
      lastActivity: pending.startedAt,
      status: 'active',
      executionStatus: undefined,
      turnEnded: false,
      prewarm: false,
      awaitingUserMessage: false,
      pausedAction: null,
      hasPendingApproval: false,
      recentStopAt: undefined,
      messageStreamActive: false,
    });
    this.notifyListeners(true);
    return () => {
      // A newer runtime event or user Stop wins over a late delivery failure.
      if (this.localPendingTurns.get(sessionId) !== pending) return;
      this.localPendingTurns.delete(sessionId);
      if (pending.previous) this.sessions.set(sessionId, pending.previous);
      else this.sessions.delete(sessionId);
      if (!pending.previous || pending.previous.status !== 'active') {
        this.markSessionEnded(sessionId);
        this.localStoppedSessions.set(sessionId, {
          employeeId,
          stoppedAt: pending.startedAt,
        });
      }
      this.notifyListeners(true);
    };
  }

  /**
   * Start SSE connection to backend
   */
  private connect(): void {
    if (this.isConnecting) {
      return;
    }

    if (!this.isClientActive()) {
      this.updateConnectionState('disconnected');
      return;
    }
    // Account login and employee selection precede the encrypted device session.
    // Scope publication reconnects this subscription after that session is ready.
    if (runtimeAPI.getContext() === 'remote' &&
        (!getRemoteRuntime().authReady || !getRemoteSessionToken())) {
      this.updateConnectionState('disconnected');
      return;
    }

    this.isConnecting = true;
    this.updateConnectionState(this.retryAttempt > 0 ? 'reconnecting' : 'connecting');
    debugLog('🔌 [SSEManager] Connecting to active sessions stream...');

    if (this.isElectron && !isCustomerHostGuestView()) {
      this.connectElectron();
    } else {
      this.connectHTTP();
    }
  }

  /**
   * Connect via Electron IPC
   */
  private connectElectron(): void {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.agentSessions?.streamActiveSessions) {
      console.error('❌ [SSEManager] Electron IPC not available');
      this.isConnecting = false;
      this.scheduleReconnect();
      return;
    }

    const streamId = generateStreamId();

    const handleEvent = (event: any) => {
      try {
        if (event?.type === 'error' || event?.type === 'disconnect') {
          debugWarn('⚠️ [SSEManager] Electron stream disconnected:', event);
          if (this.electronUnsubscribe) {
            this.electronUnsubscribe();
            this.electronUnsubscribe = null;
          }
          this.isConnecting = false;
          this.updateConnectionState('disconnected');
          this.scheduleReconnect();
          return;
        }

        // Track last event time for inactivity watchdog
        this.lastEventTime = Date.now();

        if (event.type === 'sessions' && Array.isArray(event.sessions)) {
          this.updateSessions(event.sessions);
        } else if (event.type === 'history_refresh') {
          this.requestRecentHistoryRefresh();
        } else if (event.type === 'session_event' && event.event) {
          this.handleGlobalSessionEvent(event.sessionId, event.event, event.employeeId);
        }
      } catch (error) {
        debugWarn('⚠️ [SSEManager] Failed to process Electron event:', error);
      }
    };

    this.electronUnsubscribe = electronAPI.agentSessions.onActiveSessionsStream(
      streamId,
      handleEvent
    );

    void electronAPI.agentSessions.streamActiveSessions(streamId);

    debugLog('✅ [SSEManager] Connected via Electron IPC');
    this.isConnecting = false;
    this.updateConnectionState('connected');
    this.resetRetryState();
    this.startInactivityWatchdog();
  }

  /**
   * Connect via HTTP SSE
   */
  private connectHTTP(): void {
    this.abortController = new AbortController();
    const controller = this.abortController;
    const sourceScope = this.getSnapshotScope();
    const sourceSessionToken = getRemoteSessionToken();
    const isCurrentConnection = () =>
      !controller.signal.aborted && this.abortController === controller;
    // The idle watchdog only starts after the authenticated stream is ready.
    // Bound stalled response headers or key readiness separately.
    const setupTimer = window.setTimeout(() => {
      if (!isCurrentConnection()) return;
      controller.abort();
      this.isConnecting = false;
      this.scheduleReconnect({ transientTunnel: true });
    }, 30_000);
    controller.signal.addEventListener('abort', () => clearTimeout(setupTimer), { once: true });

    const connectToStream = async () => {
      let authFailureDispatched = false;
      const emitAuthFailure = (reason?: string) => {
        if (!isCurrentConnection()) return;
        // A delayed failure from an old device/session cannot revoke the binding
        // that replaced it while this request or frame was in flight.
        if (sourceScope !== this.getSnapshotScope() ||
            sourceSessionToken !== getRemoteSessionToken()) return;
        if (authFailureDispatched) {
          return;
        }
        authFailureDispatched = true;
        this.handleAuthFailure(reason);
      };

      try {
        const url = runtimeAPI.getActiveSessionsStreamUrl();
        const response =
          (runtimeAPI.getContext() === 'remote'||isCustomerHostGuestView()||Boolean(mobileNativeRuntimeBridge()))
            ? await runtimeAPI.fetchRaw(
                'GET',
                `${new URL(url, window.location.origin).pathname}${
                  new URL(url, window.location.origin).search
                }`,
                undefined,
                {
                  headers: { Accept: 'text/event-stream' },
                  signal: controller.signal,
                  skipRemoteContext: true,
                }
              )
            : await (async () => {
                let signedUrl = url;
                if (runtimeAPI.securityUrlNeedsSigning(signedUrl)) {
                  signedUrl = await runtimeAPI.signSecurityUrl(signedUrl);
                }
                const headers = await runtimeAPI.getRequestHeaders('GET', undefined, {
                  path: '/chats/active',
                });
                headers['Accept'] = 'text/event-stream';
                return deviceFetch(signedUrl, {
                  signal: controller.signal,
                  credentials: 'include',
                  headers,
                });
              })();

        if (!isCurrentConnection()) return;
        if (!response.ok) {
          let parsedBody: unknown = null;
          let rawBody = '';
          try {
            rawBody = await response.text();
            if (rawBody) {
              try {
                parsedBody = JSON.parse(rawBody);
              } catch {
                parsedBody = rawBody;
              }
            }
          } catch {
            /* ignore parse errors */
          }

          const authFailureReason = this.resolveStreamAuthFailureReason(
            response.status,
            parsedBody
          );
          if (authFailureReason) {
            emitAuthFailure(authFailureReason);
          }
          const error = new Error(
            `Failed to connect to active sessions stream: ${response.status}`
          );
          (error as any).status = response.status;
          (error as any).body = parsedBody ?? rawBody;
          throw error;
        }

        // NOTE: We intentionally do NOT update the server encryption public key from SSE responses.
        // The key is only set during 2FA completion to avoid race conditions.

        if (!response.body) {
          throw new Error('Failed to connect to active sessions stream: missing body');
        }
        const isEncryptedStream = response.headers.get('x-aglit-encrypted') === '1';
        const remoteSessionAesKeyBase64 = isEncryptedStream
          ? await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
          : null;

        clearTimeout(setupTimer);
        if (!isCurrentConnection()) return;

        debugLog('✅ [SSEManager] Connected via HTTP SSE');
        this.isConnecting = false;
        this.updateConnectionState('connected');
        this.resetRetryState();
        this.startInactivityWatchdog();

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let sliceStartedAt = performance.now();

        while (true) {
          const { done, value } = await reader.read();
          if (!isCurrentConnection()) return;
          if (done) {
            debugLog('✅ [SSEManager] Stream ended');
            this.scheduleReconnect({ transientTunnel: true });
            break;
          }

          // SSE comments are keepalives too: an idle chat is still connected.
          if (value?.byteLength) this.lastEventTime = Date.now();
          buffer += decoder.decode(value, { stream: true });
          const segments = buffer.split(/\r?\n\r?\n/);
          buffer = segments.pop() || '';

          for (const segment of segments) {
            // Queued reads can resolve immediately. Give input and paint a turn during
            // bursts while processing the remaining events in their original order.
            if (performance.now() - sliceStartedAt >= 8) {
              await new Promise<void>(resolve => setTimeout(resolve, 0));
              if (!isCurrentConnection()) return;
              sliceStartedAt = performance.now();
            }
            const payload = segment
              .split(/\r?\n/)
              .map(line => line.trim())
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart())
              .join('\n')
              .trim();
            if (!payload) {
              continue;
            }

            try {
              let event = JSON.parse(payload);
              if (isEncryptedStream && runtimeAPI.isSecurityEncryptedEnvelope(event)) {
                try {
                  event = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                    event as RuntimeEncryptedPayloadEnvelope,
                    remoteSessionAesKeyBase64
                  );
                } catch (decryptError) {
                  debugWarn('⚠️ [SSEManager] Decryption failed, triggering re-auth:', decryptError);
                  emitAuthFailure('no_encryption_key');
                  return;
                }
              }
              if (!isCurrentConnection()) return;
              // Update last event time for inactivity watchdog
              this.lastEventTime = Date.now();
              if (event.type === 'sessions' && Array.isArray(event.sessions)) {
                this.updateSessions(event.sessions, sourceScope);
              } else if (event.type === 'history_refresh') {
                this.requestRecentHistoryRefresh();
              } else if (event.type === 'session_event' && event.event) {
                this.handleGlobalSessionEvent(event.sessionId, event.event, event.employeeId);
              }
            } catch (error) {
              debugWarn('⚠️ [SSEManager] Failed to parse SSE event:', error);
            }
          }
        }
      } catch (error) {
        if (!isCurrentConnection()) return;
        const transientTunnelFailure = this.isTransientTunnelStreamFailure(error);
        if (controller.signal.aborted) {
          debugLog('🔌 [SSEManager] Connection aborted');
        } else if (!this.isClientActive()) {
          debugLog('⏸️ [SSEManager] Stream ended while client was inactive');
        } else if (this.isTransientStreamLoadFailure(error)) {
          debugWarn('⚠️ [SSEManager] Transient stream load failure, reconnecting...', error);
        } else {
          console.error('❌ [SSEManager] Stream error:', error);
        }
        this.isConnecting = false;
        if (this.isClientActive()) {
          this.scheduleReconnect({
            transientTunnel: transientTunnelFailure || this.isTransientStreamLoadFailure(error),
          });
        } else {
          this.updateConnectionState('disconnected');
        }
      } finally {
        clearTimeout(setupTimer);
      }
    };

    void connectToStream();
  }

  /**
   * Handle global session events broadcast via the active sessions stream.
   * Events like session_stop and tool lifecycle updates are sent here
   * so the frontend can update state without waiting for the next full snapshot.
   */
  private handleGlobalSessionEvent(
    sessionId: string | undefined,
    event: any,
    eventEmployeeId?: string
  ): void {
    if (!sessionId || !event?.type) {
      return;
    }
    if (sessionId.trim().toLowerCase() === 'hidden') {
      return;
    }

    const rawEventType = event.type as string;
    const eventType = rawEventType === 'tool_started' ? 'tool_start' : rawEventType;
    const normalizedEvent = eventType === rawEventType ? event : { ...event, type: eventType };
    debugLog(`📣 [SSEManager] Global session event: ${eventType} for session ${sessionId}`);
    if (eventType === 'task_chat_ready' || eventType === 'chat_attention') {
      const data = event.data;
      // Preserve the authenticated stream's session/agent identity; never accept a payload
      // that redirects attention to a different session than the authorized event envelope.
      if (
        typeof window !== 'undefined' &&
        eventEmployeeId &&
        data?.sessionId === sessionId &&
        data?.employeeId === eventEmployeeId
      ) {
        window.dispatchEvent(
          new CustomEvent('aglit:task-notification', {
            detail: {
              delivery: 'live',
              type: eventType === 'chat_attention' ? data.notificationType : 'task_chat_ready',
              title: data.title,
              imageUrl: data.imageAssetUri,
              body: data.body,
              createdAt: data.createdAt,
              data,
            },
          })
        );
      }
    }
    if (eventType === 'session_title_updated' || eventType === 'follow_up_suggestions_updated') {
      // Title/task creation is the first point where a new chat becomes durable and displayable.
      // Refresh the backend projection immediately instead of waiting for a later stop/tool event.
      this.requestRecentHistoryRefresh(true);
      if (event.taskListChanged === true) {
        const queryClient = (globalThis as any).__reactQueryClient;
        if (queryClient?.invalidateQueries) {
          void queryClient.invalidateQueries({ queryKey: ['tasks'] });
        }
      }
    }
    // If live stream events arrive via global channel, forward them for diagnostics
    if (eventType === 'live_stream_event' || eventType === 'live_stream_snapshot') {
      debugLog(
        `📡 [SSEManager] Live stream global event (${eventType}) for session ${sessionId} ` +
          `${event?.streamId ? `stream=${event.streamId}` : ''}`
      );
    }

    let session = this.sessions.get(sessionId);

    // Only live activity can create an entry before its first snapshot (e.g. voice).
    // Late title/message/tool receipts still hydrate history below, but cannot
    // recreate an active invocation after a complete snapshot removed it.
    const startsActivity = eventType === 'message_start' || eventType === 'text_delta' ||
      eventType === 'tool_start' || eventType === 'follow_up_received';
    if (!session && eventEmployeeId && startsActivity) {
      debugLog(
        `🆕 [SSEManager] Auto-creating session from global event: ${sessionId} (agent=${eventEmployeeId})`
      );
      session = {
        streamId: sessionId,
        employeeId: eventEmployeeId,
        sessionId,
        startTime: Date.now(),
        status: 'active',
        lastActivity: Date.now(),
      };
      this.sessions.set(sessionId, session);
      this.notifyListeners(true);
    }

    if (eventType === 'agent_learning_updated') {
      const updatedEmployeeId =
        typeof (event as any).employeeId === 'string' ? (event as any).employeeId : undefined;
      void useAgentStore.getState().refreshAgents({ force: true });
      if (typeof window !== 'undefined') {
        const queryClient = (window as any).__reactQueryClient;
        if (queryClient?.invalidateQueries) {
          queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
          if (updatedEmployeeId) {
            queryClient.invalidateQueries({
              queryKey: agentKeys.detail(updatedEmployeeId),
            });
          }
          queryClient.invalidateQueries({ queryKey: ['memories'] });
        }
      }
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      this.notifyListeners(true);
      return;
    }

    const hasSessionSubscription = sessionEventsManager.isSubscribed(sessionId);
    const resolveToolData = (
      payload: { data?: Record<string, unknown> | null } | null
    ): {
      toolData: Record<string, unknown> | null;
      toolArgs?: Record<string, unknown>;
      toolMeta?: Record<string, unknown>;
      toolName: string | null;
      toolAction?: string;
      executionId: string | null;
    } => {
      const toolData = payload?.data ?? null;
      const toolArgsCandidate =
        toolData && typeof toolData === 'object'
          ? ((toolData as { arguments?: Record<string, unknown> }).arguments ??
            (toolData as { args?: Record<string, unknown> }).args ??
            (toolData as { input?: Record<string, unknown> }).input ??
            (toolData as { parameters?: Record<string, unknown> }).parameters ??
            undefined)
          : undefined;
      const toolMetaCandidate =
        toolData && typeof toolData === 'object'
          ? (toolData as { metadata?: Record<string, unknown> }).metadata
          : undefined;
      const toolName =
        toolData && typeof toolData === 'object'
          ? ((
              toolData as {
                toolName?: string;
                name?: string;
                toolId?: string;
                tool_id?: string;
              }
            ).toolName ??
            (
              toolData as {
                toolName?: string;
                name?: string;
                toolId?: string;
                tool_id?: string;
              }
            ).name ??
            (
              toolData as {
                toolName?: string;
                name?: string;
                toolId?: string;
                tool_id?: string;
              }
            ).toolId ??
            (
              toolData as {
                toolName?: string;
                name?: string;
                toolId?: string;
                tool_id?: string;
              }
            ).tool_id ??
            null)
          : null;
      const toolAction =
        (toolArgsCandidate && typeof toolArgsCandidate === 'object'
          ? (toolArgsCandidate as { action?: string }).action
          : undefined) ??
        (toolData && typeof toolData === 'object'
          ? (toolData as { action?: string }).action
          : undefined) ??
        (toolMetaCandidate && typeof toolMetaCandidate === 'object'
          ? (toolMetaCandidate as { action?: string }).action
          : undefined);
      const executionIdRaw =
        toolData && typeof toolData === 'object'
          ? ((
              toolData as {
                id?: string;
                executionId?: string;
                toolExecutionId?: string;
              }
            ).id ??
            (
              toolData as {
                id?: string;
                executionId?: string;
                toolExecutionId?: string;
              }
            ).executionId ??
            (
              toolData as {
                id?: string;
                executionId?: string;
                toolExecutionId?: string;
              }
            ).toolExecutionId ??
            null)
          : null;
      const executionId =
        typeof executionIdRaw === 'string' && executionIdRaw.trim().length > 0
          ? executionIdRaw.trim()
          : null;
      return {
        toolData,
        toolArgs: toolArgsCandidate,
        toolMeta: toolMetaCandidate,
        toolName,
        toolAction,
        executionId,
      };
    };
    const resolveToolEventVisibility = (
      _resolvedToolEventData: ReturnType<typeof resolveToolData> | null
    ): {
      isHiddenToolEvent: boolean;
      isCrossAgentToolEvent: boolean;
    } => {
      const isHiddenToolEvent =
        false;
      const normalizedEventEmployeeId =
        typeof eventEmployeeId === 'string' && eventEmployeeId.trim().length > 0
          ? eventEmployeeId.trim()
          : null;
      const normalizedSessionEmployeeId =
        session && typeof session.employeeId === 'string' && session.employeeId.trim().length > 0
          ? session.employeeId.trim()
          : null;
      const isCrossAgentToolEvent =
        normalizedEventEmployeeId != null &&
        normalizedSessionEmployeeId != null &&
        normalizedEventEmployeeId !== normalizedSessionEmployeeId;
      return {
        isHiddenToolEvent,
        isCrossAgentToolEvent,
      };
    };

    if (eventType === 'tool_start' || eventType === 'message_start' || eventType === 'text_delta') {
      if (eventType !== 'tool_start') this.localPendingTurns.delete(sessionId);
      if (session) {
        let resolvedToolData: ReturnType<typeof resolveToolData> | null = null;
        const toolPayload =
          eventType === 'tool_start'
            ? (normalizedEvent as { data?: Record<string, unknown> | null })
            : null;
        const resolvedToolStartData =
          eventType === 'tool_start' ? (resolvedToolData ?? resolveToolData(toolPayload)) : null;
        if (resolvedToolStartData) {
          resolvedToolData = resolvedToolStartData;
        }
        const {
          isHiddenToolEvent: isHiddenToolStart,
          isCrossAgentToolEvent: isCrossAgentToolStart,
        } = resolveToolEventVisibility(resolvedToolStartData);
        const shouldPreserveStoppedStatusForToolStart =
          eventType === 'tool_start' &&
          session.status === 'stopped' &&
          (isHiddenToolStart || isCrossAgentToolStart);
        const isRequestClarificationStart =
          eventType === 'tool_start' &&
          resolvedToolStartData?.toolName === 'p1_system' &&
          resolvedToolStartData.toolAction === 'request_clarification';
        if (isRequestClarificationStart) {
          session.status = 'active';
          session.messageStreamActive = false;
          session.awaitingUserMessage = true;
          session.recentStopAt = undefined;
        } else if (shouldPreserveStoppedStatusForToolStart) {
          session.messageStreamActive = false;
          this.clearToolExecutionState(sessionId);
        } else if (eventType !== 'tool_start' && session.status !== 'active') {
          session.status = 'active';
        }
        session.lastActivity = Date.now();
        const shouldMarkStreaming = (() => {
          if (eventType === 'message_start' || eventType === 'text_delta') {
            return true;
          }
          if (eventType !== 'tool_start') {
            return false;
          }
          const { toolData, toolArgs, toolMeta, toolName, toolAction } =
            resolvedToolData ?? resolveToolData(toolPayload);
          const toolSource = typeof toolMeta?.source === 'string' ? toolMeta.source : null;
          const isUserInitiated = toolArgs?.__userInitiated === true || toolSource === 'user';
          const isHiddenFromConversation =
            false;
          const isPendingApproval = resolveIsPendingToolApproval({
            toolArgs,
            toolMeta,
            toolData: toolData ?? undefined,
          });
          const isRequestClarification =
            toolName === 'p1_system' && toolAction === 'request_clarification';
          const isRespondToUser = toolName === 'p1_system' && toolAction === 'respond_to_user';
          if (isPendingApproval) {
            return false;
          }
          if (shouldPreserveStoppedStatusForToolStart) {
            return false;
          }
          return (
            !isUserInitiated &&
            !isHiddenFromConversation &&
            !isRequestClarification &&
            !isRespondToUser
          );
        })();
        if (eventType === 'tool_start') {
          const toolPayload = normalizedEvent as {
            data?: Record<string, unknown> | null;
          };
          const { toolData, toolArgs, toolMeta, toolName, executionId } =
            resolvedToolData ?? resolveToolData(toolPayload);
          const isPendingApproval = resolveIsPendingToolApproval({
            toolArgs,
            toolMeta,
            toolData: toolData ?? undefined,
          });
          if (isPendingApproval) {
            session.hasPendingApproval = true;
            session.messageStreamActive = false;
            if (executionId) {
              const resolvedToolName =
                typeof toolName === 'string' && toolName.trim().length > 0 ? toolName : 'tool';
              const displayNameCandidate =
                (typeof toolData?.displayName === 'string' && toolData.displayName.trim()) ||
                (typeof toolMeta?.displayName === 'string' && toolMeta.displayName.trim()) ||
                resolvedToolName;
              const resolvedToolIdCandidate =
                (typeof toolMeta?.resolvedToolId === 'string' && toolMeta.resolvedToolId.trim()) ||
                (typeof toolMeta?.toolId === 'string' && toolMeta.toolId.trim()) ||
                resolvedToolName;
              const appIconCandidate =
                typeof toolMeta?.appIcon === 'string' ? toolMeta.appIcon : undefined;
              const appIdCandidate =
                typeof toolMeta?.appId === 'string' ? toolMeta.appId : undefined;
              const actionLabelCandidate =
                typeof toolMeta?.actionLabel === 'string' ? toolMeta.actionLabel : undefined;
              const reasonCandidate =
                typeof toolArgs?.x_aglit_ai_tool_reason === 'string'
                  ? toolArgs.x_aglit_ai_tool_reason
                  : undefined;
              const approvalRequestCandidate =
                typeof toolArgs?.x_aglit_ai_approval_request === 'string'
                  ? toolArgs.x_aglit_ai_approval_request
                  : undefined;

              session.pausedAction = {
                id: executionId,
                type: 'tool',
                status: 'pending',
                createdAt: new Date(),
                employeeId: session.employeeId || eventEmployeeId || 'root-agent',
                sessionId,
                tool: {
                  name: resolvedToolName,
                  presentation: createToolPresentation({
                    toolName: resolvedToolName,
                    resolvedToolId: resolvedToolIdCandidate,
                    displayName: displayNameCandidate,
                    actionLabel: actionLabelCandidate,
                    appIcon: appIconCandidate,
                    appId: appIdCandidate,
                  }),
                  arguments: toolArgs ?? {},
                  metadata: toolMeta ?? undefined,
                },
                ...(reasonCandidate ? { message: reasonCandidate } : {}),
                ...(approvalRequestCandidate ? { approvalRequest: approvalRequestCandidate } : {}),
              };
            } else {
              session.pausedAction = null;
            }
            this.clearToolExecutionState(sessionId);
          }
        }
        if (shouldMarkStreaming) {
          if (eventType === 'tool_start') {
            const toolPayload = normalizedEvent as {
              data?: Record<string, unknown> | null;
            };
            const { executionId } = resolveToolData(toolPayload);
            this.markToolExecutionStart(sessionId, executionId);
            this.syncToolExecutionState(session, sessionId);
          } else {
            session.messageStreamActive = true;
          }
        }
        if (this.isElectron && session.employeeId) {
          void sessionEventsManager.subscribeToBackgroundSession(sessionId, session.employeeId);
        }
        this.notifyListeners(true);
      }
      // The global stream is the recovery path when a per-session subscription is stale or
      // silently disconnected. Always forward tool lifecycle events; SessionEventsManager
      // deduplicates the identical event when both transports are healthy.
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      return;
    }

    if (eventType === 'tool_complete' || eventType === 'tool_error') {
      let shouldRefreshRecentHistory = false;
      if (session) {
        const toolPayload = normalizedEvent as {
          data?: Record<string, unknown> | null;
        };
        const resolvedToolCompletionData = resolveToolData(toolPayload);
        const { executionId } = resolvedToolCompletionData;
        const normalizedApprovalStatus =
          typeof resolvedToolCompletionData.toolMeta?.approvalStatus === 'string'
            ? resolvedToolCompletionData.toolMeta.approvalStatus.trim().toLowerCase()
            : '';
        const completionStillPendingApproval =
          normalizedApprovalStatus === 'pending' ||
          normalizedApprovalStatus === 'pending_approval' ||
          normalizedApprovalStatus === 'awaiting_approval';
        const resolvesPausedApproval =
          !completionStillPendingApproval &&
          executionId != null &&
          session.pausedAction?.status === 'pending' &&
          session.pausedAction.id === executionId;
        this.markToolExecutionEnd(sessionId, executionId);
        if (resolvesPausedApproval) {
          session.hasPendingApproval = false;
          if (session.pausedAction?.type === 'manual') {
            session.awaitingUserMessage = false;
          }
          session.pausedAction = null;
        }
        // Tool results only settle tool/approval state. Explicit session events end a turn;
        // follow_up_received resumes it. A reply tool result must never revive a finished chat.
        this.syncToolExecutionState(session, sessionId);
        session.lastActivity = Date.now();
        shouldRefreshRecentHistory =
          session.status !== 'active' &&
          session.messageStreamActive !== true &&
          session.toolExecutionActive !== true;
        this.notifyListeners(true);
      }
      if (shouldRefreshRecentHistory) {
        this.requestRecentHistoryRefresh(true);
        this.scheduleRecentHistoryFollowUpRefresh(true);
      }
      // See tool_start above: forwarding both transports is safe because injection is
      // signature-deduplicated and is necessary when the per-session stream is stale.
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      return;
    }

    if (eventType === 'follow_up_received' && session && session.employeeId === eventEmployeeId) {
      this.localPendingTurns.delete(sessionId);
      this.localStoppedSessions.delete(sessionId);
      this.recentlyEndedSessions.delete(sessionId);
      session.status = 'active';
      session.executionStatus = undefined;
      session.turnEnded = false;
      session.prewarm = false;
      session.awaitingUserMessage = false;
      if (session.pausedAction?.type === 'manual') {
        session.pausedAction = null;
        session.hasPendingApproval = false;
      }
      session.lastActivity = Date.now();
      if (this.isElectron && session.employeeId) {
        void sessionEventsManager.subscribeToBackgroundSession(sessionId, session.employeeId);
      }
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      this.notifyListeners(true);
    } else if (eventType === 'session_stop') {
      // Session stopped - keep it around so follow-up tools can still update the UI
      if (session) {
        const stoppedAt = Date.now();
        session.status = 'stopped';
        session.messageStreamActive = false;
        session.turnEnded = true;
        session.hasPendingApproval = false;
        session.pausedAction = null;
        session.awaitingUserMessage = false;
        session.recentStopAt = stoppedAt;
        session.lastActivity = stoppedAt;
        this.clearToolExecutionState(sessionId);
        this.markSessionEnded(sessionId);
        debugLog(`🛑 [SSEManager] Session ${sessionId} stopped via global event`);
        if (this.isElectron && !hasSessionSubscription && session.employeeId) {
          void sessionEventsManager.subscribeToBackgroundSession(sessionId, session.employeeId);
        }
      }
      if (!hasSessionSubscription) {
        sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      }
      // Notify with immediate=true to bypass debounce for stop events
      this.notifyListeners(true);
    } else if (eventType === 'session_finalized') {
      this.localPendingTurns.delete(sessionId);
      // Session finalized but kept alive for follow-ups (prewarm/continuous sessions)
      if (session) {
        session.lastActivity = Date.now();
        session.messageStreamActive = false;
        session.hasPendingApproval = false;
        session.pausedAction = null;
        session.status = 'stopped';
        session.awaitingUserMessage = false;
        session.turnEnded = true;
        session.recentStopAt = undefined;
        this.clearToolExecutionState(sessionId);
        if (this.isElectron && !hasSessionSubscription && session.employeeId) {
          void sessionEventsManager.subscribeToBackgroundSession(sessionId, session.employeeId);
        }
      }
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      this.notifyListeners(true);
    } else if (eventType === 'message_added') {
      // Final assistant/user messages are recovery-critical. A stale per-session
      // SSE subscription flag must not prevent the active-session stream from
      // hydrating the visible conversation.
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      this.notifyListeners(true);
    } else if (eventType === 'remote_camera_request') {
      // Camera requests must be resilient to per-session SSE reconnect races.
      // Always forward from global stream so the UI can show permission prompts.
      if (session) {
        session.lastActivity = Date.now();
      }
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
      this.notifyListeners(true);
    } else if (!hasSessionSubscription) {
      // Forward other events only if no per-session SSE subscription exists.
      sessionEventsManager.injectEvent(sessionId, normalizedEvent);
    }
  }

  /**
   * Update sessions from backend SSE event.
   * Reconcile authoritative provider snapshots with explicit local send/stop transitions.
   */
  private getSnapshotScope(): string {
    const scope = useRemoteScopeStore.getState();
    return JSON.stringify([scope.enabled, scope.deviceId ?? scope.activeContext?.deviceId ?? null]);
  }

  private updateSessions(
    snapshots: ActiveSessionSnapshot[],
    sourceScope = this.getSnapshotScope()
  ): void {
    // Debug logging - only log counts to avoid performance overhead with large sets
    debugLog(
      `📊 [SSEManager] updateSessions: ${snapshots.length} snapshots, ${this.localStoppedSessions.size} local stopped`
    );

    // Track previous sessions to detect new/removed/changed ones
    const previousSessions = new Map(this.sessions);
    const currentSessionIds = new Set<string>();
    let hasStopOrEndTransition = false;

    // Only an explicit local send may bridge a stale/absent provider snapshot. The bound
    // recovers missed confirmations; ordinary tool activity never creates this override.
    // A large file can take longer than that to reach the computer; its own request reports failure.
    if (!largeUploadInFlight()) for (const [sessionId, pending] of this.localPendingTurns) {
      if (Date.now() - pending.startedAt >= 180_000) this.localPendingTurns.delete(sessionId);
    }

    // The backend emits the complete set of active provider invocations in every `sessions`
    // event. Treat that snapshot as authoritative so a missed terminal event cannot leave a
    // conversation permanently active in the client.

    for (const snapshot of snapshots) {
      const sessionId = snapshot.sessionId ?? snapshot.streamId;
      const normalizedSessionId =
        typeof sessionId === 'string' ? sessionId.trim().toLowerCase() : '';
      if (!normalizedSessionId || normalizedSessionId === 'hidden') {
        continue;
      }

      // Normalize 'completed' to 'ended' for backward compatibility with old persisted data
      // Cast to string to allow comparison with legacy 'completed' status that might exist in runtime data
      const normalizedStatus =
        (snapshot.status as string) === 'completed'
          ? 'ended'
          : snapshot.status === 'starting'
            ? 'active'
            : snapshot.status;

      const pendingTurn = this.localPendingTurns.get(sessionId);
      if (pendingTurn) {
        const previous = previousSessions.get(sessionId);
        const confirmsNewTurn =
          normalizedStatus === 'active' &&
          snapshot.prewarm !== true &&
          snapshot.awaitingUserMessage !== true &&
          snapshot.employeeId === previous?.employeeId &&
          (snapshot.streamId !== previous?.streamId ||
            (snapshot.lastActivity ?? 0) >= pendingTurn.startedAt);
        if (!confirmsNewTurn) {
          currentSessionIds.add(sessionId);
          continue;
        }
        this.localPendingTurns.delete(sessionId);
      }

      // Check for local stop override - ignore stale active snapshots for user-stopped sessions
      if (this.localStoppedSessions.has(sessionId)) {
        const isSnapshotActive = !normalizedStatus || normalizedStatus === 'active';
        if (isSnapshotActive) {
          const localStop = this.localStoppedSessions.get(sessionId);
          const sameAgent =
            !localStop?.employeeId ||
            !snapshot.employeeId ||
            localStop.employeeId.trim() === snapshot.employeeId.trim();

          // A provider that ignored termination can keep advancing lastActivity. That is not a
          // resume signal: accepting it revives a user-stopped chat and lets output continue
          // after the Stop button has disappeared. Only an explicit follow-up (handled by
          // follow_up_received) or a new provider stream may clear this tombstone.
          const previousStreamId = this.sessions.get(sessionId)?.streamId;
          const hasNewStream =
            Boolean(snapshot.streamId) &&
            Boolean(previousStreamId) &&
            snapshot.streamId !== previousStreamId;

          if (!sameAgent || !hasNewStream) {
            debugLog(
              `👻 [SSEManager] Ignoring active snapshot due to local stop override: ${sessionId}`
            );
            continue;
          }

          debugLog(
            `✅ [SSEManager] Clearing local stop override for replacement stream: ${sessionId}`
          );
          this.localStoppedSessions.delete(sessionId);
        }
        // Backend confirmed stop/end - clear the override
        if (normalizedStatus === 'stopped' || normalizedStatus === 'ended') {
          debugLog(`✅ [SSEManager] Backend confirmed stop, clearing local override: ${sessionId}`);
          this.localStoppedSessions.delete(sessionId);
        }
      }

      // Fix: Check for stale active snapshots
      // If we already marked this session as stopped/ended locally (e.g. via event),
      // but the snapshot still says it's active/running with the SAME streamId,
      // then the snapshot is stale and should be ignored to prevent zombie revival.
      const previousSession = previousSessions.get(sessionId);
      const streamIdChanged =
        Boolean(previousSession?.streamId) &&
        Boolean(snapshot.streamId) &&
        previousSession?.streamId !== snapshot.streamId;
      if (
        previousSession &&
        (previousSession.status === 'ended' || previousSession.status === 'stopped')
      ) {
        const isSnapshotActive = !normalizedStatus || normalizedStatus === 'active';
        if (isSnapshotActive && snapshot.streamId === previousSession.streamId) {
          debugLog(
            `👻 [SSEManager] Ignoring stale active snapshot for locally stopped session: ${sessionId}`
          );
          continue;
        }
        if (
          isSnapshotActive &&
          previousSession.employeeId &&
          snapshot.employeeId &&
          previousSession.employeeId !== snapshot.employeeId
        ) {
          debugLog(
            `👻 [SSEManager] Ignoring cross-agent active snapshot for stopped session: ${sessionId} (${previousSession.employeeId} -> ${snapshot.employeeId})`
          );
          continue;
        }
      }

      currentSessionIds.add(sessionId);
      if (this.recentlyEndedSessions.has(sessionId)) {
        this.recentlyEndedSessions.delete(sessionId);
      }

      if (normalizedStatus === 'ended') {
        debugLog(`🛑 [SSEManager] Filtering ended session from active map:`, {
          sessionId,
          status: normalizedStatus,
        });
        sessionEventsManager.unsubscribeFromSession(sessionId, { preserveRetained: true });
        this.sessions.delete(sessionId);
        this.markSessionEnded(sessionId);
        hasStopOrEndTransition = true;
        currentSessionIds.delete(sessionId);
        continue;
      }

      if (streamIdChanged) {
        this.clearToolExecutionState(sessionId);
      }

      const isStopped = normalizedStatus === 'stopped';
      const session: ActiveSession = {
        sourceScope,
        streamId: snapshot.streamId,
        employeeId: snapshot.employeeId,
        sessionId: snapshot.sessionId,
        startTime: snapshot.startTime,
        // Don't default to 'active' - only set as active if explicitly marked.
        // This prevents flash of stop button when loading sessions with undefined status.
        status: normalizedStatus,
        executionStatus: snapshot.executionStatus,
        lastActivity: snapshot.lastActivity ?? Date.now(),
        recentStopAt: normalizedStatus === 'stopped' ? Date.now() : previousSession?.recentStopAt,
        agentName: snapshot.agentName,
        title: snapshot.title,
        provider: snapshot.provider,
        providerProcessAlive: snapshot.providerProcessAlive,
        turnEnded: isStopped,
        hasPendingApproval: !isStopped && (snapshot.hasPendingApproval ?? false),
        pausedAction: isStopped ? null : (snapshot.pausedAction ?? null),
        prewarm: snapshot.prewarm ?? false,
        awaitingUserMessage: snapshot.awaitingUserMessage ?? false,
        recentPreviewFramePath: snapshot.recentPreviewFramePath ?? null,
        previewFramePath: snapshot.previewFramePath ?? null,
        screenshotPath: snapshot.screenshotPath ?? null,
      };
      if (session.hasPendingApproval) {
        session.messageStreamActive = false;
        this.clearToolExecutionState(sessionId);
      }
      if (
        !streamIdChanged &&
        normalizedStatus === 'active' &&
        previousSession?.messageStreamActive
      ) {
        session.messageStreamActive = true;
      }
      this.syncToolExecutionState(session, sessionId);
      this.sessions.set(sessionId, session);

      if (normalizedStatus === 'stopped') {
        session.messageStreamActive = false;
        session.hasPendingApproval = false;
        session.pausedAction = null;
        session.awaitingUserMessage = snapshot.awaitingUserMessage ?? false;
        this.clearToolExecutionState(sessionId);
        hasStopOrEndTransition = true;
      }
      if (normalizedStatus === 'active') {
        session.recentStopAt = undefined;
      }

      // Handle new sessions - subscribe to events and trigger immediate UI update
      if (!previousSession && snapshot.employeeId) {
        debugLog(`🆕 [SSEManager] New session detected, subscribing to events:`, {
          sessionId,
          employeeId: snapshot.employeeId,
          streamId: snapshot.streamId,
          status: snapshot.status,
        });
        // Desktop keeps background per-session streams for native notifications and overlays.
        // Browser/mobile surfaces consume the single active-sessions stream and let the visible
        // chat own its dedicated session stream. Auto-subscribing every active task here creates
        // unbounded remote SSE fan-out and delays the selected conversation under task load.
        if (this.isElectron) {
          void sessionEventsManager.subscribeToBackgroundSession(sessionId, snapshot.employeeId);
        }
        this.requestRecentHistoryRefresh();
        // Trigger immediate UI update so stop button shows up right away on Safari/iOS
        // Mark as new session so notifyListeners bypasses debounce
        hasStopOrEndTransition = true;
      }
      // Handle status transitions - unsubscribe when session completes/stops
      else if (previousSession && previousSession.status !== session.status) {
        // Session restarted after ending (e.g., follow-up message after completion)
        if (
          (previousSession.status === 'ended' || previousSession.status === 'stopped') &&
          session.status === 'active' &&
          snapshot.employeeId &&
          this.isElectron
        ) {
          debugLog(`🔄 [SSEManager] Session restarted after ending, re-subscribing: ${sessionId}`);
          void sessionEventsManager.subscribeToBackgroundSession(sessionId, snapshot.employeeId);
        }
        debugLog(
          `🔄 [SSEManager] Status transition detected for ${sessionId}: ${previousSession.status} → ${session.status}`
        );
        // Unsubscribe from ended/stopped sessions
        if (session.status === 'ended') {
          debugLog(
            `🛑 [SSEManager] Session ${sessionId} stopped/ended, will trigger immediate UI update`
          );
          sessionEventsManager.unsubscribeFromSession(sessionId, { preserveRetained: true });
          this.markSessionEnded(sessionId);
          hasStopOrEndTransition = true;
          this.requestRecentHistoryRefresh();
        }
      }
    }

    for (const [sessionId, previousSession] of previousSessions) {
      if (previousSession.sourceScope && previousSession.sourceScope !== sourceScope) continue;
      if (this.localPendingTurns.has(sessionId)) continue;
      if (!currentSessionIds.has(sessionId)) {
        debugLog(`🛑 [SSEManager] Removing session absent from active snapshot: ${sessionId}`);
        // The active snapshot may precede the final message on the session stream.
        sessionEventsManager.unsubscribeFromSession(sessionId, { preserveRetained: true });
        this.sessions.delete(sessionId);
        this.clearToolExecutionState(sessionId);
        this.markSessionEnded(sessionId);
        hasStopOrEndTransition = true;
      }
    }

    // Notify all subscribers - use immediate notification if any sessions stopped/ended
    this.notifyListeners(hasStopOrEndTransition);
  }

  /**
   * Handle session events to track messageStreamActive state
   */
  private handleSessionEvent(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    const events = sessionEventsManager.getSessionEvents(sessionId);
    if (events.length === 0) {
      return;
    }

    // Get the most recent event
    const lastEvent = events[events.length - 1];

    // Stop is a user-owned lifecycle boundary. A provider that has not exited yet may still
    // flush text or tool events; those events must not revive the chat. Only an explicit
    // follow-up is allowed to start it again.
    if (
      this.localStoppedSessions.has(sessionId) &&
      lastEvent.type !== 'follow_up_received' &&
      lastEvent.type !== 'session_finalized' &&
      lastEvent.type !== 'session_stop'
    ) {
      return;
    }

    // Track message streaming state
    if (lastEvent.type === 'message_start' || lastEvent.type === 'text_delta') {
      // Model started generating a new message
      let changed = false;
      if (!session.messageStreamActive) {
        session.messageStreamActive = true;
        changed = true;
      }
      if (session.status !== 'active') {
        session.status = 'active';
        changed = true;
      }
      if (changed) {
        this.notifyListeners();
      }
    } else if (lastEvent.type === 'message_stream_end') {
      // Model finished generating (explicit end event from backend)
      if (session.messageStreamActive) {
        session.messageStreamActive = false;
        this.notifyListeners();
      }
    } else if (lastEvent.type === 'follow_up_received') {
      this.localPendingTurns.delete(sessionId);
      this.recentlyEndedSessions.delete(sessionId);
      this.localStoppedSessions.delete(sessionId);
      session.awaitingUserMessage = false;
      if (session.pausedAction?.type === 'manual') {
        session.pausedAction = null;
        session.hasPendingApproval = false;
      }
      session.status = 'active';
      session.executionStatus = undefined;
      session.turnEnded = false;
      session.prewarm = false;
      session.lastActivity = Date.now();
      this.notifyListeners();
    } else if (lastEvent.type === 'session_finalized') {
      this.localPendingTurns.delete(sessionId);
      session.turnEnded = true;
      const stoppedAt = Date.now();
      this.localStoppedSessions.set(sessionId, {
        employeeId: session.employeeId,
        stoppedAt,
      });
      let changed = false;
      session.lastActivity = stoppedAt;
      if (session.messageStreamActive) {
        session.messageStreamActive = false;
        changed = true;
      }
      if (session.hasPendingApproval) {
        session.hasPendingApproval = false;
        changed = true;
      }
      if (session.pausedAction) {
        session.pausedAction = null;
        changed = true;
      }
      if (session.awaitingUserMessage) {
        session.awaitingUserMessage = false;
        changed = true;
      }
      if (session.status !== 'stopped') {
        session.status = 'stopped';
        session.recentStopAt = undefined;
        changed = true;
      }
      if (changed) {
        this.notifyListeners(true);
      }
    } else if (lastEvent.type === 'stopped' || lastEvent.type === 'session_stop') {
      session.turnEnded = true;
      const stoppedAt = Date.now();
      this.localStoppedSessions.set(sessionId, {
        employeeId: session.employeeId,
        stoppedAt,
      });
      // Session stopped - keep session available for follow-up updates
      let changed = false;
      session.lastActivity = stoppedAt;
      if (session.messageStreamActive) {
        session.messageStreamActive = false;
        changed = true;
      }
      if (session.hasPendingApproval) {
        session.hasPendingApproval = false;
        changed = true;
      }
      if (session.pausedAction) {
        session.pausedAction = null;
        changed = true;
      }
      if (session.awaitingUserMessage) {
        session.awaitingUserMessage = false;
        changed = true;
      }
      if (session.status !== 'stopped') {
        session.status = 'stopped';
        changed = true;
      }
      if (changed) {
        // IMMEDIATE notification for stop events - no debouncing
        this.notifyListeners(true);
      }
    } else if (lastEvent.type === 'session_end' || lastEvent.type === 'ended') {
      session.turnEnded = true;
      // Session ended (success) - update status and unsubscribe
      let changed = false;
      session.lastActivity = Date.now();
      if (session.messageStreamActive) {
        session.messageStreamActive = false;
        changed = true;
      }
      if (session.hasPendingApproval) {
        session.hasPendingApproval = false;
        changed = true;
      }
      if (session.pausedAction) {
        session.pausedAction = null;
        changed = true;
      }
      if (session.awaitingUserMessage) {
        session.awaitingUserMessage = false;
        changed = true;
      }
      this.clearToolExecutionState(sessionId);
      if (session.status !== 'ended') {
        session.status = 'ended';
        changed = true;
        // A visible conversation still owns final-message delivery and history reconciliation.
        sessionEventsManager.unsubscribeFromSession(sessionId, { preserveRetained: true });
      }
      if (changed) {
        // IMMEDIATE notification for end events - no debouncing
        this.notifyListeners(true);
      }
    }
    // NOTE: Tool events are handled in the global stream path. Per-session events
    // should not override streaming state to avoid conflicting signals.
  }

  /**
   * Notify all listeners that data has changed
   * @param immediate - Skip 16ms debounce for critical events (stop/end/new sessions)
   * @param newSessionId - If provided, marks this as a brand new session notification
   */
  private notifyListeners(immediate: boolean = false, newSessionId?: string): void {
    // Bypass debounce for new sessions so UI shows "thinking" state immediately
    const shouldBypassDebounce = immediate || Boolean(newSessionId);

    for (const listener of this.listeners) {
      try {
        listener(shouldBypassDebounce);
      } catch (error) {
        debugWarn('⚠️ [SSEManager] Listener error:', error);
      }
    }
  }

  /**
   * Force notify all listeners to refresh their state from current data.
   * Useful when reopening a dialog to ensure latest session status is shown.
   */
  forceRefresh(): void {
    this.notifyListeners(true);
  }

  forceReconnectForScopeChange(preserveSessions = false): void {
    if (!preserveSessions) {
      this.localPendingTurns.clear();
      this.sessions.clear();
      this.recentlyEndedSessions.clear();
      this.localStoppedSessions.clear();
      this.notifyListeners(true);
    }
    this.forceReconnect();
  }

  private resetRetryState(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.recentHistoryFollowUpTimer !== null) {
      clearTimeout(this.recentHistoryFollowUpTimer);
      this.recentHistoryFollowUpTimer = null;
    }
    this.retryAttempt = 0;
  }

  private scheduleReconnect(options?: { transientTunnel?: boolean }): void {
    if (this.listeners.size === 0) {
      this.updateConnectionState('disconnected');
      return;
    }

    if (!this.isClientActive()) {
      this.updateConnectionState('disconnected');
      return;
    }

    if (this.retryTimer !== null) {
      return;
    }

    const transientTunnelDelay =
      TRANSIENT_TUNNEL_RECONNECT_DELAYS_MS[
        Math.min(this.retryAttempt, TRANSIENT_TUNNEL_RECONNECT_DELAYS_MS.length - 1)
      ];
    const backoffDelay = options?.transientTunnel
      ? transientTunnelDelay
      : Math.min(this.MAX_RETRY_DELAY_MS, this.MIN_RETRY_DELAY_MS * Math.pow(2, this.retryAttempt));
    // Dev only: a dev backend flip ends every stream at once. Reconnect the first time
    // almost immediately, and jitter every attempt so open pages do not reconnect in step.
    const delay = import.meta.env.DEV
      ? Math.round((this.retryAttempt === 0 ? 300 : backoffDelay) * (0.5 + Math.random()))
      : backoffDelay;
    this.retryAttempt = Math.min(this.retryAttempt + 1, 6);
    this.updateConnectionState('reconnecting');

    debugWarn(
      options?.transientTunnel
        ? `⚠️ [SSEManager] Retrying connection after tunnel failure in ${delay}ms`
        : `⚠️ [SSEManager] Retrying connection in ${delay}ms`
    );

    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.listeners.size === 0) {
        this.updateConnectionState('disconnected');
        return;
      }
      this.connect();
    }, delay);
  }

  /**
   * Disconnect from SSE stream
   */
  private disconnect(): void {
    debugLog('🔌 [SSEManager] Disconnecting...');

    this.stopInactivityWatchdog();

    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryAttempt = 0;

    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    if (this.electronUnsubscribe) {
      this.electronUnsubscribe();
      this.electronUnsubscribe = null;
    }

    this.isConnecting = false;
    this.updateConnectionState('disconnected');
  }

  /**
   * Trigger a refresh of the recent conversations cache so recents pick up changes quickly.
   */
  private requestRecentHistoryRefresh(forceBackendRefresh: boolean = false): void {
    if (typeof window === 'undefined') {
      return;
    }
    if (isRemoteDeviceOnlySurfaceRoutePath(window.location.pathname)) {
      return;
    }
    if (this.recentHistoryRefreshTimer) {
      return;
    }
    const useIdleCallback = typeof window.requestIdleCallback === 'function';
    const schedule = (callback: () => void): number => {
      if (useIdleCallback) {
        return window.requestIdleCallback(callback, {
          timeout: 800,
        }) as unknown as number;
      }
      return window.setTimeout(callback, 800);
    };
    this.recentHistoryRefreshTimer = schedule(() => {
      this.recentHistoryRefreshTimer = null;
      try {
        const historyStore = useSessionHistoryStore.getState();
        if (forceBackendRefresh) {
          void historyStore.refreshHistory();
        } else {
          void historyStore.loadRecentConversations(undefined, undefined, undefined, {
            force: true,
          });
        }
      } catch (error) {
        debugWarn('⚠️ [SSEManager] Failed to refresh recent conversations:', error);
      }
    }); // Debounced + idle to avoid UI stalls during frequent events
  }

  /**
   * Schedule one trailing refresh after tool events to catch late filesystem flushes.
   * Tool completion can be emitted slightly before conversation.jsonl append settles.
   */
  private scheduleRecentHistoryFollowUpRefresh(forceBackendRefresh: boolean = false): void {
    if (typeof window === 'undefined') {
      return;
    }
    if (this.recentHistoryFollowUpTimer !== null) {
      return;
    }
    this.recentHistoryFollowUpTimer = window.setTimeout(() => {
      this.recentHistoryFollowUpTimer = null;
      this.requestRecentHistoryRefresh(forceBackendRefresh);
    }, 2000);
  }
}

// Export singleton instance
export const sseSubscriptionManager = new SSESubscriptionManager();
