/**
 * Live Stream Controller Hook
 *
 * Centralized hook for live stream event handling.
 * Wraps the liveStreamStore and provides high-level operations.
 */

import { useCallback, useMemo } from 'react';

import type { FileFrame, LiveStream, TerminalFrame, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';

import {
  getLatestFileFrame,
  getLatestTerminalText,
  getLatestVisualPath,
  useLiveStreamStore,
} from '../stores/liveStreamStore';

// ============================================================================
// Types
// ============================================================================

export interface LiveStreamController {
  // ---- Event Ingestion ----
  /** Ingest a live stream event from SSE */
  ingestEvent: (sessionId: string, event: LiveStream, agentId?: string) => void;
  /** Hydrate streams from persisted/fetched data */
  hydrateStreams: (sessionId: string, events: LiveStream[], agentId?: string) => void;

  // ---- Stream Access ----
  /** Get all streams for a session (sorted by activity) */
  getSessionStreams: (sessionId: string) => LiveStream[];
  /** Get a specific stream */
  getStream: (sessionId: string, streamId: string) => LiveStream | null;

  // ---- Terminal Operations ----
  /** Record a terminal chunk for incremental updates */
  recordTerminalChunk: (
    sessionId: string,
    streamId: string,
    chunk: string,
    sequence?: number | null
  ) => void;
  /** Clear terminal chunks */
  clearTerminalChunks: (sessionId: string, streamId?: string) => void;

  // ---- Lifecycle ----
  /** Mark a session as ended */
  markSessionEnded: (sessionId: string) => void;
  /** Clear streams for a session */
  clearStream: (sessionId: string, streamId?: string) => void;
  /** Clear all state */
  clearAll: () => void;
}

// ============================================================================
// Hook Implementation
// ============================================================================

export function useLiveStreamController(): LiveStreamController {
  const store = useLiveStreamStore();

  const ingestEvent = useCallback(
    (sessionId: string, event: LiveStream, agentId?: string) => {
      store.ingestEvent(sessionId, event, agentId);
    },
    [store]
  );

  const hydrateStreams = useCallback(
    (sessionId: string, events: LiveStream[], agentId?: string) => {
      store.hydrateStreams(sessionId, events, agentId);
    },
    [store]
  );

  const getSessionStreams = useCallback(
    (sessionId: string) => {
      return store.getSessionStreams(sessionId);
    },
    [store]
  );

  const getStream = useCallback(
    (sessionId: string, streamId: string) => {
      return store.getStream(sessionId, streamId);
    },
    [store]
  );

  const recordTerminalChunk = useCallback(
    (sessionId: string, streamId: string, chunk: string, sequence?: number | null) => {
      store.recordTerminalChunk(sessionId, streamId, chunk, sequence);
    },
    [store]
  );

  const clearTerminalChunks = useCallback(
    (sessionId: string, streamId?: string) => {
      store.clearTerminalChunks(sessionId, streamId);
    },
    [store]
  );

  const markSessionEnded = useCallback(
    (sessionId: string) => {
      store.markSessionEnded(sessionId);
    },
    [store]
  );

  const clearStream = useCallback(
    (sessionId: string, streamId?: string) => {
      store.clearStream(sessionId, streamId);
    },
    [store]
  );

  const clearAll = useCallback(() => {
    store.clearAll();
  }, [store]);

  return useMemo(
    () => ({
      ingestEvent,
      hydrateStreams,
      getSessionStreams,
      getStream,
      recordTerminalChunk,
      clearTerminalChunks,
      markSessionEnded,
      clearStream,
      clearAll,
    }),
    [
      ingestEvent,
      hydrateStreams,
      getSessionStreams,
      getStream,
      recordTerminalChunk,
      clearTerminalChunks,
      markSessionEnded,
      clearStream,
      clearAll,
    ]
  );
}

// ============================================================================
// Utility Functions (re-exported for convenience)
// ============================================================================

export { getLatestFileFrame, getLatestTerminalText, getLatestVisualPath };

/**
 * Get derived title for a stream
 */
export function getStreamTitle(event: LiveStream): string {
  return deriveStreamTitle(event.appName, event.windowName);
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

/**
 * Get all visual frames from a stream
 */
export function getVisualFrames(event: LiveStream): VisualFrame[] {
  return (event.frames || []).filter((f): f is VisualFrame => f.type === 'visual');
}

/**
 * Get all file frames from a stream
 */
export function getFileFrames(event: LiveStream): FileFrame[] {
  return (event.frames || []).filter((f): f is FileFrame => f.type === 'file');
}

/**
 * Get all terminal frames from a stream
 */
export function getTerminalFrames(event: LiveStream): TerminalFrame[] {
  return (event.frames || []).filter((f): f is TerminalFrame => f.type === 'terminal');
}
