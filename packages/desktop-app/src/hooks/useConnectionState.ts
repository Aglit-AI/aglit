import { useEffect, useState } from 'react';

import { sseSubscriptionManager, type SSEConnectionState } from './internal/sseSubscriptionManager';

type ConnectionState = SSEConnectionState;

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
