/**
 * IMPORTANT: This store is now a PROXY/ADAPTER around the new hook-based architecture.
 *
 * It does NOT maintain any state - it just forwards calls to the SSESubscriptionManager
 * and triggers re-renders when the backend SSE stream updates.
 *
 * This proxy layer allows existing code to continue working while we migrate to hooks.
 * The backend SSE stream is the single source of truth.
 */

import type {
  FileStreamHistoryEntry,
  LiveStreamEvent,
  LiveStreamType,
  StreamMetadata,
  TerminalStreamMetadata,
  AppStreamMetadata,
  DesktopStreamMetadata,
  FileStreamMetadata,
} from '@aglit-ai/types/dist/live-stream-types';
import { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { create } from 'zustand';

import { sseSubscriptionManager, ActiveSession } from '../hooks/internal/sseSubscriptionManager';
import { SessionStreamType, StreamMedia } from '../types/sessionStreamTypes';
import type { StreamInteractionDefinition } from '../types/streamInteractionTypes';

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

type PausedActionInput = ActivePausedAction | SessionPausedAction | null | undefined;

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
  pausedAction?: PausedActionInput;
  status?: 'active' | 'stopped' | 'ended';
}

export interface ActiveSessionEntry extends Omit<ActiveSessionMetadata, 'pausedAction'> {
  startedAt: number;
  pausedAction?: ActivePausedAction | null;
}

type LiveStreamRecordingAsset = {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
  turnIndex?: number;
};

type LiveStreamRecordingInfo = {
  current?: LiveStreamRecordingAsset | null;
  history?: LiveStreamRecordingAsset[];
  pending?: boolean;
};

const VIDEO_ASSET_REGEX = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const IMAGE_ASSET_REGEX = /\.(png|jpg|jpeg|webp)$/i;
const isVideoAssetPath = (value?: string | null): boolean =>
  typeof value === 'string' && VIDEO_ASSET_REGEX.test(value.trim());
const isImageAssetPath = (value?: string | null): boolean =>
  typeof value === 'string' && IMAGE_ASSET_REGEX.test(value.trim());

const inferVideoMimeFromPath = (value?: string | null): string => {
  if (!value) {
    return 'video/mp4';
  }
  const lower = value.toLowerCase();
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.m4v')) return 'video/x-m4v';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  return 'video/mp4';
};

const inferImageMimeFromPath = (value?: string | null): string => {
  if (!value) {
    return 'image/png';
  }
  const lower = value.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
};

const STREAM_URL_KEYS = [
  'url',
  'pageUrl',
  'currentUrl',
  'href',
  'location',
  'lastUrl',
  'initialUrl',
  'canonicalUrl',
];

/**
 * Normalize metadata to StreamMetadata type.
 * Legacy label/title fields are ignored by the title derivation system.
 */
const cleanMetadata = (
  metadata: Record<string, unknown> | null | undefined
): StreamMetadata | null => {
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }
  return metadata as StreamMetadata;
};

const coerceHttpUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : null;
};

const extractUrlFromRecord = (record?: Record<string, unknown> | null): string | null => {
  if (!record) {
    return null;
  }
  for (const key of STREAM_URL_KEYS) {
    const candidate = coerceHttpUrl(record[key]);
    if (candidate) {
      return candidate;
    }
  }

  const pageOverview =
    record.pageOverview && typeof record.pageOverview === 'object'
      ? (record.pageOverview as Record<string, unknown>)
      : null;
  if (
    pageOverview &&
    pageOverview.page &&
    typeof pageOverview.page === 'object' &&
    pageOverview.page !== null
  ) {
    const candidate = coerceHttpUrl((pageOverview.page as Record<string, unknown>).url);
    if (candidate) {
      return candidate;
    }
  }

  if (record.page && typeof record.page === 'object' && record.page !== null) {
    const candidate = coerceHttpUrl((record.page as Record<string, unknown>).url);
    if (candidate) {
      return candidate;
    }
  }

  return null;
};

const resolveUrlCandidate = (
  ...sources: Array<Record<string, unknown> | null | undefined>
): string | null => {
  for (const source of sources) {
    const candidate = extractUrlFromRecord(source ?? null);
    if (candidate) {
      return candidate;
    }
  }
  return null;
};

const toRecordingAsset = (entry: unknown): LiveStreamRecordingAsset | null => {
  if (!entry || typeof entry !== 'object') {
    return null;
  }

  if ('src' in entry && typeof (entry as { src?: unknown }).src === 'string') {
    const asset = entry as LiveStreamRecordingAsset;
    return {
      src: asset.src,
      thumbnail: typeof asset.thumbnail === 'string' ? asset.thumbnail : (asset.thumbnail ?? null),
      updatedAt: typeof asset.updatedAt === 'number' ? asset.updatedAt : undefined,
      durationMs: typeof asset.durationMs === 'number' ? asset.durationMs : undefined,
      turnIndex: typeof asset.turnIndex === 'number' ? asset.turnIndex : undefined,
    };
  }

  const record = entry as Record<string, unknown>;
  const pathValue =
    typeof record.recordingPath === 'string'
      ? record.recordingPath
      : typeof record.src === 'string'
        ? record.src
        : null;
  if (!pathValue) {
    return null;
  }

  const asset: LiveStreamRecordingAsset = {
    src: pathValue,
    thumbnail:
      typeof record.thumbnailPath === 'string'
        ? record.thumbnailPath
        : typeof record.thumbnail === 'string'
          ? record.thumbnail
          : null,
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : undefined,
  };

  if (typeof record.durationMs === 'number') {
    asset.durationMs = record.durationMs;
  } else if (typeof record.durationSeconds === 'number') {
    asset.durationMs = (record.durationSeconds as number) * 1000;
  }

  if (typeof record.turnIndex === 'number') {
    asset.turnIndex = record.turnIndex as number;
  }

  return asset;
};

