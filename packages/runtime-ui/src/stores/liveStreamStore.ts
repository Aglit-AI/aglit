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

import type {
  FileFrame,
  LiveStream,
  LiveStreamFrameEntry,
  TerminalFrame,
  ToolAnnotation,
  VisualFrame,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';

import { getVisualFrameAssetPath } from '../utils/visualFrameAsset';

const MAX_FRAME_HISTORY_PER_STREAM = 120;
const MAX_ANNOTATION_HISTORY_PER_STREAM = 200;

const isLiveStreamDebugLoggingEnabled = (): boolean => {
  if (process.env.NODE_ENV === 'development') {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return (
      window.localStorage?.getItem('aglit:live-stream-debug') === '1' ||
      (window as typeof window & { __AGLIT_LIVE_STREAM_DEBUG_LOGS__?: boolean })
        .__AGLIT_LIVE_STREAM_DEBUG_LOGS__ === true
    );
  } catch {
    return false;
  }
};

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
  ingestEvent: (sessionId: string, event: LiveStream, employeeId?: string) => void;
  /** Update or replace a stream */
  updateStream: (sessionId: string, event: LiveStream, employeeId?: string) => void;
  /** Clear a specific stream or all streams for a session */
  clearStream: (sessionId: string, streamId?: string) => void;
  /** Hydrate streams from persisted/fetched data */
  hydrateStreams: (sessionId: string, events: LiveStream[], employeeId?: string) => void;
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
    return getVisualFrameAssetPath(frame as VisualFrame);
  }
  if ((frame as FileFrame).type === 'file') {
    return (frame as FileFrame).summary ?? null;
  }
  return null;
};

const getLatestFrameSummary = (event: LiveStream | undefined | null) => {
  const frames = event?.frames ?? [];
  const latestFrame = frames.length > 0 ? frames[frames.length - 1] : null;
  return {
    frameCount: frames.length,
    latestFrameType: latestFrame?.type ?? null,
    latestFramePath: getFramePath(latestFrame),
    latestFrameTimestamp: latestFrame?.timestamp ?? null,
  };
};

const summarizeLiveStreamForDebug = (event: LiveStream | undefined | null) => {
  if (!event) {
    return null;
  }
  return {
    streamId: event.streamId,
    sessionId: event.sessionId ?? null,
    employeeId: event.employeeId ?? null,
    type: event.type ?? null,
    appId: event.appId ?? null,
    appName: event.appName ?? null,
    windowId: event.windowId ?? null,
    windowName: event.windowName ?? null,
    tabId: event.tabId ?? null,
    tabName: event.tabName ?? null,
    displayName: event.displayName ?? null,
    alias: event.alias ?? null,
    status: event.status ?? null,
    timestamp: event.timestamp ?? null,
    updatedAt: event.updatedAt ?? null,
    ...getLatestFrameSummary(event),
  };
};

const debugLiveStreamStore = (source: string, payload: Record<string, unknown>): void => {
  if (!isLiveStreamDebugLoggingEnabled()) {
    return;
  }
  console.debug(`[LiveStreamStore] ${source}`, payload);
};

