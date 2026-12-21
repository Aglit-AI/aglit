import type { LiveStream } from '@aglit-ai/types';
import { deviceFetch } from '../../api/device-channel';
import {isCustomerHostGuestView} from '../../api/customer-host-transport';
import { mobileNativeRuntimeBridge } from '../../api/private-native-runtime';
import { isMobileAppBackgrounded, subscribeMobileAppBackground } from '../../utils/mobileAppLifecycle';
import {
  runtimeAPI,
  getRuntimeAPI,
  type RuntimeEncryptedPayloadEnvelope,
} from '../../api/runtime-api';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';
import analyticsService from '../../analytics';
import { getPublicChatAuthSessionId, isRemoteAccessPagePath } from '../../config/api';
import { isRemoteDeviceOnlySurfaceRoutePath } from '../../config/remote-route-paths';
import { getRemoteRuntime, isUserRemoteRuntime } from '../../config/remote-runtime';
import { AsyncSubscriptionClaims } from './asyncSubscriptionClaims';
import { scheduleSessionNotification } from './sessionNotificationThrottle';
import { invalidateChatReads } from '../../api/chatReadCache';
import {
  hasConnectionStateChanged,
  snapshotConnectionStateListeners,
} from './sessionConnectionStateDispatch';

const shouldEnableSessionEventsDebugLogging = (): boolean => {
  if (typeof window !== 'undefined') {
    try {
      if ((window as unknown as Record<string, unknown>).__AGLIT_DEBUG_SESSION_EVENTS__ === true) {
        return true;
      }
      const stored = window.localStorage?.getItem('aglit.debugSessionEvents');
      if (stored === '1') {
        return true;
      }
    } catch {
      /* ignore */
    }
  }
  const envFlag =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_ENABLE_SESSION_EVENTS_DEBUG !== 'undefined' &&
    import.meta.env.VITE_ENABLE_SESSION_EVENTS_DEBUG === 'true';
  return envFlag;
};

const isSessionEventsDebugLoggingEnabled = shouldEnableSessionEventsDebugLogging();

const sessionEventsDebugLog = (...args: unknown[]): void => {
  if (isSessionEventsDebugLoggingEnabled) {
    console.log(...args);
  }
};

const sessionEventsDebugWarn = (...args: unknown[]): void => {
  if (isSessionEventsDebugLoggingEnabled) {
    console.warn(...args);
  }
};

const ENABLE_SESSION_EVENTS_DEBUG_LOGS = isSessionEventsDebugLoggingEnabled;
const ENABLE_TERMINAL_EVENT_LOGS = false;

const TERMINAL_EVENT_TOKENS = ['terminal_stream', 'terminal'];
const FATAL_SESSION_ERROR_TOKENS = [
  'no active session',
  'session id is required',
  'session not found',
];
import { finishChatTiming } from '../../utils/operationsTiming';

const PROVIDER_ERROR_EVENT_TYPES = new Set(['provider_error', 'provider_quota_exceeded']);

// Reconnection configuration
const MIN_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 30000;
const MAX_RETRY_ATTEMPTS = 10;
const REMOTE_MAX_RETRY_ATTEMPTS = 120;
const HIDDEN_BROWSER_STREAM_GRACE_MS = 30000;
// The server sends a comment every 30 seconds; allow two missed keepalives.
const STREAM_INACTIVITY_MS = 90000;
// Placeholder left in place of a live_stream_snapshot once a newer snapshot arrives.
export const SUPERSEDED_LIVE_STREAM_SNAPSHOT_TYPE = 'live_stream_snapshot_superseded';
const STREAM_WATCHDOG_INTERVAL_MS = 5000;

const isTerminalEvent = (event: any): boolean => {
  if (!event || typeof event !== 'object') {
    return false;
  }

  const type = typeof event.type === 'string' ? event.type.toLowerCase() : '';
  if (TERMINAL_EVENT_TOKENS.some(token => type.includes(token))) {
    return true;
  }

  const nested = event.event ?? event.data ?? null;
  const streamType =
    typeof nested?.streamType === 'string' ? nested.streamType.toLowerCase() : undefined;
  if (streamType === 'terminal') {
    return true;
  }

  const streamIdRaw =
    (typeof nested?.streamId === 'string' && nested.streamId) ||
    (typeof event.streamId === 'string' && event.streamId) ||
    undefined;

  if (!streamIdRaw) {
    return false;
  }

  const streamId = streamIdRaw.toLowerCase();
  return streamId.startsWith('terminal') || streamId.includes(':terminal');
};

const logTerminalEventSummary = (sessionId: string, eventCount: number, event: any): void => {
  const nested = event.event ?? event.data ?? {};
  const frame =
    typeof nested.frame === 'string'
      ? nested.frame
      : typeof event.frame === 'string'
        ? event.frame
        : '';
  const payloadLength = frame ? frame.length : 0;
  const streamId =
    (typeof nested.streamId === 'string' && nested.streamId) ||
    (typeof event.streamId === 'string' && event.streamId) ||
    undefined;
  const status = typeof nested.status === 'string' ? nested.status : event.status;

  console.log('📟 [SessionEventsManager] Terminal event', {
    sessionId,
    eventCount,
    type: event.type,
    streamId,
    payloadLength,
    status,
  });
};

/**
 * SessionEvent represents any event from a running session
 * (messages, tool executions, stream events, etc.)
 */
type SessionEvent = Record<string, unknown>;

/**
 * SessionEventsStore holds all events for a specific session
 */
export type SessionEventScope = { deviceId: string };

interface SessionEventsStore {
  scope?: SessionEventScope;
  sessionId: string;
  employeeId: string;
  events: SessionEvent[];
  liveStreamSnapshot?: { connectionId: number; streams: Record<string, LiveStream> };
  eventCursor: number;
  transportCursor?: string;
  /** The live stream resumed from transportCursor, so the device replays what was missed. */
  resumed?: boolean;
  lastEventTime: number;
  lastStreamActivityTime: number;
  connectionState: 'connecting' | 'connected' | 'disconnected' | 'reconnecting';
  retryAttempt: number;
  reconnectAfterTerminalEvent?: boolean;
}

const getEventErrorMessage = (event: SessionEvent | undefined): string | null => {
  if (!event || typeof event !== 'object') {
    return null;
  }
  const rawError =
    (event as { error?: unknown }).error ?? (event as { message?: unknown }).message ?? null;
  if (typeof rawError !== 'string') {
    return null;
  }
  const trimmed = rawError.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isFatalSessionErrorEvent = (event: SessionEvent | undefined): boolean => {
  if (!event || typeof event !== 'object') {
    return false;
  }
  const type = (event as { type?: unknown }).type;
  if (typeof type !== 'string') {
    return false;
  }
  const normalizedType = type.trim().toLowerCase();
  const isProviderEvent = PROVIDER_ERROR_EVENT_TYPES.has(normalizedType);
  if (!isProviderEvent && normalizedType !== 'error') {
    return false;
  }
  const message = getEventErrorMessage(event);
  if (!message && !isProviderEvent) {
    return false;
  }
  if (isProviderEvent && !message) {
    return true;
  }
  const normalized = (message ?? '').toLowerCase();
  return FATAL_SESSION_ERROR_TOKENS.some(token => normalized.includes(token)) || isProviderEvent;
};

const isBenignSessionStreamError = (error: unknown): boolean => {
  if (!error) {
    return false;
  }
  // A restarting/unreachable origin is recoverable through the existing bounded
  // reconnect loop, just like the global sessions stream. Do not turn each retry
  // into a fatal native-WebView overlay or treat it as lost authorization.
  if (typeof error === 'object' && (error as { code?: unknown }).code === 'REMOTE_CHANNEL_INCOMPLETE') return true;
  const status = typeof error === 'object' ? (error as { status?: unknown }).status : undefined;
  if (typeof status === 'number' && [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530].includes(status)) return true;
  if (error instanceof DOMException) {
    return error.name === 'AbortError';
  }
  const message =
    error instanceof Error
      ? error.message.trim().toLowerCase()
      : typeof error === 'string'
        ? error.trim().toLowerCase()
        : '';
  if (!message) {
    return false;
  }
  return (
    message === 'native_crypto_stale_key_handle' ||
    message === 'failed to fetch' ||
    message === 'load failed' ||
    message.includes('networkerror') ||
    message.includes('network error') ||
    message.includes('the network connection was lost')
  );
};

const isRemoteSessionEventsContext = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return isRemoteAccessPagePath(window.location.pathname) || getRemoteRuntime().enabled;
};