const dedupeRecordingAssetList = (
  assets: Array<LiveStreamRecordingAsset | null | undefined>
): LiveStreamRecordingAsset[] => {
  const seen = new Set<string>();
  const results: LiveStreamRecordingAsset[] = [];
  for (const asset of assets) {
    if (!asset || typeof asset.src !== 'string' || asset.src.trim().length === 0) {
      continue;
    }
    const key = asset.src.trim();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push({
      src: key,
      thumbnail: typeof asset.thumbnail === 'string' ? asset.thumbnail : (asset.thumbnail ?? null),
      updatedAt: typeof asset.updatedAt === 'number' ? asset.updatedAt : undefined,
      durationMs: typeof asset.durationMs === 'number' ? asset.durationMs : undefined,
      turnIndex: typeof asset.turnIndex === 'number' ? asset.turnIndex : undefined,
    });
  }
  return results;
};

interface SessionViewSnapshot {
  conversation: SessionConversation | null;
  streamingOutput: string;
  pendingToolApproval?: SessionPausedAction | null;
  lastUpdated?: number;
}

type LiveStreamMedia = StreamMedia;

export interface LiveStreamEntry {
  streamId: string;
  sessionId?: string;
  agentId?: string;
  title: string;
  streamType: SessionStreamType;
  status: 'running' | 'ended' | 'error';
  createdAt: number;
  updatedAt: number;
  activityUpdatedAt?: number;
  recordingPath?: string | null;
  thumbnailPath?: string | null;
  recording?: LiveStreamRecordingInfo | null;
  interaction?: StreamInteractionDefinition | null;
  media: LiveStreamMedia;
  metadata?: StreamMetadata | null;
  fileHistory?: FileStreamHistoryEntry[];
  url?: string;
}

export type SessionLiveStreamMap = Record<string, LiveStreamEntry>;

type TerminalChunkSnapshot = {
  chunk: string;
  revision: number;
  timestamp: number;
  sequence?: number;
};

interface SessionStreamingState {
  // Read-only getters that proxy to SSESubscriptionManager
  activeSessions: Record<string, ActiveSessionEntry>;

  // UI-only state for visualizing live streams (no session data cached)
  // All session data (conversations, messages, streams) fetched from backend
  liveStreams: Record<string, SessionLiveStreamMap>;
  endedSessions: Record<string, boolean>;
  assetStreamAliases: Record<string, Record<string, string>>;
  terminalChunks: Record<string, Record<string, TerminalChunkSnapshot>>;

  // Deprecated mutation methods (no-ops for backward compatibility)
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string, status?: 'stopped' | 'ended') => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;

  // Live stream methods (UI visualization only, not data storage)
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  clearLiveStream: (
    sessionId: string,
    streamId?: string,
    options?: { broadcast?: boolean }
  ) => void;
  ingestLiveStreamEvent: (sessionId: string, event: LiveStreamEvent, agentId?: string) => void;
  hydrateLiveStreams: (sessionId: string, entries: LiveStreamEntry[]) => void;
  markSessionEnded: (sessionId: string) => void;

  // Utility methods
  clearAll: () => void;
  cleanupOldSessions: (maxAgeMs?: number) => void;

  recordTerminalChunk: (
    sessionId: string,
    streamId: string,
    chunk: string,
    sequence?: number | null
  ) => void;
  clearTerminalChunks: (sessionId: string, streamId?: string) => void;
}

// Increased from 20KB to 10MB to match backend limit and preserve complete terminal history
const MAX_TERMINAL_TEXT_LENGTH = 10000000; // 10MB
const DATA_URL_REGEX = /^data:([^;]+);base64,/i;

const defaultTitleForType = (type: SessionStreamType): string => {
  switch (type) {
    case 'browser':
      return 'Browser';
    case 'desktop':
      return 'Desktop';
    case 'app':
      return 'App';
    case 'terminal':
      return 'Terminal';
    case 'file':
      return 'File';
    case 'image':
      return 'Image';
    case 'video':
      return 'Video';
    default:
      return 'Live Stream';
  }
};

/**
 * Format a stream label for app streams in the format "App Name: Window Title"
 * - If appName and windowTitle are different: "App Name: Window Title"
 * - If they're the same or only one exists: use just the available name
 * - Falls back to bundleId if nothing else available
 */
const formatAppStreamLabel = (
  appName?: string | null,
  windowTitle?: string | null,
  bundleId?: string | null
): string => {
  const app = appName?.trim() || null;
  const window = windowTitle?.trim() || null;

  // If we have both and they're different, use "App: Window" format
  if (app && window && app.toLowerCase() !== window.toLowerCase()) {
    return `${app}: ${window}`;
  }

  // Otherwise use whichever is available
  return app || window || bundleId || 'App';
};

/**
 * Shorten a file path for display, showing just the filename or last path segment
 */
const shortenFileDisplayPath = (value: string): string => {
  if (!value) {
    return 'File';
  }
  const normalized = value.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return normalized || 'File';
  }
  // Return just the filename
  return segments[segments.length - 1];
};

/**
 * Derive desktop label from metadata (display ID/number).
 * Uses DesktopStreamMetadata fields: displayId, display, screenId, desktopStreamDisplayIds
 */
const deriveDesktopLabelFromMetadata = (
  metadata: DesktopStreamMetadata | null,
  streamId: string
): string => {
  if (metadata) {
    // Check for explicit label first
    const label = metadata.desktopStreamLabel;
    if (typeof label === 'string' && label.trim()) {
      return label.trim();
    }

    // Try to extract display ID from typed fields
    const displayIds = metadata.desktopStreamDisplayIds;
    const displayId =
      metadata.displayId ??
      metadata.display ??
      metadata.screenId ??
      (Array.isArray(displayIds) && displayIds.length > 0 ? displayIds[0] : undefined);

    if (displayId !== undefined && displayId !== null) {
      const numericId =
        typeof displayId === 'number'
          ? displayId
          : typeof displayId === 'string'
            ? parseInt(displayId, 10)
            : null;
      if (numericId !== null && !isNaN(numericId) && numericId > 0) {
        return `Desktop #${numericId}`;
      }
    }
  }

  // Try to extract display number from streamId (e.g., "desktop-1" or "display:1")
  const displayMatch = streamId.match(/(?:desktop|display)[:\-_]?(\d+)/i);
  if (displayMatch && displayMatch[1]) {
    const num = parseInt(displayMatch[1], 10);
    if (!isNaN(num) && num > 0) {
      return `Desktop #${num}`;
    }
  }

  return 'Desktop';
};

