import {isCustomerHostGuestView} from '../../api/customer-host-transport';
import { mobileNativeRuntimeBridge } from '../../api/private-native-runtime';
import {
  runtimeAPI,
  getRuntimeAPI,
  type RuntimeEncryptedPayloadEnvelope,
} from '../../api/runtime-api';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';
import { useVoiceServiceStore } from '../../stores/voiceServiceStore';
import analyticsService from '../../analytics';
import { getPublicChatAuthSessionId, isRemoteAccessPagePath } from '../../config/api';
import { isRemoteDeviceOnlySurfaceRoutePath } from '../../config/remote-route-paths';
import { getRemoteRuntime, isUserRemoteRuntime } from '../../config/remote-runtime';
import { createConversationPipeline } from '../useConversationPipeline';
import {
  decryptBody as decryptSymmetricBody,
  isEncryptedPayload as isSymmetricEncryptedPayload,
} from '../../utils/symmetricCrypto';
import { AsyncSubscriptionClaims } from './asyncSubscriptionClaims';
import { scheduleSessionNotification } from './sessionNotificationThrottle';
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
const PROVIDER_ERROR_EVENT_TYPES = new Set(['provider_error', 'provider_quota_exceeded']);

// Reconnection configuration
const MIN_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 30000;
const MAX_RETRY_ATTEMPTS = 10;
const REMOTE_MAX_RETRY_ATTEMPTS = 120;
// The server sends a comment every 30 seconds; allow two missed keepalives.
const STREAM_INACTIVITY_MS = 90000;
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
  agentId: string;
  events: SessionEvent[];
  eventCursor: number;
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
  private blockedHttpSessions = new Set<string>();
  private streamWatchdogTimers: Map<string, number> = new Map();
  private readonly NOTIFY_THROTTLE_MS = 50; // Throttle notifications to max 20/sec per session (reduced from 100ms)
  private readonly MAX_EVENTS_PER_SESSION = 2500;
  private recentHistoryRefreshTimer: number | null = null;
  private recentEventSignatures: Map<string, { order: string[]; set: Set<string> }> = new Map();
  private primedPublicSessions: Set<string> = new Set();
  private wakeWordPipeline = createConversationPipeline({
    isEnabled: () => true,
    getSessionId: async sessionIdOverride => sessionIdOverride ?? null,
    sendText: (text, { sessionId, agentId }) => {
      if (!agentId) {
        console.warn('[WakeWordConversationPipeline] Missing agentId for dispatch');
        return;
      }
      const voiceState = useVoiceServiceStore.getState();
      voiceState.sendTextMessage(text, agentId, sessionId);
    },
    logPrefix: 'WakeWordConversationPipeline',
  });

  constructor() {
    this.isElectron = typeof window !== 'undefined' && Boolean((window as any).electronAPI);

    const overlayAPI = typeof window !== 'undefined' ? (window as any).avatarOverlayAPI : undefined;
    if (overlayAPI?.onSessionEvent) {
      overlayAPI.onSessionEvent(
        (incoming: {
          type: string;
          payload: unknown;
          sessionId?: string | null;
          agentId?: string | null;
        }) => {
          const { type, payload } = incoming;
          if (!payload || typeof payload !== 'object') {
            return;
          }

          // Handle wake word text injection into existing voice session
          if (type === 'wake_word_text_inject') {
            const payloadRecord = payload as Record<string, unknown>;
            const text = payloadRecord.text as string | undefined;
            if (text && typeof text === 'string' && text.trim()) {
              // Get the active subscription from voice service to find agentId
              const voiceState = useVoiceServiceStore.getState();
              const activeSub = Array.from(voiceState.subscriptions?.values() ?? []).find(
                s => s.serverLoop
              );
              if (activeSub?.agentId && activeSub?.sessionId) {
                console.log('[SessionEventsManager] Injecting wake word text into voice session:', {
                  sessionId: activeSub.sessionId,
                  agentId: activeSub.agentId,
                  text: text.slice(0, 50) + (text.length > 50 ? '...' : ''),
                });
                void this.wakeWordPipeline.sendUserText(text.trim(), {
                  source: 'wake-word-inject',
                  sessionId: activeSub.sessionId,
                  agentId: activeSub.agentId,
                });
              }
            }
            return;
          }

          const payloadRecord = payload as Record<string, unknown>;
          const forwardedEvent = payloadRecord.event as SessionEvent | undefined;
          const incomingSessionId =
            typeof incoming.sessionId === 'string' && incoming.sessionId.trim().length > 0
              ? incoming.sessionId
              : undefined;
          const forwardedSessionId =
            (payloadRecord.sessionId as string | undefined) ||
            incomingSessionId ||
            (forwardedEvent as { sessionId?: string } | undefined)?.sessionId;
          const eventToInject: SessionEvent | undefined =
            forwardedEvent ?? (payloadRecord as unknown as SessionEvent);

          if (!forwardedSessionId || !eventToInject) {
            return;
          }

          const normalizedEvent =
            typeof (eventToInject as any).type === 'string'
              ? eventToInject
              : ({ ...eventToInject, type } as SessionEvent);
          this.injectEvent(forwardedSessionId, normalizedEvent);
        }
      );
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
  retainSession(sessionId: string, agentId: string, scope: SessionEventScope): () => void {
    const lease = this.retainedSessions.get(sessionId) ?? {
      count: 0,
      preexisting: this.isSubscribed(sessionId),
    };
    lease.count += 1;
    this.retainedSessions.set(sessionId, lease);
    void this.subscribeToSession(sessionId, agentId, scope).catch(error => {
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
  subscribeToBackgroundSession(sessionId: string, agentId: string): Promise<void> {
    const lease = this.retainedSessions.get(sessionId);
    if (lease) lease.preexisting = true;
    return this.subscribeToSession(sessionId, agentId);
  }

  /**
   * Force a session stream to reconnect while preserving the buffered event history.
   */
  async forceReconnect(sessionId: string, agentId?: string): Promise<void> {
    const resolvedAgentId = agentId?.trim() || this.sessions.get(sessionId)?.agentId?.trim() || '';
    if (!resolvedAgentId) {
      throw new Error(`agentId is required to reconnect session ${sessionId}`);
    }

    const existingRetryTimer = this.retryTimers.get(sessionId);
    if (existingRetryTimer) {
      clearTimeout(existingRetryTimer);
      this.retryTimers.delete(sessionId);
    }

    this.blockedHttpSessions.delete(sessionId);
    this.unsubscribeFromStream(sessionId);
    await this.subscribeToSession(sessionId, resolvedAgentId);
  }

  forceReconnectAllForScopeChange(): void {
    for (const [sessionId, store] of Array.from(this.sessions.entries())) {
      const agentId = store.agentId?.trim();
      if (!agentId) {
        continue;
      }
      void this.forceReconnect(sessionId, agentId).catch(error => {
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
      // Create a minimal store - agentId will be updated when proper subscription happens
      store = {
        sessionId,
        agentId: '',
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

    // Forward injected events to overlay window (same as processEvent does).
    // Without this, events arriving via global broadcast before a per-session
    // SSE subscription is established would never reach the overlay.
    const avatarMode =
      typeof window !== 'undefined' ? (window as any).electronAPI?.avatarMode : null;
    if (avatarMode?.forwardSessionEvent && !(window as any).avatarOverlayAPI) {
      const eventType =
        (event as { type?: string } | undefined)?.type ??
        (typeof event === 'object' && event ? 'event' : 'event');
      avatarMode.forwardSessionEvent(sessionId, String(eventType), { sessionId, event });
    }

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
    agentId: string,
    scope?: SessionEventScope
  ): Promise<void> {
    const previousStore = this.sessions.get(sessionId);
    const previousScope = previousStore?.scope;
    if (
      scope &&
      (previousStore?.agentId !== agentId || previousScope?.deviceId !== scope.deviceId)
    ) {
      this.unsubscribeFromSession(sessionId);
    }
    const isOverlay = typeof window !== 'undefined' && Boolean((window as any).avatarOverlayAPI);
    if (isOverlay) {
      sessionEventsDebugLog(
        `📡 [SessionEventsManager] Overlay skipping SSE subscription for session: ${sessionId}`
      );
      return;
    }

    // Already subscribed
    // Retaining another view cannot retry rejected credentials or a missing chat.
    // Auth/scope recovery and explicit Retry use forceReconnect to release this guard.
    if (this.blockedHttpSessions.has(sessionId)) return;
    if (this.isSubscribed(sessionId)) {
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
        agentId,
        scope,
        events: [],
        eventCursor: 0,
        lastEventTime: Date.now(),
        lastStreamActivityTime: 0,
        connectionState: 'connecting',
        retryAttempt: 0,
      });
    } else {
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

    if (isOverlay) {
      console.log('[SessionEventsManager] Overlay subscribing', {
        sessionId,
        agentId,
        transport: this.isElectron ? 'electron' : 'http',
      });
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
        this.subscribeElectron(sessionId, agentId);
      } else {
        this.subscribeHTTP(sessionId, agentId);
      }
    } finally {
      this.pendingSubscriptions.release(sessionId, subscriptionClaim);
    }
  }

  /**
   * Subscribe via Electron IPC
   */
  private subscribeElectron(sessionId: string, agentId: string): void {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.agentSessions?.streamSessionEvents) {
      sessionEventsDebugWarn(
        '⚠️ [SessionEventsManager] Electron IPC methods not available, falling back to HTTP'
      );
      this.subscribeHTTP(sessionId, agentId);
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
          return;
        }
        if (eventType === 'error' || eventType === 'disconnect') {
          sessionEventsDebugWarn(
            `⚠️ [SessionEventsManager] Electron stream disconnected for ${sessionId}:`,
            event
          );
          this.unsubscribeFromStream(sessionId);
          this.scheduleReconnect(sessionId, agentId);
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

    const unsubscribe = electronAPI.agentSessions.onSessionEventsStream(sessionId, handleEvent);
    this.electronUnsubscribes.set(sessionId, unsubscribe);

    void electronAPI.agentSessions.streamSessionEvents(sessionId);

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
  private scheduleReconnect(sessionId: string, agentId: string): void {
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

    const delay = Math.min(
      MAX_RETRY_DELAY_MS,
      MIN_RETRY_DELAY_MS * Math.pow(2, store.retryAttempt)
    );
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
        this.subscribeElectron(sessionId, agentId);
      } else {
        this.subscribeHTTP(sessionId, agentId);
      }
    }, delay);

    this.retryTimers.set(sessionId, timer);
  }

  /**
   * Subscribe via HTTP SSE
   */
  private subscribeHTTP(sessionId: string, agentId: string): void {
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
        const resolvedAgentId = (() => {
          if (agentId && agentId.trim().length > 0) {
            return agentId.trim();
          }
          return 'root-agent';
        })();

        // Use RuntimeAPI for consistent URL generation across all contexts
        let url = runtimeAPI.getSessionEventsStreamUrl(
          sessionId,
          resolvedAgentId ?? undefined,
          store?.scope
        );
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

          return fetch(url, {
            signal: controller.signal,
            credentials: 'include',
            headers: {
              ...(await runtimeAPI.getRequestHeaders('GET', undefined, {
                agentId: resolvedAgentId || undefined,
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
          throw Object.assign(
            new Error(`Failed to connect to session events stream: ${response.status}`),
            { status: response.status }
          );
        }

        const publicAuthSessionId = getPublicChatAuthSessionId();
        const isEncryptedStream = response.headers.get('x-aglit-encrypted') === '1';
        const remoteSessionAesKeyBase64 =
          isEncryptedStream && !publicAuthSessionId
            ? await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
            : null;

        // Successfully connected - reset retry state
        if (store) {
          store.retryAttempt = 0;
          store.lastStreamActivityTime = Date.now();
        }
        this.startStreamWatchdog(sessionId, agentId);
        this.updateConnectionState(sessionId, 'connected');
        sessionEventsDebugLog(`✅ [SessionEventsManager] Connected via HTTP SSE: ${sessionId}`);

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventCount = 0;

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
            this.scheduleReconnect(sessionId, agentId);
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
              if (isEncryptedStream && isPublicRemoteContext && publicAuthSessionId) {
                if (isSymmetricEncryptedPayload(event)) {
                  event = await decryptSymmetricBody(publicAuthSessionId, event);
                }
              } else if (isEncryptedStream && runtimeAPI.isSecurityEncryptedEnvelope(event)) {
                event = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                  event as RuntimeEncryptedPayloadEnvelope,
                  remoteSessionAesKeyBase64
                );
              }
              eventCount++;
              if (ENABLE_SESSION_EVENTS_DEBUG_LOGS) {
                sessionEventsDebugLog(
                  `📨 [SessionEventsManager] Event ${eventCount} for ${sessionId}:`,
                  event.type
                );
              } else if (ENABLE_TERMINAL_EVENT_LOGS && isTerminalEvent(event)) {
                logTerminalEventSummary(sessionId, eventCount, event);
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
        this.scheduleReconnect(sessionId, agentId);
      }
    };

    void connectToStream();
  }

  /**
   * Handle an event from a session
   */
  private handleEvent(sessionId: string, event: SessionEvent): void {
    const store = this.sessions.get(sessionId);
    if (!store) {
      if (ENABLE_SESSION_EVENTS_DEBUG_LOGS) {
        sessionEventsDebugWarn(
          `⚠️ [SessionEventsManager] Received event for untracked session: ${sessionId}`
        );
      }
      return;
    }

    // Skip connected acknowledgment
    if (event.type === 'connected') {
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

    const isOverlay = typeof window !== 'undefined' && Boolean((window as any).avatarOverlayAPI);
    if (isOverlay) {
      if (normalizedType === 'live_stream_event' || normalizedType === 'live_stream_snapshot') {
        const payload = (event as Record<string, unknown>).event;
        const streamId =
          payload && typeof payload === 'object'
            ? ((payload as Record<string, unknown>).streamId as string | undefined)
            : undefined;
        const frameCount =
          payload && typeof payload === 'object'
            ? ((payload as Record<string, unknown>).frames as unknown[])
            : undefined;
        console.log('[SessionEventsManager] Overlay event', {
          sessionId,
          type: normalizedType,
          streamId,
          frames: Array.isArray(frameCount) ? frameCount.length : undefined,
        });
      } else if (
        normalizedType === 'message_added' ||
        normalizedType === 'text_delta' ||
        normalizedType === 'message_stream_end' ||
        normalizedType === 'session_stop' ||
        normalizedType === 'session_finalized' ||
        normalizedType === 'provider_error' ||
        normalizedType === 'provider_quota_exceeded'
      ) {
        console.log('[SessionEventsManager] Overlay message event', {
          sessionId,
          type: normalizedType,
        });
      }
    }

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
        const agentId =
          asString(metadata?.agentId) ||
          asString(eventData?.agentId) ||
          asString((event as Record<string, unknown>).agentId) ||
          store.agentId;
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
          agentId,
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
              agentId,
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
            agentId,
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
      const agentId =
        asString((event as Record<string, unknown>).agentId) ||
        asString(eventData?.agentId) ||
        asString(metadata?.agentId) ||
        store.agentId;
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
          agentId,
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
        agentId: store.agentId,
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
          agentId: store.agentId,
          messageLength: content?.length,
        });
      }
    }

    // Store event
    store.events.push(event);
    store.eventCursor += 1;
    this.trimEvents(store);
    store.lastEventTime = Date.now();

    const avatarMode =
      typeof window !== 'undefined' ? (window as any).electronAPI?.avatarMode : null;
    if (avatarMode?.forwardSessionEvent && !(window as any).avatarOverlayAPI) {
      const eventType =
        (event as { type?: string } | undefined)?.type ??
        (typeof event === 'object' && event ? 'event' : 'event');
      avatarMode.forwardSessionEvent(sessionId, String(eventType), { sessionId, event });
    }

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
    if (store.events.length <= this.MAX_EVENTS_PER_SESSION) {
      return;
    }

    const excess = store.events.length - this.MAX_EVENTS_PER_SESSION;
    store.events.splice(0, excess);
  }

  private buildEventSignature(event: SessionEvent): string | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const type =
      typeof (event as { type?: unknown }).type === 'string'
        ? ((event as { type?: string }).type ?? '').toLowerCase()
        : 'event';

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
    this.sessions.delete(sessionId);
    this.recentEventSignatures.delete(sessionId);
    this.stopStreamWatchdog(sessionId);
  }

  private startStreamWatchdog(sessionId: string, agentId: string): void {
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
      this.scheduleReconnect(sessionId, agentId);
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