/**
 * SessionEventsManager maintains SSE connections to all active sessions
 * and stores their events in memory for real-time UI updates.
 *
 * This ensures that events are never lost, even when dialogs are closed.
 */
class SessionEventsManager {
  private sessions: Map<string, SessionEventsStore> = new Map();
  private liveSnapshotConnectionId = 0;
  private subscriptions: Map<string, AbortController> = new Map();
  private pendingSubscriptions = new AsyncSubscriptionClaims();
  private electronUnsubscribes: Map<string, () => void> = new Map();
  private listeners: Set<(sessionId: string) => void> = new Set();
  private connectionStateListeners: Set<
    (sessionId: string, state: SessionEventsStore['connectionState']) => void
  > = new Set();
  private isElectron = false;
  private notifyTimers: Map<string, number> = new Map();
  private retryTimers: Map<string, number> = new Map();
  private browserStreamsPaused = false;
  private pausedBrowserStreams = new Map<string, string>();
  private blockedHttpSessions = new Set<string>();
  private streamWatchdogTimers: Map<string, number> = new Map();
  private readonly NOTIFY_THROTTLE_MS = 50; // Throttle notifications to max 20/sec per session (reduced from 100ms)
  private readonly MAX_EVENTS_PER_SESSION = 2500;
  private recentHistoryRefreshTimer: number | null = null;
  private recentEventSignatures: Map<string, { order: string[]; set: Set<string> }> = new Map();
  private primedPublicSessions: Set<string> = new Set();

