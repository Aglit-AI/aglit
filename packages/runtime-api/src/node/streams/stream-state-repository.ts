// ONLY TO BE USED BY LIVE STREAM CONTROLLER SERVICE
//
// Storage layout: one bounded record per stream at
// sessions/<session>/live-streams/streams/<sha256(streamId)>.json, holding
// { v: 1, streamId, entry }. Only streams that changed are rewritten, and the
// record already carries the stream's frames (capped), so loads never scan
// frame directories. The former whole-session state.json is not read; it is
// removed the first time its session loads.
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { LiveStream, LiveStreamType, ToolAnnotation, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, getDefaultAppName, getStreamTypeFromAppId } from '@aglit-ai/types';
export interface StreamSnapshotUpdates {
  sessionId?: string | null;
  browserSnapshots?: Record<string, LiveStream | null | undefined>;
  terminalSnapshots?: Record<string, LiveStream | null | undefined>;
}

export interface StreamRuntimeBindings {
  appScheme: string;
  remoteSnapshots(): { updateStreamSnapshots(employeeId: string, updates: StreamSnapshotUpdates): Promise<unknown> } | null;
}

export interface StreamStorage {
  getFullFilePath(segments: string[], options?: { ensureDirectory?: boolean; ensureParent?: boolean }): string;
}


const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const STREAM_RECORD_VERSION = 1;

interface StreamRecord {
  v: typeof STREAM_RECORD_VERSION;
  streamId: string;
  entry: Record<string, any>;
}

interface PersistFrameResult {
  path: string;
  mimeType: string;
  localPath: string;
}

export interface StreamStateRepositoryOptions {
  processStartedAt?: number;
}

// Exhaustive list of allowed stream types from LiveStreamType
const ALLOWED_STREAM_TYPES = new Set<LiveStreamType>([
  'browser',
  'app',
  'desktop',
  'terminal',
  'file',
  'image',
  'video',
] as const satisfies readonly LiveStreamType[]);

export class StreamStateRepository {
  private static readonly MAX_FRAMES_PER_STREAM = 120;
  private static readonly MAX_ANNOTATIONS_PER_STREAM = 200;
  private static readonly MAX_GENERAL_TEXT_CHARS = 8_192;
  private static readonly MAX_HEAVY_TEXT_CHARS = 1_536;
  private static readonly fileWriteQueues = new Map<string, Promise<void>>();
  private static readonly STATE_WRITE_DEBOUNCE_MS = 5000; // 5 seconds - UI uses SSE, not polling
  private static readonly REMOTE_SNAPSHOT_MIN_INTERVAL_MS = 1500;

  // In-memory state storage - single source of truth
  // State is held in memory and dirty streams are batched for disk writes.
  private readonly inMemoryState = new Map<string, Record<string, any>>();
  // Least recently used first. Idle sessions beyond this bound are dropped and later
  // reloaded from their stream records through the same path a cold start uses.
  private static readonly MAX_CACHED_IDLE_SESSIONS = 12;
  // Sanitized entries of unchanged stream records, keyed by session and record
  // path and validated by file identity. Chat lists touch more sessions than the
  // idle bound, and reparsing every evicted record dominated main-process CPU.
  // Entries are shared read-only: writers replace state entries, never mutate them.
  private static readonly MAX_LOADED_RECORD_BYTES = 24 * 1024 * 1024;
  private static readonly MAX_LOADED_RECORD_ENTRY_BYTES = 512 * 1024;
  private static readonly RECORD_READ_BATCH_SIZE = 4;
  // A historical stream can be offered for reopening without an active producer.
  private readonly restoredVisualEntries = new WeakSet<Record<string, any>>();
  private readonly loadedRecords = new Map<string, {
    version: string;
    bytes: number;
    loaded: { streamId: string; entry: Record<string, any> } | null;
  }>();
  private loadedRecordBytes = 0;
  private static readonly ACTIVE_STREAM_STATUSES = new Set([
    'running',
    'starting',
    'resuming',
    'paused',
    'streaming',
  ]);
  private readonly stateSubscribers = new Map<string, Set<(state: Record<string, any>) => void>>();
  // Per session cache key: streams changed in memory and not yet queued for writing,
  // and streams removed in memory whose records are not yet queued for deletion.
  private readonly dirtyStreams = new Map<string, Set<string>>();
  private readonly removedStreams = new Map<string, Set<string>>();
  // Record writes queued or in flight per session. Such sessions stay cached.
  private readonly inFlightWrites = new Map<string, number>();
  // Next frame-file index per frames directory, so frames are numbered without
  // listing the directory on every captured frame.
  private readonly nextFrameIndexes = new Map<string, number>();
  private flushTimer: NodeJS.Timeout | null = null;

  private readonly remoteSnapshotSyncCache = new Map<
    string,
    {
      lastSentAt: number;
      lastHash: string | null;
    }
  >();
  private readonly processStartedAt: number;

  constructor(
    private readonly storageManager: StreamStorage,
    private readonly bindings: StreamRuntimeBindings,
    options: StreamStateRepositoryOptions = {}
  ) {
    this.processStartedAt = options.processStartedAt ?? Date.now();
  }

  private resolvePersistedStreamType(entry: Record<string, any>): LiveStreamType | null {
    const explicitType =
      typeof entry?.type === 'string' && ALLOWED_STREAM_TYPES.has(entry.type as LiveStreamType)
        ? (entry.type as LiveStreamType)
        : null;
    if (explicitType) {
      return explicitType;
    }
    if (typeof entry?.appId === 'string' && entry.appId.trim().length > 0) {
      const inferred = getStreamTypeFromAppId(entry.appId);
      if (ALLOWED_STREAM_TYPES.has(inferred)) {
        return inferred;
      }
    }
    return null;
  }

  private reconcileStaleRunningStream(
    entry: Record<string, any>,
    streamType: LiveStreamType | null
  ): Record<string, any> {
    if ((streamType !== 'desktop' && streamType !== 'app') || entry?.status !== 'running') {
      return entry;
    }

    if (this.hasSessionScopedVisualFrames(entry)) {
      return entry;
    }

    const updatedAt =
      typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
        ? entry.updatedAt
        : typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
          ? entry.timestamp
          : 0;
    if (updatedAt >= this.processStartedAt) {
      return entry;
    }

    return {
      ...entry,
      status: 'ended',
      updatedAt: this.processStartedAt,
      timestamp: Math.max(updatedAt, this.processStartedAt),
    };
  }

  private isVisualStreamType(streamType: LiveStreamType | null | undefined): boolean {
    return streamType === 'browser' || streamType === 'desktop' || streamType === 'app';
  }

  private resolveSessionScopedFrameSessionId(
    entry: Record<string, any>,
    fallbackSessionId?: string | null
  ): string | null {
    if (typeof fallbackSessionId === 'string' && fallbackSessionId.trim().length > 0) {
      return fallbackSessionId.trim();
    }
    if (typeof entry?.sessionId === 'string' && entry.sessionId.trim().length > 0) {
      return entry.sessionId.trim();
    }
    return null;
  }

  private isSessionScopedFramePath(value: string, sessionId: string): boolean {
    const normalized = value.split('\\').join('/');
    const encodedSessionId = encodeURIComponent(sessionId);
    return (
      normalized.includes('/sessions/' + sessionId + '/') ||
      normalized.includes('/sessions/' + encodedSessionId + '/') ||
      (normalized.includes('/session-assets/') &&
        (normalized.includes('/' + sessionId + '/') ||
          normalized.includes('/' + encodedSessionId + '/')))
    );
  }

  private hasSessionScopedVisualFrames(
    entry: Record<string, any>,
    fallbackSessionId?: string | null
  ): boolean {
    const sessionId = this.resolveSessionScopedFrameSessionId(entry, fallbackSessionId);
    if (!sessionId || !Array.isArray(entry?.frames)) {
      return false;
    }
    return entry.frames.some((frame: any) => {
      if (!frame || typeof frame !== 'object' || frame.type !== 'visual') {
        return false;
      }
      const framePath = typeof frame.path === 'string' ? frame.path : '';
      return framePath.length > 0 && this.isSessionScopedFramePath(framePath, sessionId);
    });
  }

  private normalizeSessionScopedFramePath(value: string, sessionId: string): string {
    if (
      !value ||
      value.startsWith(this.bindings.appScheme + '://session/') ||
      value.startsWith('/session-assets/')
    ) {
      return value;
    }

    const normalized = value.split('\\').join('/');
    const marker = '/sessions/' + sessionId + '/';
    const markerIndex = normalized.indexOf(marker);
    if (markerIndex < 0) {
      return value;
    }

    const relativePath = normalized
      .slice(markerIndex + 1)
      .split('/')
      .map(segment => encodeURIComponent(segment))
      .join('/');
    return this.bindings.appScheme + '://session/' + relativePath;
  }

