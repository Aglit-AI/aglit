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

import { crossWindowSync } from './crossWindowSync';

import type {
  FileFrame,
  LiveStream,
  LiveStreamFrameEntry,
  TerminalFrame,
  ToolAnnotation,
  VisualFrame,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';

const MAX_FRAME_HISTORY_PER_STREAM = 120;
const MAX_ANNOTATION_HISTORY_PER_STREAM = 200;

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
 * Merge frames: all frame types now accumulate for history scrubbing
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

  // All frames accumulate (dedupe by content fingerprint).
  const frameKey = (frame: LiveStreamFrameEntry): string => {
    const timestamp = typeof frame.timestamp === 'number' ? frame.timestamp : 0;
    const path = getFramePath(frame) ?? '';

    switch (frame.type) {
      case 'visual':
      case 'terminal':
        return `${frame.type}:${timestamp}:${path}`;

      case 'file':
        return `${frame.type}:${timestamp}:${path}:${frame.operation ?? ''}:${frame.summary ?? ''}`;

      default: {
        // Defensive fallback for any future frame variants.
        const fallbackType =
          typeof (frame as { type?: string }).type === 'string'
            ? (frame as { type?: string }).type
            : 'unknown';
        return `${fallbackType}:${timestamp}:${path}`;
      }
    }
  };

  const currentFrames = existing || [];
  const existingKeys = new Set(currentFrames.map(frameKey));
  const uniqueNewFrames = incoming.filter(frame => {
    const key = frameKey(frame);
    if (existingKeys.has(key)) {
      return false;
    }
    existingKeys.add(key);
    return true;
  });

  const merged = [...currentFrames, ...uniqueNewFrames].sort((a, b) => a.timestamp - b.timestamp);
  if (merged.length <= MAX_FRAME_HISTORY_PER_STREAM) {
    return merged;
  }
  return merged.slice(-MAX_FRAME_HISTORY_PER_STREAM);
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
  const merged = [...currentAnnotations, ...uniqueNew].sort((a, b) => a.timestamp - b.timestamp);
  if (merged.length <= MAX_ANNOTATION_HISTORY_PER_STREAM) {
    return merged;
  }
  return merged.slice(-MAX_ANNOTATION_HISTORY_PER_STREAM);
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

const isMeaningfulIcon = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const getFramePath = (frame?: LiveStreamFrameEntry | null): string | null => {
  if (!frame) {
    return null;
  }
  if ((frame as VisualFrame).type === 'visual') {
    return (frame as VisualFrame).path ?? null;
  }
  if ((frame as FileFrame).type === 'file') {
    return (frame as FileFrame).summary ?? null;
  }
  return null;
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

  // Always merge frames and annotations, regardless of status.
  // We never block updates - new frames should always be shown.
  // Status handling is done at the end of the merge.

  const resolvedAppId = preferIdentityValue(incoming.appId, existing.appId, 'app', ['app']);
  const resolvedAppName = preferIdentityValue(incoming.appName, existing.appName, 'App', ['app']);
  const resolvedWindowId = preferIdentityValue(
    incoming.windowId,
    existing.windowId,
    sanitizeIdentityValue(existing.streamId) ?? sanitizeIdentityValue(incoming.streamId) ?? ''
  );
  const resolvedTabId =
    sanitizeIdentityValue(incoming.tabId) ?? sanitizeIdentityValue(existing.tabId) ?? undefined;
  const resolvedTabName =
    sanitizeIdentityValue(incoming.tabName) ?? sanitizeIdentityValue(existing.tabName) ?? undefined;
  const resolvedWindowName = preferIdentityValue(
    incoming.windowName,
    existing.windowName,
    'Window',
    ['window']
  );

  const mergedFrames = mergeFrames(existing.frames, incoming.frames);
  const mergedAnnotations = mergeAnnotations(existing.annotations, incoming.annotations);
  const existingFrames = existing.frames ?? [];
  const existingAnnotations = existing.annotations ?? [];
  const lastExistingFrame =
    existingFrames.length > 0 ? existingFrames[existingFrames.length - 1] : null;
  const lastMergedFrame = mergedFrames.length > 0 ? mergedFrames[mergedFrames.length - 1] : null;
  const frameContentChanged =
    mergedFrames.length !== existingFrames.length ||
    (lastExistingFrame?.timestamp ?? null) !== (lastMergedFrame?.timestamp ?? null) ||
    getFramePath(lastExistingFrame) !== getFramePath(lastMergedFrame);
  const annotationContentChanged =
    mergedAnnotations.length !== existingAnnotations.length ||
    ((existingAnnotations.length > 0
      ? existingAnnotations[existingAnnotations.length - 1]?.timestamp
      : null) ?? null) !==
      ((mergedAnnotations.length > 0
        ? mergedAnnotations[mergedAnnotations.length - 1]?.timestamp
        : null) ?? null);
  const now = Date.now();
  const hadExplicitTiming =
    typeof incoming.timestamp === 'number' || typeof incoming.updatedAt === 'number';
  const resolvedTimestamp =
    incoming.timestamp ??
    (frameContentChanged && lastMergedFrame?.timestamp
      ? lastMergedFrame.timestamp
      : (existing.timestamp ?? now));
  const resolvedUpdatedAt =
    incoming.updatedAt ??
    incoming.timestamp ??
    (frameContentChanged || annotationContentChanged || incoming.status !== undefined
      ? now
      : (existing.updatedAt ?? now));

  return {
    // Identity from incoming (fallback to existing snapshot)
    streamId: incoming.streamId,
    appId: resolvedAppId,
    appName: resolvedAppName,
    appIcon: isMeaningfulIcon(incoming.appIcon)
      ? incoming.appIcon
      : (existing.appIcon ?? incoming.appIcon ?? null),
    windowId: resolvedWindowId,
    tabId: resolvedTabId,
    tabName: resolvedTabName,
    windowName: resolvedWindowName,

    // Context - preserve from existing if not in incoming
    sessionId: incoming.sessionId || existing.sessionId,
    agentId: incoming.agentId || existing.agentId,

    // Merge frames and annotations
    frames: mergedFrames,
    annotations: mergedAnnotations,

    // Timestamps - preserve createdAt, update others
    timestamp: resolvedTimestamp,
    createdAt:
      existing.createdAt || incoming.createdAt || (hadExplicitTiming ? resolvedTimestamp : now),
    updatedAt: resolvedUpdatedAt,

    // Status: use incoming status if provided, otherwise keep existing.
    // All status transitions are allowed - a stream can go from ended/error
    // back to running if it receives new activity (e.g., follow-up actions).
    status: incoming.status || existing.status || 'running',
  };
}

const hasStreamChanged = (
  existing: LiveStream | undefined,
  next: LiveStream,
  useVisualFrameDiff = false
): boolean => {
  if (!existing) {
    return true;
  }
  const primitiveKeys: Array<keyof LiveStream> = [
    'appId',
    'appName',
    'appIcon',
    'windowId',
    'tabId',
    'tabName',
    'windowName',
    'sessionId',
    'agentId',
    'status',
    'timestamp',
    'updatedAt',
    'createdAt',
  ];
  for (const key of primitiveKeys) {
    if ((existing as any)[key] !== (next as any)[key]) {
      return true;
    }
  }

  const framesA = existing.frames ?? [];
  const framesB = next.frames ?? [];
  if (framesA.length !== framesB.length) {
    return true;
  }
  if (useVisualFrameDiff && framesA.length > 0 && framesB.length > 0) {
    const lastFrameA = framesA[framesA.length - 1];
    const lastFrameB = framesB[framesB.length - 1];
    const lastPathA = getFramePath(lastFrameA);
    const lastPathB = getFramePath(lastFrameB);
    if (
      (lastFrameA?.timestamp ?? null) !== (lastFrameB?.timestamp ?? null) ||
      lastPathA !== lastPathB
    ) {
      return true;
    }
  }

  const annotationsA = existing.annotations ?? [];
  const annotationsB = next.annotations ?? [];
  if (annotationsA.length !== annotationsB.length) {
    return true;
  }
  if (annotationsA.length > 0 && annotationsB.length > 0) {
    const lastA = annotationsA[annotationsA.length - 1];
    const lastB = annotationsB[annotationsB.length - 1];
    if ((lastA?.timestamp ?? null) !== (lastB?.timestamp ?? null)) {
      return true;
    }
  }

  return false;
};

/**
 * Get activity timestamp for sorting (most recent frame/annotation)
 * Priority: last tool time > created time > session start time (0 as fallback)
 */
function getActivityTimestamp(event: LiveStream): number {
  const candidates: number[] = [];

  if (
    typeof event.latestAnnotationTimestamp === 'number' &&
    Number.isFinite(event.latestAnnotationTimestamp)
  ) {
    candidates.push(event.latestAnnotationTimestamp);
  }

  const annotations = event.annotations || [];
  if (annotations.length > 0) {
    const lastAnnotation = annotations[annotations.length - 1];
    const annotationTimestamp = lastAnnotation?.timestamp;
    if (typeof annotationTimestamp === 'number' && Number.isFinite(annotationTimestamp)) {
      candidates.push(annotationTimestamp);
    }
  }

  const frames = event.frames || [];
  if (frames.length > 0) {
    const lastFrameTimestamp = frames.reduce((latest, frame) => {
      const ts = frame?.timestamp;
      return typeof ts === 'number' && Number.isFinite(ts) && ts > latest ? ts : latest;
    }, 0);
    if (lastFrameTimestamp > 0) {
      candidates.push(lastFrameTimestamp);
    }
  }

  if (typeof event.createdAt === 'number' && Number.isFinite(event.createdAt)) {
    candidates.push(event.createdAt);
  }

  if (typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)) {
    candidates.push(event.timestamp);
  }

  if (typeof event.updatedAt === 'number' && Number.isFinite(event.updatedAt)) {
    candidates.push(event.updatedAt);
  }

  if (candidates.length === 0) {
    return 0;
  }

  return Math.max(...candidates);
}