  constructor() {
    this.isElectron = typeof window !== 'undefined' && Boolean((window as any).electronAPI);
    if (typeof document !== 'undefined' && !this.isElectron) {
      let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
      const onVisibilityChange = () => {
        clearTimeout(hiddenTimer);
        // The OS suspends a backgrounded mobile app within seconds, so the grace
        // timer below would never fire there. Release its streams right away.
        if (isMobileAppBackgrounded()) {
          this.pauseHiddenBrowserStreams();
          return;
        }
        if (document.visibilityState === 'hidden') {
          hiddenTimer = setTimeout(() => this.pauseHiddenBrowserStreams(), HIDDEN_BROWSER_STREAM_GRACE_MS);
          return;
        }

        this.browserStreamsPaused = false;
        for (const [sessionId, employeeId] of this.pausedBrowserStreams) {
          this.scheduleReconnect(sessionId, employeeId);
        }
        this.pausedBrowserStreams.clear();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      subscribeMobileAppBackground(onVisibilityChange);
      onVisibilityChange();
    }
  }

  private pauseHiddenBrowserStreams(): void {
    // Native clients have their own lifecycle and can have a different visibility state.
    if ((document.visibilityState !== 'hidden' && !isMobileAppBackgrounded()) || mobileNativeRuntimeBridge()
      || !isRemoteSessionEventsContext()) return;
    this.browserStreamsPaused = true;
    for (const sessionId of this.subscriptions.keys()) {
      const employeeId = this.sessions.get(sessionId)?.employeeId;
      if (!employeeId) continue;
      this.pausedBrowserStreams.set(sessionId, employeeId);
      this.unsubscribeFromStream(sessionId);
      this.updateConnectionState(sessionId, 'disconnected');
    }
  }

  /**
   * Subscribe to a listener that gets notified when any session receives events
   * Returns unsubscribe function
   */
  subscribe(callback: (sessionId: string) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  /**
   * Subscribe to connection state changes for sessions
   * Returns unsubscribe function
   */
  subscribeToConnectionState(
    callback: (sessionId: string, state: SessionEventsStore['connectionState']) => void
  ): () => void {
    this.connectionStateListeners.add(callback);
    return () => {
      this.connectionStateListeners.delete(callback);
    };
  }

  /**
   * True while the current stream resumed from its cursor and the device has not asked for
   * a reset: missed events were replayed, so views do not need to re-read the chat.
   */
  isResumedConnection(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.resumed === true;
  }

  /**
   * Get connection state for a session
   */
  getConnectionState(sessionId: string): SessionEventsStore['connectionState'] | null {
    return this.sessions.get(sessionId)?.connectionState ?? null;
  }

  /**
   * Get all events for a specific session
   */
  getSessionEvents(sessionId: string): SessionEvent[] {
    return this.sessions.get(sessionId)?.events ?? [];
  }

  getScopedLiveStreamSnapshot(sessionId: string, employeeId: string, deviceId: string) {
    const store = this.sessions.get(sessionId);
    return store?.scope?.deviceId === deviceId && store.employeeId === employeeId
      ? store.liveStreamSnapshot
      : undefined;
  }

  /**
   * Get the monotonic event cursor for a session.
   * This continues increasing even when the in-memory event buffer is trimmed.
   */
  getEventCursor(sessionId: string): number {
    return this.sessions.get(sessionId)?.eventCursor ?? 0;
  }

  /**
   * Get all sessions being tracked
   */
  getActiveSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  /**
   * Check if a session is being tracked (has event data stored)
   */
  isTracking(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /**
   * Check if a session has an active SSE subscription
   */
  isSubscribed(sessionId: string): boolean {
    return (
      this.pendingSubscriptions.has(sessionId) ||
      this.subscriptions.has(sessionId) ||
      this.electronUnsubscribes.has(sessionId)
    );
  }

  private retainedSessions = new Map<string, { count: number; preexisting: boolean }>();

  /** Shared views own a bounded lease; closing one view must not close another's stream. */
  retainSession(sessionId: string, employeeId: string, scope: SessionEventScope): () => void {
    const lease = this.retainedSessions.get(sessionId) ?? {
      count: 0,
      preexisting: this.isSubscribed(sessionId),
    };
    lease.count += 1;
    this.retainedSessions.set(sessionId, lease);
    void this.subscribeToSession(sessionId, employeeId, scope).catch(error => {
      sessionEventsDebugWarn('[SessionEventsManager] Participant subscription failed', error);
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lease.count -= 1;
      if (lease.count > 0) return;
      this.retainedSessions.delete(sessionId);
      if (!lease.preexisting) this.unsubscribeFromSession(sessionId);
    };
  }

  /** Reacquire desktop background ownership even when a visible view kept the stream open. */
  subscribeToBackgroundSession(sessionId: string, employeeId: string): Promise<void> {
    const lease = this.retainedSessions.get(sessionId);
    if (lease) lease.preexisting = true;
    return this.subscribeToSession(sessionId, employeeId);
  }

  /**
   * Force a session stream to reconnect while preserving the buffered event history.
   */
  async forceReconnect(sessionId: string, employeeId?: string): Promise<void> {
    const resolvedEmployeeId = employeeId?.trim() || this.sessions.get(sessionId)?.employeeId?.trim() || '';
    if (!resolvedEmployeeId) {
      throw new Error(`employeeId is required to reconnect session ${sessionId}`);
    }

    const existingRetryTimer = this.retryTimers.get(sessionId);
    if (existingRetryTimer) {
      clearTimeout(existingRetryTimer);
      this.retryTimers.delete(sessionId);
    }

    this.blockedHttpSessions.delete(sessionId);
    this.unsubscribeFromStream(sessionId);
    await this.subscribeToSession(sessionId, resolvedEmployeeId);
  }

  reconnectForScopeChange(accountChanged: boolean, readyDeviceId: string | null): void {
    for (const [sessionId, store] of Array.from(this.sessions.entries())) {
      // Scoped chats own their transport. A healthy stream keeps its connection
      // when the page selects or reauthenticates another computer.
      if (!accountChanged && store.scope &&
          (store.scope.deviceId !== readyDeviceId || !this.blockedHttpSessions.has(sessionId))) {
        continue;
      }
      const employeeId = store.employeeId?.trim();
      if (!employeeId) {
        continue;
      }
      if (accountChanged && store.liveStreamSnapshot) {
        store.liveStreamSnapshot = undefined;
        this.notifyListenersImmediate(sessionId);
      }
      void this.forceReconnect(sessionId, employeeId).catch(error => {
        sessionEventsDebugWarn(
          `⚠️ [SessionEventsManager] Failed to reconnect ${sessionId} after scope change:`,
          error
        );
      });
    }
  }

  /**
   * Inject an event from an external source (e.g., global SSE stream).
   * This is used to forward critical events that might
   * arrive via the global active sessions stream before the per-session SSE is ready.
   */
  injectEvent(sessionId: string, event: SessionEvent): void {
    // Create store if it doesn't exist (session might not be subscribed yet)
    let store = this.sessions.get(sessionId);
    if (!store) {
      // Create a minimal store - employeeId will be updated when proper subscription happens
      store = {
        sessionId,
        employeeId: '',
        events: [],
        eventCursor: 0,
        lastEventTime: Date.now(),
        lastStreamActivityTime: 0,
        connectionState: 'disconnected',
        retryAttempt: 0,
      };
      this.sessions.set(sessionId, store);
      sessionEventsDebugLog(
        `📡 [SessionEventsManager] Created store for injected event: ${sessionId}`
      );
    }

    // Process the event as if it came from the SSE stream
    const normalizedType = ((event as any).type || '').trim().toLowerCase();
    sessionEventsDebugLog(
      `💉 [SessionEventsManager] Injecting event: ${normalizedType} for session ${sessionId}`
    );

    if (this.isDuplicateEvent(sessionId, event)) {
      sessionEventsDebugLog(
        `🧹 [SessionEventsManager] Dropping duplicate injected event for session ${sessionId}`
      );
      return;
    }

    // Store the event
    store.events.push(event);
    store.eventCursor += 1;
    this.trimEvents(store);
    store.lastEventTime = Date.now();

    // Use immediate notification for tool lifecycle/stop events.
    if (
      normalizedType === 'tool_start' ||
      normalizedType === 'tool_complete' ||
      normalizedType === 'tool_error' ||
      normalizedType === 'session_finalized'
    ) {
      this.notifyListenersImmediate(sessionId);
    } else {
      this.notifyListeners(sessionId);
    }
  }

  /**
   * Start tracking events for a session
   */
  async subscribeToSession(
    sessionId: string,
    employeeId: string,
    scope?: SessionEventScope
  ): Promise<void> {
    const previousStore = this.sessions.get(sessionId);
    const previousScope = previousStore?.scope;
    if (
      scope &&
      (previousStore?.employeeId !== employeeId || previousScope?.deviceId !== scope.deviceId)
    ) {
      this.unsubscribeFromSession(sessionId);
    }

    // Already subscribed
    // Retaining another view cannot retry rejected credentials or a missing chat.
    // Auth/scope recovery and explicit Retry use forceReconnect to release this guard.
    if (this.blockedHttpSessions.has(sessionId)) return;
    if (this.isSubscribed(sessionId) || this.retryTimers.has(sessionId)
      || this.pausedBrowserStreams.has(sessionId)) {
      sessionEventsDebugLog(
        `📡 [SessionEventsManager] Already subscribed to session: ${sessionId}`
      );
      return;
    }

    const subscriptionClaim = this.pendingSubscriptions.claim(sessionId);
    if (!subscriptionClaim) return;

    // Initialize store if not exists, or reset if session was previously ended
    const existingStore = this.sessions.get(sessionId);
    if (!existingStore) {
      this.sessions.set(sessionId, {
        sessionId,
        employeeId,
        scope,
        events: [],
        eventCursor: 0,
        lastEventTime: Date.now(),
        lastStreamActivityTime: 0,
        connectionState: 'connecting',
        retryAttempt: 0,
      });
    } else {
      existingStore.employeeId ||= employeeId;
      // Check if the session was previously ended (has session_stop/ended event)
      const lastEvent = existingStore.events[existingStore.events.length - 1];
      const wasEnded =
        lastEvent &&
        (lastEvent.type === 'session_stop' ||
          lastEvent.type === 'stopped' ||
          lastEvent.type === 'session_end' ||
          lastEvent.type === 'ended');

      if (wasEnded) {
        sessionEventsDebugLog(
          `🔄 [SessionEventsManager] Resubscribing to previously ended session: ${sessionId}`
        );
        existingStore.reconnectAfterTerminalEvent = true;
        existingStore.retryAttempt = 0;
        existingStore.connectionState = 'connecting';
        existingStore.lastEventTime = Date.now();
        existingStore.lastStreamActivityTime = 0;
      }
    }

    sessionEventsDebugLog(`🔌 [SessionEventsManager] Subscribing to session: ${sessionId}`);

    const isPublicRemoteContext =
      typeof window !== 'undefined' &&
      getRemoteRuntime().enabled &&
      !isUserRemoteRuntime(getRemoteRuntime());
    try {
      if (isPublicRemoteContext && !this.primedPublicSessions.has(sessionId)) {
        try {
          await getRuntimeAPI().checkAuth(
            isRemoteAccessPagePath(window.location.pathname) ? undefined : sessionId
          );
          this.primedPublicSessions.add(sessionId);
        } catch (error) {
          sessionEventsDebugWarn(
            '⚠️ [SessionEventsManager] Failed to prime public session auth before subscribe:',
            error
          );
        }
      }

      // The session may have been removed while auth setup was in flight.
      if (
        !this.pendingSubscriptions.owns(sessionId, subscriptionClaim) ||
        !this.sessions.has(sessionId)
      ) {
        return;
      }

      if (this.isElectron && !this.sessions.get(sessionId)?.scope) {
        this.subscribeElectron(sessionId, employeeId);
      } else {
        this.subscribeHTTP(sessionId, employeeId);
      }
    } finally {
      this.pendingSubscriptions.release(sessionId, subscriptionClaim);
    }
  }

  /**
   * Subscribe via Electron IPC
   */
  private subscribeElectron(sessionId: string, employeeId: string): void {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.agentSessions?.streamSessionEvents) {
      sessionEventsDebugWarn(
        '⚠️ [SessionEventsManager] Electron IPC methods not available, falling back to HTTP'
      );
      this.subscribeHTTP(sessionId, employeeId);
      return;
    }

    const handleEvent = (event: any) => {
      try {
        const eventType =
          event && typeof event === 'object' ? (event as { type?: string }).type : undefined;
        if (eventType === 'connected') {
          const store = this.sessions.get(sessionId);
          if (store) {
            store.retryAttempt = 0;
          }
          this.updateConnectionState(sessionId, 'connected');
          this.handleEvent(sessionId, event);
          return;
        }
        if (eventType === 'error' || eventType === 'disconnect') {
          sessionEventsDebugWarn(
            `⚠️ [SessionEventsManager] Electron stream disconnected for ${sessionId}:`,
            event
          );
          this.unsubscribeFromStream(sessionId);
          this.scheduleReconnect(sessionId, employeeId);
          return;
        }
        this.handleEvent(sessionId, event);
      } catch (error) {
        sessionEventsDebugWarn(
          '⚠️ [SessionEventsManager] Failed to process Electron event:',
          error
        );
      }
    };

    const removeListener = electronAPI.agentSessions.onSessionEventsStream(sessionId, handleEvent);
    const unsubscribe = () => {
      removeListener();
      void electronAPI.agentSessions.cancelSessionEvents?.(sessionId)?.catch(() => {});
    };
    this.electronUnsubscribes.set(sessionId, unsubscribe);

    const eventCursor = this.sessions.get(sessionId)?.transportCursor;
    void electronAPI.agentSessions.streamSessionEvents(sessionId, employeeId, eventCursor)
      .catch((error: unknown) => {
        if (this.electronUnsubscribes.get(sessionId) !== unsubscribe) return;
        sessionEventsDebugWarn('[SessionEventsManager] Native session subscription failed', error);
        this.unsubscribeFromStream(sessionId);
        this.scheduleReconnect(sessionId, employeeId);
      });

    sessionEventsDebugLog(`✅ [SessionEventsManager] Subscribed via Electron IPC: ${sessionId}`);
  }

  /**
   * Update connection state and notify listeners
   */
  private updateConnectionState(
    sessionId: string,
    state: SessionEventsStore['connectionState']
  ): void {
    const store = this.sessions.get(sessionId);
    if (!hasConnectionStateChanged(store?.connectionState, state)) {
      return;
    }
    if (store) {
      store.connectionState = state;
    }
    // Snapshot the listener set before dispatch. A listener can synchronously hydrate the
    // conversation store, causing React to replace its effect subscription. Iterating the live
    // Set would also visit that newly-added listener in the same dispatch and can recurse until
    // the renderer exhausts its call stack.
    const listeners = snapshotConnectionStateListeners(this.connectionStateListeners);
    for (const listener of listeners) {
      try {
        listener(sessionId, state);
      } catch (error) {
        sessionEventsDebugWarn('⚠️ [SessionEventsManager] Connection state listener error:', error);
      }
    }
  }

  /**
   * Schedule reconnection with exponential backoff
   */
  private scheduleReconnect(sessionId: string, employeeId: string, retryAfterMs = 0): void {
    // Clear any existing retry timer
    const existingTimer = this.retryTimers.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const store = this.sessions.get(sessionId);
    if (!store) {
      return; // Session was unsubscribed
    }

    // Check if session ended - don't reconnect for ended sessions
    const lastEvent = store.events[store.events.length - 1];
    if (lastEvent) {
      const eventType = lastEvent.type as string;
      if (
        !store.reconnectAfterTerminalEvent &&
        !this.retainedSessions.get(sessionId)?.count &&
        (eventType === 'session_stop' ||
          eventType === 'stopped' ||
          eventType === 'session_end' ||
          eventType === 'ended')
      ) {
        sessionEventsDebugLog(
          `🔌 [SessionEventsManager] Session ${sessionId} ended, not reconnecting`
        );
        this.updateConnectionState(sessionId, 'disconnected');
        return;
      }

      if (isFatalSessionErrorEvent(lastEvent)) {
        const errorMessage = getEventErrorMessage(lastEvent);
        sessionEventsDebugWarn(
          `⚠️ [SessionEventsManager] Fatal session error for ${sessionId}, not reconnecting${
            errorMessage ? `: ${errorMessage}` : ''
          }`
        );
        this.updateConnectionState(sessionId, 'disconnected');
        return;
      }
    }

    // Check retry limit
    const maxRetryAttempts = isRemoteSessionEventsContext()
      ? REMOTE_MAX_RETRY_ATTEMPTS
      : MAX_RETRY_ATTEMPTS;
    if (store.retryAttempt >= maxRetryAttempts) {
      sessionEventsDebugWarn(
        `⚠️ [SessionEventsManager] Max retry attempts (${maxRetryAttempts}) reached for session ${sessionId}`
      );
      this.updateConnectionState(sessionId, 'disconnected');
      return;
    }

    const backoff = Math.min(
      MAX_RETRY_DELAY_MS,
      MIN_RETRY_DELAY_MS * Math.pow(2, store.retryAttempt)
    );
    const delay = Math.max(retryAfterMs, backoff)
      + Math.floor(Math.random() * (backoff / 4));
    store.reconnectAfterTerminalEvent = false;
    store.retryAttempt++;
    this.updateConnectionState(sessionId, 'reconnecting');

    sessionEventsDebugLog(
      `🔄 [SessionEventsManager] Scheduling reconnect for session ${sessionId} in ${delay}ms (attempt ${store.retryAttempt}/${maxRetryAttempts})`
    );

    const timer = window.setTimeout(() => {
      this.retryTimers.delete(sessionId);
      const hasSubscription =
        this.subscriptions.has(sessionId) || this.electronUnsubscribes.has(sessionId);
      if (!this.sessions.has(sessionId) || hasSubscription) {
        return;
      }
      if (this.isElectron && !this.sessions.get(sessionId)?.scope) {
        this.subscribeElectron(sessionId, employeeId);
      } else {
        this.subscribeHTTP(sessionId, employeeId);
      }
    }, delay);

    this.retryTimers.set(sessionId, timer);
  }

  /**
   * Subscribe via HTTP SSE
   */
  private subscribeHTTP(sessionId: string, employeeId: string): void {
    if (this.browserStreamsPaused) {
      this.pausedBrowserStreams.set(sessionId, employeeId);
      this.updateConnectionState(sessionId, 'disconnected');
      return;
    }
    const controller = new AbortController();
    this.subscriptions.set(sessionId, controller);

    const connectToStream = async () => {
      const store = this.sessions.get(sessionId);
      if (store) {
        this.updateConnectionState(
          sessionId,
          store.retryAttempt > 0 ? 'reconnecting' : 'connecting'
        );
      }

      try {
        const resolvedEmployeeId = (() => {
          if (employeeId && employeeId.trim().length > 0) {
            return employeeId.trim();
          }
          return 'root-agent';
        })();

        // Use RuntimeAPI for consistent URL generation across all contexts
        let url = runtimeAPI.getSessionEventsStreamUrl(
          sessionId,
          resolvedEmployeeId ?? undefined,
          store?.scope
        );
        if (store) store.resumed = Boolean(store.transportCursor);
        if (store?.transportCursor) {
          const resumedUrl = new URL(url, typeof window !== 'undefined' ? window.location.origin : undefined);
          resumedUrl.searchParams.set('eventCursor', store.transportCursor);
          url = resumedUrl.toString();
        }
        const isPublicRemoteContext =
          typeof window !== 'undefined' &&
          getRemoteRuntime().enabled &&
          !isUserRemoteRuntime(getRemoteRuntime());

        if (runtimeAPI.securityUrlNeedsSigning(url)) {
          try {
            url = await runtimeAPI.signSecurityUrl(url);
          } catch (signError) {
            sessionEventsDebugWarn(
              '⚠️ [SessionEventsManager] Failed to sign events SSE URL:',
              signError
            );
          }
        }

        sessionEventsDebugLog(`🔌 [SessionEventsManager] Connecting to: ${url}`);

        const requestStream = async (): Promise<Response> => {
          const shouldUseRuntimeRawStream = runtimeAPI.getContext() === 'remote'||isCustomerHostGuestView()||Boolean(mobileNativeRuntimeBridge());
          if (shouldUseRuntimeRawStream) {
            const parsedUrl = new URL(
              url,
              typeof window !== 'undefined' ? window.location.origin : undefined
            );
            const rawPath = `${parsedUrl.pathname}${parsedUrl.search}`;
            return runtimeAPI.fetchRaw('GET', rawPath, undefined, {
              sessionId,
              headers: { Accept: 'text/event-stream' },
              signal: controller.signal,
              skipRemoteContext: true,
            });
          }

          return deviceFetch(url, {
            signal: controller.signal,
            credentials: 'include',
            headers: {
              ...(await runtimeAPI.getRequestHeaders('GET', undefined, {
                employeeId: resolvedEmployeeId || undefined,
                sessionId,
                path: `/chats/${encodeURIComponent(sessionId)}/events/stream`,
              })),
              Accept: 'text/event-stream',
            },
          });
        };

        const response = await requestStream();
        if (controller.signal.aborted || this.subscriptions.get(sessionId) !== controller) {
          return;
        }

        if (ENABLE_SESSION_EVENTS_DEBUG_LOGS || ENABLE_TERMINAL_EVENT_LOGS) {
          console.log(
            `📡 [SessionEventsManager] Response status: ${response.status}, ok: ${response.ok}, hasBody: ${!!response.body}`
          );
        }

        if (!response.ok || !response.body) {
          void response.body?.cancel().catch(() => {});
          const retryAfter = response.headers.get('retry-after');
          const retryAfterMs = retryAfter && (response.status === 429 || response.status === 503)
            ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now())
            : 0;
          throw Object.assign(
            new Error(`Failed to connect to session events stream: ${response.status}`),
            { status: response.status, retryAfterMs: Number.isFinite(retryAfterMs)
              ? Math.min(Math.max(0, retryAfterMs), 2_147_483_647 - MAX_RETRY_DELAY_MS) : 0 }
          );
        }

        const publicAuthSessionId = getPublicChatAuthSessionId();
        const isEncryptedStream = response.headers.get('x-aglit-encrypted') === '1';
        const remoteSessionAesKeyBase64 =
          isEncryptedStream && !publicAuthSessionId
            ? await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
            : null;
        if (controller.signal.aborted || this.subscriptions.get(sessionId) !== controller) return;

        // Successfully connected - reset retry state
        if (store) {
          store.retryAttempt = 0;
          store.lastStreamActivityTime = Date.now();
        }
        this.startStreamWatchdog(sessionId, employeeId);
        this.updateConnectionState(sessionId, 'connected');
        sessionEventsDebugLog(`✅ [SessionEventsManager] Connected via HTTP SSE: ${sessionId}`);

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventCount = 0;
        let snapshotConnectionId: number | undefined;

        while (true) {
          const { done, value } = await reader.read();
          // A replaced scope owns a new stream under the same session id.
          // Late completion from this reader must not mutate that stream or its events.
          if (controller.signal.aborted || this.subscriptions.get(sessionId) !== controller) {
            return;
          }
          if (done) {
            sessionEventsDebugLog(
              `✅ [SessionEventsManager] Stream ended for session: ${sessionId} (received ${eventCount} events)`
            );
            // Stream ended cleanly - schedule reconnect unless session completed
            this.subscriptions.delete(sessionId);
            this.scheduleReconnect(sessionId, employeeId);
            return;
          }

          // Any received bytes (including SSE comments) prove transport liveness.
          if (store && value?.byteLength) store.lastStreamActivityTime = Date.now();
          const chunk = decoder.decode(value, { stream: true });
          if (ENABLE_SESSION_EVENTS_DEBUG_LOGS) {
            console.log(
              `📥 [SessionEventsManager] Received chunk (${chunk.length} bytes):`,
              chunk.substring(0, 200)
            );
          }
          buffer += chunk;
          const segments = buffer.split('\n\n');
          buffer = segments.pop() || '';

          for (const segment of segments) {
            const trimmed = segment.trim();
            if (!trimmed.startsWith('data: ')) {
              continue;
            }

            const payload = trimmed.slice(6);
            if (!payload) {
              continue;
            }

            try {
              let event = JSON.parse(payload);
              if (
                isEncryptedStream &&
                !(isPublicRemoteContext && publicAuthSessionId) &&
                runtimeAPI.isSecurityEncryptedEnvelope(event)
              ) {
                event = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                  event as RuntimeEncryptedPayloadEnvelope,
                  remoteSessionAesKeyBase64
                );
              }
              if (controller.signal.aborted || this.subscriptions.get(sessionId) !== controller) return;
              eventCount++;
              if (ENABLE_SESSION_EVENTS_DEBUG_LOGS) {
                sessionEventsDebugLog(
                  `📨 [SessionEventsManager] Event ${eventCount} for ${sessionId}:`,
                  event.type
                );
              } else if (ENABLE_TERMINAL_EVENT_LOGS && isTerminalEvent(event)) {
                logTerminalEventSummary(sessionId, eventCount, event);
              }
              if (
                store?.scope && event.type === 'live_stream_snapshot' &&
                event.sessionId === sessionId && event.employeeId === resolvedEmployeeId &&
                event.snapshots && typeof event.snapshots === 'object' && !Array.isArray(event.snapshots)
              ) {
                snapshotConnectionId ??= ++this.liveSnapshotConnectionId;
                store.liveStreamSnapshot = { connectionId: snapshotConnectionId, streams: event.snapshots };
              }
              this.handleEvent(sessionId, event);
            } catch (error) {
              sessionEventsDebugWarn('⚠️ [SessionEventsManager] Failed to parse SSE event:', error);
            }
          }
        }
      } catch (error) {
        if (this.subscriptions.get(sessionId) !== controller) {
          return;
        }
        this.subscriptions.delete(sessionId);

        if (controller.signal.aborted) {
          if (ENABLE_SESSION_EVENTS_DEBUG_LOGS) {
            sessionEventsDebugLog(
              `🔌 [SessionEventsManager] Connection aborted for session: ${sessionId}`
            );
          }
          // Don't reconnect if intentionally aborted
          return;
        }

        const status = (error as { status?: unknown } | null)?.status;
        if (status === 401 || status === 403 || status === 404) {
          // These are terminal for the current binding. Network backoff cannot
          // authorize a session or create a missing chat, and fans out repair spam.
          this.blockedHttpSessions.add(sessionId);
          if (store?.liveStreamSnapshot) {
            store.liveStreamSnapshot = undefined;
            this.notifyListenersImmediate(sessionId);
          }
          this.updateConnectionState(sessionId, 'disconnected');
          return;
        }

        if (isBenignSessionStreamError(error)) {
          sessionEventsDebugWarn(
            `⚠️ [SessionEventsManager] Session stream interrupted for ${sessionId}; reconnecting`,
            error
          );
        } else {
          console.error(`❌ [SessionEventsManager] Stream error for session ${sessionId}:`, error);
        }
        // Schedule reconnect on error
        const retryAfterMs = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
        this.scheduleReconnect(sessionId, employeeId, typeof retryAfterMs === 'number' ? retryAfterMs : 0);
      }
    };

    void connectToStream();
  }

  /**
   * Handle an event from a session
   */
  private handleEvent(sessionId: string, event: SessionEvent): void {
    // Any live event means a cached read of this chat is stale.
    invalidateChatReads(sessionId);
    const store = this.sessions.get(sessionId);
    if (!store) {
      if (ENABLE_SESSION_EVENTS_DEBUG_LOGS) {
        sessionEventsDebugWarn(
          `⚠️ [SessionEventsManager] Received event for untracked session: ${sessionId}`
        );
      }
      return;
    }

    const cursor = (event as unknown as Record<string, unknown>).sessionCursor;
    if (typeof cursor === 'string' && cursor.length <= 128) {
      const previous = store.transportCursor;
      const [epoch, value] = cursor.split(':');
      const [previousEpoch, previousValue] = previous?.split(':') ?? [];
      if (epoch === previousEpoch && Number(value) <= Number(previousValue) && event.type === 'text_delta') return;
      if (epoch !== previousEpoch || Number(value) > Number(previousValue)) store.transportCursor = cursor;
    }
    if (event.type === 'history_refresh' || event.type === 'follow_up_suggestions_updated') {
      store.resumed = false;
      for (const listener of snapshotConnectionStateListeners(this.connectionStateListeners)) {
        try { listener(sessionId, 'connected'); } catch { /* Other mounted views still reconcile. */ }
      }
      return;
    }
    // Skip connected acknowledgment
    if (event.type === 'connected') {
      if ((event as unknown as Record<string, unknown>).historyResetRequired === true) {
        store.transportCursor = undefined;
        store.resumed = false;
        for (const listener of snapshotConnectionStateListeners(this.connectionStateListeners)) {
          try { listener(sessionId, 'connected'); } catch { /* Other views still reconcile from their owned scope. */ }
        }
      }
      return;
    }

    const rawType =
      event && typeof event === 'object'
        ? ((event as Record<string, unknown>).type as string | undefined)
        : undefined;
    const normalizedType = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';

    if (this.isDuplicateEvent(sessionId, event)) {
      sessionEventsDebugLog(
        `🧹 [SessionEventsManager] Dropping duplicate SSE event for session ${sessionId}`
      );
      return;
    }

    const asString = (value: unknown): string | undefined => {
      if (typeof value !== 'string') {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const asNumber = (value: unknown): number | undefined => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
      }
      return undefined;
    };

    const asBoolean = (value: unknown): boolean | undefined =>
      typeof value === 'boolean' ? value : undefined;

    // Handle completion or explicit stop - unsubscribe but keep events for replay
    if (normalizedType === 'session_stop' || normalizedType === 'stopped') {
      sessionEventsDebugLog(
        `✅ [SessionEventsManager] Session ${
          normalizedType === 'session_stop' ? 'stopped' : normalizedType
        }: ${sessionId} (keeping ${store.events.length} events)`
      );

      // Store the completion event with the same cursor contract as other events.
      store.events.push(event);
      store.eventCursor += 1;
      this.trimEvents(store);
      store.lastEventTime = Date.now();

      // A mounted conversation still observes later tool work and follow-ups.
      // Ending a provider turn must not end a visible source's subscription.
      // The last view releases its lease and closes the transport instead.
      if (!this.retainedSessions.get(sessionId)?.count) {
        this.unsubscribeFromStream(sessionId);
      }

      // Notify listeners immediately for completion (critical event)
      this.notifyListenersImmediate(sessionId);
      this.triggerRecentHistoryRefresh();
      return;
    }

    // Track tool execution results in Google Analytics
    if (normalizedType === 'tool_complete' || normalizedType === 'tool_error') {
      const eventData = (event as Record<string, unknown>).data as
        | Record<string, unknown>
        | undefined;
      const toolName =
        ((event as Record<string, unknown>).toolName as string | undefined) ||
        (eventData?.toolName as string | undefined);
      if (toolName) {
        const isError =
          normalizedType === 'tool_error' ||
          (event as Record<string, unknown>).isError === true ||
          eventData?.isError === true;
        const metadata = eventData?.metadata as Record<string, unknown> | undefined;
        const provider =
          asString((event as Record<string, unknown>).provider) ||
          asString(eventData?.provider) ||
          asString(metadata?.provider) ||
          asString(metadata?.chatProvider);
        const model =
          asString((event as Record<string, unknown>).model) ||
          asString(eventData?.model) ||
          asString(metadata?.model) ||
          asString(metadata?.chatModel);
        const durationMs =
          asNumber(metadata?.durationMs) ||
          asNumber(eventData?.durationMs) ||
          asNumber((event as Record<string, unknown>).durationMs);
        const toolCategory =
          asString(eventData?.toolCategory) ||
          asString(metadata?.toolCategory) ||
          asString(metadata?.category);
        const requiresApproval =
          asBoolean(eventData?.requiresApproval) ??
          asBoolean(metadata?.requiresApproval) ??
          asBoolean(metadata?.requiresApprovalConfigured) ??
          asBoolean((event as Record<string, unknown>).requiresApproval);
        const employeeId =
          asString(metadata?.employeeId) ||
          asString(eventData?.employeeId) ||
          asString((event as Record<string, unknown>).employeeId) ||
          store.employeeId;
        const sessionIdFromEvent =
          asString((event as Record<string, unknown>).sessionId) ||
          asString(eventData?.sessionId) ||
          asString(metadata?.sessionId) ||
          sessionId;
        const toolExecutionId =
          asString(eventData?.id) ||
          (event as Record<string, unknown>).id?.toString() ||
          asString(metadata?.toolExecutionId);
        const toolId =
          asString((event as Record<string, unknown>).toolId) ||
          asString((event as Record<string, unknown>).resolvedToolId) ||
          asString(eventData?.toolId) ||
          asString(eventData?.resolvedToolId) ||
          asString(metadata?.toolId) ||
          asString(metadata?.resolvedToolId);
        const errorMessage =
          asString(eventData?.error) ||
          asString(eventData?.errorText) ||
          asString((event as Record<string, unknown>).error) ||
          asString((event as Record<string, unknown>).message);
        const rawToolArgs =
          eventData?.arguments ?? (event as Record<string, unknown>).arguments ?? null;
        let toolArgs: Record<string, unknown> | undefined;
        if (rawToolArgs && typeof rawToolArgs === 'object') {
          toolArgs = rawToolArgs as Record<string, unknown>;
        } else if (typeof rawToolArgs === 'string') {
          try {
            const parsedArgs = JSON.parse(rawToolArgs) as unknown;
            if (parsedArgs && typeof parsedArgs === 'object') {
              toolArgs = parsedArgs as Record<string, unknown>;
            }
          } catch {
            // Ignore malformed tool args payload.
          }
        }

        analyticsService.trackToolExecution(toolName, !isError, {
          toolId,
          provider,
          model,
          durationMs,
          toolCategory,
          employeeId,
          sessionId: sessionIdFromEvent,
          toolExecutionId,
          requiresApproval,
          isError,
          errorMessage,
        });

        const toolAction = asString(toolArgs?.action)?.toLowerCase();
        const navigateUrl =
          asString(toolArgs?.url) || asString(toolArgs?.targetUrl) || asString(toolArgs?.target);
        const normalizedToolName = toolName.trim().toLowerCase();
        const isRespondToUserAction =
          (normalizedToolName === 'p1_system' || toolId?.toLowerCase() === 'p1_system') &&
          toolAction === 'respond_to_user';
        if (isRespondToUserAction) {
          const shouldTrackRespondSuccess = normalizedType === 'tool_complete' && !isError;
          const shouldTrackRespondFailure = normalizedType === 'tool_error';
          if (shouldTrackRespondSuccess || shouldTrackRespondFailure) {
            analyticsService.trackRespondToUser({
              success: shouldTrackRespondSuccess,
              provider,
              model,
              employeeId,
              sessionId: sessionIdFromEvent,
              toolExecutionId,
              durationMs,
              errorMessage,
            });
          }
        }

        if (
          (normalizedToolName === 'p1_browser' || toolId?.toLowerCase() === 'p1_browser') &&
          toolAction === 'navigate' &&
          navigateUrl
        ) {
          analyticsService.trackBrowserVisited({
            url: navigateUrl,
            toolId,
            toolExecutionId,
            provider,
            model,
            employeeId,
            sessionId: sessionIdFromEvent,
          });
        }
      }
    }

    // Track provider errors in Google Analytics
    if (normalizedType && PROVIDER_ERROR_EVENT_TYPES.has(normalizedType)) {
      const eventData = (event as Record<string, unknown>).data as
        | Record<string, unknown>
        | undefined;
      const metadata = eventData?.metadata as Record<string, unknown> | undefined;
      const isPrewarmEvent =
        asBoolean((event as Record<string, unknown>).prewarm) ??
        asBoolean(eventData?.prewarm) ??
        asBoolean(metadata?.prewarm);
      const provider =
        asString((event as Record<string, unknown>).provider) ||
        asString(eventData?.provider) ||
        asString(metadata?.provider) ||
        asString(metadata?.chatProvider);
      const model =
        asString((event as Record<string, unknown>).model) ||
        asString(eventData?.model) ||
        asString(metadata?.model) ||
        asString(metadata?.chatModel);
      const employeeId =
        asString((event as Record<string, unknown>).employeeId) ||
        asString(eventData?.employeeId) ||
        asString(metadata?.employeeId) ||
        store.employeeId;
      const sessionIdFromEvent =
        asString((event as Record<string, unknown>).sessionId) ||
        asString(eventData?.sessionId) ||
        asString(metadata?.sessionId) ||
        sessionId;
      const detailsValue =
        (event as Record<string, unknown>).details ?? eventData?.details ?? metadata?.details;
      const details =
        detailsValue && typeof detailsValue === 'object'
          ? (detailsValue as Record<string, unknown>)
          : undefined;
      const message =
        getEventErrorMessage(event) ||
        asString(eventData?.message) ||
        asString(eventData?.error) ||
        asString(metadata?.message) ||
        asString(metadata?.error) ||
        asString(details?.message) ||
        asString(details?.error);
      const detail =
        asString((event as Record<string, unknown>).detail) ||
        asString((event as Record<string, unknown>).details) ||
        asString(eventData?.detail) ||
        asString(eventData?.details) ||
        asString(metadata?.detail) ||
        asString(metadata?.details) ||
        asString(details?.detail) ||
        asString(details?.error) ||
        asString(details?.message);
      const errorCode =
        asString((event as Record<string, unknown>).code) ||
        asString((event as Record<string, unknown>).errorCode) ||
        asString(eventData?.code) ||
        asString(eventData?.errorCode) ||
        asString(metadata?.code) ||
        asString(metadata?.errorCode) ||
        asString(details?.code) ||
        asString(details?.errorCode);
      const errorReason =
        asString((event as Record<string, unknown>).reason) ||
        asString(eventData?.reason) ||
        asString(metadata?.reason) ||
        asString(details?.reason);
      const errorStatus =
        asNumber((event as Record<string, unknown>).status) ||
        asNumber((event as Record<string, unknown>).statusCode) ||
        asNumber((event as Record<string, unknown>).httpStatus) ||
        asNumber(eventData?.status) ||
        asNumber(eventData?.statusCode) ||
        asNumber(eventData?.httpStatus) ||
        asNumber(metadata?.status) ||
        asNumber(metadata?.statusCode) ||
        asNumber(metadata?.httpStatus) ||
        asNumber(details?.status) ||
        asNumber(details?.statusCode) ||
        asNumber(details?.httpStatus);
      finishChatTiming(sessionId, 'unhealthy',
        message || detail || errorReason || errorCode || (errorStatus ? `status ${errorStatus}` : normalizedType));

      // Calculate session duration and message count from stored events
      const sessionStartTime =
        store.events.length > 0
          ? ((store.events[0] as Record<string, unknown>).timestamp as number | undefined)
          : undefined;
      const sessionDurationMs = sessionStartTime ? Date.now() - sessionStartTime : undefined;
      const messageCount = store.events.filter(
        e => (e as Record<string, unknown>).type === 'message_added'
      ).length;

      if (isPrewarmEvent === true) {
        sessionEventsDebugLog(
          `🧪 [SessionEventsManager] Skipping prewarm provider error analytics for session ${sessionIdFromEvent}`
        );
      } else if (provider) {
        analyticsService.trackProviderError(provider, normalizedType, {
          message: message ?? undefined,
          detail: detail ?? undefined,
          errorCode: errorCode ?? undefined,
          errorReason: errorReason ?? undefined,
          errorStatus,
          sessionId: sessionIdFromEvent,
          model,
          employeeId,
          sessionDurationMs,
          messageCount,
        });
      }
    }

    // Track session lifecycle events
    if (
      normalizedType === 'session_stop' ||
      normalizedType === 'stopped' ||
      normalizedType === 'session_end' ||
      normalizedType === 'ended'
    ) {
      const eventData = (event as Record<string, unknown>).data as
        | Record<string, unknown>
        | undefined;
      const metadata = eventData?.metadata as Record<string, unknown> | undefined;
      const provider =
        asString((event as Record<string, unknown>).provider) ||
        asString(eventData?.provider) ||
        asString(metadata?.provider) ||
        asString(metadata?.chatProvider);
      const model =
        asString((event as Record<string, unknown>).model) ||
        asString(eventData?.model) ||
        asString(metadata?.model) ||
        asString(metadata?.chatModel);
      const sessionStartTime =
        store.events.length > 0
          ? ((store.events[0] as Record<string, unknown>).timestamp as number | undefined)
          : undefined;
      const durationMs = sessionStartTime ? Date.now() - sessionStartTime : undefined;
      const messageCount = store.events.filter(
        e => (e as Record<string, unknown>).type === 'message_added'
      ).length;
      const toolCount = store.events.filter(e => {
        const type = (e as Record<string, unknown>).type;
        return type === 'tool_complete' || type === 'tool_error';
      }).length;

      // Determine if session ended successfully (no fatal errors)
      const hasError = store.events.some(e =>
        PROVIDER_ERROR_EVENT_TYPES.has(((e as Record<string, unknown>).type as string) ?? '')
      );

      analyticsService.trackSession('session_end', {
        provider,
        model,
        employeeId: store.employeeId,
        sessionId,
        durationMs,
        messageCount,
        toolCount,
        success: !hasError,
      });
    }

    // Track messages
    if (normalizedType === 'message_added') {
      const message = (event as Record<string, unknown>).message as
        | Record<string, unknown>
        | undefined;
      const messageMetadata = message?.metadata as Record<string, unknown> | undefined;
      const role = message?.role as 'user' | 'assistant' | undefined;
      if (role === 'user') {
        this.triggerRecentHistoryRefresh();
      } else {
        this.announceNewRecentConversation(sessionId);
      }
      const content = message?.content as string | undefined;
      const provider =
        asString((event as Record<string, unknown>).provider) ||
        asString((event as Record<string, unknown>).providerName) ||
        asString(messageMetadata?.provider) ||
        asString(messageMetadata?.chatProvider);
      const model =
        asString((event as Record<string, unknown>).model) ||
        asString((event as Record<string, unknown>).modelName) ||
        asString(messageMetadata?.model) ||
        asString(messageMetadata?.chatModel);

      if (role === 'user' || role === 'assistant') {
        analyticsService.trackMessage({
          role,
          provider,
          model,
          employeeId: store.employeeId,
          messageLength: content?.length,
        });
      }
    }

    // Store event
    store.events.push(event);
    store.eventCursor += 1;
    this.trimEvents(store);
    store.lastEventTime = Date.now();

    // Notify listeners - use immediate notification for tool lifecycle/stop events.
    if (
      normalizedType === 'tool_start' ||
      normalizedType === 'tool_complete' ||
      normalizedType === 'tool_error' ||
      normalizedType === 'session_finalized'
    ) {
      this.notifyListenersImmediate(sessionId);
      // If throttled notification is pending, flush it so UI state catches up
      const existingTimer = this.notifyTimers.get(sessionId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        this.notifyTimers.delete(sessionId);
      }
    } else {
      this.notifyListeners(sessionId);
    }

    if (
      normalizedType === 'session_end' ||
      normalizedType === 'ended' ||
      normalizedType === 'session_finalized' ||
      normalizedType === 'session_stop' ||
      normalizedType === 'stopped'
    ) {
      this.triggerRecentHistoryRefresh();
    }
  }

  /**
   * Refresh the cached recent conversations so the Recents panel picks up finished sessions
   */
  // Sessions already announced to Recent chats; each new chat refreshes the list once.
  private readonly announcedRecentSessions = new Set<string>();

  /** A message in a chat Recent chats does not list yet (a chat just started) refreshes it now. */
  private announceNewRecentConversation(sessionId: string): void {
    if (!sessionId || this.announcedRecentSessions.has(sessionId)) return;
    if (useSessionHistoryStore.getState().summaries.some(summary => summary.id === sessionId)) return;
    this.announcedRecentSessions.add(sessionId);
    if (this.announcedRecentSessions.size > 500) {
      this.announcedRecentSessions.delete(this.announcedRecentSessions.values().next().value as string);
    }
    this.triggerRecentHistoryRefresh();
  }

  private triggerRecentHistoryRefresh(): void {
    if (typeof window === 'undefined') {
      return;
    }
    if (isRemoteDeviceOnlySurfaceRoutePath(window.location.pathname)) {
      return;
    }

    if (this.recentHistoryRefreshTimer) {
      return;
    }

    this.recentHistoryRefreshTimer = window.setTimeout(() => {
      this.recentHistoryRefreshTimer = null;
      try {
        void useSessionHistoryStore
          .getState()
          .loadRecentConversations(undefined, undefined, undefined, { force: true });
      } catch (error) {
        sessionEventsDebugWarn(
          '⚠️ [SessionEventsManager] Failed to refresh recent conversations:',
          error
        );
      }
    }, 250);
  }

  private trimEvents(store: SessionEventsStore): void {
    this.releaseSupersededLiveStreamSnapshot(store);
    if (store.events.length <= this.MAX_EVENTS_PER_SESSION) {
      return;
    }

    const excess = store.events.length - this.MAX_EVENTS_PER_SESSION;
    store.events.splice(0, excess);
  }

  /**
   * A live_stream_snapshot carries the complete stream state for the session, including
   * frames, and can be megabytes. Each new snapshot supersedes every earlier one, so only
   * the latest needs its payload. Earlier snapshots become small placeholders in place:
   * the array length and positions stay the same, so cursor-based readers still resume
   * at the right index, and a placeholder that was never processed is ignored because the
   * newer snapshot hydrates the full state.
   */
  private releaseSupersededLiveStreamSnapshot(store: SessionEventsStore): void {
    const events = store.events;
    const latest = events[events.length - 1];
    if (latest?.type !== 'live_stream_snapshot') {
      return;
    }
    for (let index = events.length - 2; index >= 0; index -= 1) {
      const previous = events[index];
      if (previous?.type === SUPERSEDED_LIVE_STREAM_SNAPSHOT_TYPE) {
        return;
      }
      if (previous?.type === 'live_stream_snapshot') {
        events[index] = {
          type: SUPERSEDED_LIVE_STREAM_SNAPSHOT_TYPE,
          sessionId: previous.sessionId,
          timestamp: previous.timestamp,
        };
        return;
      }
    }
  }

  private buildEventSignature(event: SessionEvent): string | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const cursor = (event as unknown as Record<string, unknown>).sessionCursor;
    const type =
      typeof (event as { type?: unknown }).type === 'string'
        ? ((event as { type?: string }).type ?? '').toLowerCase()
        : 'event';

    if (type === 'text_delta' && typeof cursor === 'string') return `cursor:${cursor}`;

    // Live stream payloads are high-frequency and often omit top-level timestamps/tool IDs.
    // Deduplicating them by coarse keys (type + streamId) drops real frame updates.
    if (type === 'live_stream_event' || type === 'live_stream_snapshot') {
      return null;
    }

    const data = event as { data?: unknown; event?: unknown; message?: unknown } as {
      data?: Record<string, unknown>;
      event?: Record<string, unknown>;
      message?: Record<string, unknown>;
    };

    const message = (data.message ?? data.data) as Record<string, unknown> | undefined;
    if (type === 'message_added') {
      const id = typeof message?.id === 'string' ? message.id.trim() : '';
      const clientId =
        typeof message?.clientMessageId === 'string' ? message.clientMessageId.trim() : '';
      const metadata = message?.metadata as Record<string, unknown> | undefined;
      if (message && id && metadata?.source === 'native_voice_transcript' && metadata.nativeItemId === id) {
        // A speech card keeps its ID while its text grows. The same native cursor
        // still suppresses delivery through both global and per-session streams.
        return typeof cursor === 'string' ? 'cursor:' + cursor :
          JSON.stringify([type, id, 'speech', typeof message.content === 'string' ? message.content.length : 0,
            metadata.nativeVoicePartial === true]);
      }
      // One message may arrive through both global and per-session streams.
      // Identity survives transport timestamps and distinguishes equal-text messages.
      if (id || clientId) {
        return JSON.stringify([type, id ? 'id' : 'client', id || clientId]);
      }
    }

    const rawTimestamp =
      type === 'message_added' && message?.timestamp != null
        ? message.timestamp
        : (event as { timestamp?: unknown }).timestamp;
    const timestamp =
      typeof rawTimestamp === 'number'
        ? rawTimestamp
        : typeof rawTimestamp === 'string'
          ? Date.parse(rawTimestamp) || rawTimestamp
          : '';
    const messageRole = typeof message?.role === 'string' ? message.role : '';
    const messageContent =
      typeof message?.content === 'string' ? message.content.trim().slice(0, 120) : '';

    const toolData = (data.data ?? data.event) as Record<string, unknown> | undefined;
    const toolId =
      (typeof toolData?.id === 'string' && toolData.id) ||
      (typeof toolData?.toolUseId === 'string' && toolData.toolUseId) ||
      (typeof toolData?.tool_use_id === 'string' && toolData.tool_use_id) ||
      '';
    const toolName =
      (typeof toolData?.toolName === 'string' && toolData.toolName) ||
      (typeof (event as { toolName?: unknown }).toolName === 'string' &&
        (event as { toolName?: string }).toolName) ||
      '';

    const streamId =
      (typeof toolData?.streamId === 'string' && toolData.streamId) ||
      (typeof (data.event as Record<string, unknown> | undefined)?.streamId === 'string' &&
        ((data.event as Record<string, unknown>).streamId as string)) ||
      '';

    const approvalId =
      (typeof toolData?.id === 'string' && toolData.id) ||
      (typeof (event as { id?: unknown }).id === 'string' && (event as { id?: string }).id) ||
      '';

    return [type, timestamp, toolId, toolName, streamId, approvalId, messageRole, messageContent]
      .filter(Boolean)
      .join('|');
  }

