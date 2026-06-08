import { useEffect } from 'react';

import { acquireActiveSessionsStoreSubscription } from '../stores/sessionStreamingStore';

/**
 * Ensures the active sessions SSE manager is running while the caller is mounted.
 * All state synchronization is handled centrally inside the session streaming store.
 */
export function useActiveSessionsStream(
  enabled: boolean = true,
  _agentId?: string | null,
  scopeKey?: string | null
): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const release = acquireActiveSessionsStoreSubscription();

    return () => {
      release();
    };
  }, [enabled, scopeKey]);
}
