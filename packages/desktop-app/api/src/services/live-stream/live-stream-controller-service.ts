import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';

import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';

import type { BuildReplaySnapshotResult } from '../../streams/replay-snapshot';
import { buildReplaySnapshot } from '../../streams/replay-snapshot';
import type { StreamInteractionDefinition } from '../../types/stream-interaction-types';
import { StreamSnapshotService } from './stream-snapshot-service';
import type { BrowserService } from '../core/browser-service';
import type { DesktopCapturerService } from '../core/desktop-capturer-service';
import { DesktopService } from '../core/desktop-service';
import { FileStorageManager } from '../core/file-storage-manager';
import type { TerminalService } from '../core/terminal-service';
import type { RemoteAccessService } from '../remote/remote-access-service';
import {
  broadcastToSubscribers,
  getActiveProviderInvocations,
  getProviderInvocationEntry,
  notifyActiveSessionsChanged,
} from '../session/session-orchestrator-service';
import { LiveStreamEventStore } from './live-stream-event-store';
import { SnapshotRecordingInfo, StreamStateRepository } from './stream-state-repository';

type StreamStatus = 'running' | 'ended' | 'error';

import type { LiveStreamType } from '@aglit-ai/types';

export type ManagedStreamType = 'browser' | 'desktop' | 'app' | 'terminal' | 'file';
export type ReplayStreamType = LiveStreamType;

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

/**
 * Derives a desktop label like "Desktop #1" from metadata if display info is available.
 * Falls back to 'Desktop' if no display info can be extracted.
 */
const deriveDesktopLabelFromMetadata = (metadata: Record<string, unknown> | null): string => {
  if (!metadata) {
    return 'Desktop';
  }

  // Check for explicit label first
  const explicitLabel = metadata['desktopStreamLabel'];
  if (typeof explicitLabel === 'string' && explicitLabel.trim()) {
    return explicitLabel.trim();
  }

  // Try to extract display ID from various sources
  const displayId =
    metadata['displayId'] ??
    metadata['display'] ??
    metadata['screenId'] ??
    (Array.isArray(metadata['desktopStreamDisplayIds']) &&
    (metadata['desktopStreamDisplayIds'] as unknown[]).length > 0
      ? (metadata['desktopStreamDisplayIds'] as unknown[])[0]
      : undefined);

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

  return 'Desktop';
};

export interface ReplaySnapshotOptions {
  agentId: string;
  sessionId: string;
  streamId: string;
  streamType: ReplayStreamType;
  title: string;
  status?: StreamStatus;
  existingMedia?: Record<string, unknown> | null;
  statusMessage?: string | null;
  timestampMs?: number;
  turnIndex?: number | null;
  recordingInfo?: { recordingPath?: string; thumbnailPath?: string } | null;
}

export interface FinalizeSessionBeforeCancelOptions {
  sessionId: string;
  agentId?: string;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
  terminalService?: TerminalService;
  storageManager: FileStorageManager;
}

export interface StreamControllerContext {
  agentId: string;
  sessionId: string;
  streamId: string;
  streamType: ManagedStreamType;
}

export interface StreamSnapshotPayload {
  title?: string;
  status?: StreamStatus;
  updatedAt?: number;
  media?: LiveStreamMedia;
  interaction?: StreamInteractionDefinition | null;
  recording?: SnapshotRecordingInfo | null;
  recordingPath?: string;
  thumbnailPath?: string;
  url?: string;
}

export interface StreamController {
  readonly type: ManagedStreamType;
  persistSnapshot(context: StreamControllerContext, payload: StreamSnapshotPayload): Promise<void>;
}

abstract class BaseStreamController implements StreamController {
  abstract readonly type: ManagedStreamType;

  constructor(protected readonly stateService: StreamStateRepository) {}

  async persistSnapshot(
    context: StreamControllerContext,
    payload: StreamSnapshotPayload
  ): Promise<void> {
    const normalizedPayload: StreamSnapshotPayload = {
      ...payload,
      recordingPath: payload.recordingPath ?? undefined,
      thumbnailPath: payload.thumbnailPath ?? undefined,
    };

    await this.stateService.persistLiveStreamSnapshot(
      context.agentId,
      context.sessionId,
      context.streamId,
      {
        streamType: this.type,
        ...normalizedPayload,
      }
    );
  }
}

class BrowserStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'browser';
}

class DesktopStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'desktop';
}

class AppStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'app';
}

class TerminalStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'terminal';
}

class FileStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'file';
}

interface AnnotateParams {
  agentId?: string | null;
  sessionId?: string | null;
  streamId?: string | null;
  streamType: ManagedStreamType;
  toolResult: { _meta?: Record<string, unknown> };
}

interface PersistParams {
  agentId?: string | null;
  sessionId?: string | null;
  streamId?: string | null;
  streamType: ManagedStreamType;
  snapshot: StreamSnapshotPayload;
}

@singleton()
export class LiveStreamControllerService {
  private static readonly MAX_TERMINAL_SNAPSHOT_CHARS = 200_000;

  private readonly controllers = new Map<ManagedStreamType, StreamController>();
  private readonly turnCache = new Map<
    string,
    { mtime: number; turns: Array<{ timestamp: number }> }
  >();
  private readonly finalizedSessions = new Set<string>();
  private readonly backgroundFinalizationJobs = new Map<string, Promise<void>>();

  // Immediate persistence with throttling per stream
  private readonly browserFrameCounters = new Map<string, number>();
  private readonly lastFramePersistTime = new Map<string, number>();
  private readonly lastCopiedTimestamp = new Map<string, number>(); // Track last copied frame timestamp to copy all new frames
  private readonly frameTimestamps = new Map<string, Record<number, number>>(); // Tracks timestamps for each frame by stream
  private static readonly FRAME_PERSIST_THROTTLE_MS = 500; // Max 2 frames per second
  private static readonly PERSISTENCE_WARNING_THROTTLE_MS = 2000;
  private static readonly MISSING_SOURCE_COOLDOWN_MS = 2000;

  // Session-level locks to prevent race conditions on state.json writes
  private readonly persistLocks = new Map<string, Promise<void>>();
  private readonly persistenceWarningTimestamps = new Map<string, number>();
  private readonly missingSourceCooldowns = new Map<string, number>();

  constructor(
    @inject(StreamStateRepository)
    private readonly streamStateRepository: StreamStateRepository,
    @inject(LiveStreamEventStore)
    private readonly liveStreamEventStore: LiveStreamEventStore,
    @inject('StorageManager') private readonly storageManager: FileStorageManager
  ) {
    this.registerController(new BrowserStreamMetadataController(this.streamStateRepository));
    this.registerController(new DesktopStreamMetadataController(this.streamStateRepository));
    this.registerController(new AppStreamMetadataController(this.streamStateRepository));
    this.registerController(new TerminalStreamMetadataController(this.streamStateRepository));
    this.registerController(new FileStreamMetadataController(this.streamStateRepository));
  }

  registerController(controller: StreamController): void {
    this.controllers.set(controller.type, controller);
  }

