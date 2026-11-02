import { useEffect } from 'react';

import { acquireActiveSessionsStoreSubscription } from '../stores/sessionStreamingStore';

/**
 * Ensures the active sessions SSE manager is running while the caller is mounted.
 * All state synchronization is handled centrally inside the session streaming store.
 */
export function useActiveSessionsStream(enabled: boolean = true): void {
  // The shared store owns authenticated device/workspace scope changes. Callers' agent or
  // route keys must not independently tear down this device/workspace-wide subscription.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const release = acquireActiveSessionsStoreSubscription();

    return () => {
      release();
    };
  }, [enabled]);
}
