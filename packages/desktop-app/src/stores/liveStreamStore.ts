/**
 * Live Stream Store
 *
 * Dedicated Zustand store for live stream state management.
 * Stores LiveStream objects directly - the frontend is a simple presentation layer.
 *
 * Key design principles:
 * - Store holds LiveStream directly (no custom entry type)
 * - Components render from event.frames array
 * - Derived values (title, etc.) computed via utility functions
 */

import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';

import type {
  FileFrame,
  LiveStream,
  LiveStreamFrameEntry,
  TerminalFrame,
  ToolAnnotation,
  VisualFrame,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle, isWellKnownAppId } from '@aglit-ai/types';

// ============================================================================
// Types
// ============================================================================

/**
 * Map of streamId -> LiveStream for a session
 */
export type SessionStreamMap = Record<string, LiveStream>;

/**
 * Terminal chunk snapshot for incremental updates
 */
interface TerminalChunkSnapshot {
  chunk: string;
  revision: number;
  timestamp: number;
  sequence?: number;
}

// ============================================================================
// Store State Interface
// ============================================================================

export interface LiveStreamState {
  // ---- Stream data ----
  /** Map of sessionId -> streamId -> LiveStream */
  streams: Record<string, SessionStreamMap>;
  /** Sessions that have ended (for cleanup) */
  endedSessions: Record<string, boolean>;
  /** Terminal chunks for incremental updates */
  terminalChunks: Record<string, Record<string, TerminalChunkSnapshot>>;

  // ---- Actions ----
  /** Ingest a new live stream event (merges with existing) */
  ingestEvent: (sessionId: string, event: LiveStream, agentId?: string) => void;
  /** Update or replace a stream */
  updateStream: (sessionId: string, event: LiveStream, agentId?: string) => void;
  /** Clear a specific stream or all streams for a session */
  clearStream: (sessionId: string, streamId?: string) => void;
  /** Hydrate streams from persisted/fetched data */
  hydrateStreams: (sessionId: string, events: LiveStream[], agentId?: string) => void;
  /** Mark a session as ended */
  markSessionEnded: (sessionId: string) => void;

  // ---- Terminal-specific ----
  /** Record a terminal chunk for incremental updates */
  recordTerminalChunk: (
    sessionId: string,
    streamId: string,
    chunk: string,
    sequence?: number | null
  ) => void;
  /** Clear terminal chunks */
  clearTerminalChunks: (sessionId: string, streamId?: string) => void;

  // ---- Utilities ----
  /** Get all streams for a session */
  getSessionStreams: (sessionId: string) => LiveStream[];
  /** Get a specific stream */
  getStream: (sessionId: string, streamId: string) => LiveStream | null;
  /** Clear all state */
  clearAll: () => void;
}

// ============================================================================
// Merge Utilities
// ============================================================================

/**
 * Merge frames based on type:
 * - Terminal: replace (latest is full snapshot)
 * - Visual/File: accumulate (for scrubbing)
 */
function mergeFrames(
  existing: LiveStreamFrameEntry[] | undefined,
  incoming: LiveStreamFrameEntry[] | undefined
): LiveStreamFrameEntry[] {
  if (!incoming || incoming.length === 0) {
    return existing || [];
  }

  const firstIncoming = incoming[0];
  if (!firstIncoming) {
    return existing || [];
  }

  // Terminal frames replace (they contain full text)
  if (firstIncoming.type === 'terminal') {
    return incoming;
  }

  // Visual and file frames accumulate
  const currentFrames = existing || [];
  const existingTimestamps = new Set(currentFrames.map(f => f.timestamp));
  const uniqueNewFrames = incoming.filter(f => !existingTimestamps.has(f.timestamp));
  return [...currentFrames, ...uniqueNewFrames];
}

/**
 * Merge annotations (accumulate, dedupe by timestamp)
 */
function mergeAnnotations(
  existing: ToolAnnotation[] | undefined,
  incoming: ToolAnnotation[] | undefined
): ToolAnnotation[] {
  if (!incoming || incoming.length === 0) {
    return existing || [];
  }
  const currentAnnotations = existing || [];
  const existingTimestamps = new Set(currentAnnotations.map(a => a.timestamp));
  const uniqueNew = incoming.filter(a => !existingTimestamps.has(a.timestamp));
  return [...currentAnnotations, ...uniqueNew];
}

/**
 * Merge incoming event with existing event
 */
