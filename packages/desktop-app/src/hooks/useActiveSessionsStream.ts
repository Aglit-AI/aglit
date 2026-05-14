import { useEffect } from 'react';

import { acquireActiveSessionsStoreSubscription } from '../stores/sessionStreamingStore';

/**
 * Ensures the active sessions SSE manager is running while the caller is mounted.
 * All state synchronization is handled centrally inside the session streaming store.
 */
export function useActiveSessionsStream(enabled: boolean = true, agentId?: string | null): void {
  const normalizedAgentId =
    typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const release = acquireActiveSessionsStoreSubscription(normalizedAgentId);

    return () => {
      release();
    };
  }, [enabled, normalizedAgentId]);
}