/** Generic window titles that indicate utility/popup windows */
const GENERIC_WINDOW_TITLES = new Set([
  'window',
  'popup',
  'dialog',
  'alert',
  'notification',
  'menu',
  'dropdown',
  'tooltip',
  'panel',
  'untitled',
  '',
]);

/**
 * Check if a stream has a meaningful (non-generic) window title.
 * Generic titles like "Window", empty, or matching the app name
 * indicate utility/popup windows rather than main content windows.
 */
function hasMeaningfulTitle(event: LiveStream): boolean {
  const title = (event.tabName || event.windowName || '').trim().toLowerCase();

  // Empty title is generic
  if (!title) return false;

  // Check against known generic titles
  if (GENERIC_WINDOW_TITLES.has(title)) return false;

  // Title that exactly matches app name is often a utility window
  const appName = (event.appName || '').trim().toLowerCase();
  if (title === appName) return false;

  // Title is meaningful
  return true;
}

/**
 * Calculate stream quality score for sorting.
 * Higher scores indicate more important/prominent streams.
 *
 * Scoring factors:
 * - Running status: +2,000,000 (show active streams first)
 * - Meaningful title: +1,000,000 (prioritize titled windows)
 * - Activity timestamp: +timestamp (most recent activity)
 */
function getStreamSortScore(event: LiveStream): number {
  let score = 0;

  const hasVisualFrames = getVisualFrames(event).length > 0;
  const isNonVisualStream = isTerminalStream(event) || isFileStream(event);

  // Strongly prefer running streams
  if (event.status === 'running') {
    score += 2_000_000_000_000;
  }

  // Prefer streams with meaningful titles
  if (hasMeaningfulTitle(event)) {
    score += 1_000_000_000_000;
  }

  // Penalize visual streams that never emitted frames (avoid empty previews)
  if (!isNonVisualStream && !hasVisualFrames) {
    score -= 900_000_000_000;
  }

  // Add activity timestamp for recency sorting
  score += getActivityTimestamp(event);

  return score;
}