  private normalizeSessionScopedVisualFramePaths<T extends Record<string, any>>(
    entry: T,
    fallbackSessionId?: string | null
  ): T {
    const sessionId = this.resolveSessionScopedFrameSessionId(entry, fallbackSessionId);
    if (!sessionId || !Array.isArray(entry?.frames)) {
      return entry;
    }

    let changed = false;
    const frames = entry.frames.map((frame: any) => {
      if (!frame || typeof frame !== 'object' || frame.type !== 'visual') {
        return frame;
      }
      const framePath = typeof frame.path === 'string' ? frame.path : '';
      if (!framePath || !this.isSessionScopedFramePath(framePath, sessionId)) {
        return frame;
      }
      const normalizedPath = this.normalizeSessionScopedFramePath(framePath, sessionId);
      if (normalizedPath === framePath) {
        return frame;
      }
      changed = true;
      return {
        ...frame,
        path: normalizedPath,
      };
    });

    return changed ? ({ ...entry, frames } as T) : entry;
  }

  private recoverRestartedScopedVisualStream(
    entry: Record<string, any>,
    streamType: LiveStreamType | null | undefined,
    fallbackSessionId?: string | null
  ): Record<string, any> {
    if (!this.isVisualStreamType(streamType) || entry?.status !== 'ended') {
      return entry;
    }
    if (!this.hasSessionScopedVisualFrames(entry, fallbackSessionId)) {
      return entry;
    }
    return { ...entry, status: 'running' };
  }

  private getDesktopDeviceName(): string {
    return os.hostname().replace(/\.(local|localdomain|lan|home)$/i, '');
  }

  private normalizeDesktopSnapshotIdentity<
    T extends {
      appId?: string | null;
      appName?: string | null;
      desktopPlatform?: string | null;
      streamId?: string;
      registeredDeviceId?: string;
    },
  >(entry: T): T {
    if (!entry || entry.appId !== WELL_KNOWN_APP_IDS.DESKTOP) {
      return entry;
    }
    const next = { ...entry };
    // Older peripheral snapshots omitted metadata but retained the device-prefixed identity.
    next.registeredDeviceId = next.registeredDeviceId?.trim() ||
      (next.streamId?.startsWith('device:') ? next.streamId.slice('device:'.length).trim() || undefined : undefined);
    if (next.registeredDeviceId) return next;
    if (
      typeof next.appName !== 'string' ||
      next.appName.trim() === '' ||
      next.appName === 'Desktop'
    ) {
      next.appName = this.getDesktopDeviceName();
    }
    if (typeof next.desktopPlatform !== 'string' || next.desktopPlatform.trim().length === 0) {
      next.desktopPlatform = process.platform;
    }
    return next;
  }

  private normalizeStreamIdentifier(streamId: string, streamType?: string): string {
    if (!streamId || typeof streamId !== 'string') {
      return streamId;
    }
    // Remove special handling for terminal streams to allow unique streamIds
    // if (streamType === 'terminal') {
    //   return normalizeTerminalStreamKey(streamId);
    // }
    return streamId;
  }

  private coerceStreamId(streamId: unknown): string | null {
    if (typeof streamId === 'string') {
      const trimmed = streamId.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (typeof streamId === 'number' && Number.isFinite(streamId)) {
      return String(streamId);
    }
    return null;
  }

  private truncateText(value: string, maxChars: number): string {
    if (value.length <= maxChars) {
      return value;
    }
    // String#slice returns a V8 sliced string that keeps the whole source alive, so cached
    // live-stream state would retain every multi-megabyte frame and diff it was cut from.
    // Copy the kept prefix (without splitting a surrogate pair) so only it stays in memory.
    let end = maxChars;
    const last = value.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    const kept = Buffer.from(value.slice(0, end), 'utf8').toString('utf8');
    const truncatedChars = value.length - end;
    return `${kept}\n\n[Truncated ${truncatedChars.toLocaleString()} characters for live stream]`;
  }

  private sanitizeLiveStreamValue(value: unknown, key?: string): unknown {
    if (typeof value === 'string') {
      if (key === 'appIcon' && value.startsWith('data:image/')) {
        return value;
      }
      const maxChars =
        key === 'frame' ||
        key === 'before' ||
        key === 'after' ||
        key === 'diff' ||
        key === 'snapshotText' ||
        key === 'beforeSnapshot' ||
        key === 'diffText'
          ? StreamStateRepository.MAX_HEAVY_TEXT_CHARS
          : StreamStateRepository.MAX_GENERAL_TEXT_CHARS;
      return this.truncateText(value, maxChars);
    }

    if (Array.isArray(value)) {
      return value.map(item => this.sanitizeLiveStreamValue(item));
    }

    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [childKey, childValue] of Object.entries(record)) {
        if (childKey === 'snapshot') {
          continue;
        }
        out[childKey] = this.sanitizeLiveStreamValue(childValue, childKey);
      }
      return out;
    }