const getLiveStreamDebugChange = (
  existing: LiveStream | undefined,
  next: LiveStream
): Record<string, unknown> => ({
  isNew: !existing,
  statusChanged: (existing?.status ?? null) !== (next.status ?? null),
  frameCountChanged: (existing?.frames?.length ?? 0) !== (next.frames?.length ?? 0),
  latestFramePathChanged:
    getLatestFrameSummary(existing).latestFramePath !== getLatestFrameSummary(next).latestFramePath,
  displayNameChanged: (existing?.displayName ?? null) !== (next.displayName ?? null),
  aliasChanged: (existing?.alias ?? null) !== (next.alias ?? null),
  appChanged:
    (existing?.appId ?? null) !== (next.appId ?? null) ||
    (existing?.appName ?? null) !== (next.appName ?? null),
  windowChanged:
    (existing?.windowId ?? null) !== (next.windowId ?? null) ||
    (existing?.windowName ?? null) !== (next.windowName ?? null),
});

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
  const incomingIsDesktop = resolvedAppId === WELL_KNOWN_APP_IDS.DESKTOP;
  const incomingDesktopAppName = incomingIsDesktop ? sanitizeIdentityValue(incoming.appName) : null;
  const incomingDesktopWindowName = incomingIsDesktop
    ? sanitizeIdentityValue(incoming.windowName)
    : null;
  const resolvedAppName =
    incomingDesktopAppName ??
    preferIdentityValue(incoming.appName, existing.appName, 'App', ['app']);
  const resolvedWindowId = preferIdentityValue(
    incoming.windowId,
    existing.windowId,
    sanitizeIdentityValue(existing.streamId) ?? sanitizeIdentityValue(incoming.streamId) ?? ''
  );
  const resolvedTabId =
    sanitizeIdentityValue(incoming.tabId) ?? sanitizeIdentityValue(existing.tabId) ?? undefined;
  const resolvedTabName =
    sanitizeIdentityValue(incoming.tabName) ?? sanitizeIdentityValue(existing.tabName) ?? undefined;
  const resolvedWindowName =
    incomingDesktopWindowName ??
    preferIdentityValue(incoming.windowName, existing.windowName, 'Window', ['window']);
  const resolvedDisplayName =
    sanitizeIdentityValue(incoming.displayName) ?? sanitizeIdentityValue(existing.displayName);
  const resolvedAlias =
    sanitizeIdentityValue(incoming.alias) ?? sanitizeIdentityValue(existing.alias);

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
  const nextStatus = incoming.status || existing.status || 'running';
  const statusChanged =
    typeof incoming.status === 'string' && incoming.status !== (existing.status || 'running');
  const shouldRefreshTiming = frameContentChanged || annotationContentChanged || statusChanged;
  const resolvedTimestamp = shouldRefreshTiming
    ? (incoming.timestamp ??
      (frameContentChanged && lastMergedFrame?.timestamp
        ? lastMergedFrame.timestamp
        : (existing.timestamp ?? now)))
    : (existing.timestamp ?? incoming.timestamp ?? now);
  const resolvedUpdatedAt = shouldRefreshTiming
    ? (incoming.updatedAt ?? incoming.timestamp ?? now)
    : (existing.updatedAt ?? incoming.updatedAt ?? incoming.timestamp ?? now);

  return {
    // Identity from incoming (fallback to existing snapshot)
    streamId: incoming.streamId,
    registeredDeviceId: incoming.registeredDeviceId ?? existing.registeredDeviceId,
    captureTransport: incoming.captureTransport ?? existing.captureTransport,
    targetAvailability: incoming.targetAvailability ?? existing.targetAvailability,
    displayId: incoming.displayId ?? existing.displayId,
    displayBounds: incoming.displayBounds ?? existing.displayBounds,
    desktopPlatform: incoming.desktopPlatform ?? existing.desktopPlatform,
    type: incoming.type ?? existing.type,
    ...(resolvedDisplayName ? { displayName: resolvedDisplayName } : {}),
    ...(resolvedAlias ? { alias: resolvedAlias } : {}),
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
    employeeId: incoming.employeeId || existing.employeeId,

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
    status: nextStatus,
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
    'registeredDeviceId',
    'captureTransport',
    'targetAvailability',
    'displayId',
    'desktopPlatform',
    'type',
    'displayName',
    'alias',
    'appId',
    'appName',
    'appIcon',
    'windowId',
    'tabId',
    'tabName',
    'windowName',
    'sessionId',
    'employeeId',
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

  const boundsA = existing.displayBounds;
  const boundsB = next.displayBounds;
  if (Boolean(boundsA) !== Boolean(boundsB) ||
      boundsA?.width !== boundsB?.width || boundsA?.height !== boundsB?.height ||
      (boundsA?.x ?? 0) !== (boundsB?.x ?? 0) || (boundsA?.y ?? 0) !== (boundsB?.y ?? 0)) {
    return true;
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

export const useLiveStreamStore = create<LiveStreamState>()((set, get) => ({
  // ---- Initial state ----
  streams: {},
  endedSessions: {},
  terminalChunks: {},

  // ---- Actions ----

  ingestEvent: (sessionId, event, employeeId) => {
    // Skip session_stop pseudo-events - they shouldn't appear as streams
    if (event.appId === 'session' || (event as any).type === 'session_stop') {
      debugLiveStreamStore('ignored-session-event', {
        sessionId,
        employeeId: employeeId ?? event.employeeId ?? null,
        event: summarizeLiveStreamForDebug(event),
      });
      return;
    }
    if (shouldIgnoreLiveStreamEvent(event)) {
      debugLiveStreamStore('ignored-stream-event', {
        operation: 'ingestEvent',
        sessionId,
        employeeId: employeeId ?? event.employeeId ?? null,
        event: summarizeLiveStreamForDebug(event),
      });
      return;
    }

    set(state => {
      const sessionStreams = state.streams[sessionId] || {};
      const existing = sessionStreams[event.streamId];
      const merged = mergeEvents(existing, event);

      // Add context fields for interaction support
      merged.sessionId = sessionId;
      if (employeeId) {
        merged.employeeId = employeeId;
      }

      const changed = hasStreamChanged(existing, merged, true);
      debugLiveStreamStore('store-merge', {
        operation: 'ingestEvent',
        sessionId,
        employeeId: employeeId ?? event.employeeId ?? null,
        streamKeysBefore: Object.keys(sessionStreams),
        changed,
        change: getLiveStreamDebugChange(existing, merged),
        incoming: summarizeLiveStreamForDebug(event),
        existing: summarizeLiveStreamForDebug(existing),
        merged: summarizeLiveStreamForDebug(merged),
      });

      if (!changed) {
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

  updateStream: (sessionId, event, employeeId) => {
    if (shouldIgnoreLiveStreamEvent(event)) {
      debugLiveStreamStore('ignored-stream-event', {
        operation: 'updateStream',
        sessionId,
        employeeId: employeeId ?? event.employeeId ?? null,
        event: summarizeLiveStreamForDebug(event),
      });
      return;
    }
    set(state => {
      const sessionStreams = state.streams[sessionId] || {};
      const existing = sessionStreams[event.streamId];
      const normalizedEvent: LiveStream = {
        ...event,
        sessionId,
        employeeId: employeeId ?? event.employeeId,
      };
      const merged = mergeEvents(existing, normalizedEvent);

      const changed = hasStreamChanged(existing, merged, true);
      debugLiveStreamStore('store-merge', {
        operation: 'updateStream',
        sessionId,
        employeeId: employeeId ?? event.employeeId ?? null,
        streamKeysBefore: Object.keys(sessionStreams),
        changed,
        change: getLiveStreamDebugChange(existing, merged),
        incoming: summarizeLiveStreamForDebug(event),
        existing: summarizeLiveStreamForDebug(existing),
        merged: summarizeLiveStreamForDebug(merged),
      });

      if (!changed) {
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

  hydrateStreams: (sessionId, events, employeeId) => {
    set(state => {
      const currentSessionStreams = state.streams[sessionId] || {};
      let changed = false;
      const nextSessionStreams: SessionStreamMap = { ...currentSessionStreams };
      const mergeSummaries: Array<Record<string, unknown>> = [];

      for (const event of events) {
        if (shouldIgnoreLiveStreamEvent(event)) {
          mergeSummaries.push({
            ignored: true,
            incoming: summarizeLiveStreamForDebug(event),
          });
          continue;
        }
        const normalized: LiveStream = {
          ...event,
          sessionId,
          employeeId: employeeId ?? event.employeeId,
        };
        const existing = nextSessionStreams[event.streamId];
        const merged = mergeEvents(existing, normalized);
        const eventChanged = hasStreamChanged(existing, merged, true);
        mergeSummaries.push({
          ignored: false,
          changed: eventChanged,
          change: getLiveStreamDebugChange(existing, merged),
          incoming: summarizeLiveStreamForDebug(event),
          existing: summarizeLiveStreamForDebug(existing),
          merged: summarizeLiveStreamForDebug(merged),
        });
        if (!eventChanged) {
          continue;
        }
        changed = true;
        nextSessionStreams[event.streamId] = merged;
      }

      debugLiveStreamStore('store-merge', {
        operation: 'hydrateStreams',
        sessionId,
        employeeId: employeeId ?? null,
        eventCount: events.length,
        streamKeysBefore: Object.keys(currentSessionStreams),
        streamKeysAfter: Object.keys(nextSessionStreams),
        changed,
        events: mergeSummaries,
      });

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
}));

// ============================================================================
// Utility Functions (for components)
// ============================================================================

/**
 * Get derived title for display
 */
export function getStreamTitle(event: LiveStream): string {
  return deriveStreamTitle(event.appName, event.windowName, event.tabName);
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
      const candidate = getVisualFrameAssetPath(frame);
      if (candidate) return candidate;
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

export const hasUniqueStreamTargetTuple = (hints: StreamTargetHints): boolean => {
  const normalizedAppId = typeof hints.appId === 'string' ? hints.appId.trim().toLowerCase() : '';
  const normalizedWindowId = normalizeTabOrWindowId(hints.windowId);
  const normalizedTabId = normalizeTabOrWindowId(hints.tabId);
  return normalizedAppId.length > 0 && (Boolean(normalizedWindowId) || Boolean(normalizedTabId));
};

const isBrowserLikeAppId = (appId?: string | null): boolean => {
  if (typeof appId !== 'string') {
    return false;
  }
  const normalized = appId.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'browser' ||
    normalized.includes('chrome') ||
    normalized.includes('safari') ||
    normalized.includes('firefox') ||
    normalized.includes('edge')
  );
};

const isBrowserToolIdentifier = (normalizedToolId: string): boolean => {
  const trimmed = normalizedToolId.trim().toLowerCase();
  if (!trimmed) {
    return false;
  }
  return (
    trimmed === 'p1_browser' ||
    trimmed.startsWith('p1_browser_') ||
    trimmed.startsWith('custom_web_')
  );
};

const collectStreamIdentityValues = (stream: LiveStream): Set<string> => {
  const values = new Set<string>();
  const streamId = normalizeTabOrWindowId(toIdentifierString(stream.streamId));
  const windowId = normalizeTabOrWindowId(toIdentifierString(stream.windowId));
  const tabId = normalizeTabOrWindowId(toIdentifierString(stream.tabId));
  if (streamId) {
    values.add(streamId);
  }
  if (windowId) {
    values.add(windowId);
  }
  if (tabId) {
    values.add(tabId);
  }
  return values;
};

const streamMatchesBrowserIdentityHints = (
  stream: LiveStream,
  hints: StreamTargetHints
): boolean => {
  if (!isBrowserLikeAppId(stream.appId)) {
    return false;
  }

  const normalizedHintStreamId = normalizeTabOrWindowId(hints.streamId);
  const normalizedHintWindowId = normalizeTabOrWindowId(hints.windowId);
  const normalizedHintTabId = normalizeTabOrWindowId(hints.tabId);
  const hasIdentityHint = Boolean(
    normalizedHintStreamId || normalizedHintWindowId || normalizedHintTabId
  );
  if (!hasIdentityHint) {
    return false;
  }

  const streamIdentityValues = collectStreamIdentityValues(stream);
  if (normalizedHintStreamId && !streamIdentityValues.has(normalizedHintStreamId)) {
    return false;
  }
  if (normalizedHintWindowId && !streamIdentityValues.has(normalizedHintWindowId)) {
    return false;
  }
  if (normalizedHintTabId && !streamIdentityValues.has(normalizedHintTabId)) {
    return false;
  }

  return true;
};

const findBestBrowserIdentityMatch = (
  streams: LiveStream[],
  hints: StreamTargetHints
): LiveStream | null => {
  const matches = streams.filter(stream => streamMatchesBrowserIdentityHints(stream, hints));
  if (matches.length === 0) {
    return null;
  }
  return [...matches].sort((a, b) => getStreamSortScore(b) - getStreamSortScore(a))[0] ?? null;
};

export const streamMatchesTargetTuple = (stream: LiveStream, hints: StreamTargetHints): boolean => {
  if (!hasUniqueStreamTargetTuple(hints)) {
    return false;
  }

  const normalizedAppId = hints.appId!.trim().toLowerCase();
  if (stream.appId?.toLowerCase() !== normalizedAppId) {
    return false;
  }

  const normalizedHintWindowId = normalizeTabOrWindowId(hints.windowId);
  const normalizedHintTabId = normalizeTabOrWindowId(hints.tabId);
  const normalizedStreamWindowId = normalizeTabOrWindowId(toIdentifierString(stream.windowId));
  const normalizedStreamTabId = normalizeTabOrWindowId(toIdentifierString(stream.tabId));
  const browserLikeApp = isBrowserLikeAppId(stream.appId);

  const windowMatches = normalizedHintWindowId
    ? browserLikeApp
      ? normalizedStreamWindowId === normalizedHintWindowId ||
        normalizedStreamTabId === normalizedHintWindowId
      : normalizedStreamWindowId === normalizedHintWindowId
    : true;
  const tabMatches = normalizedHintTabId
    ? browserLikeApp
      ? normalizedStreamTabId === normalizedHintTabId ||
        normalizedStreamWindowId === normalizedHintTabId
      : normalizedStreamTabId === normalizedHintTabId
    : true;

  if (!windowMatches || !tabMatches) {
    return false;
  }

  return true;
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

  const hasUniqueTuple = hasUniqueStreamTargetTuple(hints);
  const isBrowserTool = isBrowserToolIdentifier(normalizedToolId);

  if (hints.streamId) {
    const byStreamId = streams.find(stream => stream.streamId === hints.streamId);
    if (byStreamId && (!hasUniqueTuple || streamMatchesTargetTuple(byStreamId, hints))) {
      return byStreamId;
    }
  }

  const normalizedAppId = hints.appId ? hints.appId.toLowerCase() : undefined;
  const displayId = hints.displayId;

  if (hasUniqueTuple) {
    const exactTupleMatch = streams.find(stream => streamMatchesTargetTuple(stream, hints));
    if (exactTupleMatch) {
      return exactTupleMatch;
    }
    if (isBrowserTool) {
      const browserIdentityMatch = findBestBrowserIdentityMatch(streams, hints);
      if (browserIdentityMatch) {
        return browserIdentityMatch;
      }
    }
    return null;
  }

  if (isBrowserTool) {
    const browserIdentityMatch = findBestBrowserIdentityMatch(streams, hints);
    if (browserIdentityMatch) {
      return browserIdentityMatch;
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
  return null;
};