  private isDuplicateEvent(sessionId: string, event: SessionEvent): boolean {
    const signature = this.buildEventSignature(event);
    if (!signature) {
      return false;
    }

    let bucket = this.recentEventSignatures.get(sessionId);
    if (!bucket) {
      bucket = { order: [], set: new Set() };
      this.recentEventSignatures.set(sessionId, bucket);
    }

    if (bucket.set.has(signature)) {
      return true;
    }

    bucket.set.add(signature);
    bucket.order.push(signature);
    if (bucket.order.length > 200) {
      const oldest = bucket.order.shift();
      if (oldest) {
        bucket.set.delete(oldest);
      }
    }

    return false;
  }

  /**
   * Unsubscribe from SSE stream but keep event data
   */
  private unsubscribeFromStream(sessionId: string): void {
    sessionEventsDebugLog(
      `🔌 [SessionEventsManager] Unsubscribing from stream (keeping events): ${sessionId}`
    );

    // Abort HTTP connection
    const controller = this.subscriptions.get(sessionId);
    if (controller) {
      controller.abort();
      this.subscriptions.delete(sessionId);
    }

    // Unsubscribe Electron
    const unsubscribe = this.electronUnsubscribes.get(sessionId);
    if (unsubscribe) {
      unsubscribe();
      this.electronUnsubscribes.delete(sessionId);
    }

    this.stopStreamWatchdog(sessionId);

    // Keep the session data for replay
  }