const shouldIgnoreLiveStreamEvent = (event: LiveStream): boolean => {
  // Skip legacy chat "live stream" cards for create-chat/send-message flows.
  if (event.appId === WELL_KNOWN_APP_IDS.CHAT) {
    return true;
  }
  // Voice clips are persisted for debugging, but should not pollute stream UI.
  if (typeof event.streamId === 'string' && event.streamId.startsWith('voice_clip_latest:')) {
    return true;
  }
  return false;
};

type LiveStreamMatchHints = {
  sessionId?: string | null;
  streamId?: string | null;
  appId?: string | null;
  windowId?: string | null;
  tabId?: string | null;
};

const matchesLiveStreamHints = (event: LiveStream, hints: LiveStreamMatchHints): boolean => {
  const normalizedStreamId = sanitizeIdentityValue(hints.streamId);
  const normalizedAppId = sanitizeIdentityValue(hints.appId);
  const normalizedWindowId = sanitizeIdentityValue(hints.windowId);
  const normalizedTabId = sanitizeIdentityValue(hints.tabId);

  if (normalizedStreamId && sanitizeIdentityValue(event.streamId) === normalizedStreamId) {
    return true;
  }

  if (
    normalizedAppId &&
    sanitizeIdentityValue(event.appId) === normalizedAppId &&
    normalizedWindowId &&
    sanitizeIdentityValue(event.windowId) === normalizedWindowId
  ) {
    return true;
  }

  if (
    normalizedAppId &&
    sanitizeIdentityValue(event.appId) === normalizedAppId &&
    normalizedTabId &&
    sanitizeIdentityValue(event.tabId) === normalizedTabId
  ) {
    return true;
  }

  return false;
};

