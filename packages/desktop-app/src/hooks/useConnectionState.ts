import { useCallback, useEffect, useState } from 'react';

import { sessionEventsManager } from './internal/sessionEventsManager';
import { sseSubscriptionManager, type SSEConnectionState } from './internal/sseSubscriptionManager';

export type ConnectionState = SSEConnectionState;

/**
 * Hook to track the connection state of the active sessions SSE stream.
 * Returns the current connection state and whether any reconnection is in progress.
 */
export function useActiveSessionsConnectionState(): {
  connectionState: ConnectionState;
  isReconnecting: boolean;
} {
  const [connectionState, setConnectionState] = useState<ConnectionState>(() =>
    sseSubscriptionManager.getConnectionState()
  );

  useEffect(() => {
    return sseSubscriptionManager.subscribeToConnectionState(setConnectionState);
  }, []);

  return {
    connectionState,
    isReconnecting: connectionState === 'reconnecting',
  };
}

/**
 * Hook to track the connection state of a specific session's event stream.
 * Returns the current connection state for that session.
 */
export function useSessionConnectionState(
  sessionId: string | null | undefined
): ConnectionState | null {
  const [connectionState, setConnectionState] = useState<ConnectionState | null>(() =>
    sessionId ? sessionEventsManager.getConnectionState(sessionId) : null
  );

  useEffect(() => {
    if (!sessionId) {
      setConnectionState(null);
      return;
    }

    // Get initial state
    setConnectionState(sessionEventsManager.getConnectionState(sessionId));

    // Subscribe to updates
    return sessionEventsManager.subscribeToConnectionState((sid, state) => {
      if (sid === sessionId) {
        setConnectionState(state);
      }
    });
  }, [sessionId]);

  return connectionState;
}

/**
 * Combined hook that returns the overall connection health.
 * Considers both active sessions stream and the specific session's stream (if provided).
 */
export function useConnectionHealth(sessionId?: string | null): {
  isConnected: boolean;
  isReconnecting: boolean;
  connectionState: ConnectionState;
  sessionConnectionState: ConnectionState | null;
} {
  const { connectionState: activeSessionsState, isReconnecting: activeSessionsReconnecting } =
    useActiveSessionsConnectionState();
  const sessionState = useSessionConnectionState(sessionId);

  // Consider disconnected if either stream is reconnecting or disconnected
  const isReconnecting =
    activeSessionsReconnecting || sessionState === 'reconnecting' || sessionState === 'connecting';

  const isConnected =
    activeSessionsState === 'connected' &&
    (sessionState === null || sessionState === 'connected' || sessionState === 'disconnected');

  return {
    isConnected,
    isReconnecting,
    connectionState: activeSessionsState,
    sessionConnectionState: sessionState,
  };
}