  /**
   * Stop tracking events for a session and delete all data
   */
  unsubscribeFromSession(sessionId: string, options?: { preserveRetained?: boolean }): void {
    // An explicit Stop ends provider work, but a visible chat still needs its
    // persisted task lifecycle receipt and subsequent history updates.
    const lease = this.retainedSessions.get(sessionId);
    if (options?.preserveRetained && lease?.count) {
      // The background owner is done; defer its cleanup until the last visible view closes.
      lease.preexisting = false;
      return;
    }
    sessionEventsDebugLog(`🔌 [SessionEventsManager] Unsubscribing from session: ${sessionId}`);

    // Cancel async auth/setup work before it can install a late subscription.
    this.pendingSubscriptions.cancel(sessionId);
    this.pausedBrowserStreams.delete(sessionId);

    // Clear any pending retry timer
    const retryTimer = this.retryTimers.get(sessionId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      this.retryTimers.delete(sessionId);
    }

    // Unsubscribe from stream
    this.unsubscribeFromStream(sessionId);

    // Remove store
    this.blockedHttpSessions.delete(sessionId);
    const hadSnapshot = Boolean(this.sessions.get(sessionId)?.liveStreamSnapshot);
    this.sessions.delete(sessionId);
    this.recentEventSignatures.delete(sessionId);
    this.stopStreamWatchdog(sessionId);
    if (hadSnapshot) this.notifyListenersImmediate(sessionId);
  }