export function findBestMatchingLiveStreamAcrossSessions(
  streamsBySession: Record<string, SessionStreamMap>,
  hints: LiveStreamMatchHints
): LiveStream | null {
  let bestMatch: LiveStream | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  const normalizedSessionId = sanitizeIdentityValue(hints.sessionId);
  const normalizedStreamId = sanitizeIdentityValue(hints.streamId);
  const normalizedAppId = sanitizeIdentityValue(hints.appId);
  const normalizedWindowId = sanitizeIdentityValue(hints.windowId);
  const normalizedTabId = sanitizeIdentityValue(hints.tabId);

  for (const sessionStreams of Object.values(streamsBySession)) {
    for (const stream of Object.values(sessionStreams ?? {})) {
      if (shouldIgnoreLiveStreamEvent(stream) || !matchesLiveStreamHints(stream, hints)) {
        continue;
      }

      let score = getStreamSortScore(stream);
      if (normalizedStreamId && sanitizeIdentityValue(stream.streamId) === normalizedStreamId) {
        score += 5_000_000_000_000;
      }
      if (
        normalizedAppId &&
        sanitizeIdentityValue(stream.appId) === normalizedAppId &&
        normalizedWindowId &&
        sanitizeIdentityValue(stream.windowId) === normalizedWindowId
      ) {
        score += 4_000_000_000_000;
      }
      if (
        normalizedAppId &&
        sanitizeIdentityValue(stream.appId) === normalizedAppId &&
        normalizedTabId &&
        sanitizeIdentityValue(stream.tabId) === normalizedTabId
      ) {
        score += 4_000_000_000_000;
      }
      if (normalizedSessionId && sanitizeIdentityValue(stream.sessionId) === normalizedSessionId) {
        score += 10_000;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMatch = stream;
      }
    }
  }

  return bestMatch;
}

// ============================================================================
// Store
// ============================================================================

