/**
 * Session Streaming Store
 *
 * Zustand store for active session state management.
 * Proxies to SSESubscriptionManager for real-time session updates.
 *
 * NOTE: Live stream state has been moved to liveStreamStore.ts.
 * This store only handles session lifecycle (active/ended) state.
 */

import { create } from 'zustand';

import { sseSubscriptionManager, ActiveSession } from '../hooks/internal/sseSubscriptionManager';

// ============================================================================
// Types
// ============================================================================

interface ActivePausedAction {
  id: string;
  type: 'tool';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  updatedAt?: string;
  agentId: string;
  sessionId?: string;
  tool: {
    name: string;
    resolvedId?: string | null;
    arguments: Record<string, unknown>;
  };
  message?: string;
}

interface ActiveSessionMetadata {
  agentId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
  streamId?: string | null;
  streamingOutput?: string | null;
  streamingUpdatedAt?: number;
  isStreaming?: boolean;
  hasPendingApproval?: boolean;
  pausedAction?: ActivePausedAction | null;
  status?: 'active' | 'stopped' | 'ended';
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

  // Deprecated mutation methods (no-ops for backward compatibility)
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string, status?: 'stopped' | 'ended') => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;

  // Session lifecycle
  markSessionEnded: (sessionId: string) => void;
  markSessionStoppedLocally: (sessionId: string) => void;

  // Utility methods
  clearAll: () => void;
  cleanupOldSessions: (maxAgeMs?: number) => void;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Convert SSE manager ActiveSession to store ActiveSessionEntry.
 */
const toActiveSessionEntry = (session: ActiveSession): ActiveSessionEntry => {
  return {
    startedAt: session.startTime,
    agentId: session.agentId,
    agentName: session.agentName,
    title: session.title,
    provider: session.provider,
    lastActivity: session.lastActivity,
    streamId: session.streamId,
    status: session.status,
    // These fields don't exist on ActiveSession but are expected by old code
    streamingOutput: null,
    streamingUpdatedAt: session.lastActivity,
    // Use messageStreamActive to track actual model streaming (not just session being active)
    isStreaming: session.messageStreamActive ?? false,
    hasPendingApproval: false,
    pausedAction: null,
  };
};

// ============================================================================
// Store Implementation
// ============================================================================

/**
 * Zustand store that proxies to SSESubscriptionManager.
 * This is a compatibility layer - new code should use hooks directly.
 */
export const useSessionStreamingStore = create<SessionStreamingState>((set, get) => {
  return {
    // Session state - updated by SSE subscription
    activeSessions: {},
    endedSessions: {},

    // DEPRECATED: markActive is now a no-op
    // Backend manages session state via SSE
    markActive: (_sessionId: string, _metadata?: ActiveSessionMetadata) => {
      // No-op: Backend is source of truth
    },

    // DEPRECATED: markComplete is now a no-op
    // Backend manages session state via SSE
    markComplete: (_sessionId: string, _status?: 'stopped' | 'ended') => {
      // No-op: Backend is source of truth
    },

    replaceSessionId: (_currentId: string, _nextId: string) => {
      // No-op: Not needed with new architecture
      console.log('[Zustand Proxy] replaceSessionId is deprecated');
    },

    isActive: (sessionId: string) => {
      const session = sseSubscriptionManager.getSession(sessionId);
      return session?.status === 'active';
    },

    markSessionEnded: (sessionId: string) => {
      if (!sessionId) {
        return;
      }
      const current = get().endedSessions;
      if (current[sessionId]) {
        return;
      }
      set({ endedSessions: { ...current, [sessionId]: true } });
    },

    markSessionStoppedLocally: (sessionId: string) => {
      if (!sessionId) {
        return;
      }
      // Delegate to SSE manager for persistent local override
      sseSubscriptionManager.markSessionStoppedLocally(sessionId);
    },

    clearAll: () => {
      set({ endedSessions: {} });
    },

    cleanupOldSessions: (_maxAgeMs?: number) => {
      // No-op: Backend manages session lifecycle
      console.log('[Zustand Proxy] cleanupOldSessions is deprecated');
    },
  };
});

// ============================================================================
// SSE Subscription Management
// ============================================================================

// Debounce Zustand updates to reduce re-renders
let debounceTimer: number | null = null;
const ZUSTAND_UPDATE_DEBOUNCE_MS = 100;

// Helper to perform the actual state update
const performStateUpdate = () => {
  const sessionsMap = sseSubscriptionManager.getSessionsMap();

  // Debug: Log when sessions are updated
  const sessionCount = Object.keys(sessionsMap).length;
  if (sessionCount > 0) {
    console.log('📊 [SessionStreamingStore] Updating state with sessions:', {
      count: sessionCount,
      sessions: Object.entries(sessionsMap).map(([id, s]) => ({
        id,
        status: s.status,
        agentName: s.agentName,
      })),
    });
  }

  // Convert SSE manager sessions to ActiveSessionEntry format
  const activeSessions: Record<string, ActiveSessionEntry> = {};
  for (const [sessionId, session] of Object.entries(sessionsMap)) {
    activeSessions[sessionId] = toActiveSessionEntry(session);
  }

  // Update Zustand state with new sessions data and track ended sessions
  useSessionStreamingStore.setState(currentState => {
    const nextEnded = { ...currentState.endedSessions };
    for (const [sessionId, entry] of Object.entries(activeSessions)) {
      if (entry.status === 'ended') {
        nextEnded[sessionId] = true;
      } else if (entry.status === 'active' || entry.status === 'stopped') {
        if (nextEnded[sessionId]) {
          delete nextEnded[sessionId];
        }
      }
    }
    const recentlyEnded = sseSubscriptionManager.getRecentlyEndedSessionIds();
    for (const sessionId of recentlyEnded) {
      nextEnded[sessionId] = true;
    }
    return {
      ...currentState,
      activeSessions,
      endedSessions: nextEnded,
    };
  });
};

const subscribeStoreToSseManager = () => {
  return sseSubscriptionManager.subscribe((immediate?: boolean) => {
    if (immediate) {
      console.log('⚡ [SessionStreamingStore] Immediate state update triggered (session stop/end)');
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

let storeSubscriberCount = 0;
let sseManagerUnsubscribe: (() => void) | null = null;

export const acquireActiveSessionsStoreSubscription = (): (() => void) => {
  if (typeof window === 'undefined') {
    return () => {};
  }

  storeSubscriberCount += 1;
  if (storeSubscriberCount === 1) {
    sseManagerUnsubscribe = subscribeStoreToSseManager();
  }

  return () => {
    storeSubscriberCount = Math.max(0, storeSubscriberCount - 1);
    if (storeSubscriberCount === 0) {
      if (sseManagerUnsubscribe) {
        sseManagerUnsubscribe();
        sseManagerUnsubscribe = null;
      }
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    }
  };
};