const sanitizeIdentityValue = (value?: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const preferIdentityValue = (
  incoming: string | null | undefined,
  existing: string | null | undefined,
  fallback: string,
  placeholders: string[] = []
): string => {
  const normalizedIncoming = sanitizeIdentityValue(incoming);
  const normalizedExisting = sanitizeIdentityValue(existing);
  const isPlaceholder = (value: string | null): boolean => {
    if (!value) {
      return false;
    }
    const lower = value.toLowerCase();
    return placeholders.some(entry => entry.toLowerCase() === lower);
  };

  if (normalizedIncoming && !isPlaceholder(normalizedIncoming)) {
    return normalizedIncoming;
  }
  if (normalizedExisting && !isPlaceholder(normalizedExisting)) {
    return normalizedExisting;
  }
  if (normalizedIncoming) {
    return normalizedIncoming;
  }
  if (normalizedExisting) {
    return normalizedExisting;
  }
  return fallback;
};

function mergeEvents(existing: LiveStream | undefined, incoming: LiveStream): LiveStream {
  if (!existing) {
    return {
      ...incoming,
      frames: incoming.frames || [],
      annotations: incoming.annotations || [],
      createdAt: incoming.createdAt || incoming.timestamp || Date.now(),
    };
  }

  const now = Date.now();
  const resolvedAppId = preferIdentityValue(incoming.appId, existing.appId, 'app', ['app']);
  const resolvedAppName = preferIdentityValue(incoming.appName, existing.appName, 'App', ['app']);
  const resolvedWindowId = preferIdentityValue(
    incoming.windowId,
    existing.windowId,
    sanitizeIdentityValue(existing.streamId) ?? sanitizeIdentityValue(incoming.streamId) ?? ''
  );
  const resolvedWindowName = preferIdentityValue(
    incoming.windowName,
    existing.windowName,
    'Window',
    ['window']
  );

  return {
    // Identity from incoming (fallback to existing snapshot)
    streamId: incoming.streamId,
    appId: resolvedAppId,
    appName: resolvedAppName,
    appIcon: incoming.appIcon ?? existing.appIcon,
    windowId: resolvedWindowId,
    windowName: resolvedWindowName,

    // Context - preserve from existing if not in incoming
    sessionId: incoming.sessionId || existing.sessionId,
    agentId: incoming.agentId || existing.agentId,

    // Merge frames and annotations
    frames: mergeFrames(existing.frames, incoming.frames),
    annotations: mergeAnnotations(existing.annotations, incoming.annotations),

    // Timestamps - preserve createdAt, update others
    timestamp: incoming.timestamp || now,
    createdAt: existing.createdAt || incoming.createdAt || now,
    updatedAt: incoming.updatedAt || now,

    // Status - incoming takes precedence if specified
    status: incoming.status || existing.status || 'running',
  };
}

/**
 * Get activity timestamp for sorting (most recent frame/annotation)
 */
function getActivityTimestamp(event: LiveStream): number {
  const annotations = event.annotations || [];
  if (annotations.length > 0) {
    const lastAnnotation = annotations[annotations.length - 1];
    if (lastAnnotation?.timestamp) {
      return lastAnnotation.timestamp;
    }
  }

  const frames = event.frames || [];
  const appId = event.appId;
  const isDesktopStream = appId === WELL_KNOWN_APP_IDS.DESKTOP;
  const isNativeAppStream =
    typeof appId === 'string' && appId.length > 0 && !isWellKnownAppId(appId);
  const shouldIgnoreFrameRecency = isDesktopStream || isNativeAppStream;

  if (!shouldIgnoreFrameRecency && frames.length > 0) {
    const lastFrame = frames[frames.length - 1];
    if (lastFrame?.timestamp) {
      return lastFrame.timestamp;
    }
  }

  return event.updatedAt || event.timestamp || event.createdAt || 0;
}

// ============================================================================
// Store
// ============================================================================

export const useLiveStreamStore = create<LiveStreamState>()(
  subscribeWithSelector((set, get) => ({
    // ---- Initial state ----
    streams: {},
    endedSessions: {},
    terminalChunks: {},

    // ---- Actions ----

    ingestEvent: (sessionId, event, agentId) => {
      // Skip session_stop pseudo-events - they shouldn't appear as streams
      if (event.appId === 'session' || (event as any).type === 'session_stop') {
        return;
      }

      set(state => {
        const sessionStreams = state.streams[sessionId] || {};
        const existing = sessionStreams[event.streamId];
        const merged = mergeEvents(existing, event);

        // Add context fields for interaction support
        merged.sessionId = sessionId;
        if (agentId) {
          merged.agentId = agentId;
        }

        return {
          streams: {
            ...state.streams,
            [sessionId]: {
              ...sessionStreams,
              [event.streamId]: merged,
            },
          },
        };
      });
    },

    updateStream: (sessionId, event, agentId) => {
      set(state => {
        const sessionStreams = state.streams[sessionId] || {};
        // Add context fields for interaction support
        const updatedEvent = { ...event };
        updatedEvent.sessionId = sessionId;
        if (agentId) {
          updatedEvent.agentId = agentId;
        }
        return {
          streams: {
            ...state.streams,
            [sessionId]: {
              ...sessionStreams,
              [event.streamId]: updatedEvent,
            },
          },
        };
      });
    },

    clearStream: (sessionId, streamId) => {
      set(state => {
        if (!streamId) {
          // Clear all streams for session
          const { [sessionId]: _, ...rest } = state.streams;
          return { streams: rest };
        }
        // Clear specific stream
        const sessionStreams = state.streams[sessionId];
        if (!sessionStreams) return state;
        const { [streamId]: _, ...restStreams } = sessionStreams;
        return {
          streams: {
            ...state.streams,
            [sessionId]: restStreams,
          },
        };
      });
    },

    hydrateStreams: (sessionId, events, agentId) => {
      set(state => {
        const sessionStreams: SessionStreamMap = {};
        for (const event of events) {
          // Add context fields for interaction support
          const updatedEvent = { ...event };
          updatedEvent.sessionId = sessionId;
          if (agentId) {
            updatedEvent.agentId = agentId;
          }
          sessionStreams[event.streamId] = updatedEvent;
        }
        return {
          streams: {
            ...state.streams,
            [sessionId]: {
              ...state.streams[sessionId],
              ...sessionStreams,
            },
          },
        };
      });
    },

    markSessionEnded: sessionId => {
      set(state => ({
        endedSessions: {
          ...state.endedSessions,
          [sessionId]: true,
        },
      }));
    },

    recordTerminalChunk: (sessionId, streamId, chunk, sequence) => {
      set(state => {
        const sessionChunks = state.terminalChunks[sessionId] || {};
        const existing = sessionChunks[streamId];
        const revision = (existing?.revision || 0) + 1;

        return {
          terminalChunks: {
            ...state.terminalChunks,
            [sessionId]: {
              ...sessionChunks,
              [streamId]: {
                chunk,
                revision,
                timestamp: Date.now(),
                sequence: sequence ?? undefined,
              },
            },
          },
        };
      });
    },

    clearTerminalChunks: (sessionId, streamId) => {
      set(state => {
        if (!streamId) {
          const { [sessionId]: _, ...rest } = state.terminalChunks;
          return { terminalChunks: rest };
        }
        const sessionChunks = state.terminalChunks[sessionId];
        if (!sessionChunks) return state;
        const { [streamId]: _, ...restChunks } = sessionChunks;
        return {
          terminalChunks: {
            ...state.terminalChunks,
            [sessionId]: restChunks,
          },
        };
      });
    },

    getSessionStreams: sessionId => {
      const sessionStreams = get().streams[sessionId];
      if (!sessionStreams) return [];
      return Object.values(sessionStreams).sort(
        (a, b) => getActivityTimestamp(b) - getActivityTimestamp(a)
      );
    },

    getStream: (sessionId, streamId) => {
      return get().streams[sessionId]?.[streamId] || null;
    },

    clearAll: () => {
      set({ streams: {}, endedSessions: {}, terminalChunks: {} });
    },
  }))
);

// ============================================================================
// Utility Functions (for components)
// ============================================================================

/**
 * Get derived title for display
 */
export function getStreamTitle(event: LiveStream): string {
  return deriveStreamTitle(event.appName, event.windowName);
}

/**
 * Get the latest visual frame path for a stream
 */
export function getLatestVisualPath(event: LiveStream): string | null {
  const frames = event.frames;
  if (!frames || frames.length === 0) return null;

  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (frame.type === 'visual') {
      return (frame as VisualFrame).path;
    }
  }
  return null;
}

