/**
 * IMPORTANT: This store is now a PROXY/ADAPTER around the new hook-based architecture.
 *
 * It does NOT maintain any state - it just forwards calls to the SSESubscriptionManager
 * and triggers re-renders when the backend SSE stream updates.
 *
 * This proxy layer allows existing code to continue working while we migrate to hooks.
 * The backend SSE stream is the single source of truth.
 */

import { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { create } from 'zustand';

import { sseSubscriptionManager, ActiveSession } from '../hooks/internal/sseSubscriptionManager';
import { SessionStreamType, StreamMedia } from '../types/sessionStreamTypes';
import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';

export interface ActivePausedAction {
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

type PausedActionInput = ActivePausedAction | SessionPausedAction | null | undefined;

export interface ActiveSessionMetadata {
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
  pausedAction?: PausedActionInput;
  status?: 'active' | 'stopped' | 'ended';
}

export interface ActiveSessionEntry extends Omit<ActiveSessionMetadata, 'pausedAction'> {
  startedAt: number;
  pausedAction?: ActivePausedAction | null;
}

export interface SessionViewSnapshot {
  conversation: SessionConversation | null;
  streamingOutput: string;
  pendingToolApproval?: SessionPausedAction | null;
  lastUpdated?: number;
}

export interface ActiveSessionSnapshot {
  agentId: string;
  streamId: string;
  sessionId?: string;
  startTime?: number;
  lastActivity?: number;
  agentName?: string;
  title?: string;
  status?: 'active' | 'stopped' | 'ended';
}

export type LiveStreamMedia = StreamMedia;

export interface LiveStreamEntry {
  streamId: string;
  title: string;
  media: LiveStreamMedia;
  streamType: SessionStreamType;
  updatedAt?: number;
  toolName?: string | null;
  format?: string;
  status?: 'running' | 'ended' | 'error';
  interaction?: StreamInteractionDefinition | null;
  recordingPath?: string;
  agentId?: string | null;
}

export type SessionLiveStreamMap = Record<string, LiveStreamEntry>;

interface SessionStreamingState {
  // Read-only getters that proxy to SSESubscriptionManager
  activeSessions: Record<string, ActiveSessionEntry>;
  liveStreams: Record<string, SessionLiveStreamMap>;
  sessionSnapshots: Record<string, SessionViewSnapshot>;

  // Deprecated mutation methods (no-ops for backward compatibility)
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string, status?: 'stopped' | 'ended') => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;

  // Live stream methods (still managed locally per component)
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  clearLiveStream: (sessionId: string, streamId?: string) => void;

  // Utility methods
  clearAll: () => void;
  cleanupOldSessions: (maxAgeMs?: number) => void;

  // Backend sync (called by SSE stream)
  syncActiveSessions: (snapshots: ActiveSessionSnapshot[]) => void;

  // Session snapshot methods (deprecated - state is now local)
  setSessionSnapshot: (sessionId: string, snapshot: SessionViewSnapshot) => void;
  updateSessionSnapshot: (sessionId: string, partial: Partial<SessionViewSnapshot>) => void;
  clearSessionSnapshot: (sessionId: string) => void;
}

// Local state for live streams (UI-only)
const liveStreamsState: Record<string, SessionLiveStreamMap> = {};

// Local state for session snapshots (deprecated, but kept for compatibility)
const sessionSnapshotsState: Record<string, SessionViewSnapshot> = {};

// Convert ActiveSession from SSE manager to ActiveSessionEntry for compatibility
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

/**
 * Zustand store that proxies to SSESubscriptionManager.
 * This is a compatibility layer - new code should use hooks directly.
 */
export const useSessionStreamingStore = create<SessionStreamingState>((set, get) => ({
  // Active sessions - updated by SSE subscription
  activeSessions: {},

  // Live streams are still managed locally (UI-only state)
  liveStreams: {},

  // Session snapshots (deprecated but kept for compatibility)
  sessionSnapshots: {},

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

  // Live stream methods still work (UI-only state)
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => {
    if (!entry) {
      // If entry is null, clear all streams for this session
      delete liveStreamsState[sessionId];
    } else {
      // Add/update stream
      if (!liveStreamsState[sessionId]) {
        liveStreamsState[sessionId] = {};
      }
      liveStreamsState[sessionId][entry.streamId] = entry;
    }

    // Deep clone to ensure all nested objects get new references
    const newLiveStreams: Record<string, SessionLiveStreamMap> = {};
    for (const [sid, streams] of Object.entries(liveStreamsState)) {
      newLiveStreams[sid] = { ...streams };
    }

    // Force re-render by creating new references at all levels
    set({ liveStreams: newLiveStreams });
  },

  clearLiveStream: (sessionId: string, streamId?: string) => {
    if (streamId) {
      // Clear specific stream
      if (liveStreamsState[sessionId]) {
        delete liveStreamsState[sessionId][streamId];
      }
    } else {
      // Clear all streams for session
      delete liveStreamsState[sessionId];
    }

    // Deep clone to ensure all nested objects get new references
    const newLiveStreams: Record<string, SessionLiveStreamMap> = {};
    for (const [sid, streams] of Object.entries(liveStreamsState)) {
      newLiveStreams[sid] = { ...streams };
    }

    // Force re-render by creating new references at all levels
    set({ liveStreams: newLiveStreams });
  },

  clearAll: () => {
    // Clear local state only (backend state managed via SSE)
    Object.keys(liveStreamsState).forEach(key => delete liveStreamsState[key]);
    Object.keys(sessionSnapshotsState).forEach(key => delete sessionSnapshotsState[key]);

    // Trigger re-render
    set({});
  },

  cleanupOldSessions: (_maxAgeMs?: number) => {
    // No-op: Backend manages session lifecycle
    console.log('[Zustand Proxy] cleanupOldSessions is deprecated');
  },

  // Called by SSE stream to sync backend state
  syncActiveSessions: (_snapshots: ActiveSessionSnapshot[]) => {
    // No-op: The SSE manager handles updates automatically
    // This method is deprecated but kept for compatibility
  },

  // Session snapshot methods (deprecated - state is now local to components)
  setSessionSnapshot: (sessionId: string, snapshot: SessionViewSnapshot) => {
    sessionSnapshotsState[sessionId] = snapshot;
    set({});
  },

  updateSessionSnapshot: (sessionId: string, partial: Partial<SessionViewSnapshot>) => {
    if (sessionSnapshotsState[sessionId]) {
      sessionSnapshotsState[sessionId] = {
        ...sessionSnapshotsState[sessionId],
        ...partial,
      };
    } else {
      sessionSnapshotsState[sessionId] = {
        conversation: null,
        streamingOutput: '',
        ...partial,
      };
    }
    set({});
  },

  clearSessionSnapshot: (sessionId: string) => {
    delete sessionSnapshotsState[sessionId];
    set({});
  },
}));

// Debounce Zustand updates to reduce re-renders
let debounceTimer: number | null = null;
const ZUSTAND_UPDATE_DEBOUNCE_MS = 100;

// Subscribe to SSE manager and update Zustand state when backend state changes
sseSubscriptionManager.subscribe(() => {
  // Clear any pending update
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
  }

  // Schedule a debounced update
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;

    const sessionsMap = sseSubscriptionManager.getSessionsMap();

    // Convert SSE manager sessions to ActiveSessionEntry format
    const activeSessions: Record<string, ActiveSessionEntry> = {};
    for (const [sessionId, session] of Object.entries(sessionsMap)) {
      activeSessions[sessionId] = toActiveSessionEntry(session);
    }

    // Update Zustand state with new sessions data
    useSessionStreamingStore.setState({ activeSessions });
  }, ZUSTAND_UPDATE_DEBOUNCE_MS);
});