export const useLiveStreamStore = create<LiveStreamState>()(
  crossWindowSync<LiveStreamState>('live-stream-store', {
    // Only sync streams state, exclude heavy terminal chunks
    include: ['streams', 'endedSessions'],
    debounceMs: 100, // Slightly higher debounce for larger payloads
  })((set, get) => ({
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
      if (shouldIgnoreLiveStreamEvent(event)) {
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

        if (!hasStreamChanged(existing, merged, true)) {
          return state;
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
      if (shouldIgnoreLiveStreamEvent(event)) {
        return;
      }
      set(state => {
        const sessionStreams = state.streams[sessionId] || {};
        const existing = sessionStreams[event.streamId];
        const normalizedEvent: LiveStream = {
          ...event,
          sessionId,
          agentId: agentId ?? event.agentId,
        };
        const merged = mergeEvents(existing, normalizedEvent);

        if (!hasStreamChanged(existing, merged, true)) {
          return state;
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
        const currentSessionStreams = state.streams[sessionId] || {};
        let changed = false;
        const nextSessionStreams: SessionStreamMap = { ...currentSessionStreams };

        for (const event of events) {
          if (shouldIgnoreLiveStreamEvent(event)) {
            continue;
          }
          const normalized: LiveStream = {
            ...event,
            sessionId,
            agentId: agentId ?? event.agentId,
          };
          const existing = nextSessionStreams[event.streamId];
          const merged = mergeEvents(existing, normalized);
          if (!hasStreamChanged(existing, merged, true)) {
            continue;
          }
          changed = true;
          nextSessionStreams[event.streamId] = merged;
        }

        if (!changed) {
          return state;
        }

        return {
          streams: {
            ...state.streams,
            [sessionId]: nextSessionStreams,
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
      // Sort by quality score: running streams first, then by title quality, then by recency
      return Object.values(sessionStreams)
        .filter(event => !shouldIgnoreLiveStreamEvent(event))
        .sort((a, b) => getStreamSortScore(b) - getStreamSortScore(a));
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
 * Get the latest terminal asset path for a stream.
 * Terminal frames now store content in asset files instead of inline text.
 */
export function getLatestTerminalText(event: LiveStream): string | null {
  const frames = event.frames;
  if (!frames || frames.length === 0) return null;

  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (frame.type === 'terminal') {
      // Return the path to the terminal asset file
      return (frame as TerminalFrame).path ?? null;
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

// ============================================================================
// Stream Target Matching Helpers
// ============================================================================

export interface StreamTargetHints {
  streamId?: string;
  appId?: string | null;
  windowId?: string;
  tabId?: string;
  windowName?: string | null;
  displayId?: string;
  screenIndex?: string | null;
}

export const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const sanitizeMetadataSource = (value: unknown): Record<string, any> | null => {
  if (value && typeof value === 'object') {
    return value as Record<string, any>;
  }
  return null;
};

const pickFirstString = (sources: Record<string, any>[], keys: string[]): string | undefined => {
  for (const source of sources) {
    for (const key of keys) {
      const candidate = source[key];
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
  }
  return undefined;
};

const pickFirstIdentifier = (
  sources: Record<string, any>[],
  keys: string[]
): string | undefined => {
  for (const source of sources) {
    for (const key of keys) {
      if (key in source) {
        const identifier = toIdentifierString(source[key]);
        if (identifier) {
          return identifier;
        }
      }
    }
  }
  return undefined;
};

const normalizeTabOrWindowId = (value: string | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed;
};

const pickFirstScreenIndex = (sources: Record<string, any>[]): string | undefined => {
  for (const source of sources) {
    const raw = source.screenIndex ?? source.screen_index ?? source.displayIndex;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return String(Math.max(1, Math.floor(raw)));
    }
    const fromString = toIdentifierString(raw);
    if (fromString) {
      return fromString;
    }
  }
  return undefined;
};

export const deriveStreamTargetHints = (
  args?: Record<string, any>,
  metadataSources?: Array<Record<string, any> | null | undefined>
): StreamTargetHints => {
  const sources: Record<string, any>[] = [];
  if (Array.isArray(metadataSources)) {
    for (const source of metadataSources) {
      const normalized = sanitizeMetadataSource(source);
      if (normalized) {
        sources.push(normalized);
      }
    }
  }
  const normalizedArgs = sanitizeMetadataSource(args);
  if (normalizedArgs) {
    sources.push(normalizedArgs);
  }

  if (sources.length === 0) {
    return {};
  }

  const appId =
    pickFirstString(sources, [
      'desktopAppleBundleId',
      'appBundleId',
      'appId',
      'appId',
      'targetAppId',
    ]) || null;
  const windowId = pickFirstIdentifier(sources, [
    'windowId',
    'windowID',
    'windowIdentifier',
    'window',
    'browserID',
  ]);
  const tabId = pickFirstIdentifier(sources, ['tabId', 'tabID', 'tab_id', 'browserTabId']);
  const windowName = pickFirstString(sources, ['windowName', 'windowTitle', 'title']) || null;
  const displayId = pickFirstIdentifier(sources, [
    'displayId',
    'displayID',
    'display',
    'screenId',
    'screenID',
    'screen',
  ]);
  const streamId = pickFirstIdentifier(sources, ['streamId', 'streamID', 'recordingStreamId']);
  const screenIndex = pickFirstScreenIndex(sources) ?? null;

  return {
    streamId,
    appId,
    windowId: normalizeTabOrWindowId(windowId),
    tabId: normalizeTabOrWindowId(tabId),
    windowName,
    displayId,
    screenIndex,
  };
};

const matchAppStream = (
  streams: LiveStream[],
  appId: string | null,
  windowId?: string,
  tabId?: string,
  windowName?: string | null
): LiveStream | null => {
  if (!appId) {
    return null;
  }
  const normalized = appId.toLowerCase();
  const normalizedWindowId = normalizeTabOrWindowId(windowId);
  const normalizedTabId = normalizeTabOrWindowId(tabId);

  if (normalizedTabId) {
    const byTabId = streams.find(stream => {
      const streamTabId = normalizeTabOrWindowId(
        toIdentifierString(stream.tabId) ??
          toIdentifierString(stream.windowId) ??
          toIdentifierString(stream.streamId)
      );
      return stream.appId?.toLowerCase() === normalized && streamTabId === normalizedTabId;
    });
    if (byTabId) {
      return byTabId;
    }
  }
  if (normalizedWindowId) {
    const byWindow = streams.find(
      stream =>
        stream.appId?.toLowerCase() === normalized &&
        normalizeTabOrWindowId(toIdentifierString(stream.windowId)) === normalizedWindowId
    );
    if (byWindow) {
      return byWindow;
    }
  }
  if (windowName) {
    const byName = streams.find(
      stream =>
        stream.appId?.toLowerCase() === normalized && stream.windowName?.trim() === windowName
    );
    if (byName) {
      return byName;
    }
  }
  return streams.find(stream => stream.appId?.toLowerCase() === normalized) ?? null;
};

const matchDesktopStream = (
  streams: LiveStream[],
  displayId?: string,
  screenIndex?: string | null
): LiveStream | null => {
  if (displayId) {
    const direct = streams.find(
      stream =>
        stream.appId === WELL_KNOWN_APP_IDS.DESKTOP &&
        (stream.windowId === displayId || stream.windowName?.includes(displayId))
    );
    if (direct) {
      return direct;
    }
  }
  if (screenIndex) {
    const byIndex = streams.find(
      stream =>
        stream.appId === WELL_KNOWN_APP_IDS.DESKTOP &&
        (stream.windowName?.includes(screenIndex) || stream.windowId?.includes(screenIndex))
    );
    if (byIndex) {
      return byIndex;
    }
  }
  return streams.find(stream => stream.appId === WELL_KNOWN_APP_IDS.DESKTOP) ?? null;
};

export const findStreamForToolPreview = (
  normalizedToolId: string,
  streams: LiveStream[],
  hints: StreamTargetHints
): LiveStream | null => {
  if (!streams.length) {
    return null;
  }

  if (hints.streamId) {
    const byStreamId = streams.find(stream => stream.streamId === hints.streamId);
    if (byStreamId) {
      const hasVisualFrames = getVisualFrames(byStreamId).length > 0;
      const isNonVisualStream = isTerminalStream(byStreamId) || isFileStream(byStreamId);
      if (!isNonVisualStream && !hasVisualFrames) {
        // If the hinted stream has no frames, try to recover using window/app hints.
        const normalizedHintWindowId = normalizeTabOrWindowId(hints.windowId);
        const fallbackWindow = normalizedHintWindowId
          ? streams.find(
              stream =>
                normalizeTabOrWindowId(toIdentifierString(stream.windowId)) ===
                  normalizedHintWindowId && getVisualFrames(stream).length > 0
            )
          : null;
        if (fallbackWindow) {
          return fallbackWindow;
        }
        if (hints.appId) {
          const fallbackApp = matchAppStream(
            streams,
            hints.appId.toLowerCase(),
            hints.windowId,
            hints.tabId,
            hints.windowName
          );
          if (fallbackApp && getVisualFrames(fallbackApp).length > 0) {
            return fallbackApp;
          }
        }
      }
      return byStreamId;
    }
  }

  const normalizedAppId = hints.appId ? hints.appId.toLowerCase() : undefined;
  const windowId = normalizeTabOrWindowId(hints.windowId);
  const tabId = normalizeTabOrWindowId(hints.tabId);
  const windowName = hints.windowName;
  const displayId = hints.displayId;

  if (tabId) {
    const byTabId = streams.find(stream => {
      const streamTabId = normalizeTabOrWindowId(
        toIdentifierString(stream.tabId) ??
          toIdentifierString(stream.windowId) ??
          toIdentifierString(stream.streamId)
      );
      if (streamTabId !== tabId) {
        return false;
      }
      if (!normalizedAppId) {
        return true;
      }
      return stream.appId?.toLowerCase() === normalizedAppId;
    });
    if (byTabId) {
      return byTabId;
    }
  }

  if (windowId) {
    const direct = streams.find(
      stream => normalizeTabOrWindowId(toIdentifierString(stream.windowId)) === windowId
    );
    if (direct) {
      if (!normalizedAppId || direct.appId?.toLowerCase() === normalizedAppId) {
        const hasVisualFrames = getVisualFrames(direct).length > 0;
        const isNonVisualStream = isTerminalStream(direct) || isFileStream(direct);
        if (!isNonVisualStream && !hasVisualFrames) {
          const fallbackWindow = streams.find(
            stream =>
              normalizeTabOrWindowId(toIdentifierString(stream.windowId)) === windowId &&
              getVisualFrames(stream).length > 0 &&
              (!normalizedAppId || stream.appId?.toLowerCase() === normalizedAppId)
          );
          if (fallbackWindow) {
            return fallbackWindow;
          }
        }
        return direct;
      }
    }
  }

  // Match any app by bundle ID (including browsers like com.google.Chrome)
  if (normalizedAppId && normalizedAppId !== WELL_KNOWN_APP_IDS.DESKTOP) {
    const appStream = matchAppStream(streams, normalizedAppId, windowId, tabId, windowName);
    if (appStream) {
      return appStream;
    }
  }

  const isDesktopTool = normalizedToolId.startsWith('p1_desktop_');
  if (
    (isDesktopTool && (!normalizedAppId || normalizedAppId === WELL_KNOWN_APP_IDS.DESKTOP)) ||
    normalizedAppId === WELL_KNOWN_APP_IDS.DESKTOP
  ) {
    const desktopStream = matchDesktopStream(streams, displayId, hints.screenIndex);
    if (desktopStream) {
      return desktopStream;
    }
  }

  const isAppTool =
    normalizedToolId === 'p1_office' ||
    normalizedToolId.startsWith('p1_office_') ||
    normalizedToolId === 'p1_photos' ||
    normalizedToolId.startsWith('p1_photos_');
  if (isAppTool && normalizedAppId) {
    const appStream = matchAppStream(streams, normalizedAppId, windowId, tabId, windowName);
    if (appStream) {
      return appStream;
    }
  }

  if (!normalizedAppId && windowId) {
    const fallbackWindow = streams.find(
      stream => normalizeTabOrWindowId(toIdentifierString(stream.windowId)) === windowId
    );
    if (fallbackWindow) {
      return fallbackWindow;
    }
  }

  const isTerminalTool = normalizedToolId.startsWith('p1_terminal_');
  if (isTerminalTool || normalizedAppId === WELL_KNOWN_APP_IDS.TERMINAL) {
    const terminalStream = matchAppStream(
      streams,
      WELL_KNOWN_APP_IDS.TERMINAL,
      windowId,
      tabId,
      windowName
    );
    if (terminalStream) {
      return terminalStream;
    }
  }

  if (normalizedAppId && normalizedAppId !== WELL_KNOWN_APP_IDS.DESKTOP) {
    const fallbackApp = matchAppStream(streams, normalizedAppId, windowId, tabId, windowName);
    if (fallbackApp) {
      return fallbackApp;
    }
  }

  // If we have specific hints (appId or windowId) but couldn't find a match,
  // don't fall back to a random stream - return null instead
  if (hints.appId || hints.windowId || hints.streamId) {
    return null;
  }

  // Only use fallback for tools without specific target hints
  const withRecentFrame = streams.find(stream =>
    (stream.frames ?? []).some(frame => frame.type === 'visual')
  );
  if (withRecentFrame) {
    return withRecentFrame;
  }

  return streams[0] ?? null;
};