  private startStreamWatchdog(sessionId: string, employeeId: string): void {
    if (this.streamWatchdogTimers.has(sessionId)) {
      return;
    }

    const timer = window.setInterval(() => {
      const store = this.sessions.get(sessionId);
      if (!store) {
        this.stopStreamWatchdog(sessionId);
        return;
      }

      // IPC can legitimately be silent between events; HTTP SSE carries keepalives.
      if (!this.subscriptions.has(sessionId) || store.connectionState !== 'connected') {
        return;
      }

      const lastEvent = store.events[store.events.length - 1] as
        | Record<string, unknown>
        | undefined;
      const eventType = typeof lastEvent?.type === 'string' ? lastEvent.type : '';
      if (
        eventType === 'session_stop' ||
        eventType === 'stopped' ||
        eventType === 'session_end' ||
        eventType === 'ended'
      ) {
        return;
      }

      if (store.lastStreamActivityTime === 0) {
        return;
      }

      const timeSinceActivity = Date.now() - store.lastStreamActivityTime;
      if (timeSinceActivity < STREAM_INACTIVITY_MS) {
        return;
      }

      sessionEventsDebugWarn(
        `⚠️ [SessionEventsManager] No stream activity for ${Math.round(
          timeSinceActivity / 1000
        )}s; reconnecting session stream: ${sessionId}`
      );

      store.lastStreamActivityTime = Date.now();
      this.unsubscribeFromStream(sessionId);
      this.scheduleReconnect(sessionId, employeeId);
    }, STREAM_WATCHDOG_INTERVAL_MS);

    this.streamWatchdogTimers.set(sessionId, timer);
  }

