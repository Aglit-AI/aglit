import { useEffect, useReducer } from 'react';

import { ActiveSession, sseSubscriptionManager } from './internal/sseSubscriptionManager';

/**
 * Hook to access active sessions from the backend.
 *
 * This hook subscribes to the backend SSE stream and returns the latest
 * active sessions data. The data is READ-ONLY - components cannot modify it.
 *
 * The backend is the single source of truth for session state.
 *
 * @example
 * ```tsx
 * function MyComponent() {
 *   const { sessions, getSession } = useActiveSessions();
 *
 *   const mySession = getSession('session-123');
 *   const isActive = mySession?.status === 'active';
 *
 *   return <div>{sessions.length} active sessions</div>;
 * }
 * ```
 */
export function useActiveSessions() {
  // Force re-render when manager notifies of updates
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);

  useEffect(() => {
    // Subscribe to SSE manager
    const unsubscribe = sseSubscriptionManager.subscribe(forceUpdate);

    return () => {
      unsubscribe();
    };
  }, []);

  return {
    /**
     * Get all active sessions as an array
     */
    sessions: sseSubscriptionManager.getSessions(),

    /**
     * Get all active sessions as a map (sessionId -> ActiveSession)
     */
    sessionsMap: sseSubscriptionManager.getSessionsMap(),

    /**
     * Get a specific session by sessionId
     */
    getSession: (sessionId: string): ActiveSession | undefined => {
      return sseSubscriptionManager.getSession(sessionId);
    },

    /**
     * Check if a session is currently active (status === 'active')
     */
    isSessionActive: (sessionId: string): boolean => {
      const session = sseSubscriptionManager.getSession(sessionId);
      return session?.status === 'active';
    },
  };
}