/**
 * Get the latest terminal text for a stream
 */
export function getLatestTerminalText(event: LiveStream): string | null {
  const frames = event.frames;
  if (!frames || frames.length === 0) return null;

  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (frame.type === 'terminal') {
      return (frame as TerminalFrame).text;
    }
  }
  return null;
}

/**
 * Get the latest file frame for a stream
 */
export function getLatestFileFrame(event: LiveStream): FileFrame | null {
  const frames = event.frames;
  if (!frames || frames.length === 0) return null;

  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (frame.type === 'file') {
      return frame as FileFrame;
    }
  }
  return null;
}

/**
 * Get all file frames for history navigation
 */
export function getFileFrames(event: LiveStream): FileFrame[] {
  return (event.frames || []).filter((f): f is FileFrame => f.type === 'file');
}

/**
 * Get all visual frames for playback
 */
export function getVisualFrames(event: LiveStream): VisualFrame[] {
  return (event.frames || []).filter((f): f is VisualFrame => f.type === 'visual');
}

/**
 * Check if stream is a terminal stream
 */
export function isTerminalStream(event: LiveStream): boolean {
  return event.appId === WELL_KNOWN_APP_IDS.TERMINAL;
}

/**
 * Check if stream is a browser stream
 */
export function isBrowserStream(event: LiveStream): boolean {
  return event.appId === WELL_KNOWN_APP_IDS.BROWSER;
}

/**
 * Check if stream is a file stream
 */
export function isFileStream(event: LiveStream): boolean {
  return event.appId === WELL_KNOWN_APP_IDS.FILE;
}

/**
 * Check if stream is a desktop stream
 */
export function isDesktopStream(event: LiveStream): boolean {
  return event.appId === WELL_KNOWN_APP_IDS.DESKTOP;
}

/**
 * Check if stream is running
 */
export function isStreamRunning(event: LiveStream): boolean {
  return event.status === 'running';
}