/**
 * Build ordinal-based title (e.g., "Browser #1", "Terminal #2")
 * Used for browser and terminal streams
 */
const buildOrdinalTitle = (
  type: SessionStreamType,
  streamId: string,
  sessionStreams: Record<string, LiveStreamEntry>,
  createdAtHint: number,
  existingEntry: LiveStreamEntry | null
): string => {
  // For browser/terminal, recalculate ordinal based on creation order
  const baseTitle = defaultTitleForType(type);
  const candidates: Array<{ id: string; createdAt: number }> = [];

  Object.values(sessionStreams).forEach(entry => {
    if (entry.streamType !== type) return;
    candidates.push({
      id: entry.streamId,
      createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : createdAtHint,
    });
  });

  // Include current stream in ordering if not already present
  if (!candidates.some(c => c.id === streamId)) {
    candidates.push({
      id: streamId,
      createdAt: existingEntry?.createdAt ?? createdAtHint,
    });
  }

  candidates.sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt;
    }
    return a.id.localeCompare(b.id);
  });

  const ordinal = candidates.findIndex(c => c.id === streamId) + 1;
  return ordinal > 0 ? `${baseTitle} #${ordinal}` : baseTitle;
};

/**
 * Derive stream title based on stream type and metadata.
 * Titles are derived dynamically, not stored:
 * - file: filename from metadata.filePath
 * - browser/terminal: ordinal based on creation order (Browser #1, Terminal #2)
 * - desktop: display number from metadata.displayId or streamId pattern
 * - app: "AppName: WindowTitle" from metadata.appName + metadata.windowTitle
 */
const deriveStreamTitle = (
  type: SessionStreamType,
  streamId: string,
  sessionStreams: Record<string, LiveStreamEntry>,
  createdAtHint: number,
  existingEntry: LiveStreamEntry | null,
  metadata: StreamMetadata | null
): string => {
  switch (type) {
    case 'file': {
      const fileMetadata = metadata as FileStreamMetadata | null;
      const filePath = fileMetadata?.filePath ?? fileMetadata?.fileName ?? null;
      if (filePath) {
        return shortenFileDisplayPath(filePath);
      }
      return 'File';
    }

    case 'desktop': {
      const desktopMetadata = metadata as DesktopStreamMetadata | null;
      return deriveDesktopLabelFromMetadata(desktopMetadata, streamId);
    }

    case 'app': {
      const appMetadata = metadata as AppStreamMetadata | null;
      return formatAppStreamLabel(
        appMetadata?.appName,
        appMetadata?.windowTitle,
        appMetadata?.bundleId ?? appMetadata?.appBundleId
      );
    }

    case 'browser':
    case 'terminal': {
      return buildOrdinalTitle(type, streamId, sessionStreams, createdAtHint, existingEntry);
    }

    case 'image':
    case 'video':
    default: {
      return defaultTitleForType(type);
    }
  }
};

const defaultInteractionForType = (type: SessionStreamType): StreamInteractionDefinition | null => {
  switch (type) {
    case 'browser':
      return {
        actions: ['click', 'scroll', 'type'],
        target: 'browser',
        requiresFocus: true,
      };
    case 'desktop':
    case 'app':
      return {
        actions: ['click', 'scroll', 'type'],
        target: 'desktop',
        requiresFocus: true,
      };
    case 'terminal':
      return {
        actions: ['type'],
        target: 'terminal',
        requiresFocus: true,
      };
    case 'file':
    case 'image':
    case 'video':
      return null;
    default:
      return null;
  }
};

const VALID_STREAM_TYPES: SessionStreamType[] = [
  'browser',
  'desktop',
  'app',
  'terminal',
  'file',
  'image',
  'video',
];
const VALID_STREAM_TYPE_SET = new Set<SessionStreamType>(VALID_STREAM_TYPES);

const deriveStreamType = (
  eventType: string,
  fallback?: SessionStreamType
): SessionStreamType | undefined => {
  if (typeof eventType !== 'string') {
    return fallback;
  }

  const normalized = eventType.trim().toLowerCase();
  if (!normalized) {
    return fallback;
  }

  if (VALID_STREAM_TYPE_SET.has(normalized as SessionStreamType)) {
    return normalized as SessionStreamType;
  }

  return fallback;
};

const deriveStreamStatus = (
  eventType: string,
  frame: string | undefined,
  existing?: LiveStreamEntry | null,
  explicitStatus?: 'running' | 'ended' | 'error'
): 'running' | 'ended' | 'error' => {
  if (explicitStatus) {
    return explicitStatus;
  }
  const lowerFrame = frame?.toLowerCase() ?? '';

  // Check frame content for status indicators
  if (eventType.includes('error') || lowerFrame.includes('error')) {
    return 'error';
  }

  if (
    lowerFrame.includes('ended') ||
    lowerFrame.includes('stopped') ||
    lowerFrame.includes('completed')
  ) {
    return lowerFrame.includes('error') ? 'error' : 'ended';
  }

  return 'running';
};

const parseDataUrl = (value: string): { mimeType: string } | null => {
  const match = DATA_URL_REGEX.exec(value);
  if (!match) {
    return null;
  }
  return { mimeType: match[1].toLowerCase() };
};

const truncateTerminalText = (value: string): string => {
  if (value.length <= MAX_TERMINAL_TEXT_LENGTH) {
    return value;
  }
  const truncated = value.slice(value.length - MAX_TERMINAL_TEXT_LENGTH);
  console.log('[SessionStreamingStore] Terminal text truncated:', {
    originalLength: value.length,
    truncatedLength: truncated.length,
    maxLength: MAX_TERMINAL_TEXT_LENGTH,
    removedChars: value.length - truncated.length,
  });
  return truncated;
};

const mergeMetadata = (
  existing: Record<string, unknown> | null | undefined,
  additions: Record<string, unknown> | null | undefined
): Record<string, unknown> | null => {
  const next: Record<string, unknown> = { ...(existing ?? {}) };
  if (additions) {
    Object.entries(additions).forEach(([key, value]) => {
      if (value !== undefined) {
        next[key] = value;
      }
    });
  }
  return Object.keys(next).length > 0 ? next : null;
};