  async publishEvent(
    agentId?: string | null,
    sessionId?: string | null,
    event?: LiveStreamEvent
  ): Promise<void> {
    if (!agentId || !sessionId || !event) {
      console.warn('[LiveStreamControllerService] Missing identifiers for publish', {
        hasAgentId: !!agentId,
        hasSessionId: !!sessionId,
        hasEvent: !!event,
      });
      return;
    }

    if (!agentId || !sessionId) {
      return;
    }

    // Debug logging to detect duplicate publications
    if (event.type === 'terminal') {
      const framePreview =
        event.frame && event.frame.length > 0
          ? event.frame.length > 50
            ? event.frame.substring(0, 50) + '...'
            : event.frame
          : '[binary frame omitted]';
      verboseLog(
        `[LiveStreamControllerService] Publishing ${event.type} for ${event.streamId}: ${JSON.stringify(framePreview)}`
      );
    }

    try {
      await this.liveStreamEventStore.appendEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to append event for ${agentId}/${sessionId}:`,
        error
      );
    }

    // Persist stream content immediately (with throttling to prevent excessive writes)
    if (event.streamId && event.type) {
      // Determine stream type from event type or infer from streamId
      const visualStreamTypes: ManagedStreamType[] = ['browser', 'desktop', 'app'];
      let streamType: ManagedStreamType | null = null;

      if (
        visualStreamTypes.includes(event.type as ManagedStreamType) ||
        event.type === 'terminal' ||
        event.type === 'file'
      ) {
        streamType = event.type as ManagedStreamType;
      } else if (event.type === 'live_stream_action') {
        // For annotation events, infer stream type from streamId
        streamType = this.inferStreamType(event.streamId);
      }

      // Persist based on stream type
      if (
        streamType &&
        visualStreamTypes.includes(streamType) &&
        visualStreamTypes.includes(event.type as ManagedStreamType)
      ) {
        const hasImageMedia = event.media?.kind === 'image';
        const frameLooksLikeAsset =
          typeof event.frame === 'string' &&
          event.frame.length > 0 &&
          (event.frame.startsWith('aglit-session://') ||
            event.frame.includes('/live-stream/') ||
            /\.(png|jpe?g|webp)$/i.test(event.frame));
        const isBrowserFrameEvent =
          streamType === 'browser' &&
          typeof event.frame === 'string' &&
          event.frame.length === 0 &&
          !event.media;
        const shouldPersistFrame = hasImageMedia || frameLooksLikeAsset || isBrowserFrameEvent;

        if (shouldPersistFrame) {
          await this.persistVisualStreamFrameContinuously(
            agentId,
            sessionId,
            event.streamId,
            streamType as 'browser' | 'desktop' | 'app'
          );
        }
      } else if (streamType === 'terminal') {
        await this.persistTerminalBacklogContinuously(agentId, sessionId, event.streamId);
      }
    }

    try {
      const activeSessions = getActiveProviderInvocations();
      const session = activeSessions.find(s => s.sessionId === sessionId);

      // if (event.type === 'terminal_stream_data') {
      //   console.log(`[LiveStreamControllerService] Looking up session for terminal event:`, {
      //     sessionId,
      //     foundSession: !!session,
      //     sessionStreamId: session?.streamId,
      //     activeSessionsCount: activeSessions.length,
      //     activeSessionIds: activeSessions.map(s => ({ sid: s.sessionId, streamId: s.streamId })),
      //   });
      // }

      if (session) {
        const entry = getProviderInvocationEntry(session.streamId);
        const eventPayload = {
          type: 'live_stream_event' as const,
          sessionId,
          agentId,
          event,
        };

        const hasSubscribers = entry?.subscribers && entry.subscribers.size > 0;
        const hasWriteEvent = typeof entry?.writeEvent === 'function';

        // if (event.type === 'terminal_stream_data') {
        //   console.log(`[LiveStreamControllerService] Emitting terminal event:`, {
        //     streamId: session.streamId,
        //     subscriberCount: entry?.subscribers?.size ?? 0,
        //     hasWriteEvent,
        //     willBroadcast: hasSubscribers ? 'subscribers' : hasWriteEvent ? 'writeEvent' : 'none',
        //   });
        // }

        if (entry?.writeEvent) {
          entry.writeEvent(eventPayload);
        }
        if (hasSubscribers) {
          broadcastToSubscribers(session.streamId, eventPayload);
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to broadcast event for ${agentId}/${sessionId}:`,
        error
      );
    }
  }

  async annotateStreamAction(params: AnnotateParams): Promise<void> {
    const { agentId, sessionId, streamId, streamType, toolResult } = params;
    if (!agentId || !sessionId || !streamId) {
      console.warn('[LiveStreamControllerService] Missing identifiers for annotation', params);
      return;
    }

    await this.annotateLiveStreamWithAction(agentId, sessionId, streamId, toolResult, streamType);
  }

  private normalizeReason(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private extractActionReason(toolResult: {
    _meta?: Record<string, unknown>;
    metadata?: unknown;
  }): string | null {
    if (!toolResult) {
      return null;
    }
    const metaRecord = toolResult._meta ?? {};
    const metadataRecord =
      toolResult && typeof toolResult === 'object' && 'metadata' in toolResult
        ? ((toolResult as { metadata?: Record<string, unknown> }).metadata ?? null)
        : null;

    const reasonCandidates: Array<unknown> = [
      metaRecord.reason,
      metaRecord.toolReason,
      metaRecord.x_aglit_ai_tool_reason,
      (metaRecord.metadata as Record<string, unknown> | undefined)?.toolReason,
      (metaRecord.metadata as Record<string, unknown> | undefined)?.reason,
      (metaRecord.metadata as Record<string, unknown> | undefined)?.x_aglit_ai_tool_reason,
      metadataRecord && metadataRecord.toolReason,
      metadataRecord && metadataRecord.reason,
      metadataRecord && metadataRecord.x_aglit_ai_tool_reason,
    ];

    for (const candidate of reasonCandidates) {
      const normalized = this.normalizeReason(candidate);
      if (normalized) {
        return normalized;
      }
    }
    return null;
  }

  async persistStreamSnapshot(params: PersistParams): Promise<void> {
    const { agentId, sessionId, streamId, streamType, snapshot } = params;
    if (!agentId || !sessionId || !streamId) {
      console.warn(
        '[LiveStreamControllerService] Missing identifiers for snapshot persistence',
        params
      );
      return;
    }

    const controller = this.controllers.get(streamType);
    if (!controller) {
      console.warn(
        `[LiveStreamControllerService] No controller registered for ${streamType}; snapshot skipped`
      );
      return;
    }

    await controller.persistSnapshot({ agentId, sessionId, streamId, streamType }, snapshot);
  }

  async clearStreamAnnotation(agentId: string, sessionId: string, streamId: string): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const currentStream = state[streamId];

    if (!currentStream || !currentStream.streamType) {
      console.warn(
        `[LiveStreamControllerService] Cannot clear annotation - stream not found or missing streamType: ${streamId}`
      );
      return;
    }

    await this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      streamType: currentStream.streamType,
      title: currentStream.title,
      status: currentStream.status,
      updatedAt: Date.now(),
      recordingPath: currentStream.recordingPath,
      thumbnailPath: currentStream.thumbnailPath,
      recording: currentStream.recording,
      interaction: currentStream.interaction,
      url: currentStream.url,
      media: {
        ...currentStream.media,
        metadata: {
          ...currentStream.media?.metadata,
          statusMessage: undefined,
          lastAction: undefined,
        },
      },
    });
  }

  /**
   * Get live stream state for a session.
   * This returns the in-memory state, ensuring up-to-date data even before disk flush.
   */
  getStreamState(agentId: string, sessionId: string): Record<string, any> {
    return this.streamStateRepository.loadState(agentId, sessionId);
  }

  /**
   * Resolve the canonical browser frame source path.
   * We standardize on the on-disk browser folder name including the "browser-" prefix.
   */
  private resolveBrowserFrameSourcePath(
    agentId: string,
    sessionId: string,
    streamId: string
  ): string | null {
    const browserIdFromStream = streamId.split(':').pop();
    if (!browserIdFromStream) {
      return null;
    }

    const browserIdWithPrefix = browserIdFromStream.startsWith('browser-')
      ? browserIdFromStream
      : `browser-${browserIdFromStream}`;

    return this.storageManager.getFullFilePath(
      [
        'agents',
        agentId,
        'sessions',
        sessionId,
        'browsers',
        browserIdWithPrefix,
        'live-stream',
        'browser',
        streamId,
      ],
      { ensureDirectory: false }
    );
  }

  /**
   * Persist visual stream frames (browser/desktop/app) immediately with throttling.
   * Copies the latest frame to the numbered frames directory.
   * Uses session-level lock to prevent race conditions on state.json writes.
   */
  private async persistVisualStreamFrameContinuously(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamType: 'browser' | 'desktop' | 'app'
  ): Promise<void> {
    // Session-level lock to prevent concurrent state.json writes
    const sessionKey = `${agentId}:${sessionId}`;

    // Wait for any in-progress persistence operations on this session
    const previousLock = this.persistLocks.get(sessionKey) ?? Promise.resolve();

    // Create new lock by chaining to previous
    const currentLock = previousLock.then(() =>
      this._persistVisualStreamFrameContinuouslyImpl(agentId, sessionId, streamId, streamType)
    );

    // Update lock map
    this.persistLocks.set(sessionKey, currentLock);

    // Cleanup after completion
    currentLock.finally(() => {
      if (this.persistLocks.get(sessionKey) === currentLock) {
        this.persistLocks.delete(sessionKey);
      }
    });

    // Wait for this operation to complete
    await currentLock;
  }

  /**
   * Implementation of visual stream frame persistence.
   * Called by persistVisualStreamFrameContinuously with session lock held.
   */
  private async _persistVisualStreamFrameContinuouslyImpl(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamType: 'browser' | 'desktop' | 'app'
  ): Promise<void> {
    const perfStart = Date.now();
    try {
      const cacheKey = `${agentId}:${sessionId}:${streamId}`;
      const now = Date.now();

      // Throttle to prevent excessive writes
      const lastPersist = this.lastFramePersistTime.get(cacheKey) ?? 0;
      if (now - lastPersist < LiveStreamControllerService.FRAME_PERSIST_THROTTLE_MS) {
        return; // Skip - too soon since last persist
      }
      this.lastFramePersistTime.set(cacheKey, now);

      // Extract resource ID from stream ID (browser ID, desktop ID, or app ID)
      const resourceId = streamId.split(':').pop();
      if (!resourceId) {
        return;
      }

      const sanitizedStreamId = StreamSnapshotService.sanitizeStreamId(streamId);

      // Find source frames directory based on stream type
      const sourcePath =
        streamType === 'browser'
          ? this.resolveBrowserFrameSourcePath(agentId, sessionId, streamId)
          : this.storageManager.getFullFilePath(
              [
                'agents',
                agentId,
                'sessions',
                sessionId,
                streamType,
                resourceId,
                'live-stream',
                streamType,
                streamId,
              ],
              { ensureDirectory: false }
            );

      const missingKey = `${cacheKey}:missing-source`;
      if (!sourcePath || !fs.existsSync(sourcePath)) {
        const lastMissing = this.missingSourceCooldowns.get(missingKey) ?? 0;
        if (now - lastMissing < LiveStreamControllerService.MISSING_SOURCE_COOLDOWN_MS) {
          return;
        }
        this.missingSourceCooldowns.set(missingKey, now);
        this.logPersistenceWarning(
          missingKey,
          `⚠️  [ContinuousPersistence] Source path does not exist for ${streamType} stream: ${sourcePath ?? '[unspecified]'}`
        );
        return;
      }
      this.missingSourceCooldowns.delete(missingKey);

      // Get all frame files sorted by timestamp (oldest first)
      const frameFiles = fs
        .readdirSync(sourcePath)
        .map(filename => {
          const match = filename.match(/frame-([\d.]+)-/);
          const timestamp = match ? parseFloat(match[1]) : 0;
          return { filename, timestamp, path: path.join(sourcePath, filename) };
        })
        .sort((a, b) => a.timestamp - b.timestamp); // Sort ascending to copy in chronological order

      if (frameFiles.length === 0) {
        this.logPersistenceWarning(
          `${cacheKey}:no-frames`,
          `⚠️  [ContinuousPersistence] No frames found in ${sourcePath}`
        );
        return;
      }

      // Get the last copied timestamp to identify new frames
      const lastCopiedTimestamp = this.lastCopiedTimestamp.get(cacheKey) ?? 0;

      // Filter to only new frames (timestamp > last copied)
      const newFrames = frameFiles.filter(f => f.timestamp > lastCopiedTimestamp);

      if (newFrames.length === 0) {
        // No new frames since last persist
        return;
      }

      // Get or initialize frame counter
      let frameCounter = this.browserFrameCounters.get(cacheKey) ?? 0;

      // Create destination frames directory
      const destPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
        { ensureDirectory: true }
      );

      // Track frame timestamps in memory
      const currentTimestamps = this.frameTimestamps.get(cacheKey) ?? {};

      // Copy all new frames
      for (const frame of newFrames) {
        // Validate source frame is non-empty
        const sourceStats = await fs.promises.stat(frame.path);
        if (sourceStats.size === 0) {
          this.logPersistenceWarning(
            `${cacheKey}:empty-source`,
            `⚠️  [ContinuousPersistence] Skipping empty source frame (0 bytes): ${frame.filename}`
          );
          continue;
        }

        // Copy frame with numbered name
        const frameNum = String(frameCounter).padStart(6, '0');
        const destFilename = `frame-${frameNum}.jpg`;
        const destFilePath = path.join(destPath, destFilename);

        // Use async copy to avoid blocking event loop
        await fs.promises.copyFile(frame.path, destFilePath);

        // Verify destination file was written correctly
        const destStats = await fs.promises.stat(destFilePath);
        if (destStats.size === 0) {
          this.logPersistenceWarning(
            `${cacheKey}:empty-destination`,
            `❌ [ContinuousPersistence] Destination frame is empty after copy! Source was ${sourceStats.size} bytes`
          );
          // Delete the empty file
          await fs.promises.unlink(destFilePath).catch(() => {});
          continue;
        }

        // Track frame timestamp (keep in milliseconds to match action timestamps)
        currentTimestamps[frameCounter] = frame.timestamp;

        // Increment counter for next frame
        frameCounter++;
      }

      // Update the counters and timestamps
      this.browserFrameCounters.set(cacheKey, frameCounter);
      this.frameTimestamps.set(cacheKey, currentTimestamps);
      this.lastCopiedTimestamp.set(cacheKey, newFrames[newFrames.length - 1].timestamp);

      // Update stream state with the latest frame
      // Smart merge in updateStream automatically preserves actionHistory and other metadata!
      const lastFrameNum = String(frameCounter - 1).padStart(6, '0');
      const lastDestFilename = `frame-${lastFrameNum}.jpg`;
      const lastDestPath = path.join(destPath, lastDestFilename);
      const aglitSessionUrl = `aglit-session://agents/${agentId}/sessions/${sessionId}/live-streams/${sanitizedStreamId}/frames/${lastDestFilename}`;
      const localFramePath = lastDestPath;

      this.streamStateRepository.updateStream(agentId, sessionId, streamId, {
        streamType, // Ensure streamType is set when creating new stream
        updatedAt: now,
        recordingPath: aglitSessionUrl,
        media: {
          kind: 'image',
          path: aglitSessionUrl,
          mimeType: 'image/jpeg',
          metadata: {
            previewFramePath: aglitSessionUrl,
            previewFrameLocalPath: localFramePath,
            recordingPath: aglitSessionUrl,
            recordingUpdatedAt: now,
            frameTimestamps: currentTimestamps,
          },
        },
        recording: {
          current: {
            src: aglitSessionUrl,
            thumbnail: aglitSessionUrl,
            updatedAt: now,
          },
        },
      });

      // Broadcast stream update event to notify frontend about new frame with metadata
      // Fire-and-forget to avoid blocking the continuous persistence pipeline
      // Reload state after update to get the merged result
      const updatedState = this.streamStateRepository.loadState(agentId, sessionId);
      const updatedStream = updatedState[streamId];

      if (updatedStream) {
        const updateEvent: LiveStreamEvent = {
          // Use canonical stream type for event name; legacy *_stream_update is deprecated
          type: streamType,
          streamId,
          streamName: updatedStream.title || `${streamType} stream`,
          timestamp: now,
          status: updatedStream.status as 'running' | 'ended' | 'error',
          media: updatedStream.media,
          metadata: {
            ...updatedStream.media?.metadata,
            snapshot: updatedStream,
            frameUpdate: true,
          },
        };

        // Don't await - fire-and-forget to prevent blocking
        this.publishEvent(agentId, sessionId, updateEvent).catch(error => {
          console.warn(
            `⚠️ [ContinuousPersistence] Failed to broadcast ${streamType} stream update for ${streamId}:`,
            error
          );
        });
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to persist ${streamType} frame continuously for ${streamId}:`,
        error
      );
    }
  }

  /**
   * Persist terminal backlog immediately.
   * Writes the terminal backlog to .ansi file.
   * Uses session-level lock to prevent race conditions on state.json writes.
   */
  private async persistTerminalBacklogContinuously(
    agentId: string,
    sessionId: string,
    streamId: string
  ): Promise<void> {
    // Session-level lock to prevent concurrent state.json writes
    const sessionKey = `${agentId}:${sessionId}`;

    // Wait for any in-progress persistence operations on this session
    const previousLock = this.persistLocks.get(sessionKey) ?? Promise.resolve();

    // Create new lock by chaining to previous
    const currentLock = previousLock.then(() =>
      this._persistTerminalBacklogContinuouslyImpl(agentId, sessionId, streamId)
    );

    // Update lock map
    this.persistLocks.set(sessionKey, currentLock);

    // Cleanup after completion
    currentLock.finally(() => {
      if (this.persistLocks.get(sessionKey) === currentLock) {
        this.persistLocks.delete(sessionKey);
      }
    });

    // Wait for this operation to complete
    await currentLock;
  }

  /**
   * Implementation of terminal backlog persistence.
   * Called by persistTerminalBacklogContinuously with session lock held.
   */
  private async _persistTerminalBacklogContinuouslyImpl(
    agentId: string,
    sessionId: string,
    streamId: string
  ): Promise<void> {
    try {
      const terminalService = container.resolve<TerminalService>('TerminalService');

      // Extract raw terminal ID from stream metadata
      // streamId is sanitized (terminal_uuid), but storage expects raw format (terminal-uuid)
      const state = this.streamStateRepository.loadState(agentId, sessionId);
      const currentStream = state[streamId];
      const metadata = (currentStream?.media as any)?.metadata ?? {};
      const rawTerminalId =
        metadata.terminalSessionId || // Prefer raw terminal ID from metadata
        terminalService.normalizeTerminalId(streamId); // Fallback: convert sanitized to raw

      // console.log(
      //   `🔍 [LiveStreamControllerService] Terminal backlog persistence for ${streamId}:`,
      //   { rawTerminalId, streamId }
      // );

      const terminalLookupId = rawTerminalId || terminalService.normalizeTerminalId(streamId);
      let backlog =
        terminalLookupId &&
        terminalService.getLiveTerminalBacklogForPersistence(terminalLookupId);
      if (!backlog || backlog.length === 0) {
        backlog = await terminalService.getTerminalBacklogSnapshot(
          terminalLookupId ?? streamId,
          sessionId,
          agentId
        );
      }

      if (!backlog || backlog.length === 0) {
        return;
      }

      const truncatedBacklog = this.truncateTerminalBacklog(backlog);

      // Determine backlog file path
      const backlogFilename = `${streamId}.ansi`;
      const backlogPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'terminal-assets', backlogFilename],
        { ensureParent: true } // Only ensure parent directory, not the file itself
      );

      // Write backlog to file
      fs.writeFileSync(backlogPath, backlog, 'utf-8');

      // Update stream state with backlog path
      const updatedState = this.streamStateRepository.loadState(agentId, sessionId);
      const streamToUpdate = updatedState[streamId];

      if (streamToUpdate) {
        const backlogPathUrl = this.buildTerminalBacklogPath(agentId, sessionId, streamId);

        if (!streamToUpdate.streamType) {
          console.warn(
            `[LiveStreamControllerService] Cannot update terminal backlog - missing streamType: ${streamId}`
          );
          return;
        }

        const existingMedia = streamToUpdate.media as LiveStreamMedia | undefined;
        const existingMetadata =
          existingMedia && typeof existingMedia === 'object' && existingMedia.metadata
            ? (existingMedia.metadata as Record<string, unknown>)
            : {};
        const mergedMetadata: Record<string, unknown> = {
          ...existingMetadata,
          terminalBacklogPath: backlogPathUrl,
          terminalSnapshot: truncatedBacklog,
        };
        if (
          rawTerminalId &&
          (typeof mergedMetadata.terminalSessionId !== 'string' ||
            mergedMetadata.terminalSessionId.length === 0)
        ) {
          mergedMetadata.terminalSessionId = rawTerminalId;
        }

        const resolvedLabel =
          (existingMedia && 'label' in existingMedia && existingMedia.label) ||
          streamToUpdate.title ||
          'Terminal';

        const mergedMedia: LiveStreamMedia =
          existingMedia && existingMedia.kind === 'text'
            ? {
                ...existingMedia,
                text: truncatedBacklog,
                label: resolvedLabel,
                format: existingMedia.format ?? 'ansi',
                metadata: mergedMetadata,
              }
            : {
                kind: 'text',
                text: truncatedBacklog,
                label: resolvedLabel,
                format: 'ansi',
                metadata: mergedMetadata,
              };

        await this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: streamToUpdate.streamType,
          title: streamToUpdate.title,
          status: streamToUpdate.status,
          updatedAt: Date.now(),
          recordingPath: streamToUpdate.recordingPath,
          thumbnailPath: streamToUpdate.thumbnailPath,
          recording: streamToUpdate.recording,
          interaction: streamToUpdate.interaction,
          url: streamToUpdate.url,
          media: mergedMedia,
        });
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to persist terminal backlog continuously for ${streamId}:`,
        error
      );
    }
  }

  private buildTerminalBacklogPath(agentId: string, sessionId: string, streamId: string): string {
    return `/session-assets/${agentId}/${sessionId}/terminal-assets/${streamId}.ansi`;
  }

  private async annotateLiveStreamWithAction(
    agentId: string,
    sessionId: string,
    streamId: string,
    toolResult: { _meta?: Record<string, unknown> },
    fallbackStreamType: ManagedStreamType
  ): Promise<void> {
    if (!toolResult._meta?.action) {
      return;
    }

    const actionDescription = this.buildActionDescription(
      String(toolResult._meta.action || fallbackStreamType),
      toolResult._meta
    );
    if (!actionDescription) {
      return;
    }
    const actionReason = this.extractActionReason(toolResult);
    const statusLabel = actionReason ?? actionDescription;

    const state = this.streamStateRepository.loadState(agentId, sessionId);
    let resolvedStreamId = streamId;
    let currentStream = state[resolvedStreamId];

    if (!currentStream) {
      const reusedStreamId = this.findMatchingStreamFromMetadata(
        state,
        fallbackStreamType,
        toolResult._meta
      );
      if (reusedStreamId && state[reusedStreamId]) {
        verboseLog(
          `[LiveStreamControllerService] Reusing stream ${reusedStreamId} for ${streamId} annotation`
        );
        resolvedStreamId = reusedStreamId;
        currentStream = state[reusedStreamId];
      }
    }

    const streamExisted = Boolean(currentStream);

    if (!currentStream) {
      verboseLog(
        `[LiveStreamControllerService] Stream ${resolvedStreamId} not found; creating metadata placeholder for annotation`
      );

      const inferredStreamType = fallbackStreamType ?? this.inferStreamType(resolvedStreamId);
      const windowTitle =
        typeof toolResult._meta?.windowTitle === 'string' && toolResult._meta.windowTitle.trim()
          ? toolResult._meta.windowTitle.trim()
          : null;

      // Create placeholder with appropriate media type based on stream type
      const isVisualStream =
        inferredStreamType === 'browser' ||
        inferredStreamType === 'desktop' ||
        inferredStreamType === 'app';

      currentStream = {
        streamId: resolvedStreamId,
        streamType: inferredStreamType,
        title:
          windowTitle ||
          `${inferredStreamType.charAt(0).toUpperCase() + inferredStreamType.slice(1)} Stream`,
        status: 'running',
        updatedAt: Date.now(),
        recordingPath: null,
        thumbnailPath: null,
        media: isVisualStream
          ? {
              kind: 'image',
              path: '',
              mimeType: 'image/jpeg',
              metadata: {},
            }
          : {
              kind: 'text',
              text: '',
              format: inferredStreamType === 'terminal' ? 'ansi' : 'plain',
              metadata: {},
            },
        interaction: null,
        recording: null,
      } as any;

      // Persist placeholder immediately so future updates have a streamType
      this.streamStateRepository.updateStream(agentId, sessionId, resolvedStreamId, currentStream);
    }

    const currentStatusMessage = currentStream.media?.metadata?.statusMessage;
    if (currentStatusMessage === statusLabel) {
      return;
    }

    const now = Date.now();
    const annotationMetadata =
      toolResult._meta?.annotation && typeof toolResult._meta.annotation === 'object'
        ? toolResult._meta.annotation
        : undefined;

    const actionType = String(toolResult._meta.action || fallbackStreamType);
    const isScrollAction = actionType === 'scroll';
    const isUserInitiated = toolResult._meta?.source === 'user';

    // Skip annotation entirely for user-initiated scrolls (from interactive mode)
    if (isScrollAction && isUserInitiated) {
      verboseLog(
        `[LiveStreamControllerService] Skipping annotation for user-initiated scroll on ${resolvedStreamId}`
      );
      return;
    }

    const actionData = {
      type: actionType,
      timestamp: now,
      coordinates: this.extractClickCoordinates(toolResult._meta),
      description: actionDescription,
      toolId: toolResult._meta?.toolId || toolResult._meta?.toolName || null,
      executionId: toolResult._meta?.executionId || null,
      ...(actionReason ? { reason: actionReason } : {}),
    };

    const existingActions = Array.isArray(currentStream.media?.metadata?.actionHistory)
      ? currentStream.media.metadata.actionHistory
      : [];
    const actionHistory = [...existingActions, actionData].slice(-100);

    // Scroll actions are tracked in history but don't update lastAction/statusMessage
    // This prevents noisy scroll actions from hiding meaningful actions (click, navigate, etc.)
    const metadataUpdate: Record<string, unknown> = {
      actionHistory,
      ...(annotationMetadata ? { annotation: annotationMetadata } : {}),
      ...(actionReason ? { toolReason: actionReason } : {}),
    };
    const updatePayload: any = {
      updatedAt: now,
      media: {
        metadata: metadataUpdate,
      },
    };
    if (!currentStream.streamType) {
      throw new Error(
        `[LiveStreamControllerService] Stream ${resolvedStreamId} has no streamType - streams must always have a type`
      );
    }

    // Only update lastAction and statusMessage for non-scroll actions
    if (!isScrollAction) {
      updatePayload.media.metadata.statusMessage = statusLabel;
      updatePayload.media.metadata.lastAction = actionData;
      if (actionReason) {
        updatePayload.media.metadata.toolReason = actionReason;
      }
    }

    // Update stream state with new annotation
    // Smart merge automatically preserves existing media paths and other metadata!
    this.streamStateRepository.updateStream(agentId, sessionId, resolvedStreamId, updatePayload);

    if (!streamExisted && !currentStream.media) {
      return;
    }

    // Only broadcast annotation event for non-scroll actions
    // Scroll actions are too noisy and hide meaningful user actions
    if (!isScrollAction) {
      if (!currentStream.streamType) {
        throw new Error(
          `[LiveStreamControllerService] Cannot broadcast annotation - stream ${resolvedStreamId} has no streamType`
        );
      }
      await this.broadcastAnnotationEvent(
        agentId,
        sessionId,
        resolvedStreamId,
        currentStream.streamType,
        currentStream,
        {
          statusMessage: statusLabel,
          lastAction: actionData,
          actionHistory,
          ...(annotationMetadata ? { annotation: annotationMetadata } : {}),
          ...(actionReason ? { toolReason: actionReason } : {}),
        }
      );
    }
  }

  private findMatchingStreamFromMetadata(
    state: Record<string, any>,
    fallbackStreamType: ManagedStreamType,
    metadata?: Record<string, unknown>
  ): string | null {
    if (!metadata) {
      return null;
    }
    if (fallbackStreamType !== 'app' && fallbackStreamType !== 'desktop') {
      return null;
    }

    const bundleCandidates = this.extractBundleIdentifiers(metadata);
    if (bundleCandidates.length === 0) {
      return null;
    }

    const bundleSet = new Set(bundleCandidates);
    const windowCandidates = this.extractWindowIdentifiers(metadata);
    const windowSet = new Set(windowCandidates);
    const requireWindowMatch = windowSet.size > 0;

    let bestMatch: { streamId: string; score: number; updatedAt: number } | null = null;

    for (const [candidateId, entry] of Object.entries(state)) {
      if (!entry || entry.streamType !== fallbackStreamType) {
        continue;
      }

      const entryMetadata = this.resolveStreamMetadata(entry);
      if (!entryMetadata) {
        continue;
      }

      const entryBundles = this.extractBundleIdentifiers(entryMetadata);
      if (!entryBundles.some(bundle => bundleSet.has(bundle))) {
        continue;
      }

      const entryWindows = this.extractWindowIdentifiers(entryMetadata);
      const hasWindowMatch =
        windowSet.size > 0 && entryWindows.some(windowId => windowSet.has(windowId));

      if (requireWindowMatch && !hasWindowMatch) {
        continue;
      }

      const score = hasWindowMatch ? 2 : 1;
      const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : 0;

      if (
        !bestMatch ||
        score > bestMatch.score ||
        (score === bestMatch.score && updatedAt > bestMatch.updatedAt)
      ) {
        bestMatch = { streamId: candidateId, score, updatedAt };
      }
    }

    return bestMatch?.streamId ?? null;
  }

  private resolveStreamMetadata(
    entry: Record<string, any> | null | undefined
  ): Record<string, any> | null {
    if (!entry || !entry.media || typeof entry.media !== 'object') {
      return null;
    }
    const metadata =
      entry.media.metadata && typeof entry.media.metadata === 'object'
        ? (entry.media.metadata as Record<string, any>)
        : null;
    return metadata ?? null;
  }

  private extractBundleIdentifiers(record?: Record<string, unknown> | null): string[] {
    if (!record) {
      return [];
    }
    const candidateKeys = [
      'desktopAppleBundleId',
      'bundleId',
      'bundleID',
      'appBundleId',
      'applicationBundleId',
      'appIdentifier',
      'applicationIdentifier',
    ];
    const bundles = new Set<string>();
    for (const key of candidateKeys) {
      const value = (record as Record<string, unknown>)[key];
      const normalized = this.normalizeBundleId(value);
      if (normalized) {
        bundles.add(normalized);
      }
    }
    return Array.from(bundles);
  }

  private normalizeBundleId(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.toLowerCase() : null;
  }

  private extractWindowIdentifiers(record?: Record<string, unknown> | null): string[] {
    if (!record) {
      return [];
    }

    const values: unknown[] = [];
    const directKeys = ['windowId', 'windowIdentifier', 'windowSessionId', 'windowName'];
    for (const key of directKeys) {
      if (key in record) {
        values.push((record as Record<string, unknown>)[key]);
      }
    }

    const windowField = (record as Record<string, unknown>).window;
    if (typeof windowField === 'string' || typeof windowField === 'number') {
      values.push(windowField);
    } else if (windowField && typeof windowField === 'object') {
      const windowRecord = windowField as Record<string, unknown>;
      values.push(windowRecord.id, windowRecord.windowId);
    }

    const resolved = new Set<string>();
    for (const candidate of values) {
      for (const normalized of this.normalizeWindowIdentifier(candidate)) {
        resolved.add(normalized);
      }
    }
    return Array.from(resolved);
  }

  private normalizeWindowIdentifier(value: unknown): string[] {
    const result = new Set<string>();
    if (typeof value === 'number' && Number.isFinite(value)) {
      const normalized = String(Math.trunc(value));
      result.add(normalized);
      result.add(`window:${normalized}:0`);
      return Array.from(result);
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return [];
      }
      result.add(trimmed);
      const match = trimmed.match(/window:(\d+)/i);
      if (match) {
        result.add(match[1]);
      } else if (/^\d+$/.test(trimmed)) {
        result.add(`window:${trimmed}:0`);
      }
    }

    return Array.from(result);
  }

  private inferStreamType(streamId: string): ManagedStreamType {
    if (streamId.includes(':app_')) {
      return 'app';
    }
    if (streamId.includes(':desktop')) {
      return 'desktop';
    }
    if (streamId.includes(':browser')) {
      return 'browser';
    }
    return 'terminal';
  }

  private buildActionDescription(actionType: string, meta: Record<string, any>): string | null {
    switch (actionType) {
      case 'click': {
        const { reason, x, y, clickType, windowCoordinates } = meta;
        // Prefer showing reason if provided
        if (reason && typeof reason === 'string' && reason.trim().length > 0) {
          const clickPrefix =
            clickType === 'double'
              ? 'Double-click'
              : clickType === 'right'
                ? 'Right-click'
                : 'Click';
          return `${clickPrefix}: ${reason.trim()}`;
        }
        // Fallback to coordinates
        const coords = windowCoordinates
          ? `(${windowCoordinates.x}, ${windowCoordinates.y})`
          : `(${x}, ${y})`;
        const clickLabel =
          clickType === 'double'
            ? 'Double-clicked'
            : clickType === 'right'
              ? 'Right-clicked'
              : 'Clicked';
        const system = windowCoordinates ? ' (window coords)' : '';
        return `${clickLabel} at ${coords}${system}`;
      }
      case 'click_drag': {
        const { startX, startY, endX, endY, windowCoordinates } = meta;
        if (windowCoordinates?.start && windowCoordinates?.end) {
          const { start, end } = windowCoordinates;
          return `Dragged from (${start.x}, ${start.y}) to (${end.x}, ${end.y}) (window coords)`;
        }
        return `Dragged from (${startX}, ${startY}) to (${endX}, ${endY})`;
      }
      case 'type': {
        const { text } = meta;
        if (!text || typeof text !== 'string') {
          return 'Typed text';
        }
        const maxLength = 60;
        const displayText = text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
        const escapedText = displayText
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
          .replace(/\t/g, '\\t');
        return `Typed: "${escapedText}"`;
      }
      case 'keystroke': {
        const { key, modifiers } = meta;
        if (!key) {
          return 'Pressed key';
        }
        const mods =
          modifiers && Array.isArray(modifiers) && modifiers.length > 0
            ? `${modifiers.join('+')}+`
            : '';
        return `Pressed: ${mods}${key}`;
      }
      case 'scroll': {
        const { direction, clicks } = meta ?? {};
        const deltaX = typeof meta?.deltaX === 'number' ? meta.deltaX : undefined;
        const deltaY = typeof meta?.deltaY === 'number' ? meta.deltaY : undefined;

        if (deltaX !== undefined || deltaY !== undefined) {
          const horizontal =
            deltaX !== undefined && deltaY !== undefined
              ? Math.abs(deltaX) >= Math.abs(deltaY)
              : deltaX !== undefined;
          if (horizontal) {
            if (!deltaX) {
              return 'Scroll: horizontal';
            }
            const directionLabel = deltaX > 0 ? 'right' : 'left';
            return `Scroll: ${directionLabel} ${Math.abs(deltaX)}px`;
          }
          if (deltaY === undefined || deltaY === 0) {
            return 'Scroll: vertical';
          }
          const directionLabel = deltaY > 0 ? 'down' : 'up';
          return `Scroll: ${directionLabel} ${Math.abs(deltaY)}px`;
        }

        if (typeof direction === 'string' && direction.trim().length > 0) {
          const amount = clicks ? ` (${clicks} clicks)` : '';
          return `Scroll: ${direction}${amount}`;
        }

        if (clicks) {
          return `Scroll: ${clicks} clicks`;
        }

        return 'Scroll';
      }
      case 'execute_javascript': {
        const { reason, script } = meta;
        // Prefer showing the reason if provided
        if (reason && typeof reason === 'string' && reason.trim().length > 0) {
          return `JavaScript: ${reason.trim()}`;
        }
        // Fallback to showing script preview
        if (!script || typeof script !== 'string') {
          return 'JavaScript';
        }
        const firstLine = script.split('\n')[0].trim();
        const maxLength = 50;
        const displayScript =
          firstLine.length > maxLength ? `${firstLine.substring(0, maxLength)}...` : firstLine;
        return `JavaScript: ${displayScript}`;
      }
      case 'navigate': {
        const { url } = meta;
        if (!url || typeof url !== 'string') {
          return 'Navigated to page';
        }
        const maxLength = 60;
        const displayUrl = url.length > maxLength ? `${url.substring(0, maxLength)}...` : url;
        return `Navigated to: ${displayUrl}`;
      }
      case 'start_recording': {
        const label =
          typeof meta?.desktopStreamLabel === 'string' ? meta.desktopStreamLabel : undefined;
        if (label && label.trim().length > 0) {
          return `Started recording (${label.trim()})`;
        }
        return 'Started recording';
      }
      case 'stop_recording': {
        const duration =
          typeof meta?.durationFormatted === 'string' ? meta.durationFormatted : undefined;
        if (duration) {
          return `Recording saved (${duration})`;
        }
        return 'Recording saved';
      }
      case 'view_app':
      case 'view_application':
      case 'view_desktop':
      case 'view_screens':
      case 'view_browser':
      case 'visual_analysis': {
        const visualTarget =
          typeof meta.visualTarget === 'string' ? meta.visualTarget.toLowerCase() : null;
        const action =
          actionType === 'visual_analysis' ? visualTarget : actionType.replace('view_', '');
        if (action === 'application' || action === 'app') {
          const { appName, windowTitle } = meta;
          if (windowTitle && typeof windowTitle === 'string') {
            return `Visual check: ${windowTitle}`;
          }
          if (appName && typeof appName === 'string') {
            return `Visual check: ${appName}`;
          }
          return 'Visual analysis (app)';
        }
        if (action === 'desktop' || action === 'screens') {
          const { displayId, screenId } = meta;
          if (displayId !== undefined) {
            // Use numbered format: Desktop #1, Desktop #2, etc.
            return `Desktop #${displayId}`;
          }
          if (screenId !== undefined) {
            return `Desktop #${screenId}`;
          }
          return 'Desktop';
        }
        if (action === 'browser') {
          const { url, title } = meta;
          if (url && typeof url === 'string') {
            const maxLength = 60;
            const displayUrl = url.length > maxLength ? `${url.substring(0, maxLength)}...` : url;
            return `Visual check: ${displayUrl}`;
          }
          if (title && typeof title === 'string') {
            return `Visual check: ${title}`;
          }
          return 'Visual analysis (browser)';
        }
        return 'Visual analysis';
      }
      default: {
        const normalized = actionType
          .replace(/^p1_/, '')
          .replace(/_/g, ' ')
          .replace(/\b\w/g, match => match.toUpperCase());
        return normalized || 'Action performed';
      }
    }
  }

  private extractClickCoordinates(meta: Record<string, any>): {
    x: number;
    y: number;
    windowCoordinates?: { x: number; y: number };
    windowBounds?: { x: number; y: number; width: number; height: number };
  } | null {
    const { x, y, windowCoordinates, windowBounds } = meta;

    if (typeof x !== 'number' || typeof y !== 'number') {
      return null;
    }

    return {
      x,
      y,
      windowCoordinates,
      windowBounds,
    };
  }

  private async broadcastAnnotationEvent(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamType: string,
    streamSnapshot: {
      title?: string;
      status?: string;
      media?: { kind: 'text' | 'image' | 'video'; metadata?: Record<string, unknown> | null };
    },
    metadata: Record<string, unknown>
  ): Promise<void> {
    try {
      const event: LiveStreamEvent = {
        type: streamType,
        streamId,
        streamName: streamSnapshot.title || 'Live Stream',
        timestamp: Date.now(),
        status: (streamSnapshot.status as 'running' | 'ended' | 'error') ?? 'running',
        metadata,
      };
      await this.publishEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        '[LiveStreamControllerService] Failed to broadcast live stream annotation event:',
        error
      );
    }
  }

  private async broadcastSnapshotEvent(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamType: ReplayStreamType,
    title: string,
    update: BuildReplaySnapshotResult['update'],
    statusMessage: string | null
  ): Promise<void> {
    if (!agentId || !sessionId || !streamId) {
      return;
    }

    const media = this.snapshotMediaToLiveMedia(update.media, title);
    const eventType = this.resolveEventType(streamType, update.status);
    const timestamp = update.updatedAt ?? Date.now();

    const frame = this.buildStatusFrame(streamType, title, update.status, statusMessage);

    const event: LiveStreamEvent = {
      type: eventType,
      streamId,
      streamName: title,
      frame,
      media,
      timestamp,
    };

    await this.publishEvent(agentId, sessionId, event);
  }

  persistReplaySnapshot(options: ReplaySnapshotOptions) {
    const {
      agentId,
      sessionId,
      streamId,
      streamType,
      title,
      status = 'ended',
      existingMedia,
      statusMessage,
      timestampMs,
      turnIndex: turnIndexOverride,
    } = options;

    const normalizedStreamType = LiveStreamControllerService.normalizeReplayStreamType(streamType);
    const resolvedTimestamp = typeof timestampMs === 'number' ? timestampMs : Date.now();
    const resolvedTurnIndex =
      typeof turnIndexOverride === 'number'
        ? turnIndexOverride
        : this.resolveTurnIndex(agentId, sessionId, resolvedTimestamp);

    const snapshotResult = buildReplaySnapshot({
      streamType: normalizedStreamType,
      title,
      statusWithoutRecording: status,
      statusMessage: statusMessage ?? undefined,
      existingMedia: existingMedia ?? undefined,
      timestampMs: resolvedTimestamp,
      turnIndex: resolvedTurnIndex ?? undefined,
    });

    const currentState = this.streamStateRepository.loadState(agentId, sessionId);
    const currentSnapshot = currentState?.[streamId];
    const currentMediaKind = currentSnapshot?.media?.kind;
    const newMediaKind = snapshotResult.update.media?.kind;

    if (
      currentMediaKind === 'video' &&
      newMediaKind === 'text' &&
      !snapshotResult.update.media?.text?.includes('Unable to generate')
    ) {
      console.warn(
        `⚠️  [LiveStreamControllerService] Preventing regression from video to text for ${streamId}. ` +
          `Current: ${currentMediaKind}, New: ${newMediaKind}. Preserving existing video.`
      );
      return snapshotResult;
    }

    // Merge with existing state to preserve fields not handled by buildReplaySnapshot
    const existingState = currentState?.[streamId] ?? {};

    // Now that we flush before finalization and pass recordingInfo correctly,
    // buildReplaySnapshot returns the authoritative state. Just preserve:
    // - recording.history (buildReplaySnapshot doesn't manage history)
    // - interaction, url (buildReplaySnapshot doesn't touch these)
    this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...snapshotResult.update,
      // Preserve recording history if it exists
      recording: snapshotResult.update.recording
        ? {
            ...snapshotResult.update.recording,
            history: existingState.recording?.history ?? snapshotResult.update.recording.history,
          }
        : existingState.recording,
      // Preserve fields buildReplaySnapshot doesn't manage
      interaction: existingState.interaction ?? null,
      url: existingState.url,
    });

    void this.broadcastSnapshotEvent(
      agentId,
      sessionId,
      streamId,
      normalizedStreamType,
      title,
      snapshotResult.update,
      statusMessage ?? null
    ).catch(error => {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to broadcast live stream snapshot for ${agentId}/${sessionId}/${streamId}:`,
        error
      );
    });

    if (agentId) {
      const remoteAccessService = this.tryResolveRemoteAccessService();
      if (remoteAccessService) {
        void remoteAccessService.forceFlushPendingMappings(agentId).catch(error => {
          console.debug(
            `ℹ️  [LiveStreamControllerService] Pending remote mapping flush failed for ${agentId}:`,
            error instanceof Error ? error.message : error
          );
        });
      }
    }

    return snapshotResult;
  }

  async finalizeSessionBeforeCancel(options: FinalizeSessionBeforeCancelOptions): Promise<void> {
    const {
      sessionId,
      agentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    } = options;

    const resolvedAgentId = this.resolveAgentIdForSession(sessionId, agentId, storageManager);

    if (!resolvedAgentId) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Unable to resolve agent for session ${sessionId}; skipping finalization`
      );
      return;
    }

    // Run finalization synchronously to ensure it completes before terminal/browser sessions are closed
    await this.performFullSessionFinalization({
      sessionId,
      agentId: resolvedAgentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    });
  }

  private defaultTitleForStream(streamType: string): string {
    switch (streamType) {
      case 'browser':
        return 'Browser';
      case 'app':
        return 'App';
      case 'desktop':
        return 'Desktop';
      default:
        return 'Live Stream';
    }
  }

  private scheduleBackgroundFinalization(
    options: FinalizeSessionBeforeCancelOptions & { agentId: string }
  ): void {
    const { sessionId } = options;

    if (this.finalizedSessions.has(sessionId) || this.backgroundFinalizationJobs.has(sessionId)) {
      return;
    }

    const job = this.performFullSessionFinalization(options)
      .catch(error => {
        console.warn(
          `⚠️ [LiveStreamControllerService] Deferred session finalization failed for ${sessionId}:`,
          error
        );
      })
      .finally(() => {
        this.backgroundFinalizationJobs.delete(sessionId);
        this.finalizedSessions.add(sessionId);
      });

    this.backgroundFinalizationJobs.set(sessionId, job);
  }

  private async performFullSessionFinalization(
    options: FinalizeSessionBeforeCancelOptions & { agentId: string }
  ): Promise<void> {
    const {
      sessionId,
      agentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    } = options;

    // Skip if already finalized
    if (this.finalizedSessions.has(sessionId) || this.backgroundFinalizationJobs.has(sessionId)) {
      verboseLog(
        `⏭️  [LiveStreamControllerService] Session ${sessionId} already finalized, skipping`
      );
      return;
    }

    this.backgroundFinalizationJobs.set(sessionId, Promise.resolve());

    verboseLog(`🎬 [LiveStreamControllerService] Starting finalization for session: ${sessionId}`);

    // Flush all pending continuous persistence writes before finalization
    verboseLog(`🔄 [LiveStreamControllerService] Flushing pending writes for ${sessionId}...`);
    await this.streamStateRepository.flushAllPendingWrites();
    verboseLog(`✅ [LiveStreamControllerService] All writes flushed for ${sessionId}`);

    if (browserService) {
      try {
        await browserService.finalizeSessionReplay(sessionId, agentId);
        await this.promoteBrowserStreamsToReplay(agentId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to finalize browser session ${sessionId}:`,
          error
        );
      }
    }

    // Stop desktop captures before finalizing
    if (desktopCapturerService) {
      try {
        await desktopCapturerService.stopAllCaptures();
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to stop desktop captures for ${sessionId}:`,
          error
        );
      }
    }

    // Finalize all remaining streams (terminals, desktop, app, etc.)
    await this.finalizeResidualStreams(agentId, sessionId, terminalService, desktopService);

    // Flush all pending state writes to ensure persistence before session ends
    verboseLog(`🔄 [LiveStreamControllerService] Flushing pending writes for ${sessionId}...`);
    await this.streamStateRepository.flushAllPendingWrites();
    verboseLog(`✅ [LiveStreamControllerService] All writes flushed for ${sessionId}`);

    this.backgroundFinalizationJobs.delete(sessionId);
    this.finalizedSessions.add(sessionId);

    verboseLog(
      `🔔 [LiveStreamControllerService] Session finalization complete, broadcasting updated state for ${sessionId}`
    );
    notifyActiveSessionsChanged();
  }

  private resolveDesktopService(): DesktopService | null {
    try {
      return container.resolve(DesktopService);
    } catch {
      try {
        return container.resolve<DesktopService>('DesktopService');
      } catch {
        return null;
      }
    }
  }

  private tryResolveRemoteAccessService(): RemoteAccessService | null {
    try {
      if (container.isRegistered('RemoteAccessService')) {
        return container.resolve<RemoteAccessService>('RemoteAccessService');
      }
    } catch (error) {
      console.debug(
        'ℹ️  [LiveStreamControllerService] RemoteAccessService resolution failed:',
        error instanceof Error ? error.message : error
      );
    }
    return null;
  }

  private async finalizeBrowserFrames(
    agentId: string,
    sessionId: string,
    streamId: string,
    entry: any
  ): Promise<{ frameCount: number; framePaths: string[]; localPaths: string[] } | null> {
    try {
      const sanitizedStreamId = StreamSnapshotService.sanitizeStreamId(streamId);
      const sourcePath = this.resolveBrowserFrameSourcePath(agentId, sessionId, streamId);
      if (!sourcePath) {
        console.warn(
          `⚠️ [LiveStreamControllerService] No browser frame source found for ${streamId}`
        );
        return null;
      }

      // Collect all frame files and sort by timestamp
      const frameFiles = fs
        .readdirSync(sourcePath)
        .map(filename => {
          const match = filename.match(/frame-([\d.]+)-/);
          const timestamp = match ? parseFloat(match[1]) : 0;
          return { filename, timestamp, path: path.join(sourcePath, filename) };
        })
        .sort((a, b) => a.timestamp - b.timestamp);

      if (frameFiles.length === 0) {
        verboseLog(
          `ℹ️ [LiveStreamControllerService] No frames found for browser stream ${streamId}`
        );
        return null;
      }

      // Create destination frames directory
      const destPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
        { ensureDirectory: true }
      );

      // Copy frames with numbered names and preserve timestamps
      const framePaths: string[] = [];
      const localPaths: string[] = [];
      const frameTimestamps: Record<string, number> = {};
      const frameTimestampsForSnapshot: Record<number, number> = {};

      for (let i = 0; i < frameFiles.length; i++) {
        const frameNum = String(i).padStart(6, '0');
        const destFilename = `frame-${frameNum}.jpg`;
        const destFilePath = path.join(destPath, destFilename);

        // Copy file (convert webp to jpg if needed)
        fs.copyFileSync(frameFiles[i].path, destFilePath);

        // Store frame timestamp in milliseconds (to match action timestamps)
        const timestampInMs = frameFiles[i].timestamp;
        frameTimestamps[String(i)] = timestampInMs;
        frameTimestampsForSnapshot[i] = timestampInMs;

        // Generate aglit-session:// URL
        const aglitSessionUrl = `aglit-session://agents/${agentId}/sessions/${sessionId}/live-streams/${sanitizedStreamId}/frames/${destFilename}`;
        framePaths.push(aglitSessionUrl);
        localPaths.push(destFilePath);
      }

      // Write metadata.json with frame timestamps
      try {
        const metadataPath = path.join(destPath, 'metadata.json');
        await fs.promises.writeFile(metadataPath, JSON.stringify(frameTimestamps, null, 2));
        verboseLog(`✅ [LiveStreamControllerService] Wrote frame timestamps to ${metadataPath}`);
      } catch (metadataError) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to write frame metadata:`,
          metadataError
        );
      }

      // Store frameTimestamps in snapshot metadata for instant access
      const cacheKey = `${agentId}:${sessionId}:${streamId}`;
      this.frameTimestamps.set(cacheKey, frameTimestampsForSnapshot);

      verboseLog(
        `✅ [LiveStreamControllerService] Copied ${frameFiles.length} browser frames to ${destPath}`
      );

      return {
        frameCount: frameFiles.length,
        framePaths,
        localPaths,
      };
    } catch (error) {
      console.error(
        `❌ [LiveStreamControllerService] Failed to finalize browser frames for ${streamId}:`,
        error
      );
      return null;
    }
  }

  private async promoteBrowserStreamsToReplay(agentId: string, sessionId: string): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const entries = Object.entries(state).filter(([, entry]) => entry.streamType === 'browser');
    if (entries.length === 0) {
      return;
    }

    const statusMessage = 'App closed.';

    // Sort browser entries by creation time to ensure consistent numbering
    const sortedEntries = entries.sort(([, a], [, b]) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return aTime - bTime;
    });

    for (let i = 0; i < sortedEntries.length; i++) {
      const [streamId, entry] = sortedEntries[i];
      const browserNumber = i + 1; // Always number browsers

      const baseTitle =
        (typeof entry?.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : undefined) ??
        (entry?.media &&
        typeof entry.media?.label === 'string' &&
        entry.media.label.trim().length > 0
          ? entry.media.label.trim()
          : undefined) ??
        `Browser #${browserNumber}`;

      // Copy browser frames to numbered sequence for playback
      const framesResult = await this.finalizeBrowserFrames(agentId, sessionId, streamId, entry);

      // Update media paths if frames were created
      let updatedMedia = entry.media;
      if (framesResult && framesResult.frameCount > 0) {
        const metadata = (entry.media as any)?.metadata || {};
        const lastFrameIndex = framesResult.frameCount - 1;
        const cacheKey = `${agentId}:${sessionId}:${streamId}`;
        const frameTimestamps = this.frameTimestamps.get(cacheKey) ?? {};

        updatedMedia = {
          kind: 'image',
          path: framesResult.framePaths[lastFrameIndex],
          mimeType: 'image/jpeg',
          label: baseTitle,
          metadata: {
            ...metadata,
            previewFramePath: framesResult.framePaths[lastFrameIndex],
            previewFrameLocalPath: framesResult.localPaths[lastFrameIndex],
            recordingPath: framesResult.framePaths[0],
            recordingUpdatedAt: Date.now(),
            frameTimestamps, // Include frame timestamps in snapshot
          },
        };
      }

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'browser',
        title: baseTitle,
        status: 'ended',
        statusMessage,
        existingMedia: updatedMedia,
        // Pass recordingInfo so buildReplaySnapshot knows to create image media
        recordingInfo:
          framesResult && framesResult.frameCount > 0
            ? {
                recordingPath: framesResult.framePaths[0], // First frame for playback
                thumbnailPath: framesResult.framePaths[framesResult.frameCount - 1], // Last frame for preview
              }
            : undefined,
      });
    }
  }

  private async finalizeDesktopStreams(
    agentId: string,
    sessionId: string,
    storageManager: FileStorageManager,
    desktopCapturerService?: DesktopCapturerService,
    desktopService?: DesktopService
  ): Promise<void> {
    if (desktopCapturerService) {
      try {
        await desktopCapturerService.stopAllCaptures();
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to stop desktop captures for ${sessionId}:`,
          error
        );
      }
    }

    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const entries = Object.entries(state).filter(([, entry]) => {
      const streamType = entry.streamType;
      return streamType === 'app' || streamType === 'desktop';
    });
    if (entries.length === 0) {
      return;
    }

    for (const [streamId, entry] of entries) {
      const inferredType = this.inferStreamType(streamId);
      const entryStreamType =
        entry.streamType === 'app' || entry.streamType === 'desktop'
          ? (entry.streamType as 'app' | 'desktop')
          : inferredType === 'app'
            ? 'app'
            : 'desktop';
      const statusMessage = 'Desktop stream ended.';
      const existingMedia = entry.media as Record<string, unknown> | null | undefined;

      // Extract metadata for label derivation
      const mediaMetadata =
        existingMedia &&
        typeof existingMedia === 'object' &&
        existingMedia.metadata &&
        typeof existingMedia.metadata === 'object'
          ? (existingMedia.metadata as Record<string, unknown>)
          : null;

      // Derive default label: for desktop streams, try to get "Desktop #X" from metadata
      const defaultLabel =
        entryStreamType === 'app' ? 'App' : deriveDesktopLabelFromMetadata(mediaMetadata);

      const hasExistingMedia =
        existingMedia && typeof existingMedia === 'object' && existingMedia !== null;

      let sanitizedExistingMedia: Record<string, unknown> | undefined;
      if (existingMedia && typeof existingMedia === 'object') {
        sanitizedExistingMedia = { ...existingMedia };
        if (
          sanitizedExistingMedia.metadata &&
          typeof sanitizedExistingMedia.metadata === 'object' &&
          sanitizedExistingMedia.metadata !== null
        ) {
          const metadata = {
            ...(sanitizedExistingMedia.metadata as Record<string, unknown>),
          };
          delete metadata.recordingPending;
          sanitizedExistingMedia.metadata = metadata;
        }
      }

      if (!hasExistingMedia) {
        sanitizedExistingMedia = {
          kind: 'text',
          text: statusMessage ?? 'Desktop recording unavailable for this stream.',
          label: entry.title ?? defaultLabel,
          format: 'plain',
          metadata: {
            streamLabel: entry.title ?? defaultLabel,
          },
        };
      }

      const timestampMs = typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now();

      // Extract recordingPath from existing media if available
      const existingPath =
        sanitizedExistingMedia &&
        (sanitizedExistingMedia.kind === 'image' || sanitizedExistingMedia.kind === 'video') &&
        typeof sanitizedExistingMedia.path === 'string'
          ? sanitizedExistingMedia.path
          : (entry.recording?.current?.src ?? entry.recordingPath ?? undefined);

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: entryStreamType,
        title: entry.title ?? defaultLabel,
        status: 'ended',
        statusMessage,
        existingMedia: sanitizedExistingMedia,
        timestampMs,
        // Pass recordingInfo so buildReplaySnapshot knows to preserve image media
        recordingInfo: existingPath ? { recordingPath: existingPath } : undefined,
      });
    }
  }

  private async finalizeResidualStreams(
    agentId: string,
    sessionId: string,
    terminalService?: TerminalService,
    desktopService?: DesktopService
  ): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);

    // Get all terminal IDs that need backlog finalization
    const terminalBacklogs = new Map<string, string>();
    if (terminalService) {
      try {
        const terminalIds = terminalService.getTerminalIdsFromStorage(agentId, sessionId);
        verboseLog(
          `🔍 [LiveStreamControllerService] Found ${terminalIds.length} terminal(s) in storage for session ${sessionId}`
        );
        for (const terminalId of terminalIds) {
          try {
            const backlog = await terminalService.getTerminalBacklogSnapshot(
              terminalId,
              sessionId,
              agentId
            );
            verboseLog(`🔍 [LiveStreamControllerService] Got backlog for ${terminalId}:`, {
              backlogLength: backlog?.length ?? 0,
              hasBacklog: Boolean(backlog && backlog.trim().length > 0),
            });
            if (backlog && backlog.trim().length > 0) {
              terminalBacklogs.set(terminalId, backlog);
            }
          } catch (terminalError) {
            console.warn(
              `⚠️ [LiveStreamControllerService] Failed to capture terminal backlog for ${terminalId}:`,
              terminalError
            );
          }
        }
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to capture terminal backlogs for ${sessionId}:`,
          error
        );
      }
    }

    for (const [streamId, entry] of Object.entries(state)) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const status = typeof entry.status === 'string' ? (entry.status as StreamStatus) : 'running';
      if (status === 'ended') {
        continue;
      }

      // streamType is now always valid - no need for fallback
      const streamType: ReplayStreamType = entry.streamType as ReplayStreamType;

      const title =
        typeof entry.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : this.defaultTitleForStream(streamType);

      const turnIndex =
        typeof entry.recording?.current?.turnIndex === 'number'
          ? entry.recording.current.turnIndex
          : undefined;

      // Handle terminal streams specially with backlog
      if (streamType === 'terminal') {
        // Extract terminal ID from stream metadata or streamId
        const metadata = (entry.media as any)?.metadata ?? {};
        let terminalId =
          metadata.terminalSessionId || metadata.terminalStreamId || streamId.split(':').pop();

        // Ensure terminal ID is in raw format (terminal-uuid) for backlog lookup
        // terminalBacklogs Map is indexed by raw IDs from getTerminalIdsFromStorage
        const terminalService = container.resolve<TerminalService>('TerminalService');
        terminalId = terminalService.normalizeTerminalId(terminalId || streamId);

        verboseLog(`🔍 [LiveStreamControllerService] Finalizing terminal stream ${streamId}:`, {
          terminalId,
          hasBacklog: Boolean(terminalBacklogs.get(terminalId)),
          backlogLength: terminalBacklogs.get(terminalId)?.length ?? 0,
        });

        const backlog = terminalId ? terminalBacklogs.get(terminalId) : undefined;
        await this.finalizeTerminalStream(agentId, sessionId, streamId, entry, backlog);
        continue;
      }

      // Handle desktop/app streams - clean up metadata
      if (streamType === 'desktop' || streamType === 'app') {
        if (desktopService) {
          try {
            await desktopService.stopDesktopStream(
              agentId,
              sessionId,
              streamId,
              'cancelled',
              title,
              streamType
            );
          } catch (error) {
            console.warn(
              `⚠️ [LiveStreamControllerService] Failed to stop desktop stream ${streamId}:`,
              error
            );
          }
        }

        const existingMedia = entry.media as Record<string, unknown> | null | undefined;
        const hasExistingMedia =
          existingMedia && typeof existingMedia === 'object' && existingMedia !== null;

        // Extract metadata for label derivation
        const mediaMetadata =
          existingMedia &&
          typeof existingMedia === 'object' &&
          existingMedia.metadata &&
          typeof existingMedia.metadata === 'object'
            ? (existingMedia.metadata as Record<string, unknown>)
            : null;

        // Derive default label: for desktop streams, try to get "Desktop #X" from metadata
        const defaultLabel =
          streamType === 'app' ? 'App' : deriveDesktopLabelFromMetadata(mediaMetadata);

        // Check if existing media has meaningful content
        const hasMeaningfulContent =
          hasExistingMedia &&
          ((typeof existingMedia.text === 'string' && existingMedia.text.trim().length > 0) ||
            (typeof existingMedia.label === 'string' && existingMedia.label.trim().length > 0));

        let sanitizedExistingMedia: Record<string, unknown> | undefined;
        if (existingMedia && typeof existingMedia === 'object' && hasMeaningfulContent) {
          sanitizedExistingMedia = { ...existingMedia };
          if (
            sanitizedExistingMedia.metadata &&
            typeof sanitizedExistingMedia.metadata === 'object' &&
            sanitizedExistingMedia.metadata !== null
          ) {
            const metadata = {
              ...(sanitizedExistingMedia.metadata as Record<string, unknown>),
            };
            delete metadata.recordingPending;
            sanitizedExistingMedia.metadata = metadata;
          }
          // Ensure label is set
          if (!sanitizedExistingMedia.label || typeof sanitizedExistingMedia.label !== 'string') {
            sanitizedExistingMedia.label = entry.title ?? defaultLabel;
          }
        }

        if (!hasMeaningfulContent) {
          const statusMessage = 'Desktop stream ended.';
          const existingMetadata =
            existingMedia &&
            typeof existingMedia.metadata === 'object' &&
            existingMedia.metadata !== null
              ? (existingMedia.metadata as Record<string, unknown>)
              : {};

          if (streamType === 'app' || streamType === 'desktop') {
            sanitizedExistingMedia = {
              kind: 'image',
              path:
                typeof existingMedia?.path === 'string' && existingMedia.path.length > 0
                  ? existingMedia.path
                  : '',
              mimeType:
                typeof existingMedia?.mimeType === 'string' && existingMedia.mimeType.length > 0
                  ? existingMedia.mimeType
                  : 'image/jpeg',
              label: entry.title ?? defaultLabel,
              metadata: {
                ...existingMetadata,
                streamLabel: entry.title ?? defaultLabel,
                statusMessage,
              },
            };
          } else {
            sanitizedExistingMedia = {
              kind: 'text',
              text: statusMessage ?? 'Desktop recording unavailable for this stream.',
              label: entry.title ?? defaultLabel,
              format: 'plain',
              metadata: {
                ...existingMetadata,
                streamLabel: entry.title ?? defaultLabel,
              },
            };
          }
        }

        this.persistReplaySnapshot({
          agentId,
          sessionId,
          streamId,
          streamType,
          title,
          status: 'ended',
          statusMessage: 'Desktop stream ended.',
          existingMedia: sanitizedExistingMedia,
          timestampMs: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
          turnIndex,
        });
        continue;
      }

      // Handle other stream types (browser, image, video, etc.)
      const media = entry.media as Record<string, unknown> | null | undefined;
      const mediaPath =
        media &&
        (media.kind === 'image' || media.kind === 'video') &&
        typeof media.path === 'string'
          ? media.path
          : (entry.recording?.current?.src ?? entry.recordingPath ?? undefined);

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType,
        title,
        status: 'ended',
        statusMessage:
          status === 'error'
            ? `${title} stream encountered an error and was finalized automatically.`
            : `${title} stream ended without additional frames.`,
        existingMedia: media ?? undefined,
        timestampMs: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
        turnIndex,
        // Pass recordingInfo for visual streams
        recordingInfo: mediaPath ? { recordingPath: mediaPath } : undefined,
      });
    }
  }

  private async finalizeTerminalStream(
    agentId: string,
    sessionId: string,
    streamId: string,
    entry: any,
    backlog: string | undefined
  ): Promise<void> {
    const existingMediaRecord =
      entry.media && typeof entry.media === 'object'
        ? (entry.media as Record<string, unknown>)
        : null;

    const baseMetadata =
      existingMediaRecord &&
      typeof existingMediaRecord.metadata === 'object' &&
      existingMediaRecord.metadata !== null
        ? { ...(existingMediaRecord.metadata as Record<string, unknown>) }
        : {};

    const metadata = (entry.media as any)?.metadata ?? {};
    const terminalId =
      metadata.terminalSessionId || metadata.terminalStreamId || streamId.split(':').pop();
    const sanitizedTerminalId = terminalId
      ? StreamSnapshotService.sanitizeStreamId(terminalId)
      : null;

    const terminalMetadata: Record<string, unknown> = {
      ...baseMetadata,
      isTerminalStream: true,
      streamSubtype:
        typeof baseMetadata.streamSubtype === 'string'
          ? baseMetadata.streamSubtype
          : 'terminal_log',
    };

    if (terminalId) {
      terminalMetadata.terminalSessionId = terminalId;
    }
    if (sanitizedTerminalId) {
      terminalMetadata.terminalStreamId = sanitizedTerminalId;
    }

    let combinedMedia: Record<string, unknown> | null = null;
    const normalizedBacklog = backlog && backlog.trim().length > 0 ? backlog : undefined;

    if (normalizedBacklog) {
      const backlogAsset = await this.persistTerminalBacklogAsset(
        agentId,
        sessionId,
        streamId,
        normalizedBacklog
      );
      verboseLog(`🔍 [LiveStreamControllerService] backlogAsset for ${streamId}:`, backlogAsset);

      if (backlogAsset && backlogAsset.assetUri) {
        terminalMetadata.terminalBacklogPath = backlogAsset.assetUri;
      }
      const truncatedSnapshot = this.truncateTerminalBacklog(normalizedBacklog);
      terminalMetadata.terminalSnapshot = truncatedSnapshot;

      combinedMedia = {
        kind: 'text',
        text: truncatedSnapshot,
        label: entry.title ?? 'Terminal',
        format:
          typeof existingMediaRecord?.format === 'string'
            ? (existingMediaRecord.format as string)
            : 'ansi',
        metadata: terminalMetadata,
      };
    } else if (existingMediaRecord) {
      combinedMedia = {
        ...existingMediaRecord,
        metadata: terminalMetadata,
      };
    } else {
      combinedMedia = {
        kind: 'text',
        text: 'Terminal exited.',
        label: entry.title ?? 'Terminal',
        format: 'ansi',
        metadata: terminalMetadata,
      };
    }

    const metadataRecord =
      combinedMedia?.metadata && typeof combinedMedia.metadata === 'object'
        ? (combinedMedia.metadata as Record<string, unknown>)
        : null;
    verboseLog(`🔍 [LiveStreamControllerService] Final combined media metadata for ${streamId}:`, {
      hasTerminalBacklogPath: Boolean(metadataRecord?.terminalBacklogPath),
      terminalBacklogPath: metadataRecord?.terminalBacklogPath,
      metadataKeys: metadataRecord ? Object.keys(metadataRecord) : [],
    });

    this.persistReplaySnapshot({
      agentId,
      sessionId,
      streamId,
      streamType: 'terminal',
      title: entry.title ?? 'Terminal',
      status: 'ended',
      statusMessage: 'Terminal exited.',
      existingMedia: combinedMedia ?? undefined,
    });
  }

  // Old method - can be removed
  private async finalizeTerminalStreams_OLD(
    agentId: string,
    sessionId: string,
    terminalId: string | undefined,
    backlog: string
  ): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const trimmedTerminalId =
      terminalId && terminalId.trim().length > 0 ? terminalId.trim() : undefined;
    const sanitizedTerminalId = trimmedTerminalId
      ? StreamSnapshotService.sanitizeStreamId(trimmedTerminalId)
      : null;
    const entries = Object.entries(state).filter(([streamKey, entry]) => {
      if (entry.streamType !== 'terminal') {
        return false;
      }
      if (!terminalId) {
        return true;
      }

      const metadata = (entry.metadata as Record<string, unknown>) ?? {};
      const metaTerminalId =
        (metadata.terminalSessionId as string) ||
        ((metadata.terminal as Record<string, unknown>)?.['terminalSessionId'] as string) ||
        metadata.terminalStreamId;

      if (typeof metaTerminalId === 'string' && metaTerminalId.trim().length > 0) {
        return metaTerminalId.trim() === terminalId;
      }

      return streamKey.split(':').pop() === terminalId;
    });

    if (entries.length === 0) {
      const fallbackStreamId = sanitizedTerminalId || trimmedTerminalId || 'terminal';

      const terminalMetadata: Record<string, unknown> = {
        isTerminalStream: true,
        streamSubtype: 'terminal_log',
      };
      if (trimmedTerminalId) {
        terminalMetadata.terminalSessionId = trimmedTerminalId;
      }
      if (sanitizedTerminalId) {
        terminalMetadata.terminalStreamId = sanitizedTerminalId;
      }

      const fallbackText =
        backlog && backlog.trim().length > 0
          ? this.truncateTerminalBacklog(backlog)
          : 'Terminal exited.';
      const backlogAsset = fallbackText
        ? await this.persistTerminalBacklogAsset(agentId, sessionId, fallbackStreamId, backlog)
        : null;
      if (backlogAsset) {
        terminalMetadata.terminalBacklogPath = backlogAsset.assetUri;
      }

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId: fallbackStreamId,
        streamType: 'terminal',
        title: 'Terminal',
        status: 'ended',
        statusMessage: 'Terminal exited.',
        existingMedia: {
          kind: 'text',
          text: fallbackText,
          label: 'Terminal',
          format: 'ansi',
          metadata: terminalMetadata,
        } as Record<string, unknown>,
      });
      return;
    }

    const statusMessage = 'Terminal exited.';
    const normalizedBacklog = backlog && backlog.trim().length > 0 ? backlog : undefined;

    for (const [streamId, entry] of entries) {
      const existingMedia = entry.media;
      const existingMediaRecord =
        existingMedia && typeof existingMedia === 'object'
          ? (existingMedia as Record<string, unknown>)
          : null;

      const baseMetadata =
        existingMediaRecord &&
        typeof existingMediaRecord.metadata === 'object' &&
        existingMediaRecord.metadata !== null
          ? { ...(existingMediaRecord.metadata as Record<string, unknown>) }
          : {};

      const terminalMetadata: Record<string, unknown> = {
        ...baseMetadata,
        isTerminalStream: true,
        streamSubtype:
          typeof baseMetadata.streamSubtype === 'string'
            ? baseMetadata.streamSubtype
            : 'terminal_log',
      };
      if (trimmedTerminalId) {
        terminalMetadata.terminalSessionId = trimmedTerminalId;
      }
      if (sanitizedTerminalId) {
        terminalMetadata.terminalStreamId = sanitizedTerminalId;
      }

      let combinedMedia: Record<string, unknown> | null = null;
      let backlogAsset: { assetUri: string } | null = null;

      if (normalizedBacklog) {
        backlogAsset = await this.persistTerminalBacklogAsset(
          agentId,
          sessionId,
          streamId,
          normalizedBacklog
        );
        verboseLog(`🔍 [LiveStreamControllerService] backlogAsset for ${streamId}:`, backlogAsset);

        if (backlogAsset && backlogAsset.assetUri) {
          terminalMetadata.terminalBacklogPath = backlogAsset.assetUri;
        }

        combinedMedia = {
          kind: 'text',
          text: this.truncateTerminalBacklog(normalizedBacklog),
          label: entry.title ?? 'Terminal',
          format:
            typeof existingMediaRecord?.format === 'string'
              ? (existingMediaRecord.format as string)
              : 'ansi',
          metadata: terminalMetadata,
        };
      } else if (existingMediaRecord) {
        combinedMedia = {
          ...existingMediaRecord,
          metadata: terminalMetadata,
        };
      } else {
        combinedMedia = {
          kind: 'text',
          text: statusMessage,
          label: entry.title ?? 'Terminal',
          format: 'ansi',
          metadata: terminalMetadata,
        };
      }

      const metadataRecord =
        combinedMedia?.metadata && typeof combinedMedia.metadata === 'object'
          ? (combinedMedia.metadata as Record<string, unknown>)
          : null;
      verboseLog(
        `🔍 [LiveStreamControllerService] Final combined media metadata for ${streamId}:`,
        {
          hasTerminalBacklogPath: Boolean(metadataRecord?.terminalBacklogPath),
          terminalBacklogPath: metadataRecord?.terminalBacklogPath,
          metadataKeys: metadataRecord ? Object.keys(metadataRecord) : [],
        }
      );

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'terminal',
        title: entry.title ?? 'Terminal',
        status: 'ended',
        statusMessage,
        existingMedia: combinedMedia ?? undefined,
      });
    }
  }

  private truncateTerminalBacklog(content: string): string {
    if (!content) {
      return '';
    }
    if (content.length <= LiveStreamControllerService.MAX_TERMINAL_SNAPSHOT_CHARS) {
      return content;
    }
    return content.slice(-LiveStreamControllerService.MAX_TERMINAL_SNAPSHOT_CHARS);
  }

  private async persistTerminalBacklogAsset(
    agentId: string,
    sessionId: string,
    streamId: string,
    backlog: string
  ): Promise<{ assetUri: string }> {
    const trimmed = backlog?.trim();
    if (!trimmed) {
      return { assetUri: '' };
    }

    try {
      const sanitizedStream = StreamSnapshotService.sanitizeStreamId(streamId) || 'terminal';
      const relativeDir = path.join('terminal-assets');
      const directory = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, relativeDir],
        { ensureDirectory: true }
      );

      const fileName = `${sanitizedStream}.ansi`;
      const filePath = path.join(directory, fileName);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

      // Check if path exists as a directory and remove it (legacy cleanup)
      try {
        const stats = await fs.promises.stat(filePath);
        if (stats.isDirectory()) {
          console.warn(
            `⚠️ [LiveStreamControllerService] Removing directory at ${filePath} to write backlog file`
          );
          await fs.promises.rm(filePath, { recursive: true, force: true });
        }
      } catch (err) {
        // File doesn't exist, that's fine
      }

      await fs.promises.writeFile(filePath, backlog, 'utf-8');

      const assetUri = this.buildSessionAssetUri(agentId, sessionId, ['terminal-assets', fileName]);
      return { assetUri };
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to persist terminal backlog asset for ${streamId}:`,
        error
      );
      return { assetUri: '' };
    }
  }

  private buildSessionAssetUri(agentId: string, sessionId: string, segments: string[]): string {
    const encodedAgent = encodeURIComponent(agentId);
    const encodedSession = encodeURIComponent(sessionId);
    const encodedSegments = segments.map(segment =>
      encodeURIComponent(segment).replace(/%2F/gi, '/')
    );
    return `/session-assets/${encodedAgent}/${encodedSession}/${encodedSegments.join('/')}`;
  }

  private snapshotMediaToLiveMedia(media: any, title: string): LiveStreamMedia | null {
    if (!media || typeof media !== 'object') {
      return null;
    }

    if ((media.kind === 'video' || media.kind === 'image') && typeof media.path === 'string') {
      return {
        kind: media.kind,
        path: media.path,
        mimeType:
          typeof media.mimeType === 'string'
            ? media.mimeType
            : media.kind === 'video'
              ? 'video/mp4'
              : 'image/png',
        label:
          typeof media.label === 'string' && media.label.trim().length > 0 ? media.label : title,
        metadata:
          media.metadata && typeof media.metadata === 'object'
            ? (media.metadata as Record<string, unknown>)
            : null,
      } as LiveStreamMedia;
    }

    if (media.kind === 'text' && typeof media.text === 'string') {
      return {
        kind: 'text',
        text: media.text,
        label: typeof media.label === 'string' ? media.label : title,
        format: typeof media.format === 'string' ? media.format : 'plain',
        metadata:
          media.metadata && typeof media.metadata === 'object'
            ? (media.metadata as Record<string, unknown>)
            : null,
      } as LiveStreamMedia;
    }

    return null;
  }

  private resolveEventType(streamType: ReplayStreamType, status: StreamStatus): string {
    // Simple stream types - no granular event types needed
    if (
      streamType === 'browser' ||
      streamType === 'desktop' ||
      streamType === 'app' ||
      streamType === 'terminal'
    ) {
      return streamType;
    }
    // For other types (file, image, video, etc.), return as-is
    return streamType;
  }

  private buildStatusFrame(
    streamType: ReplayStreamType,
    title: string,
    status: StreamStatus,
    statusMessage: string | null
  ): string {
    if (streamType === 'terminal') {
      return '';
    }

    if (statusMessage && statusMessage.trim().length > 0) {
      return statusMessage;
    }

    switch (status) {
      case 'ended':
        return `${title} stream ended.`;
      case 'error':
        return `${title} stream encountered an error.`;
      default:
        return `${title} stream update.`;
    }
  }

  private resolveTurnIndex(agentId: string, sessionId: string, timestampMs: number): number | null {
    try {
      const conversationPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'conversation.jsonl'],
        { ensureDirectory: false }
      );

      if (!fs.existsSync(conversationPath)) {
        return null;
      }

      const stat = fs.statSync(conversationPath);
      const cacheKey = `${agentId}:${sessionId}`;
      let cache = this.turnCache.get(cacheKey);

      if (!cache || cache.mtime !== stat.mtimeMs) {
        const content = fs.readFileSync(conversationPath, 'utf-8');
        const lines = content.split(/\r?\n/).filter(Boolean);
        const turns: Array<{ timestamp: number }> = [];
        let fallbackTimestamp = 0;
        let lastTimestamp = Number.NEGATIVE_INFINITY;

        for (const line of lines) {
          try {
            const entry = JSON.parse(line) as { role?: string; timestamp?: string };
            if (entry.role !== 'user') {
              continue;
            }
            let numericTimestamp = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
            if (!Number.isFinite(numericTimestamp)) {
              if (Number.isFinite(lastTimestamp)) {
                numericTimestamp = lastTimestamp + 1;
              } else {
                numericTimestamp = fallbackTimestamp++;
              }
            }
            lastTimestamp = numericTimestamp;
            turns.push({ timestamp: numericTimestamp });
          } catch {
            continue;
          }
        }

        cache = { mtime: stat.mtimeMs, turns };
        this.turnCache.set(cacheKey, cache);
      }

      if (!cache || cache.turns.length === 0) {
        return null;
      }

      let candidateIndex = -1;
      for (let index = 0; index < cache.turns.length; index++) {
        const turn = cache.turns[index];
        if (turn.timestamp <= timestampMs) {
          candidateIndex = index;
        } else {
          break;
        }
      }

      if (candidateIndex < 0) {
        return 0;
      }
      return candidateIndex;
    } catch (error) {
      console.warn('⚠️ [LiveStreamControllerService] Failed to resolve turn index:', error);
      return null;
    }
  }

  private static normalizeReplayStreamType(streamType: ReplayStreamType): ReplayStreamType {
    // Exhaustive check - all LiveStreamType values must be handled
    switch (streamType) {
      case 'browser':
      case 'app':
      case 'desktop':
      case 'terminal':
      case 'file':
      case 'image':
      case 'video':
        return streamType;
      default: {
        // TypeScript will error if we miss any LiveStreamType value
        const _exhaustiveCheck: never = streamType;
        console.error(`[LiveStreamControllerService] Invalid streamType: ${_exhaustiveCheck}`);
        return 'file'; // Safe fallback
      }
    }
  }

  private resolveAgentIdForSession(
    sessionId: string,
    providedAgentId: string | undefined,
    storageManager: FileStorageManager
  ): string | null {
    if (providedAgentId && providedAgentId.trim().length > 0) {
      return providedAgentId.trim();
    }

    try {
      const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
      if (!fs.existsSync(agentsRoot)) {
        return null;
      }

      const entries = fs.readdirSync(agentsRoot).filter(entry => entry && !entry.startsWith('.'));
      for (const entry of entries) {
        const sessionPath = path.join(agentsRoot, entry, 'sessions', sessionId);
        if (fs.existsSync(sessionPath)) {
          return entry;
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to infer agent for session ${sessionId}:`,
        error
      );
    }

    return null;
  }

  private logPersistenceWarning(key: string, message: string): void {
    const now = Date.now();
    const lastLog = this.persistenceWarningTimestamps.get(key) ?? 0;
    if (now - lastLog < LiveStreamControllerService.PERSISTENCE_WARNING_THROTTLE_MS) {
      return;
    }
    this.persistenceWarningTimestamps.set(key, now);
    console.warn(message);
  }
}