    return value;
  }

  private sanitizeFramesForState(frames: unknown[]): any[] {
    if (!Array.isArray(frames) || frames.length === 0) {
      return [];
    }
    return frames
      .slice(-StreamStateRepository.MAX_FRAMES_PER_STREAM)
      .map(frame => this.sanitizeLiveStreamValue(frame));
  }

  private sanitizeAnnotationsForState(annotations: ToolAnnotation[]): ToolAnnotation[] {
    if (!Array.isArray(annotations) || annotations.length === 0) {
      return [];
    }
    return annotations
      .slice(-StreamStateRepository.MAX_ANNOTATIONS_PER_STREAM)
      .map(annotation => this.sanitizeLiveStreamValue(annotation) as ToolAnnotation);
  }

  private sanitizeEntryForLoad(entry: Record<string, any>, session: string): Record<string, any> {
    // Bound history before cloning it. Persisted frames and annotations only
    // need one sanitization pass.
    const next: Record<string, any> = {};
    for (const [key, value] of Object.entries(entry)) {
      if (key === 'snapshot') continue;
      if (key === 'frames' && Array.isArray(value)) {
        next[key] = this.sanitizeFramesForState(value);
      } else if (key === 'annotations' && Array.isArray(value)) {
        next[key] = this.sanitizeAnnotationsForState(value as ToolAnnotation[]);
      } else {
        next[key] = this.sanitizeLiveStreamValue(value, key);
      }
    }
    let loaded = this.reconcileStaleRunningStream(next, this.resolvePersistedStreamType(next));
    const wasEnded = loaded.status === 'ended';
    const streamType = this.resolveStreamType(loaded);
    if (this.isVisualStreamType(streamType)) {
      loaded = this.recoverRestartedScopedVisualStream(
        this.normalizeSessionScopedVisualFramePaths(loaded, session),
        streamType,
        session
      );
    }
    loaded = this.normalizeDesktopSnapshotIdentity(loaded);
    if (wasEnded && loaded.status === 'running') this.restoredVisualEntries.add(loaded);
    return loaded;
  }

  private sanitizeFilenameSegment(value: string | undefined, fallback: string): string {
    const normalized = (value ?? fallback).replace(/[^a-zA-Z0-9-_]+/g, '_');
    const condensed = normalized.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    return condensed.length > 0 ? condensed.toLowerCase() : fallback;
  }

  private sanitizeBrowserStreamIdForPath(streamId: string): string {
    return this.sanitizeFilenameSegment(streamId, 'stream');
  }

  loadState(agent: string, session: string): Record<string, any> {
    // Return in-memory state if available, otherwise load from disk
    const cacheKey = this.cacheKey(agent, session);
    const cached = this.inMemoryState.get(cacheKey);
    if (cached) {
      this.markRecentlyUsed(cacheKey, cached);
      // State is sanitized when it enters the cache. Recursively cloning and
      // sanitizing it for every listener read caused substantial CPU and GC load.
      return cached;
    }

    // Load from disk and cache
    const state = this.readSessionFromDisk(agent, session);
    this.cacheState(cacheKey, state);
    return state;
  }

  /**
   * Reload persisted state when another managed runtime process may have updated
   * the shared session records after this repository populated its memory cache.
   */
  loadFreshState(agent: string, session: string): Record<string, any> {
    const cacheKey = this.cacheKey(agent, session);
    const state = this.readSessionFromDisk(agent, session);
    this.cacheState(cacheKey, state);
    return state;
  }

  /**
   * Frames are part of each stream record, so this is the same state as loadState.
   */
  loadStateWithFrames(agent: string, session: string): Record<string, any> {
    return this.loadState(agent, session);
  }

  private readonly pendingStateLoads = new Map<string, Promise<Record<string, any>>>();

  async loadStateAsync(agent: string, session: string): Promise<Record<string, any>> {
    const key = this.cacheKey(agent, session);
    const cached = this.inMemoryState.get(key);
    if (cached) {
      this.markRecentlyUsed(key, cached);
      return cached;
    }
    const pending = this.pendingStateLoads.get(key);
    if (pending) return pending;
    const read = (async () => {
      const state = await this.readSessionFromDiskAsync(agent, session);
      // Synchronous writers may have initialized state while this read was pending.
      const current = this.inMemoryState.get(key);
      if (current) return current;
      this.cacheState(key, state);
      return state;
    })();
    this.pendingStateLoads.set(key, read);
    try {
      return await read;
    } finally {
      this.pendingStateLoads.delete(key);
    }
  }

  /**
   * Frames are part of each stream record, so this is the same state as loadStateAsync.
   */
  async loadStateWithFramesAsync(agent: string, session: string): Promise<Record<string, any>> {
    return this.loadStateAsync(agent, session);
  }

  subscribe(
    agent: string,
    session: string,
    subscriber: (state: Record<string, any>) => void
  ): () => void {
    const key = this.cacheKey(agent, session);
    const subscribers = this.stateSubscribers.get(key) ?? new Set();
    subscribers.add(subscriber);
    this.stateSubscribers.set(key, subscribers);
    return () => {
      const current = this.stateSubscribers.get(key);
      current?.delete(subscriber);
      if (current?.size === 0) {
        this.stateSubscribers.delete(key);
        this.evictIdleSessionStates();
      }
    };
  }

  private notifyStateSubscribers(agent: string, session: string, state: Record<string, any>): void {
    const subscribers = this.stateSubscribers.get(this.cacheKey(agent, session));
    if (!subscribers?.size) return;
    for (const subscriber of subscribers) {
      try {
        subscriber(state);
      } catch (error) {
        console.warn('⚠️ [StreamStateRepository] State subscriber failed:', error);
      }
    }
  }

  private resolveStreamType(
    entry: Record<string, unknown>,
    _streamId?: string
  ): LiveStreamType | undefined {
    const typeCandidate =
      typeof entry.streamType === 'string'
        ? entry.streamType
        : typeof entry.type === 'string'
          ? entry.type
          : undefined;
    if (typeCandidate && ALLOWED_STREAM_TYPES.has(typeCandidate as LiveStreamType)) {
      return typeCandidate as LiveStreamType;
    }
    if (this.hasTabIdentifier(entry.tabId)) {
      return 'browser';
    }
    if (typeof entry.appId === 'string') {
      return getStreamTypeFromAppId(entry.appId);
    }
    return undefined;
  }

  private resolveIncomingStreamType(
    _streamId: unknown,
    update: LiveStream
  ): LiveStreamType | undefined {
    if (this.hasTabIdentifier(update.tabId)) {
      return 'browser';
    }
    if (update.appId) {
      return getStreamTypeFromAppId(update.appId);
    }
    return undefined;
  }

  private hasTabIdentifier(value: unknown): boolean {
    return (
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.trim().length > 0)
    );
  }

  /**
   * Update a stream's state in memory with smart merging
   * This is the primary method for updating stream state - it handles:
   * - Atomic updates (no race conditions)
   * - Smart metadata merging (preserves actionHistory, etc.)
   * - Automatic dirty tracking for periodic flushing
   */
  updateStream(employeeId: string, sessionId: string, streamId: string, updates: Partial<any>): void {
    const normalizedStreamId = this.coerceStreamId(streamId);
    if (!normalizedStreamId) {
      return;
    }
    const cacheKey = this.cacheKey(employeeId, sessionId);

    // Get or initialize session state
    let sessionState = this.inMemoryState.get(cacheKey);
    if (!sessionState) {
      // Load from disk if not in memory
      sessionState = this.readSessionFromDisk(employeeId, sessionId);
      this.cacheState(cacheKey, sessionState);
    }

    // Get current stream state
    const currentStream = sessionState[normalizedStreamId] || {};

    // Smart merge: preserve important fields like actionHistory
    const mergedStream = this.mergeStreamState(currentStream, updates);
    const resolvedVisualStreamType =
      mergedStream?.streamType ??
      (typeof mergedStream?.appId === 'string' ? getStreamTypeFromAppId(mergedStream.appId) : null);
    const currentFrames = Array.isArray(currentStream.frames) ? currentStream.frames : [];
    const mergedFrames = Array.isArray(mergedStream.frames) ? mergedStream.frames : [];
    if (
      (resolvedVisualStreamType === 'browser' ||
        resolvedVisualStreamType === 'desktop' ||
        resolvedVisualStreamType === 'app') &&
      currentFrames.length === 0 &&
      mergedFrames.length === 0
    ) {
      return;
    }

    // Update in memory
    sessionState[normalizedStreamId] = mergedStream;

    // Mark dirty for next flush
    this.markStreamDirty(cacheKey, normalizedStreamId);
    if (mergedStream.status !== currentStream.status) {
      this.notifyStateSubscribers(employeeId, sessionId, sessionState);
    }
  }

  removeStreams(
    employeeId: string,
    sessionId: string,
    predicate: (streamId: string, entry: any) => boolean
  ): void {
    if (!predicate) {
      return;
    }
    const cacheKey = this.cacheKey(employeeId, sessionId);
    let sessionState = this.inMemoryState.get(cacheKey);
    if (!sessionState) {
      sessionState = this.readSessionFromDisk(employeeId, sessionId);
      this.cacheState(cacheKey, sessionState);
    }

    let removed = false;
    for (const [streamId, entry] of Object.entries(sessionState)) {
      if (predicate(streamId, entry)) {
        delete sessionState[streamId];
        this.markStreamRemoved(cacheKey, streamId);
        removed = true;
      }
    }
    if (removed) this.notifyStateSubscribers(employeeId, sessionId, sessionState);
  }

  /**
   * Smart merge that preserves important metadata fields
   * Prevents actionHistory and other critical fields from being overwritten
   */
  private mergeStreamState(current: any, updates: any): any {
    const safeUpdates = this.sanitizeIdentityUpdates(current, updates);

    const scrubSnapshots = (value: any): any => {
      if (!value || typeof value !== 'object') {
        return value;
      }
      if (Array.isArray(value)) {
        return value.map(scrubSnapshots);
      }
      const record: Record<string, any> = { ...(value as Record<string, any>) };
      if ('snapshot' in record) {
        delete record.snapshot;
      }
      for (const key of Object.keys(record)) {
        record[key] = scrubSnapshots(record[key]);
      }
      return record;
    };

    const merged = {
      ...current,
      ...safeUpdates,
    };

    // Smart merge for recording object
    if (safeUpdates.recording || current.recording) {
      merged.recording = {
        ...current.recording,
        ...safeUpdates.recording,
      };

      if (safeUpdates.recording?.current || current.recording?.current) {
        merged.recording.current = {
          ...current.recording?.current,
          ...safeUpdates.recording?.current,
        };
      }
    }

    // Annotations list: if updates provides annotations, use it directly (already includes history)
    // This replaces the old actionHistory pattern in media.metadata
    if (Array.isArray(safeUpdates.annotations)) {
      merged.annotations = this.sanitizeAnnotationsForState(
        safeUpdates.annotations as ToolAnnotation[]
      );
    }

    // Frames array: merge by appending new frames (dedupe by content)
    // All frame types now accumulate for history scrubbing
    if (Array.isArray(safeUpdates.frames) && safeUpdates.frames.length > 0) {
      const currentFrames = this.sanitizeFramesForState(
        Array.isArray(current.frames) ? current.frames : []
      );
      const newFrames = this.sanitizeFramesForState(safeUpdates.frames);

      const existingKeys = new Set(currentFrames.map((frame: any) => this.buildFrameKey(frame)));
      const uniqueNewFrames = newFrames.filter(
        (frame: any) => !existingKeys.has(this.buildFrameKey(frame))
      );
      const mergedFrames = [...currentFrames, ...uniqueNewFrames];
      merged.frames =
        mergedFrames.length <= StreamStateRepository.MAX_FRAMES_PER_STREAM
          ? mergedFrames
          : mergedFrames.slice(-StreamStateRepository.MAX_FRAMES_PER_STREAM);
    } else if (Array.isArray(current.frames)) {
      merged.frames = this.sanitizeFramesForState(current.frames);
    }

    return scrubSnapshots(merged);
  }

  private sanitizeIdentityUpdates(current: any, updates: any): any {
    if (!updates || typeof updates !== 'object') {
      return updates;
    }
    const sanitized: Record<string, any> = { ...(updates as Record<string, any>) };

    const deriveAppNameFromAppId = (value: string): string | null => {
      const trimmed = value.trim();
      if (!trimmed) {
        return null;
      }
      const base = trimmed.split(/[\\/]/).pop() ?? trimmed;
      if (!base) {
        return null;
      }
      if (/\.exe$/i.test(base)) {
        return base.replace(/\.exe$/i, '');
      }
      return getDefaultAppName(base);
    };

    const incomingAppId = Object.prototype.hasOwnProperty.call(sanitized, 'appId')
      ? sanitized.appId
      : undefined;
    const normalizedIncomingAppId =
      typeof incomingAppId === 'string' ? incomingAppId.trim() : incomingAppId;
    const hasIncomingAppId = this.hasMeaningfulIdentityValue(normalizedIncomingAppId, [
      'unknown-app',
    ]);
    const appIdChanged =
      hasIncomingAppId &&
      (!this.hasMeaningfulIdentityValue(current?.appId, ['unknown-app']) ||
        current?.appId !== normalizedIncomingAppId);
    const derivedAppName =
      hasIncomingAppId && typeof normalizedIncomingAppId === 'string'
        ? deriveAppNameFromAppId(normalizedIncomingAppId)
        : null;

    const cleanStringField = (
      key: string,
      placeholderValues: string[] = [],
      options?: { treatNullAsPlaceholder?: boolean }
    ) => {
      if (!Object.prototype.hasOwnProperty.call(sanitized, key)) {
        return;
      }
      let nextValue = sanitized[key];
      if (typeof nextValue === 'number' && Number.isFinite(nextValue)) {
        nextValue = String(Math.trunc(nextValue));
      }
      if (typeof nextValue === 'string') {
        nextValue = nextValue.trim();
      }

      const treatNullAsPlaceholder = options?.treatNullAsPlaceholder ?? true;
      const isPlaceholder =
        typeof nextValue === 'undefined' ||
        nextValue === '' ||
        (treatNullAsPlaceholder && nextValue === null) ||
        (typeof nextValue === 'string' && placeholderValues.includes(nextValue));

      const hasMeaningfulCurrent = this.hasMeaningfulIdentityValue(
        current?.[key],
        placeholderValues
      );

      if (isPlaceholder && hasMeaningfulCurrent) {
        if (key === 'appName' && appIdChanged) {
          if (derivedAppName) {
            sanitized[key] = derivedAppName;
          } else {
            sanitized[key] = nextValue;
          }
          return;
        }
        delete sanitized[key];
        return;
      }

      if (typeof nextValue === 'string') {
        sanitized[key] = nextValue;
      } else if (!hasMeaningfulCurrent) {
        sanitized[key] = nextValue;
      } else if (typeof nextValue === 'undefined') {
        delete sanitized[key];
      }
    };

    const cleanIconField = (key: string) => {
      if (!Object.prototype.hasOwnProperty.call(sanitized, key)) {
        return;
      }
      const nextValue = sanitized[key];
      const normalizedIcon = typeof nextValue === 'string' ? nextValue.trim() : (nextValue ?? null);
      const currentValue = current?.[key];
      const hasMeaningfulCurrent =
        typeof currentValue === 'string' && currentValue.trim().length > 0;
      const isPlaceholder =
        normalizedIcon === null || normalizedIcon === '' || typeof normalizedIcon === 'undefined';

      if (isPlaceholder && hasMeaningfulCurrent) {
        delete sanitized[key];
        return;
      }
      sanitized[key] =
        typeof normalizedIcon === 'string' ? normalizedIcon : (normalizedIcon ?? null);
    };

    cleanStringField('appId', ['unknown-app']);
    cleanStringField('appName', ['App', 'Application']);
    cleanStringField('windowId', ['unknown']);
    cleanStringField('windowName', ['Window', 'App']);
    cleanStringField('desktopPlatform');
    cleanStringField('displayId');
    cleanStringField('windowId');
    cleanIconField('appIcon');

    return sanitized;
  }

  private buildFrameKey(frame: any): string {
    if (!frame || typeof frame !== 'object') {
      return String(frame);
    }
    const type = typeof frame.type === 'string' ? frame.type : 'unknown';
    const timestamp = typeof frame.timestamp === 'number' ? frame.timestamp : 'unknown';
    if (type === 'visual' || type === 'terminal') {
      const path = typeof frame.path === 'string' ? frame.path : '';
      return `${type}:${timestamp}:${path}`;
    }
    if (type === 'file') {
      const operation = typeof frame.operation === 'string' ? frame.operation : '';
      const summary = typeof frame.summary === 'string' ? frame.summary : '';
      return `${type}:${timestamp}:${operation}:${summary}`;
    }
    return `${type}:${timestamp}`;
  }

  private hasMeaningfulIdentityValue(value: any, placeholderValues: string[]): boolean {
    if (value === null || typeof value === 'undefined') {
      return false;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return false;
      }
      return !placeholderValues.includes(trimmed);
    }
    return true;
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushDirtyState().catch(error => {
        console.warn('⚠️ [StreamStateRepository] Scheduled flush failed:', error);
      });
    }, StreamStateRepository.STATE_WRITE_DEBOUNCE_MS);
  }

  /**
   * Queue writes for every session with changed or removed streams
   */
  private async flushDirtyState(): Promise<void> {
    const keys = new Set([...this.dirtyStreams.keys(), ...this.removedStreams.keys()]);
    for (const cacheKey of keys) {
      this.flushSession(cacheKey);
    }
  }

  private markStreamDirty(cacheKey: string, streamId: string): void {
    this.removedStreams.get(cacheKey)?.delete(streamId);
    const dirty = this.dirtyStreams.get(cacheKey) ?? new Set<string>();
    dirty.add(streamId);
    this.dirtyStreams.set(cacheKey, dirty);
    this.scheduleFlush();
  }

  private markStreamRemoved(cacheKey: string, streamId: string): void {
    this.dirtyStreams.get(cacheKey)?.delete(streamId);
    const removed = this.removedStreams.get(cacheKey) ?? new Set<string>();
    removed.add(streamId);
    this.removedStreams.set(cacheKey, removed);
    this.scheduleFlush();
  }

  /**
   * Queue a write for each changed stream and a delete for each removed one. Records
   * are serialized now, so later in-memory changes go out with the next flush.
   */
  private flushSession(cacheKey: string): void {
    const dirty = this.dirtyStreams.get(cacheKey);
    const removed = this.removedStreams.get(cacheKey) ?? new Set<string>();
    this.dirtyStreams.delete(cacheKey);
    this.removedStreams.delete(cacheKey);
    if (this.flushTimer && !this.dirtyStreams.size && !this.removedStreams.size) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!dirty?.size && !removed.size) return;

    const { agent, session } = this.splitCacheKey(cacheKey);
    const { streamsDir } = this.getStatePaths(agent, session, false);
    const state = this.inMemoryState.get(cacheKey);
    for (const streamId of dirty ?? []) {
      const entry = state?.[streamId];
      if (!entry || typeof entry !== 'object') {
        removed.add(streamId);
        continue;
      }
      const recordPath = path.join(streamsDir, this.streamRecordFileName(streamId));
      const serialized = this.serializeStreamRecord(streamId, entry);
      this.queueRecordTask(cacheKey, recordPath, streamId, async () => {
        await fs.promises.mkdir(streamsDir, { recursive: true });
        const tmpPath = `${recordPath}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`;
        await fs.promises.writeFile(tmpPath, serialized, 'utf-8');
        await fs.promises.rename(tmpPath, recordPath);
      });
    }
    for (const streamId of removed) {
      const recordPath = path.join(streamsDir, this.streamRecordFileName(streamId));
      this.queueRecordTask(cacheKey, recordPath, streamId, () =>
        fs.promises.rm(recordPath, { force: true })
      );
    }
  }

  private queueRecordTask(
    cacheKey: string,
    recordPath: string,
    streamId: string,
    task: () => Promise<void>
  ): void {
    this.inFlightWrites.set(cacheKey, (this.inFlightWrites.get(cacheKey) ?? 0) + 1);
    let failed = false;
    void StreamStateRepository.enqueueFileWrite(`stream:${recordPath}`, task, error => {
      failed = true;
      console.warn(
        `⚠️ [StreamStateRepository] Failed to persist live stream ${streamId} for ${cacheKey}:`,
        error
      );
    }).finally(() => {
      const remaining = (this.inFlightWrites.get(cacheKey) ?? 1) - 1;
      if (remaining > 0) this.inFlightWrites.set(cacheKey, remaining);
      else this.inFlightWrites.delete(cacheKey);
      // Schedule a retry; the session stays cached until then.
      if (failed && this.inMemoryState.has(cacheKey)) {
        if (this.inMemoryState.get(cacheKey)?.[streamId]) this.markStreamDirty(cacheKey, streamId);
        else this.markStreamRemoved(cacheKey, streamId);
      }
    });
  }

  private serializeStreamRecord(streamId: string, entry: Record<string, any>): string {
    const seen = new WeakSet<object>();
    const record: StreamRecord = { v: STREAM_RECORD_VERSION, streamId, entry };
    return JSON.stringify(record, (_key, value) => {
      if (value && typeof value === 'object') {
        if (seen.has(value)) return undefined;
        seen.add(value);
      }
      return value;
    });
  }

  private streamRecordFileName(streamId: string): string {
    return `${createHash('sha256').update(streamId).digest('hex').slice(0, 32)}.json`;
  }

  private parseStreamRecord(raw: string, fileName: string): StreamRecord | null {
    const parsed = JSON.parse(raw) as Partial<StreamRecord> | null;
    if (
      !parsed ||
      parsed.v !== STREAM_RECORD_VERSION ||
      typeof parsed.streamId !== 'string' ||
      !parsed.entry ||
      typeof parsed.entry !== 'object' ||
      this.streamRecordFileName(parsed.streamId) !== fileName
    ) {
      return null;
    }
    return parsed as StreamRecord;
  }

  private loadRecord(raw: string, fileName: string, session: string): { streamId: string; entry: Record<string, any> } | null {
    const record = this.parseStreamRecord(raw, fileName);
    if (!record) return null;
    const entry = this.sanitizeEntryForLoad(record.entry, session);
    if (typeof entry.streamId !== 'string' || entry.streamId.length === 0) {
      entry.streamId = record.streamId;
    }
    return { streamId: record.streamId, entry };
  }

  private static recordVersion(stat: fs.BigIntStats): string {
    return `${stat.ino}/${stat.size}/${stat.mtimeNs}/${stat.ctimeNs}`;
  }

  private cachedRecord(key: string, version: string) {
    const cached = this.loadedRecords.get(key);
    if (!cached || cached.version !== version) return undefined;
    this.loadedRecords.delete(key);
    this.loadedRecords.set(key, cached);
    return cached.loaded;
  }

  private rememberRecord(
    key: string,
    version: string,
    bytes: number,
    loaded: { streamId: string; entry: Record<string, any> } | null
  ): void {
    const previous = this.loadedRecords.get(key);
    if (previous) {
      this.loadedRecords.delete(key);
      this.loadedRecordBytes -= previous.bytes;
    }
    if (bytes > StreamStateRepository.MAX_LOADED_RECORD_ENTRY_BYTES) return;
    this.loadedRecords.set(key, { version, bytes, loaded });
    this.loadedRecordBytes += bytes;
    for (const [oldest, value] of this.loadedRecords) {
      if (this.loadedRecordBytes <= StreamStateRepository.MAX_LOADED_RECORD_BYTES) break;
      this.loadedRecords.delete(oldest);
      this.loadedRecordBytes -= value.bytes;
    }
  }

  private assembleSessionState(
    records: Array<{ streamId: string; entry: Record<string, any> } | null>
  ): Record<string, any> {
    const state: Record<string, any> = {};
    for (const record of records) {
      this.addLoadedRecord(state, record);
    }
    return state;
  }

  private addLoadedRecord(
    state: Record<string, any>,
    record: { streamId: string; entry: Record<string, any> } | null
  ): void {
    if (!record) return;
    // Shallow copy so a caller replacing a top-level field cannot change the cached load.
    const entry = { ...record.entry };
    if (this.restoredVisualEntries.has(record.entry)) this.restoredVisualEntries.add(entry);
    state[record.streamId] = entry;
  }

  private isStreamRecordFile(name: string): boolean {
    return /^[0-9a-f]{32}\.json$/.test(name);
  }

  private readSessionFromDisk(agent: string, session: string): Record<string, any> {
    const { streamsDir, legacyStatePath } = this.getStatePaths(agent, session, false);
    // The former whole-session file and its interrupted temp writes are unused;
    // removal is only cleanup.
    try {
      const dir = path.dirname(legacyStatePath), name = path.basename(legacyStatePath);
      for (const entry of fs.readdirSync(dir)) {
        if (entry === name || (entry.startsWith(name + '.') && entry.endsWith('.tmp')))
          fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    } catch {
      // Missing directory or a concurrent removal.
    }
    let names: string[];
    try {
      names = fs.readdirSync(streamsDir).filter(name => this.isStreamRecordFile(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`⚠️ [StreamStateRepository] Failed to list live streams for ${agent}/${session}:`, error);
      }
      return {};
    }
    const records = names.map(name => {
      const filePath = path.join(streamsDir, name);
      const key = `${session}\0${filePath}`;
      try {
        const version = StreamStateRepository.recordVersion(fs.statSync(filePath, { bigint: true }));
        const cached = this.cachedRecord(key, version);
        if (cached !== undefined) return cached;
        const raw = fs.readFileSync(filePath, 'utf-8');
        const loaded = this.loadRecord(raw, name, session);
        this.rememberRecord(key, version, Buffer.byteLength(raw), loaded);
        return loaded;
      } catch (error) {
        console.warn(`⚠️ [StreamStateRepository] Skipping unreadable live stream ${name} for ${agent}/${session}:`, error);
        return null;
      }
    });
    return this.assembleSessionState(records);
  }

  private async readSessionFromDiskAsync(agent: string, session: string): Promise<Record<string, any>> {
    const { streamsDir, legacyStatePath } = this.getStatePaths(agent, session, false);
    {
      const dir = path.dirname(legacyStatePath), name = path.basename(legacyStatePath);
      const entries = await fs.promises.readdir(dir).catch(() => [] as string[]);
      await Promise.all(entries
        .filter(entry => entry === name || (entry.startsWith(name + '.') && entry.endsWith('.tmp')))
        .map(entry => fs.promises.rm(path.join(dir, entry), { recursive: true, force: true }).catch(() => undefined)));
    }
    let names: string[];
    try {
      names = (await fs.promises.readdir(streamsDir)).filter(name => this.isStreamRecordFile(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`⚠️ [StreamStateRepository] Failed to list live streams for ${agent}/${session}:`, error);
      }
      return {};
    }
    const state: Record<string, any> = {};
    const batchSize = StreamStateRepository.RECORD_READ_BATCH_SIZE;
    for (let offset = 0; offset < names.length; offset += batchSize) {
      const records = await Promise.all(names.slice(offset, offset + batchSize).map(async name => {
        const filePath = path.join(streamsDir, name);
        const key = `${session}\0${filePath}`;
        try {
          const version = StreamStateRepository.recordVersion(await fs.promises.stat(filePath, { bigint: true }));
          const cached = this.cachedRecord(key, version);
          if (cached !== undefined) return cached;
          const raw = await fs.promises.readFile(filePath, 'utf-8');
          const loaded = this.loadRecord(raw, name, session);
          this.rememberRecord(key, version, Buffer.byteLength(raw), loaded);
          return loaded;
        } catch (error) {
          console.warn(`⚠️ [StreamStateRepository] Skipping unreadable live stream ${name} for ${agent}/${session}:`, error);
          return null;
        }
      }));
      for (const record of records) this.addLoadedRecord(state, record);
    }
    return state;
  }

  persistLiveStreamSnapshot(
    agent: string,
    session: string,
    streamId: string,
    update: LiveStream
  ): void {
    try {
      update = this.normalizeDesktopSnapshotIdentity(update);
      const inputStreamId = this.coerceStreamId(streamId);
      if (!inputStreamId) {
        console.warn(
          `⚠️ [StreamStateRepository] Missing stream identifier for ${agent}/${session}/${String(
            streamId
          )}`
        );
        return;
      }

      // Read current state from cache (falls back to disk if not cached)
      const state = this.loadState(agent, session);
      const incomingStreamType = this.resolveIncomingStreamType(inputStreamId, update);

      const normalizedStreamId = this.normalizeStreamIdentifier(inputStreamId, incomingStreamType);
      if (!normalizedStreamId) {
        console.warn(
          `⚠️ [StreamStateRepository] Missing stream identifier for ${agent}/${session}/${inputStreamId}`
        );
        return;
      }

      if (normalizedStreamId !== inputStreamId && state[inputStreamId]) {
        if (!state[normalizedStreamId]) {
          state[normalizedStreamId] = { ...state[inputStreamId], streamId: normalizedStreamId };
        }
        delete state[inputStreamId];
        this.markStreamRemoved(this.cacheKey(agent, session), inputStreamId);
      }

      const existing = (state[normalizedStreamId] as LiveStream | undefined) || ({} as LiveStream);
      const existingStatusRaw =
        typeof existing.status === 'string' && existing.status.length > 0
          ? (existing.status as string)
          : null;
      const existingStatusNormalized: 'running' | 'ended' | 'error' =
        existingStatusRaw === 'ended'
          ? 'ended'
          : existingStatusRaw === 'error'
            ? 'error'
            : 'running';
      const existingFinalized =
        existingStatusNormalized === 'ended' || existingStatusNormalized === 'error';

      if (!incomingStreamType || !ALLOWED_STREAM_TYPES.has(incomingStreamType)) {
        console.warn(
          `⚠️ [StreamStateRepository] Ignoring unsupported stream type "${incomingStreamType}" for ${agent}/${session}/${streamId}`
        );
        return;
      }

      const appId = update.appId;
      const appName = update.appName;
      const windowId = update.windowId;
      const windowName = update.windowName;
      if (!appId || !appName || !windowId || !windowName) {
        console.error(
          `[StreamStateRepository] Missing identity fields for ${agent}/${session}/${streamId} - appId=${appId}, appName=${appName}, windowId=${windowId}, windowName=${windowName}`
        );
        return;
      }

      const identityUpdates = this.sanitizeIdentityUpdates(existing, {
        appId,
        appName,
        windowId,
        windowName,
        desktopPlatform: (update as any).desktopPlatform,
      });

      const resolvedAppId = (identityUpdates as any).appId ?? existing.appId ?? appId;
      const resolvedAppName = (identityUpdates as any).appName ?? existing.appName ?? appName;
      const resolvedWindowId = (identityUpdates as any).windowId ?? existing.windowId ?? windowId;
      const resolvedWindowName =
        (identityUpdates as any).windowName ?? existing.windowName ?? windowName;
      const resolvedDesktopPlatform =
        (identityUpdates as any).desktopPlatform ??
        (typeof existing.desktopPlatform === 'string' ? existing.desktopPlatform : null) ??
        (update as any).desktopPlatform ??
        null;

      // Persist the most recent meaningful app icon so ended streams keep their branding.
      const iconUpdates = Object.prototype.hasOwnProperty.call(update, 'appIcon')
        ? this.sanitizeIdentityUpdates(existing, { appIcon: update.appIcon })
        : null;
      const normalizeIconValue = (value: string | null | undefined): string | null | undefined => {
        if (typeof value === 'string') {
          const trimmed = value.trim();
          return trimmed.length > 0 ? trimmed : null;
        }
        if (value === null) {
          return null;
        }
        if (typeof value === 'undefined') {
          return undefined;
        }
        return null;
      };
      const sanitizedIcon =
        iconUpdates && Object.prototype.hasOwnProperty.call(iconUpdates, 'appIcon')
          ? normalizeIconValue(iconUpdates.appIcon as string | null | undefined)
          : undefined;
      const existingIcon = normalizeIconValue(existing.appIcon);
      const resolvedAppIcon =
        typeof sanitizedIcon !== 'undefined'
          ? sanitizedIcon
          : typeof existingIcon !== 'undefined'
            ? existingIcon
            : null;

      const normalizeStatusValue = (value?: string | null): 'running' | 'ended' | 'error' => {
        if (!value) {
          return 'running';
        }
        if (value === 'ended' || value === 'error') {
          return value;
        }
        if (value === 'running') {
          return 'running';
        }
        return 'running';
      };

      const incomingStatus = normalizeStatusValue(
        typeof update.status === 'string' ? (update.status as string) : null
      );
      const incomingFrames = this.sanitizeFramesForState(
        Array.isArray(update.frames) ? update.frames : []
      );
      const hasIncomingFrames = incomingFrames.length > 0;
      const fallbackStatus =
        existingStatusRaw &&
        (existingStatusRaw === 'running' ||
          existingStatusRaw === 'ended' ||
          existingStatusRaw === 'error')
          ? (existingStatusRaw as 'running' | 'ended' | 'error')
          : 'running';
      const desiredStatus =
        typeof update.status === 'string' && update.status.length > 0
          ? incomingStatus
          : fallbackStatus;
      const resolvedStatus =
        existingFinalized && desiredStatus === 'running' && !hasIncomingFrames
          ? existingStatusNormalized
          : desiredStatus;

      const now = update.updatedAt ?? update.timestamp ?? Date.now();

      // Merge frames: all frame types now accumulate for history scrubbing
      let mergedFrames: any[] | undefined;
      const existingFrames = this.sanitizeFramesForState(
        Array.isArray(existing.frames) ? existing.frames : []
      );

      if (incomingFrames.length > 0) {
        // All frames accumulate (dedupe by content)
        const existingKeys = new Set(existingFrames.map((frame: any) => this.buildFrameKey(frame)));
        const uniqueNewFrames = incomingFrames.filter(
          (frame: any) => !existingKeys.has(this.buildFrameKey(frame))
        );
        const merged = [...existingFrames, ...uniqueNewFrames];
        mergedFrames =
          merged.length <= StreamStateRepository.MAX_FRAMES_PER_STREAM
            ? merged
            : merged.slice(-StreamStateRepository.MAX_FRAMES_PER_STREAM);
      } else if (existingFrames.length > 0) {
        mergedFrames = existingFrames;
      }

      const createdAtExisting =
        typeof existing.createdAt === 'number' && Number.isFinite(existing.createdAt)
          ? existing.createdAt
          : undefined;
      const createdAtIncoming =
        typeof update.createdAt === 'number' && Number.isFinite(update.createdAt)
          ? update.createdAt
          : undefined;
      const createdAt = createdAtExisting ?? createdAtIncoming ?? now;
      const timestamp =
        typeof update.timestamp === 'number' && Number.isFinite(update.timestamp)
          ? update.timestamp
          : (existing.timestamp ?? now);

      const existingAnnotations = Array.isArray(existing.annotations)
        ? (existing.annotations as ToolAnnotation[])
        : [];
      const annotationsInput = Array.isArray(update.annotations)
        ? this.sanitizeAnnotationsForState(update.annotations as ToolAnnotation[])
        : undefined;
      const lastAnnotation =
        (annotationsInput && annotationsInput[annotationsInput.length - 1]) ||
        existingAnnotations[existingAnnotations.length - 1] ||
        null;
      const incomingLatestAnnotationTimestamp =
        typeof (update as any)?.latestAnnotationTimestamp === 'number' &&
        Number.isFinite((update as any)?.latestAnnotationTimestamp)
          ? ((update as any).latestAnnotationTimestamp as number)
          : null;
      const resolvedLatestAnnotationTimestamp =
        incomingLatestAnnotationTimestamp ??
        (lastAnnotation && typeof lastAnnotation.timestamp === 'number'
          ? lastAnnotation.timestamp
          : (existing.latestAnnotationTimestamp ?? null));

      const updateMetadata = update as LiveStream & { displayName?: unknown; alias?: unknown };
      const existingMetadata = existing as LiveStream & { displayName?: unknown; alias?: unknown };
      const next: LiveStream = {
        streamId: normalizedStreamId,
        targetAvailability: update.targetAvailability ?? existing.targetAvailability,
        ...(update.captureTransport === 'native-screenshot-frames' ||
            existing.captureTransport === 'native-screenshot-frames'
          ? { captureTransport: 'native-screenshot-frames' as const } : {}),
        ...(update.tabId ?? existing.tabId ? { tabId: update.tabId ?? existing.tabId } : {}),
        ...(update.tabName ?? existing.tabName ? { tabName: update.tabName ?? existing.tabName } : {}),
        ...(update.url ?? existing.url ? { url: update.url ?? existing.url } : {}),
        ...(update.tabUrl ?? existing.tabUrl ? { tabUrl: update.tabUrl ?? existing.tabUrl } : {}),
        type: incomingStreamType,
        registeredDeviceId: update.registeredDeviceId?.trim() || existing.registeredDeviceId,
        ...(typeof updateMetadata.displayName === 'string' &&
        updateMetadata.displayName.trim().length > 0
          ? { displayName: updateMetadata.displayName.trim() }
          : typeof existingMetadata.displayName === 'string' &&
              existingMetadata.displayName.trim().length > 0
            ? { displayName: existingMetadata.displayName.trim() }
            : {}),
        ...(typeof updateMetadata.alias === 'string' && updateMetadata.alias.trim().length > 0
          ? { alias: updateMetadata.alias.trim() }
          : typeof existingMetadata.alias === 'string' && existingMetadata.alias.trim().length > 0
            ? { alias: existingMetadata.alias.trim() }
            : {}),
        appId: resolvedAppId,
        appName: resolvedAppName,
        windowId: resolvedWindowId,
        windowName: resolvedWindowName,
        appIcon: resolvedAppIcon,
        desktopPlatform:
          typeof resolvedDesktopPlatform === 'string' && resolvedDesktopPlatform.trim().length > 0
            ? resolvedDesktopPlatform
            : null,
        status: resolvedStatus,
        updatedAt: now,
        timestamp,
        createdAt,
        frames: mergedFrames ?? [],
        annotations:
          annotationsInput ??
          (Array.isArray(existing.annotations)
            ? this.sanitizeAnnotationsForState(existing.annotations as ToolAnnotation[])
            : []),
        sessionId: update.sessionId ?? existing.sessionId ?? session,
        employeeId: update.employeeId ?? existing.employeeId ?? agent,
        latestAnnotationTimestamp: resolvedLatestAnnotationTimestamp,
      };

      state[normalizedStreamId] = next;

      // Flush immediately if:
      // 1. Status is not 'running' (ended/error) - ensures finalized state is persisted
      // 2. This is the first write for this stream - ensures its record exists for new streams
      const isFirstWrite =
        !existing || (typeof existing === 'object' && Object.keys(existing).length === 0);
      const shouldFlushImmediately = next.status !== 'running' || isFirstWrite;

      if (isFirstWrite) {
        verboseLog(
          `💾 [StreamStateRepository] Flushing initial state immediately for ${normalizedStreamId}`
        );
      }

      const cacheKey = this.cacheKey(agent, session);
      this.markStreamDirty(cacheKey, normalizedStreamId);
      if (shouldFlushImmediately) this.flushSession(cacheKey);

      this.syncSnapshotWithRemote(agent, session, normalizedStreamId, next);
      this.notifyStateSubscribers(agent, session, state);
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to update live stream snapshot for ${agent}/${session}/${streamId}:`,
        error
      );
    }
  }

  /**
   * Queue writes for a session's changed streams immediately
   * Called during session finalization so its records are persisted
   */
  flushPendingStateWrites(employeeId: string, sessionId: string): void {
    this.flushSession(this.cacheKey(employeeId, sessionId));
  }

  convertToPersistedSnapshot(
    _sessionId: string,
    _streamId: string,
    snapshot: LiveStream
  ): LiveStream | null {
    // Only persist events with content (frames or annotations)
    const hasFrames = Array.isArray(snapshot.frames) && snapshot.frames.length > 0;
    const hasAnnotations = Array.isArray(snapshot.annotations) && snapshot.annotations.length > 0;
    if (!hasFrames && !hasAnnotations) {
      return null;
    }

    return { ...snapshot };
  }

  persistFrameAsset(
    agent: string,
    session: string,
    streamId: string,
    format: string | undefined,
    base64Data: string
  ): PersistFrameResult | null {
    try {
      if (!base64Data || typeof base64Data !== 'string') {
        return null;
      }
      const extension = this.formatToExtension(format);
      const mimeType = this.formatToMimeType(format);
      const { baseDir } = this.getStatePaths(agent, session);
      const sanitizedStreamId = this.sanitizeBrowserStreamIdForPath(streamId);
      const streamDir = path.join(baseDir, sanitizedStreamId);
      const framesDir = path.join(streamDir, 'frames');

      // Use index-based frame naming for FFmpeg compatibility
      const frameIndex = this.computeNextFrameIndex(framesDir, extension);
      const frameFileName = `frame-${String(frameIndex).padStart(6, '0')}.${extension}`;
      const assetPath = path.join(framesDir, frameFileName);
      const latestPath = path.join(streamDir, `latest.${extension}`);
      const timestamp = Date.now();

      StreamStateRepository.enqueueFileWrite(
        `frame:${assetPath}`,
        async () => {
          await fs.promises.mkdir(path.dirname(assetPath), { recursive: true });
          const buffer = Buffer.from(base64Data, 'base64');
          await fs.promises.writeFile(assetPath, buffer);
          await fs.promises.mkdir(path.dirname(latestPath), { recursive: true });
          await fs.promises.writeFile(latestPath, buffer);
          // Store timestamp metadata
          await this.storeFrameTimestamp(framesDir, frameIndex, timestamp);
          await this.pruneFrameDirectory(framesDir, extension);
        },
        error => {
          console.warn(
            `⚠️ [StreamStateRepository] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
            error
          );
        }
      );
      const sessionUri = `${this.bindings.appScheme}://session/sessions/${session}/live-streams/${encodeURIComponent(
        sanitizedStreamId
      )}/frames/${frameFileName}`;
      return { path: sessionUri, mimeType, localPath: assetPath };
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
        error
      );
      return null;
    }
  }

  private computeNextFrameIndex(framesDir: string, extension: string): number {
    const indexKey = `${framesDir}\u0000${extension}`;
    const known = this.nextFrameIndexes.get(indexKey);
    if (known !== undefined) {
      this.nextFrameIndexes.set(indexKey, known + 1);
      return known;
    }
    const scanned = this.scanNextFrameIndex(framesDir, extension);
    if (this.nextFrameIndexes.size >= 512) this.nextFrameIndexes.clear();
    this.nextFrameIndexes.set(indexKey, scanned + 1);
    return scanned;
  }

  private scanNextFrameIndex(framesDir: string, extension: string): number {
    try {
      const entries = fs.readdirSync(framesDir, { withFileTypes: true });
      const matching = entries
        .filter(
          entry =>
            entry.isFile() &&
            entry.name.startsWith('frame-') &&
            entry.name.endsWith(`.${extension}`)
        )
        .map(entry => entry.name)
        .sort();
      if (matching.length === 0) {
        return 0;
      }
      const last = matching[matching.length - 1];
      const match = last.match(/frame-(\d+)\.[^.]+$/);
      if (match && match[1]) {
        return Number.parseInt(match[1], 10) + 1;
      }
      return matching.length;
    } catch {
      return 0;
    }
  }

  private async pruneFrameDirectory(
    framesDir: string,
    extension: string,
    maxFrames = StreamStateRepository.MAX_FRAMES_PER_STREAM
  ): Promise<void> {
    if (!framesDir || maxFrames <= 0) {
      return;
    }

    try {
      const entries = await fs.promises.readdir(framesDir, { withFileTypes: true });
      const frameNames = entries
        .filter(
          entry =>
            entry.isFile() &&
            entry.name.startsWith('frame-') &&
            entry.name.endsWith(`.${extension}`)
        )
        .map(entry => entry.name)
        .sort();

      if (frameNames.length <= maxFrames) {
        return;
      }

      const toDelete = frameNames.slice(0, frameNames.length - maxFrames);
      await Promise.all(
        toDelete.map(name => fs.promises.rm(path.join(framesDir, name), { force: true }))
      );

      const metadataPath = path.join(framesDir, 'metadata.json');
      if (fs.existsSync(metadataPath)) {
        try {
          const content = await fs.promises.readFile(metadataPath, 'utf-8');
          const metadata = JSON.parse(content) as Record<string, number>;
          for (const name of toDelete) {
            const match = name.match(/frame-(\d+)\.[^.]+$/);
            if (match?.[1]) {
              delete metadata[match[1].replace(/^0+/, '') || '0'];
              delete metadata[match[1]];
            }
          }
          await fs.promises.writeFile(metadataPath, JSON.stringify(metadata, null, 2));
        } catch {
          // Best-effort metadata cleanup only.
        }
      }
    } catch (error) {
      console.warn('⚠️ [StreamStateRepository] Failed to prune frame directory:', error);
    }
  }

  /**
   * Store timestamp metadata for a frame
   */
  private async storeFrameTimestamp(
    framesDir: string,
    frameIndex: number,
    timestamp: number
  ): Promise<void> {
    try {
      const metadataPath = path.join(framesDir, 'metadata.json');
      let metadata: Record<string, number> = {};

      // Read existing metadata if it exists
      if (fs.existsSync(metadataPath)) {
        try {
          const content = await fs.promises.readFile(metadataPath, 'utf-8');
          metadata = JSON.parse(content);
        } catch {
          // If parse fails, start fresh
        }
      }

      // Add new frame timestamp
      metadata[String(frameIndex)] = timestamp;

      // Write back
      await fs.promises.writeFile(metadataPath, JSON.stringify(metadata, null, 2));
    } catch (error) {
      console.warn(`⚠️ [StreamStateRepository] Failed to store frame timestamp:`, error);
    }
  }

  /**
   * Get all frame timestamps from metadata
   */
  private getFrameTimestamps(framesDir: string): Record<string, number> {
    try {
      const metadataPath = path.join(framesDir, 'metadata.json');
      if (!fs.existsSync(metadataPath)) {
        return {};
      }
      const content = fs.readFileSync(metadataPath, 'utf-8');
      return JSON.parse(content);
    } catch {
      return {};
    }
  }

  /**
   * Wait for all pending frame writes for a specific stream to complete
   */
  async waitForPendingFrameWrites(agent: string, session: string, streamId: string): Promise<void> {
    const { baseDir } = this.getStatePaths(agent, session);
    const sanitizedStreamId = this.sanitizeBrowserStreamIdForPath(streamId);
    const framesDir = path.join(baseDir, sanitizedStreamId, 'frames');

    // Find all pending frame write promises for this stream
    const pendingPromises: Promise<unknown>[] = [];
    for (const [key, promise] of StreamStateRepository.fileWriteQueues.entries()) {
      if (key.startsWith(`frame:${framesDir}`)) {
        pendingPromises.push(promise);
      }
    }

    if (pendingPromises.length === 0) {
      return;
    }

    verboseLog(
      `⏳ [StreamStateRepository] Waiting for ${pendingPromises.length} pending frame writes for ${streamId}...`
    );

    // Wait for all pending writes to complete
    await Promise.all(pendingPromises.map(p => p.catch(() => undefined)));
    verboseLog(`✅ [StreamStateRepository] All frame writes completed for ${streamId}`);
  }

  /**
   * Collect metadata for all persisted frames of a stream
   */
  collectFrameMetadata(
    agent: string,
    session: string,
    streamId: string
  ): Array<{ path: string; localPath: string; index: number; timestamp: number }> {
    try {
      const { baseDir } = this.getStatePaths(agent, session);
      const sanitizedStreamId = this.sanitizeBrowserStreamIdForPath(streamId);
      const framesDir = path.join(baseDir, sanitizedStreamId, 'frames');

      if (!fs.existsSync(framesDir)) {
        return [];
      }

      // Load timestamp metadata
      const timestampMetadata = this.getFrameTimestamps(framesDir);

      const entries = fs.readdirSync(framesDir, { withFileTypes: true });
      const frames = entries
        .filter(entry => entry.isFile() && entry.name.startsWith('frame-'))
        .map(entry => {
          const match = entry.name.match(/frame-(\d+)\./);
          const index = match ? Number.parseInt(match[1], 10) : -1;
          const localPath = path.join(framesDir, entry.name);
          const sessionUri = `${this.bindings.appScheme}://session/sessions/${session}/live-streams/${encodeURIComponent(
            sanitizedStreamId
          )}/frames/${entry.name}`;

          // Get timestamp from metadata, fallback to file modification time
          let timestamp = timestampMetadata[String(index)];
          if (!timestamp) {
            try {
              const stats = fs.statSync(localPath);
              timestamp = stats.mtimeMs;
            } catch {
              // Fallback to current time if stat fails
              timestamp = Date.now();
            }
          }

          return { path: sessionUri, localPath, index, timestamp };
        })
        .filter(f => f.index >= 0)
        .sort((a, b) => a.index - b.index);

      return frames;
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to collect frame metadata for ${agent}/${session}/${streamId}:`,
        error
      );
      return [];
    }
  }

  promoteRecordingAsset(
    agent: string,
    session: string,
    streamId: string,
    asset: {
      recordingPath: string;
      thumbnailPath?: string;
      durationMs?: number;
      turnIndex?: number;
    }
  ): void {
    try {
      if (
        !asset ||
        typeof asset.recordingPath !== 'string' ||
        asset.recordingPath.trim().length === 0
      ) {
        console.warn(
          `⚠️ [StreamStateRepository] promoteRecordingAsset called with invalid asset for ${streamId}`
        );
        return;
      }

      const currentState = this.loadState(agent, session);
      const existingSnapshot = currentState?.[streamId];
      if (!existingSnapshot) {
        console.warn(
          `⚠️ [StreamStateRepository] No existing snapshot found for ${streamId} during promotion`
        );
        return;
      }

      verboseLog(
        `🔄 [StreamStateRepository] Promoting recording asset for ${streamId}: ${asset.recordingPath}`
      );

      const now = Date.now();

      // Create a video frame for the recording
      const videoFrame = {
        type: 'video' as const,
        path: asset.recordingPath,
        timestamp: now,
        thumbnailPath: asset.thumbnailPath,
        durationMs: asset.durationMs,
        turnIndex: asset.turnIndex,
      };

      // Preserve existing visual frames, add video frame
      const existingFrames = Array.isArray(existingSnapshot.frames) ? existingSnapshot.frames : [];
      const updatedFrames = [...existingFrames, videoFrame];

      this.persistLiveStreamSnapshot(agent, session, streamId, {
        streamId,
        sessionId: session,
        employeeId: agent,
        appId: existingSnapshot.appId ?? 'desktop',
        appName: existingSnapshot.appName ?? this.getDesktopDeviceName(),
        windowId: existingSnapshot.windowId ?? streamId,
        windowName: existingSnapshot.windowName ?? 'Screen',
        desktopPlatform:
          typeof existingSnapshot.desktopPlatform === 'string'
            ? existingSnapshot.desktopPlatform
            : process.platform,
        timestamp: now,
        status:
          existingSnapshot.status === 'running' ? 'ended' : (existingSnapshot.status ?? 'ended'),
        updatedAt: now,
        frames: updatedFrames,
      });

      verboseLog(
        `✅ [StreamStateRepository] Successfully promoted recording to video frame for ${streamId}, status: ended`
      );
    } catch (error) {
      console.warn('⚠️ [StreamStateRepository] Failed to promote recording asset:', error);
    }
  }

  private cacheState(key: string, state: Record<string, any>): void {
    this.inMemoryState.delete(key);
    this.inMemoryState.set(key, state);
    this.evictIdleSessionStates(key);
  }

  private markRecentlyUsed(key: string, state: Record<string, any>): void {
    this.inMemoryState.delete(key);
    this.inMemoryState.set(key, state);
  }

  private evictIdleSessionStates(keep?: string): void {
    const limit = StreamStateRepository.MAX_CACHED_IDLE_SESSIONS;
    if (this.inMemoryState.size <= limit) return;
    for (const key of this.inMemoryState.keys()) {
      if (this.inMemoryState.size <= limit) break;
      if (key === keep || !this.isSessionStateEvictable(key)) continue;
      this.inMemoryState.delete(key);
    }
  }

  /** Only fully persisted sessions with no live stream, reader, writer or subscriber. */
  private isSessionStateEvictable(key: string): boolean {
    if (
      this.dirtyStreams.has(key) ||
      this.removedStreams.has(key) ||
      this.inFlightWrites.has(key) ||
      (this.stateSubscribers.get(key)?.size ?? 0) > 0 ||
      this.pendingStateLoads.has(key)
    ) {
      return false;
    }
    const state = this.inMemoryState.get(key) ?? {};
    return !Object.values(state).some(
      entry =>
        !!entry &&
        typeof entry === 'object' &&
        !this.restoredVisualEntries.has(entry) &&
        StreamStateRepository.ACTIVE_STREAM_STATUSES.has(String((entry as Record<string, unknown>).status))
    );
  }

  private cacheKey(agent: string, session: string): string {
    return `${agent}:${session}`;
  }

  private splitCacheKey(cacheKey: string): { agent: string; session: string } {
    const separator = cacheKey.indexOf(':');
    return { agent: cacheKey.slice(0, separator), session: cacheKey.slice(separator + 1) };
  }

  private getStatePaths(agent: string, session: string, ensureDirectory = true) {
    const baseDir = this.storageManager.getFullFilePath(['sessions', session, 'live-streams'], {
      ensureDirectory,
      ensureParent: ensureDirectory,
    });
    return {
      baseDir,
      streamsDir: path.join(baseDir, 'streams'),
      legacyStatePath: path.join(baseDir, 'state.json'),
    };
  }

  private tryResolveRemoteAccessService(): ReturnType<StreamRuntimeBindings['remoteSnapshots']> {
    try {
      return this.bindings.remoteSnapshots();
    } catch (error) {
      console.warn('⚠️ [StreamStateRepository] Failed to resolve RemoteAccessService:', error);
    }
    return null;
  }

  private syncSnapshotWithRemote(
    agent: string,
    session: string,
    streamId: string,
    snapshot: LiveStream
  ): void {
    try {
      const remoteAccessService = this.tryResolveRemoteAccessService();
      if (!remoteAccessService) {
        return;
      }

      const persisted = this.convertToPersistedSnapshot(session, streamId, snapshot);
      if (!persisted) {
        return;
      }

      const cacheKey = `${agent}:${session}:${streamId}`;
      const cacheEntry = this.remoteSnapshotSyncCache.get(cacheKey);
      const now = Date.now();

      // Build hash from frames instead of deprecated media field
      const frames = persisted.frames ?? [];
      const lastFrame = frames[frames.length - 1];
      let snapshotHashSource: string;
      if (lastFrame?.type === 'terminal') {
        // Terminal frame: hash based on path
        snapshotHashSource = `terminal|${lastFrame.path ?? ''}|${persisted.windowName ?? ''}`;
      } else if (lastFrame?.type === 'visual') {
        // Visual frame: hash based on path
        snapshotHashSource = `visual|${lastFrame.path ?? ''}`;
      } else {
        // Fallback: hash annotations or empty
        snapshotHashSource = JSON.stringify({ annotations: persisted.annotations ?? [] });
      }
      const snapshotHash =
        snapshotHashSource.length > 1024
          ? `${snapshotHashSource.slice(0, 1024)}#${snapshotHashSource.length}`
          : snapshotHashSource;

      if (cacheEntry) {
        const interval = now - cacheEntry.lastSentAt;
        const unchanged = cacheEntry.lastHash === snapshotHash;
        if (unchanged && interval < StreamStateRepository.REMOTE_SNAPSHOT_MIN_INTERVAL_MS) {
          return;
        }
        if (!unchanged && interval < StreamStateRepository.REMOTE_SNAPSHOT_MIN_INTERVAL_MS / 4) {
          return;
        }
      }

      const updates: StreamSnapshotUpdates = {};
      const streamType = getStreamTypeFromAppId(snapshot.appId);
      if (streamType === 'terminal') {
        updates.terminalSnapshots = { [streamId]: persisted };
      } else {
        updates.browserSnapshots = { [streamId]: persisted };
      }
      if (session && session.trim().length > 0) {
        updates.sessionId = session.trim();
      }
      if (updates.browserSnapshots || updates.terminalSnapshots) {
        void remoteAccessService.updateStreamSnapshots(agent, updates).catch(error => {
          if (process.env.NODE_ENV !== 'production') {
            console.warn(
              `⚠️ [RemoteAccess] Failed to sync stream snapshot for ${agent}/${streamId}:`,
              error instanceof Error ? error.message : error
            );
          }
        });

        this.remoteSnapshotSyncCache.set(cacheKey, {
          lastSentAt: now,
          lastHash: snapshotHash,
        });
      }
    } catch (error) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn('⚠️ [RemoteAccess] Snapshot sync error:', error);
      }
    }
  }

  private formatToExtension(format?: string | null): string {
    if (!format) {
      return 'png';
    }
    const normalized = format.toLowerCase();
    if (normalized === 'jpg' || normalized === 'jpeg') {
      return 'jpg';
    }
    if (normalized === 'png') {
      return 'png';
    }
    if (normalized === 'webp') {
      return 'webp';
    }
    if (normalized.startsWith('video/')) {
      return normalized.split('/')[1] || 'mp4';
    }
    return normalized;
  }

  private formatToMimeType(format?: string | null): string {
    if (!format) {
      return 'image/png';
    }
    const normalized = format.toLowerCase();
    if (normalized.startsWith('image/') || normalized.startsWith('video/')) {
      return normalized;
    }
    if (normalized === 'jpg' || normalized === 'jpeg') {
      return 'image/jpeg';
    }
    if (normalized === 'png') {
      return 'image/png';
    }
    if (normalized === 'webp') {
      return 'image/webp';
    }
    return `image/${normalized}`;
  }

  /**
   * Persist a closing session's changed streams and clear its remote sync cache.
   */
  clearSessionState(agent: string, session: string): void {
    const cacheKey = this.cacheKey(agent, session);
    this.flushSession(cacheKey);

    // Clear remote snapshot sync cache for all streams in this session
    const sessionPrefix = `${cacheKey}:`;
    for (const key of this.remoteSnapshotSyncCache.keys()) {
      if (key.startsWith(sessionPrefix)) {
        this.remoteSnapshotSyncCache.delete(key);
      }
    }
  }

  private static enqueueFileWrite(
    key: string,
    task: () => Promise<void>,
    onError?: (error: unknown) => void
  ): Promise<void> {
    const previous = StreamStateRepository.fileWriteQueues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(task)
      .catch(error => {
        if (onError) {
          onError(error);
        } else {
          console.warn('⚠️ [StreamStateRepository] File write failed:', error);
        }
      })
      .finally(() => {
        if (StreamStateRepository.fileWriteQueues.get(key) === next) {
          StreamStateRepository.fileWriteQueues.delete(key);
        }
      });
    StreamStateRepository.fileWriteQueues.set(key, next);
    return next;
  }

  /**
   * Wait for all pending file writes to complete.
   * Call this before exiting or when you need to ensure all writes are flushed.
   */
  async flushAllPendingWrites(): Promise<void> {
    await this.flushDirtyState();
    const allWrites = Array.from(StreamStateRepository.fileWriteQueues.values());
    if (allWrites.length === 0) {
      return;
    }
    verboseLog(`🔄 [StreamStateRepository] Flushing ${allWrites.length} pending writes...`);
    await Promise.all(allWrites);
    verboseLog(`✅ [StreamStateRepository] All pending writes flushed`);
  }
}




export type { PersistFrameResult };