const sanitizeTerminalText = (value: string): string => value.replace(/[\u0000\u007F]/g, '');

const sharedBase64Decoder: TextDecoder | null =
  typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;

const decodeBase64ToString = (value: string): string | null => {
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }

  try {
    if (typeof window !== 'undefined' && typeof window.atob === 'function') {
      const binary = window.atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return sharedBase64Decoder
        ? sharedBase64Decoder.decode(bytes)
        : String.fromCharCode(...bytes);
    }

    const globalBuffer = typeof globalThis !== 'undefined' ? (globalThis as any).Buffer : undefined;
    if (globalBuffer && typeof globalBuffer.from === 'function') {
      return globalBuffer.from(value, 'base64').toString('utf8');
    }
  } catch (error) {
    console.warn('[sessionStreamingStore] Failed to decode base64 terminal chunk:', error);
  }
  return null;
};

const extractRawTerminalChunk = (metadata?: StreamMetadata | null): string | null => {
  if (!metadata) {
    return null;
  }
  const terminalMetadata = metadata as TerminalStreamMetadata;
  if (
    terminalMetadata.rawFrameEncoding === 'base64' &&
    typeof terminalMetadata.rawFrame === 'string'
  ) {
    return decodeBase64ToString(terminalMetadata.rawFrame);
  }
  return null;
};

const metadataShallowEqual = (
  a: Record<string, unknown> | null,
  b: Record<string, unknown> | null
): boolean => {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
};

const liveStreamMediaEqual = (a: LiveStreamMedia, b: LiveStreamMedia): boolean => {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'text' && b.kind === 'text') {
    return (
      a.text === b.text &&
      a.format === b.format &&
      a.label === b.label &&
      metadataShallowEqual(a.metadata ?? null, b.metadata ?? null)
    );
  }
  if ((a.kind === 'video' || a.kind === 'image') && (b.kind === 'video' || b.kind === 'image')) {
    return (
      a.path === b.path &&
      a.mimeType === b.mimeType &&
      a.label === b.label &&
      metadataShallowEqual(a.metadata ?? null, b.metadata ?? null)
    );
  }
  return false;
};

const normalizeFileHistoryEntries = (
  entries?: FileStreamHistoryEntry[]
): Array<{
  id: string;
  updatedAt: number;
  summary: string;
  operation?: string | null;
  snapshotText: string;
  snapshotFormat?: string | null;
  diffText?: string | null;
  diffFormat?: string | null;
}> => {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }
  return entries.map(entry => ({
    id: typeof entry.id === 'string' ? entry.id : String(entry.updatedAt ?? Date.now()),
    updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
    summary: typeof entry.summary === 'string' ? entry.summary : '',
    operation: typeof entry.operation === 'string' ? entry.operation : null,
    snapshotText: typeof entry.snapshotText === 'string' ? entry.snapshotText : '',
    snapshotFormat: typeof entry.snapshotFormat === 'string' ? entry.snapshotFormat : null,
    diffText: typeof entry.diffText === 'string' ? entry.diffText : null,
    diffFormat: typeof entry.diffFormat === 'string' ? entry.diffFormat : null,
  }));
};

const fileHistoryEntriesEqual = (
  a?: FileStreamHistoryEntry[],
  b?: FileStreamHistoryEntry[]
): boolean => {
  if (a === b) {
    return true;
  }
  const normalizedA = normalizeFileHistoryEntries(a);
  const normalizedB = normalizeFileHistoryEntries(b);
  if (normalizedA.length !== normalizedB.length) {
    return false;
  }
  for (let index = 0; index < normalizedA.length; index += 1) {
    const entryA = normalizedA[index];
    const entryB = normalizedB[index];
    if (entryA.id !== entryB.id) {
      return false;
    }
    if (entryA.updatedAt !== entryB.updatedAt) {
      return false;
    }
    if (entryA.summary !== entryB.summary) {
      return false;
    }
    if (entryA.operation !== entryB.operation) {
      return false;
    }
    if (entryA.snapshotText !== entryB.snapshotText) {
      return false;
    }
    if (entryA.snapshotFormat !== entryB.snapshotFormat) {
      return false;
    }
    if (entryA.diffText !== entryB.diffText) {
      return false;
    }
    if (entryA.diffFormat !== entryB.diffFormat) {
      return false;
    }
  }
  return true;
};

const liveStreamEntriesEqual = (a: LiveStreamEntry, b: LiveStreamEntry): boolean => {
  if (a === b) {
    return true;
  }
  const recordingEqual = (() => {
    const normalizeAsset = (asset?: LiveStreamRecordingAsset | null) =>
      asset && asset.src ? { ...asset, thumbnail: asset.thumbnail ?? null } : null;
    const assetA = normalizeAsset(a.recording?.current ?? null);
    const assetB = normalizeAsset(b.recording?.current ?? null);
    if (JSON.stringify(assetA) !== JSON.stringify(assetB)) {
      return false;
    }
    const historyA = (a.recording?.history ?? []).map(normalizeAsset).filter(Boolean);
    const historyB = (b.recording?.history ?? []).map(normalizeAsset).filter(Boolean);
    if (historyA.length !== historyB.length) {
      return false;
    }
    for (let index = 0; index < historyA.length; index++) {
      if (JSON.stringify(historyA[index]) !== JSON.stringify(historyB[index])) {
        return false;
      }
    }
    return true;
  })();

  return (
    a.streamId === b.streamId &&
    a.sessionId === b.sessionId &&
    a.streamType === b.streamType &&
    a.title === b.title &&
    a.status === b.status &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.recordingPath === b.recordingPath &&
    a.thumbnailPath === b.thumbnailPath &&
    recordingEqual &&
    fileHistoryEntriesEqual(a.fileHistory, b.fileHistory) &&
    liveStreamMediaEqual(a.media, b.media) &&
    ((a.interaction === undefined && b.interaction === undefined) ||
      JSON.stringify(a.interaction ?? null) === JSON.stringify(b.interaction ?? null))
  );
};

