import * as fs from 'fs';
import * as path from 'path';
import { container, inject, injectable } from 'tsyringe';

import type { StreamInteractionDefinition } from '../../types/stream-interaction-types';
import { sanitizeStreamId } from '../../utils/stream-snapshot-utils';
import { FileStorageManager } from '../core/file-storage-manager';
import type {
  PersistedStreamSnapshot,
  RemoteAccessService,
  StreamSnapshotUpdates,
} from '../remote/remote-access-service';

interface PersistFrameResult {
  path: string;
  mimeType: string;
  localPath: string;
}

const ALLOWED_STREAM_TYPES = new Set(['browser', 'app', 'desktop', 'terminal', 'annotation']);

@injectable()
export class LiveStreamStateService {
  // Increased from 20KB to 10MB to preserve complete terminal history
  // Terminal sessions can have extensive output that should be preserved for replay
  private static readonly MAX_LIVE_STREAM_TEXT_LENGTH = 10000000; // 10MB
  private static readonly fileWriteQueues = new Map<string, Promise<void>>();
  private static readonly STATE_WRITE_DEBOUNCE_MS = 750;
  private static readonly REMOTE_SNAPSHOT_MIN_INTERVAL_MS = 1500;

  private readonly liveStreamStateCache = new Map<string, Record<string, any>>();
  private readonly pendingStateWrites = new Map<string, NodeJS.Timeout>();
  private readonly remoteSnapshotSyncCache = new Map<
    string,
    {
      lastSentAt: number;
      lastHash: string | null;
    }
  >();

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  loadState(agent: string, session: string): Record<string, any> {
    const state = this.getMutableState(agent, session);
    return this.cloneState(state);
  }