  private stopStreamWatchdog(sessionId: string): void {
    const timer = this.streamWatchdogTimers.get(sessionId);
    if (timer) {
      clearInterval(timer);
      this.streamWatchdogTimers.delete(sessionId);
    }
  }

  /**
   * Notify all listeners that a session received events (throttled)
   */
  private notifyListeners(sessionId: string): void {
    scheduleSessionNotification(
      this.notifyTimers,
      sessionId,
      () => {
        for (const listener of this.listeners) {
          try {
            listener(sessionId);
          } catch (error) {
            sessionEventsDebugWarn('⚠️ [SessionEventsManager] Listener error:', error);
          }
        }
      },
      this.NOTIFY_THROTTLE_MS
    );
  }

  /**
   * Notify listeners immediately (for critical events like completion)
   */
  private notifyListenersImmediate(sessionId: string): void {
    // Clear any pending throttled notification
    const existingTimer = this.notifyTimers.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.notifyTimers.delete(sessionId);
    }

    for (const listener of this.listeners) {
      try {
        listener(sessionId);
      } catch (error) {
        sessionEventsDebugWarn('⚠️ [SessionEventsManager] Listener error:', error);
      }
    }
  }

  /**
   * Clear all subscriptions and data
   */
  clear(): void {
    sessionEventsDebugLog('🧹 [SessionEventsManager] Clearing all subscriptions');

    // Clear all notification timers
    for (const timer of this.notifyTimers.values()) {
      clearTimeout(timer);
    }
    this.notifyTimers.clear();

    // Clear all retry timers
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    this.pendingSubscriptions.clear();

    for (const sessionId of Array.from(this.sessions.keys())) {
      this.unsubscribeFromSession(sessionId);
    }
  }
}

// Export singleton instance
export const sessionEventsManager = new SessionEventsManager();