const buildMediaFromEvent = (
  streamType: SessionStreamType,
  title: string,
  event: LiveStreamEvent,
  existing: LiveStreamEntry | null,
  streamId: string
): LiveStreamMedia | null => {
  const frame = typeof event.frame === 'string' ? event.frame : '';
  const eventMetadata = cleanMetadata(
    event.metadata && typeof event.metadata === 'object'
      ? ((event.metadata as Record<string, unknown>) ?? null)
      : null
  );
  const rawFrameChunk = extractRawTerminalChunk(eventMetadata);

  const previousMetadata =
    existing?.media && typeof existing.media === 'object' && 'metadata' in existing.media
      ? ((existing.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;

  if (streamType === 'terminal') {
    const previousText = existing?.media?.kind === 'text' ? (existing.media.text ?? '') : '';
    const previousTerminalMetadata =
      existing?.media?.kind === 'text' ? (existing.media.metadata ?? null) : null;
    const previousSequence =
      typeof previousTerminalMetadata?.terminalSequence === 'number'
        ? (previousTerminalMetadata.terminalSequence as number)
        : undefined;
    const additionSource = rawFrameChunk ?? frame;
    let addition =
      additionSource && additionSource.length > 0 ? sanitizeTerminalText(additionSource) : '';
    if (previousText.length === 0 && addition) {
      addition = addition.replace(/^[\s\r\n]+/, '');
    }
    // If the addition is only whitespace, still keep a single newline to show prompt movement.
    if (!previousText && !addition.trim() && addition.length > 0) {
      addition = '\n';
    }

    const rawSequence =
      event.metadata && typeof event.metadata === 'object'
        ? (event.metadata as Record<string, unknown>).terminalSequence
        : undefined;
    const terminalSequence =
      typeof rawSequence === 'number' && Number.isFinite(rawSequence) ? rawSequence : undefined;

    // Merge event metadata (statusMessage, lastAction, toolReason from annotations)
    // then previous terminal metadata, then stream-specific defaults
    const mergedMetadata =
      mergeMetadata(mergeMetadata(previousTerminalMetadata, eventMetadata), {
        streamSubtype: 'terminal_log',
        isTerminalStream: true,
        terminalSequence,
      }) || {};

    if (
      terminalSequence !== undefined &&
      previousSequence !== undefined &&
      terminalSequence <= previousSequence
    ) {
      return (
        existing?.media ?? {
          kind: 'text',
          text: previousText,
          label: title,
          format: 'ansi',
          metadata: previousTerminalMetadata ?? undefined,
        }
      );
    }

    let nextText = previousText;
    if (addition && addition.length > 0) {
      // Heuristic:
      // 1. If the previous text starts with the new addition, it means the new addition
      //    is a stale prefix re-transmission (e.g., backend re-sent the beginning of the stream).
      //    In this case, we ignore the addition.
      if (previousText.length > 0 && previousText.startsWith(addition)) {
        nextText = previousText;
      }
      // 2. If the new addition starts with the previous text, it means the new addition
      //    is a full history update (e.g., backend sent the entire buffer again).
      //    In this case, we replace the previous text with the new addition.
      else if (previousText.length > 0 && addition.startsWith(previousText)) {
        nextText = truncateTerminalText(addition);
      }
      // 3. Otherwise, it's a normal append.
      else {
        nextText = truncateTerminalText(previousText + addition);
      }
    }

    if (!mergedMetadata.terminalSessionId) {
      mergedMetadata.terminalSessionId = streamId;
    }
    if (!mergedMetadata.terminalStreamId) {
      mergedMetadata.terminalStreamId = streamId;
    }

    const metadataToUse = metadataShallowEqual(previousTerminalMetadata, mergedMetadata)
      ? previousTerminalMetadata
      : mergedMetadata;

    if (
      existing?.media?.kind === 'text' &&
      previousText === nextText &&
      metadataToUse === previousTerminalMetadata
    ) {
      return existing.media;
    }

    return {
      kind: 'text',
      text: nextText,
      label: existing?.media?.kind === 'text' ? (existing.media.label ?? null) : title,
      format: 'ansi',
      metadata: metadataToUse,
    };
  }

  if (event.media) {
    const mediaPayload = event.media as LiveStreamMedia;
    if (mediaPayload.kind === 'video' || mediaPayload.kind === 'image') {
      const metadataCandidate = mergeMetadata(previousMetadata, eventMetadata);
      return {
        kind: mediaPayload.kind,
        path: mediaPayload.path ?? null,
        mimeType:
          mediaPayload.mimeType ?? (mediaPayload.kind === 'video' ? 'video/mp4' : 'image/png'),
        label: mediaPayload.label ?? title,
        metadata: metadataCandidate,
      };
    }

    if (mediaPayload.kind === 'text') {
      const metadataCandidate = mergeMetadata(previousMetadata, eventMetadata);
      return {
        kind: 'text',
        text: mediaPayload.text ?? '',
        label: mediaPayload.label ?? title,
        format: mediaPayload.format ?? 'plain',
        metadata: metadataCandidate,
      };
    }
  }

  const metadataUpdate =
    event.metadata && typeof event.metadata === 'object'
      ? (event.metadata as Record<string, unknown>)
      : null;

  if (!frame && !event.media && metadataUpdate && existing?.media) {
    const mergedMetadata = mergeMetadata(
      mergeMetadata(previousMetadata, eventMetadata),
      metadataUpdate
    );

    if (metadataShallowEqual(previousMetadata, mergedMetadata)) {
      return existing.media;
    }

    if (existing.media.kind === 'text') {
      return {
        ...existing.media,
        metadata: mergedMetadata,
      };
    }

    if (existing.media.kind === 'image' || existing.media.kind === 'video') {
      return {
        ...existing.media,
        metadata: mergedMetadata,
      };
    }
  }

  // If we have no frame/media yet, emit a placeholder so the stream appears immediately.
  if (!frame && !event.media) {
    if (existing?.media) {
      return existing.media;
    }
    if (streamType === 'browser' || streamType === 'desktop' || streamType === 'app') {
      return {
        kind: 'text',
        text: '(stream starting…)',
        label: title,
        format: 'plain',
        metadata: previousMetadata ?? null,
      };
    }
  }

  if (frame) {
    const parsed = parseDataUrl(frame);
    if (parsed) {
      const kind = parsed.mimeType.startsWith('video/') ? 'video' : 'image';
      const metadataCandidate =
        existing?.media?.kind === kind ? (existing.media.metadata ?? null) : null;
      const metadata = metadataCandidate ?? previousMetadata ?? null;
      return {
        kind,
        path: frame,
        mimeType: parsed.mimeType,
        label: title,
        metadata,
      } as LiveStreamMedia;
    }

    return {
      kind: 'text',
      text: frame,
      label: title,
      format: 'plain',
      metadata:
        (existing?.media?.kind === 'text' ? (existing.media.metadata ?? null) : null) ??
        previousMetadata ??
        null,
    };
  }

  return existing?.media ?? null;
};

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
export const useSessionStreamingStore = create<SessionStreamingState>((set, get) => {
  return {
    // Active sessions - updated by SSE subscription
    activeSessions: {},

    // Live streams are UI-only state for visualization
    // No session data cached - all data fetched from backend
    liveStreams: {},
    endedSessions: {},
    assetStreamAliases: {},
    terminalChunks: {},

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
      const currentStreams = get().liveStreams;
      const nextStreams = { ...currentStreams };

      if (!entry) {
        // If entry is null, clear all streams for this session
        delete nextStreams[sessionId];
      } else {
        const sessionStreams = nextStreams[sessionId] ? { ...nextStreams[sessionId] } : {};
        const streamId = entry.streamId;
        const existing = sessionStreams[streamId];
        const normalizedCreatedAt =
          typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
            ? entry.createdAt
            : (existing?.createdAt ?? entry.updatedAt ?? Date.now());
        const normalizedUpdatedAt =
          typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
            ? entry.updatedAt
            : Date.now();
        const normalizedEntry: LiveStreamEntry = {
          ...entry,
          sessionId,
          streamId,
          createdAt: normalizedCreatedAt,
          updatedAt: normalizedUpdatedAt,
          metadata: entry.metadata ?? existing?.metadata ?? null,
        };

        const combinedExistingMetadata =
          normalizedEntry.media &&
          typeof normalizedEntry.media === 'object' &&
          'metadata' in normalizedEntry.media
            ? ((normalizedEntry.media as { metadata?: Record<string, unknown> | null }).metadata ??
              null)
            : null;
        const derivedTitle = deriveStreamTitle(
          normalizedEntry.streamType,
          streamId,
          sessionStreams,
          normalizedCreatedAt,
          existing,
          combinedExistingMetadata
        );
        normalizedEntry.title = derivedTitle;

        if (entry.fileHistory === undefined && existing?.fileHistory) {
          normalizedEntry.fileHistory = existing.fileHistory;
        }

        if (existing && liveStreamEntriesEqual(existing, normalizedEntry)) {
          return;
        }

        sessionStreams[streamId] = normalizedEntry;
        nextStreams[sessionId] = sessionStreams;

        if (
          normalizedEntry.streamType === 'terminal' &&
          normalizedEntry.media?.kind === 'text' &&
          typeof normalizedEntry.media.text === 'string' &&
          normalizedEntry.media.text.trim().length > 0
        ) {
          let metadataSequence: number | undefined;
          const metadata = normalizedEntry.media.metadata;
          if (metadata && typeof metadata === 'object') {
            const sequenceCandidate = (metadata as Record<string, unknown>).terminalSequence;
            if (typeof sequenceCandidate === 'number' && Number.isFinite(sequenceCandidate)) {
              metadataSequence = sequenceCandidate;
            }
          }
          get().recordTerminalChunk(
            sessionId,
            streamId,
            normalizedEntry.media.text,
            metadataSequence
          );
        }
      }

      set({ liveStreams: nextStreams });
    },

    clearLiveStream: (sessionId: string, streamId?: string, options?: { broadcast?: boolean }) => {
      const shouldBroadcast = options?.broadcast !== false;
      const currentStreams = get().liveStreams;
      const nextStreams = { ...currentStreams };

      if (streamId) {
        // Clear specific stream
        if (nextStreams[sessionId]) {
          const sessionStreams = { ...nextStreams[sessionId] };
          delete sessionStreams[streamId];

          if (Object.keys(sessionStreams).length === 0) {
            delete nextStreams[sessionId];
          } else {
            nextStreams[sessionId] = sessionStreams;
          }
        }
      } else {
        // Clear all streams for session
        delete nextStreams[sessionId];
      }

      if (shouldBroadcast) {
        set({ liveStreams: nextStreams });
      }

      get().clearTerminalChunks(sessionId, streamId);
    },

    ingestLiveStreamEvent: (sessionId: string, event: LiveStreamEvent, agentId?: string) => {
      if (!sessionId || !event || typeof event.streamId !== 'string') {
        return;
      }

      const endedSessions = get().endedSessions;
      const isFinalizationEvent = event.status === 'ended' || event.status === 'error';
      const isRevivalEvent = event.status === 'running' || event.type === 'live_stream_event';
      if (endedSessions[sessionId] && !isFinalizationEvent) {
        if (isRevivalEvent) {
          const nextEnded = { ...endedSessions };
          delete nextEnded[sessionId];
          set({ endedSessions: nextEnded });
        } else {
          // Allow finalization events through even for ended sessions
          return;
        }
      }

      const streamId = event.streamId.trim();
      let streamType = deriveStreamType(event.type);
      if (streamType === 'desktop') {
        const eventExtras = event as unknown as {
          streamMode?: unknown;
          data?: { streamMode?: unknown };
          metadata?: Record<string, unknown>;
        };
        const primitiveStreamModeRaw = eventExtras.streamMode ?? eventExtras.data?.streamMode;
        const primitiveStreamMode =
          typeof primitiveStreamModeRaw === 'string' ? primitiveStreamModeRaw : undefined;
        const metadata = eventExtras.metadata;
        const metadataStreamMode =
          metadata && typeof metadata.streamMode === 'string' ? metadata.streamMode : undefined;
        const metadataStreamKind =
          metadata && typeof metadata.streamKind === 'string' ? metadata.streamKind : undefined;
        const normalizedMode = (metadataStreamMode ?? primitiveStreamMode)?.toLowerCase();
        const normalizedKind = metadataStreamKind?.toLowerCase();
        if (normalizedMode === 'app' || normalizedKind === 'app') {
          streamType = 'app';
        }
      }
      if (!streamId) {
        return;
      }

      const currentStreams = get().liveStreams;
      const existingSessionStreams = currentStreams[sessionId] ?? {};
      const existingEntry = existingSessionStreams[streamId] ?? null;
      const resolvedStreamType =
        deriveStreamType(event.type, existingEntry?.streamType) ?? streamType;

      // Skip events with unknown stream types
      if (!resolvedStreamType) {
        console.warn(
          `[sessionStreamingStore] Skipping event with unknown streamType: ${event.type} for ${streamId}`
        );
        return;
      }

      const eventTimestamp =
        typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)
          ? event.timestamp
          : Date.now();

      const eventMetadata = cleanMetadata(
        event.metadata && typeof event.metadata === 'object'
          ? ((event.metadata as Record<string, unknown>) ?? null)
          : null
      );

      let metadataSequence: number | undefined;
      if (eventMetadata) {
        const candidate = eventMetadata.terminalSequence;
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
          metadataSequence = candidate;
        }
      }

      const baseFrame = typeof event.frame === 'string' ? event.frame : '';
      const rawFrameChunk = extractRawTerminalChunk(eventMetadata);
      const terminalChunk = rawFrameChunk ?? baseFrame;

      if (resolvedStreamType === 'terminal' && terminalChunk.length > 0) {
        get().recordTerminalChunk(sessionId, streamId, terminalChunk, metadataSequence);
      }

      // Derive title dynamically based on stream type and metadata
      // No explicit labels needed - titles are always computed from stream characteristics
      const title = deriveStreamTitle(
        resolvedStreamType,
        streamId,
        existingSessionStreams,
        eventTimestamp,
        existingEntry,
        eventMetadata
      );

      const media = buildMediaFromEvent(resolvedStreamType, title, event, existingEntry, streamId);
      if (!media) {
        return;
      }

      const status = deriveStreamStatus(
        event.type,
        event.frame,
        existingEntry,
        event.status as any
      );
      let interaction = existingEntry?.interaction ?? defaultInteractionForType(resolvedStreamType);
      if (resolvedStreamType === 'browser' && streamId.includes('browser_console')) {
        interaction = null;
      }

      const mediaMetadata = cleanMetadata(
        media && typeof media === 'object' && 'metadata' in media && media.metadata
          ? (media.metadata as unknown as Record<string, unknown>)
          : null
      );
      const resolvedUrl =
        resolveUrlCandidate(eventMetadata, mediaMetadata) ?? existingEntry?.url ?? undefined;

      const assetCandidates: string[] = [];
      const thumbnailCandidates: string[] = [];
      const pushAssetCandidate = (value: unknown) => {
        if (typeof value !== 'string') {
          return;
        }
        const trimmed = value.trim();
        if (trimmed) {
          assetCandidates.push(trimmed);
        }
      };
      const pushThumbnailCandidate = (value: unknown) => {
        if (typeof value !== 'string') {
          return;
        }
        const trimmed = value.trim();
        if (trimmed) {
          thumbnailCandidates.push(trimmed);
        }
      };

      if (media.kind === 'video' || media.kind === 'image') {
        pushAssetCandidate((media as { path?: string }).path);
      }
      if (mediaMetadata) {
        pushAssetCandidate(mediaMetadata['recordingPath']);
        pushAssetCandidate(mediaMetadata['hostRecordingPath']);
        pushThumbnailCandidate(mediaMetadata['thumbnailPath']);
      }
      if (eventMetadata) {
        pushAssetCandidate(eventMetadata['recordingPath']);
      }
      if (existingEntry?.recording?.current?.src) {
        pushAssetCandidate(existingEntry.recording.current.src);
      }
      if (existingEntry?.recording?.current?.thumbnail) {
        pushThumbnailCandidate(existingEntry.recording.current.thumbnail);
      }
      if (existingEntry?.thumbnailPath) {
        pushThumbnailCandidate(existingEntry.thumbnailPath);
      }

      let recordingPath: string | null = null;
      if (assetCandidates.length > 0) {
        recordingPath = assetCandidates[0];
      } else if (typeof existingEntry?.recordingPath === 'string') {
        recordingPath = existingEntry.recordingPath;
      }

      let thumbnailPath: string | null = null;
      if (thumbnailCandidates.length > 0) {
        thumbnailPath = thumbnailCandidates[0];
      } else if (typeof existingEntry?.thumbnailPath === 'string') {
        thumbnailPath = existingEntry.thumbnailPath;
      }

      const metadataFileHistory: FileStreamHistoryEntry[] = Array.isArray(
        (mediaMetadata as { fileHistory?: unknown })?.fileHistory
      )
        ? ((mediaMetadata as { fileHistory?: FileStreamHistoryEntry[] })
            .fileHistory as FileStreamHistoryEntry[])
        : [];

      const historyFromMetadata: LiveStreamRecordingAsset[] = (() => {
        let historySource: unknown[] = [];
        if (Array.isArray(mediaMetadata?.recordingHistory)) {
          historySource = mediaMetadata!.recordingHistory as unknown[];
        } else if (existingEntry?.recording && Array.isArray(existingEntry.recording.history)) {
          historySource = existingEntry.recording.history as unknown[];
        }
        return dedupeRecordingAssetList(historySource.map(item => toRecordingAsset(item)));
      })();

      const deriveDurationMs = (): number | undefined => {
        if (!mediaMetadata) {
          return undefined;
        }
        if (typeof mediaMetadata.recordingDurationMs === 'number') {
          return mediaMetadata.recordingDurationMs as number;
        }
        if (typeof mediaMetadata.durationMs === 'number') {
          return mediaMetadata.durationMs as number;
        }
        if (typeof mediaMetadata.durationSeconds === 'number') {
          return (mediaMetadata.durationSeconds as number) * 1000;
        }
        return undefined;
      };

      const currentRecordingAsset: LiveStreamRecordingAsset | null =
        recordingPath && recordingPath.trim().length > 0
          ? {
              src: recordingPath,
              thumbnail: thumbnailPath ?? null,
              updatedAt: eventTimestamp,
              durationMs: deriveDurationMs(),
            }
          : (existingEntry?.recording?.current ?? null);

      const recordingInfo: LiveStreamRecordingInfo | null =
        currentRecordingAsset || historyFromMetadata.length > 0
          ? {
              current: currentRecordingAsset,
              history:
                historyFromMetadata.length > 0
                  ? historyFromMetadata
                  : (existingEntry?.recording?.history ?? []),
            }
          : (existingEntry?.recording ?? null);

      // Only update activityUpdatedAt for tool annotation events (those with statusMessage, lastAction, or toolReason)
      // Frame updates (identified via metadata flags) should preserve existing activity timestamp
      const eventMetadataRecord =
        event.metadata && typeof event.metadata === 'object'
          ? (event.metadata as Record<string, unknown>)
          : null;
      const isMetadataFrameUpdate = Boolean(
        eventMetadataRecord?.frameUpdate === true || eventMetadataRecord?.snapshot
      );
      const isFrameUpdateEvent = isMetadataFrameUpdate;
      const hasToolAnnotationMetadata = Boolean(
        eventMetadataRecord &&
          (eventMetadataRecord.statusMessage ||
            eventMetadataRecord.lastAction ||
            eventMetadataRecord.toolReason)
      );
      const isToolAnnotationEvent = hasToolAnnotationMetadata && !isFrameUpdateEvent;
      const activityUpdatedAt = isToolAnnotationEvent
        ? eventTimestamp
        : (existingEntry?.activityUpdatedAt ?? existingEntry?.updatedAt ?? eventTimestamp);

      const entry: LiveStreamEntry = {
        streamId,
        sessionId,
        agentId: agentId ?? existingEntry?.agentId,
        title,
        streamType: resolvedStreamType,
        status,
        createdAt: existingEntry?.createdAt ?? eventTimestamp,
        updatedAt: eventTimestamp,
        activityUpdatedAt,
        recordingPath,
        thumbnailPath,
        recording: recordingInfo,
        interaction,
        media,
        metadata: eventMetadataRecord ?? rawMediaMetadataRecord ?? null,
        fileHistory:
          metadataFileHistory.length > 0
            ? metadataFileHistory
            : (existingEntry?.fileHistory ?? undefined),
        url: resolvedUrl,
      };

      const nextStreams = { ...currentStreams };
      const sessionStreams = nextStreams[sessionId] ? { ...nextStreams[sessionId] } : {};

      // Remove old unnormalized streamId if we're migrating
      sessionStreams[streamId] = entry;
      nextStreams[sessionId] = sessionStreams;

      set({ liveStreams: nextStreams });
    },

    hydrateLiveStreams: (sessionId: string, entries: LiveStreamEntry[]) => {
      if (!sessionId || !Array.isArray(entries) || entries.length === 0) {
        return;
      }
      entries.forEach(entry => {
        if (!entry || typeof entry.streamId !== 'string' || entry.streamId.trim().length === 0) {
          return;
        }
        get().updateLiveStream(sessionId, entry);
      });
    },

    recordTerminalChunk: (
      sessionId: string,
      streamId: string,
      chunk: string,
      sequence?: number | null
    ) => {
      if (!sessionId || !streamId || typeof chunk !== 'string' || chunk.length === 0) {
        return;
      }

      set(state => {
        const normalizedId = streamId.trim();
        if (!normalizedId) {
          return {};
        }
        const existingSession = state.terminalChunks[sessionId] ?? {};
        const sessionChunks = Object.keys(existingSession).length > 0 ? { ...existingSession } : {};
        const previous = sessionChunks[normalizedId];
        const normalizedSequence =
          typeof sequence === 'number' && Number.isFinite(sequence) ? sequence : undefined;
        const previousSequence =
          typeof previous?.sequence === 'number' ? previous.sequence : undefined;

        if (
          normalizedSequence !== undefined &&
          previousSequence !== undefined &&
          normalizedSequence <= previousSequence
        ) {
          return {};
        }

        const assignedSequence =
          normalizedSequence !== undefined ? normalizedSequence : (previousSequence ?? 0) + 1;

        sessionChunks[normalizedId] = {
          chunk,
          revision: (previous?.revision ?? 0) + 1,
          timestamp: Date.now(),
          sequence: assignedSequence,
        };

        return {
          terminalChunks: {
            ...state.terminalChunks,
            [sessionId]: sessionChunks,
          },
        };
      });
    },

    clearTerminalChunks: (sessionId: string, streamId?: string) => {
      if (!sessionId) {
        return;
      }

      set(state => {
        const currentSession = state.terminalChunks[sessionId];
        if (!currentSession) {
          return {};
        }

        if (!streamId) {
          const next = { ...state.terminalChunks };
          delete next[sessionId];
          return { terminalChunks: next };
        }

        const sessionChunks = { ...currentSession };
        delete sessionChunks[streamId];
        const trimmed = streamId.trim();
        if (trimmed && trimmed !== streamId) {
          delete sessionChunks[trimmed];
        }

        if (Object.keys(sessionChunks).length === 0) {
          const next = { ...state.terminalChunks };
          delete next[sessionId];
          return { terminalChunks: next };
        }

        return {
          terminalChunks: {
            ...state.terminalChunks,
            [sessionId]: sessionChunks,
          },
        };
      });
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

    clearAll: () => {
      // Clear local state only (backend state managed via SSE)
      set({ liveStreams: {}, endedSessions: {}, terminalChunks: {} });
    },

    cleanupOldSessions: (_maxAgeMs?: number) => {
      // No-op: Backend manages session lifecycle
      console.log('[Zustand Proxy] cleanupOldSessions is deprecated');
    },
  };
});

// Backward-compatible helper for callers that normalized terminal stream IDs.
// Current store keys are raw streamIds; this now simply trims whitespace.
const normalizeTerminalStreamId = (value: string): string =>
  typeof value === 'string' ? value.trim() : value;

// Debounce Zustand updates to reduce re-renders
let debounceTimer: number | null = null;
const ZUSTAND_UPDATE_DEBOUNCE_MS = 100;

// Helper to perform the actual state update
const performStateUpdate = () => {
  const sessionsMap = sseSubscriptionManager.getSessionsMap();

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