  private getMutableState(agent: string, session: string): Record<string, any> {
    const cacheKey = this.cacheKey(agent, session);
    const cached = this.liveStreamStateCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const { statePath } = this.getStatePaths(agent, session);
    if (!fs.existsSync(statePath)) {
      const empty: Record<string, any> = {};
      this.liveStreamStateCache.set(cacheKey, empty);
      return empty;
    }

    try {
      const raw = fs.readFileSync(statePath, 'utf-8');
      const parsed = raw.trim() ? (JSON.parse(raw) as Record<string, any>) : {};
      this.liveStreamStateCache.set(cacheKey, parsed);
      return parsed;
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamStateService] Failed to read live stream state for ${agent}/${session}:`,
        error
      );
      const empty: Record<string, any> = {};
      this.liveStreamStateCache.set(cacheKey, empty);
      return empty;
    }
  }

  private cloneState(state: Record<string, any>): Record<string, any> {
    try {
      const structuredCloneFn = (globalThis as { structuredClone?: <T>(value: T) => T })
        .structuredClone;
      if (typeof structuredCloneFn === 'function') {
        return structuredCloneFn(state);
      }
    } catch {
      // Fall back to JSON clone below
    }
    return JSON.parse(JSON.stringify(state));
  }

  persistLiveStreamSnapshot(
    agent: string,
    session: string,
    streamId: string,
    update: {
      streamType?: 'browser' | 'app' | 'desktop' | 'terminal' | 'annotation' | 'other';
      title?: string;
      status?: 'running' | 'ended' | 'error';
      updatedAt?: number;
      recordingPath?: string;
      thumbnailPath?: string;
      media?:
        | {
            kind: 'text';
            text?: string;
            label?: string | null;
            format?: string;
            metadata?: Record<string, unknown> | null;
          }
        | {
            kind: 'image' | 'video';
            path: string;
            mimeType?: string;
            label?: string | null;
            metadata?: Record<string, unknown> | null;
          };
      type?: string;
      interaction?: StreamInteractionDefinition | null;
    }
  ): void {
    try {
      const state = this.getMutableState(agent, session);
      const existing = state[streamId] || {};
      const incomingStreamType =
        update.streamType ?? existing.streamType ?? update.type ?? 'other';

      if (!ALLOWED_STREAM_TYPES.has(incomingStreamType)) {
        console.warn(
          `⚠️ [LiveStreamStateService] Ignoring unsupported stream type "${incomingStreamType}" for ${agent}/${session}/${streamId}`
        );
        return;
      }

      const next = {
        streamId,
        streamType: incomingStreamType,
        title: update.title ?? existing.title ?? 'Live Stream',
        status: update.status ?? existing.status ?? 'running',
        updatedAt: update.updatedAt ?? Date.now(),
        recordingPath: update.recordingPath ?? existing.recordingPath ?? null,
        thumbnailPath: update.thumbnailPath ?? existing.thumbnailPath ?? null,
        media: update.media ?? existing.media,
        interaction:
          update.interaction !== undefined
            ? update.interaction ?? null
            : (existing.interaction as StreamInteractionDefinition | null | undefined) ?? null,
      };

      if (
        update.media &&
        update.media.kind === 'text' &&
        existing.media &&
        existing.media.kind === 'text'
      ) {
        const existingText =
          typeof existing.media.text === 'string' ? (existing.media.text as string) : '';
        const incomingText =
          typeof update.media.text === 'string' ? (update.media.text as string) : '';

        const existingMetadata =
          (existing.media.metadata && typeof existing.media.metadata === 'object'
            ? (existing.media.metadata as Record<string, unknown>)
            : {}) ?? {};
        const incomingMetadata =
          (update.media.metadata && typeof update.media.metadata === 'object'
            ? (update.media.metadata as Record<string, unknown>)
            : {}) ?? {};

        const isTerminalStream =
          existingMetadata.isTerminalStream === true ||
          incomingMetadata.isTerminalStream === true ||
          (typeof existingMetadata.streamSubtype === 'string' &&
            existingMetadata.streamSubtype.toLowerCase().includes('terminal')) ||
          (typeof incomingMetadata.streamSubtype === 'string' &&
            incomingMetadata.streamSubtype.toLowerCase().includes('terminal'));

        const combinedText = isTerminalStream
          ? `${existingText}${incomingText}`
          : [existingText, incomingText].filter(text => text.length > 0).join('\n');

        const trimmedText =
          combinedText.length > LiveStreamStateService.MAX_LIVE_STREAM_TEXT_LENGTH
            ? combinedText.slice(-LiveStreamStateService.MAX_LIVE_STREAM_TEXT_LENGTH)
            : combinedText;
        next.media = {
          kind: 'text',
          text: trimmedText,
          label: update.media.label ?? existing.media.label ?? null,
          format: update.media.format ?? existing.media.format ?? 'plain',
          metadata: {
            ...existingMetadata,
            ...incomingMetadata,
          },
        };
      }

      if (!next.media) {
        return;
      }

      if (
        next.media &&
        next.media.kind === 'text' &&
        typeof next.media.text === 'string' &&
        next.media.text.length > LiveStreamStateService.MAX_LIVE_STREAM_TEXT_LENGTH
      ) {
        next.media = {
          ...next.media,
          text: next.media.text.slice(-LiveStreamStateService.MAX_LIVE_STREAM_TEXT_LENGTH),
        };
      }

      state[streamId] = next;
      const shouldFlushImmediately = next.status !== 'running';
      this.scheduleStateWrite(agent, session, shouldFlushImmediately);

      this.syncSnapshotWithRemote(agent, session, streamId, next);
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamStateService] Failed to update live stream snapshot for ${agent}/${session}/${streamId}:`,
        error
      );
    }
  }

  private scheduleStateWrite(agent: string, session: string, flushImmediately: boolean): void {
    const cacheKey = this.cacheKey(agent, session);
    const state = this.liveStreamStateCache.get(cacheKey);
    if (!state) {
      return;
    }

    const existingTimer = this.pendingStateWrites.get(cacheKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.pendingStateWrites.delete(cacheKey);
    }

    const flush = () => {
      this.pendingStateWrites.delete(cacheKey);
      this.writeStateToDisk(agent, session, state);
    };

    if (flushImmediately) {
      setImmediate(flush);
      return;
    }

    const timer = setTimeout(flush, LiveStreamStateService.STATE_WRITE_DEBOUNCE_MS);
    this.pendingStateWrites.set(cacheKey, timer);
  }

  private writeStateToDisk(agent: string, session: string, state: Record<string, any>): void {
    const { statePath } = this.getStatePaths(agent, session);
    LiveStreamStateService.enqueueFileWrite(
      `state:${statePath}`,
      async () => {
        const tmpPath = `${statePath}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
        const serialized = JSON.stringify(state, null, 2);
        await fs.promises.writeFile(tmpPath, serialized, 'utf-8');
        await fs.promises.rename(tmpPath, statePath);
      },
      error => {
        console.warn(
          `⚠️ [LiveStreamStateService] Failed to persist live stream state for ${agent}/${session}:`,
          error
        );
      }
    );
  }

  convertToPersistedSnapshot(
    sessionId: string,
    streamId: string,
    snapshot: {
      streamType: string;
      title?: string;
      status: string;
      updatedAt: number;
      media?:
        | {
            kind: 'text';
            text: string;
            label?: string | null;
            format?: string;
            metadata?: Record<string, unknown> | null;
          }
        | {
            kind: 'image' | 'video';
            path: string;
            mimeType?: string;
            label?: string | null;
            metadata?: Record<string, unknown> | null;
          };
      interaction?: StreamInteractionDefinition | null;
    }
  ): PersistedStreamSnapshot | null {
    if (!snapshot.media) {
      return null;
    }

    const base: PersistedStreamSnapshot = {
      kind: snapshot.media.kind,
      label: snapshot.media.label ?? snapshot.title ?? null,
      metadata:
        snapshot.media.metadata && typeof snapshot.media.metadata === 'object'
          ? { ...snapshot.media.metadata }
          : null,
      updatedAt: snapshot.updatedAt,
      streamId,
      sessionId,
      interaction: snapshot.interaction ?? null,
    };

    if (snapshot.media.kind === 'text') {
      return {
        ...base,
        kind: 'text',
        text: snapshot.media.text,
        format:
          typeof snapshot.media.format === 'string'
            ? (snapshot.media.format as PersistedStreamSnapshot['format'])
            : undefined,
      };
    }

    const srcPath = snapshot.media.path?.trim();
    if (!srcPath) {
      return null;
    }

    return {
      ...base,
      kind: snapshot.media.kind,
      src: srcPath,
      mimeType: snapshot.media.mimeType ?? null,
    };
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
      const sanitized = sanitizeStreamId(streamId);
      const fileName = `${sanitized}.${extension}`;
      const { baseDir } = this.getStatePaths(agent, session);
      const assetPath = path.join(baseDir, fileName);
      LiveStreamStateService.enqueueFileWrite(
        `frame:${assetPath}`,
        async () => {
          await fs.promises.mkdir(path.dirname(assetPath), { recursive: true });
          const buffer = Buffer.from(base64Data, 'base64');
          await fs.promises.writeFile(assetPath, buffer);
        },
        error => {
          console.warn(
            `⚠️ [LiveStreamStateService] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
            error
          );
        }
      );
      const sessionUri = `aglit-session://agents/${agent}/sessions/${session}/live-streams/${fileName}`;
      return { path: sessionUri, mimeType, localPath: assetPath };
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamStateService] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
        error
      );
      return null;
    }
  }

  private cacheKey(agent: string, session: string): string {
    return `${agent}:${session}`;
  }

  private getStatePaths(agent: string, session: string) {
    const baseDir = this.storageManager.getFullFilePath(
      ['agents', agent, 'sessions', session, 'live-streams'],
      {
        ensureDirectory: true,
      }
    );
    const statePath = path.join(baseDir, 'state.json');
    return { baseDir, statePath };
  }

  private tryResolveRemoteAccessService(): RemoteAccessService | null {
    try {
      if (container.isRegistered('RemoteAccessService')) {
        return container.resolve<RemoteAccessService>('RemoteAccessService');
      }
    } catch (error) {
      console.warn('⚠️ [LiveStreamStateService] Failed to resolve RemoteAccessService:', error);
    }
    return null;
  }

  private syncSnapshotWithRemote(
    agent: string,
    session: string,
    streamId: string,
    snapshot: any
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

      const snapshotHashSource =
        persisted.kind === 'text'
          ? `${persisted.text ?? ''}|${persisted.label ?? ''}`
          : persisted.kind === 'image' || persisted.kind === 'video'
            ? `${persisted.src ?? ''}|${persisted.mimeType ?? ''}`
            : JSON.stringify({ kind: persisted.kind, metadata: persisted.metadata ?? null });
      const snapshotHash = snapshotHashSource.length > 1024
        ? `${snapshotHashSource.slice(0, 1024)}#${snapshotHashSource.length}`
        : snapshotHashSource;

      if (cacheEntry) {
        const interval = now - cacheEntry.lastSentAt;
        const unchanged = cacheEntry.lastHash === snapshotHash;
        if (unchanged && interval < LiveStreamStateService.REMOTE_SNAPSHOT_MIN_INTERVAL_MS) {
          return;
        }
        if (!unchanged && interval < LiveStreamStateService.REMOTE_SNAPSHOT_MIN_INTERVAL_MS / 4) {
          return;
        }
      }

      const updates: StreamSnapshotUpdates = {};
      const streamType = (snapshot.streamType ?? 'other') as string;
      if (streamType === 'terminal') {
        updates.terminalSnapshots = { [streamId]: persisted };
      } else if (
        streamType === 'browser' ||
        streamType === 'app' ||
        streamType === 'desktop'
      ) {
        updates.browserSnapshots = { [streamId]: persisted };
      } else if (
        streamType === 'annotation' &&
        (persisted.kind === 'image' || persisted.kind === 'video')
      ) {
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
   * Clear cached state for a session to free memory when session closes.
   * Implements lazy loading architecture: load on open, discard on close.
   */
  clearSessionState(agent: string, session: string): void {
    const cacheKey = this.cacheKey(agent, session);

    // Clear the state cache
    this.liveStreamStateCache.delete(cacheKey);

    // Cancel any pending state write
    const existingTimer = this.pendingStateWrites.get(cacheKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.pendingStateWrites.delete(cacheKey);
    }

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
  ): void {
    const previous = LiveStreamStateService.fileWriteQueues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(task)
      .catch(error => {
        if (onError) {
          onError(error);
        } else {
          console.warn('⚠️ [LiveStreamStateService] File write failed:', error);
        }
      });
    LiveStreamStateService.fileWriteQueues.set(key, next);
  }
}

export type { PersistFrameResult };
