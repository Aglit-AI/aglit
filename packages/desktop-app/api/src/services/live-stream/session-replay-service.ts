import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { container, inject, injectable } from 'tsyringe';

import { buildReplaySnapshot } from '../../streams/replay-snapshot';
import type { BuildReplaySnapshotResult } from '../../streams/replay-snapshot';
import { BrowserService } from '../core/browser-service';
import { DesktopCapturerService } from '../core/desktop-capturer-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { TerminalService } from '../core/terminal-service';
import { DesktopService } from '../core/desktop-service';
import { LiveStreamStateService } from './live-stream-state-service';
import { LiveStreamBroadcaster } from './live-stream-broadcaster';
import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import { sanitizeStreamId } from '../../utils/stream-snapshot-utils';
import type { RemoteAccessService } from '../remote/remote-access-service';
import { notifyActiveSessionsChanged } from '../session/session-orchestrator-service';

type StreamStatus = 'running' | 'ended' | 'error';
type ReplayStreamType = 'browser' | 'app' | 'desktop' | 'terminal' | 'image_annotation' | 'other';

type RecordingAssetInfo = {
  recordingPath?: string;
  thumbnailPath?: string;
  durationMs?: number;
};

export interface SessionReplaySnapshotOptions {
  agentId: string;
  sessionId: string;
  streamId: string;
  streamType: ReplayStreamType;
  title: string;
  status?: StreamStatus;
  recordingPath?: string | null;
  thumbnailPath?: string | null;
  existingMedia?: Record<string, unknown> | null;
  statusMessage?: string | null;
  timestampMs?: number;
  recordingDurationMs?: number;
  turnIndex?: number | null;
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

@injectable()
export class SessionReplayService {
  private static readonly MAX_TERMINAL_SNAPSHOT_CHARS = 200_000;

  constructor(
    @inject(LiveStreamStateService)
    private readonly liveStreamStateService: LiveStreamStateService,
    @inject(LiveStreamBroadcaster)
    private readonly liveStreamBroadcaster: LiveStreamBroadcaster,
    @inject('StorageManager')
    private readonly storageManager: FileStorageManager
  ) {}

  private readonly turnCache = new Map<string, { mtime: number; turns: Array<{ timestamp: number }> }>();
  private readonly finalizedSessions = new Set<string>();
  private readonly placeholderPreparedSessions = new Set<string>();
  private readonly placeholderPreparationPromises = new Map<string, Promise<void>>();
  private readonly backgroundFinalizationJobs = new Map<string, Promise<void>>();

  persistReplaySnapshot(options: SessionReplaySnapshotOptions) {
    const {
      agentId,
      sessionId,
      streamId,
      streamType,
      title,
      status = 'ended',
      recordingPath,
      thumbnailPath,
      existingMedia,
      statusMessage,
      timestampMs,
      recordingDurationMs,
      turnIndex: turnIndexOverride,
    } = options;

    const normalizedStreamType = SessionReplayService.normalizeStreamType(streamType);
    const resolvedTimestamp = typeof timestampMs === 'number' ? timestampMs : Date.now();
    const resolvedTurnIndex =
      typeof turnIndexOverride === 'number'
        ? turnIndexOverride
        : this.resolveTurnIndex(agentId, sessionId, resolvedTimestamp);

    const recordingInfo =
      recordingPath || thumbnailPath
        ? {
            recordingPath: recordingPath ?? undefined,
            thumbnailPath: thumbnailPath ?? undefined,
          }
        : undefined;

    const snapshotResult = buildReplaySnapshot({
      streamType: normalizedStreamType,
      title,
      statusWithoutRecording: status,
      statusMessage: statusMessage ?? undefined,
      recordingInfo,
      existingMedia: existingMedia ?? undefined,
      timestampMs: resolvedTimestamp,
      recordingDurationMs,
      turnIndex: resolvedTurnIndex ?? undefined,
    });

    // Safeguard: Check if we're about to regress from video to text
    // Load current state to see what media kind exists
    const currentState = this.liveStreamStateService.loadState(agentId, sessionId);
    const currentSnapshot = currentState?.[streamId];
    const currentMediaKind = currentSnapshot?.media?.kind;
    const newMediaKind = snapshotResult.update.media?.kind;

    if (
      currentMediaKind === 'video' &&
      newMediaKind === 'text' &&
      !snapshotResult.update.media?.text?.includes('Unable to generate')
    ) {
      console.warn(
        `⚠️  [SessionReplayService] Preventing regression from video to text for ${streamId}. ` +
          `Current: ${currentMediaKind}, New: ${newMediaKind}. Preserving existing video.`
      );
      // Don't persist the text snapshot that would overwrite the video
      return snapshotResult;
    }

    this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...snapshotResult.update,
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
        `⚠️ [SessionReplayService] Failed to broadcast live stream snapshot for ${agentId}/${sessionId}/${streamId}:`,
        error
      );
    });

    if (agentId) {
      const remoteAccessService = this.tryResolveRemoteAccessService();
      if (remoteAccessService) {
        void remoteAccessService.forceFlushPendingMappings(agentId).catch(error => {
          console.debug(
            `ℹ️  [SessionReplayService] Pending remote mapping flush failed for ${agentId}:`,
            error instanceof Error ? error.message : error
          );
        });
      }
    }

    return snapshotResult;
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

    await this.liveStreamBroadcaster.publish(agentId, sessionId, event);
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
      console.warn('⚠️ [SessionReplayService] Failed to resolve turn index:', error);
      return null;
    }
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
        label: typeof media.label === 'string' && media.label.trim().length > 0 ? media.label : title,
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
    if (streamType === 'terminal') {
      return 'terminal_stream_stop';
    }

    const base =
      streamType === 'browser'
        ? 'browser_stream'
        : streamType === 'desktop'
          ? 'desktop_stream'
          : streamType === 'app'
            ? 'app_stream'
            : 'live_stream';

    if (status === 'ended') {
      return `${base}_end`;
    }
    if (status === 'error') {
      return `${base}_error`;
    }
    return `${base}_update`;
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
        `⚠️ [SessionReplayService] Unable to resolve agent for session ${sessionId}; skipping finalization`
      );
      return;
    }

    await this.preparePendingReplaySnapshots(resolvedAgentId, sessionId);

    this.scheduleBackgroundFinalization({
      sessionId,
      agentId: resolvedAgentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    });
  }

  private async preparePendingReplaySnapshots(agentId: string, sessionId: string): Promise<void> {
    const cacheKey = `${agentId}:${sessionId}`;
    if (this.placeholderPreparedSessions.has(cacheKey)) {
      return;
    }

    const existingPromise = this.placeholderPreparationPromises.get(cacheKey);
    if (existingPromise) {
      await existingPromise;
      return;
    }

    const preparation = (async () => {
      try {
        const state = this.liveStreamStateService.loadState(agentId, sessionId);
        let updated = false;

        for (const [streamId, entry] of Object.entries(state)) {
          if (!this.shouldMarkStreamPending(entry)) {
            continue;
          }

          this.markStreamRecordingPending(agentId, sessionId, streamId, entry);
          updated = true;
        }

        if (updated) {
          notifyActiveSessionsChanged();
        }
      } catch (error) {
        console.warn(
          `⚠️ [SessionReplayService] Failed to prepare pending replay snapshots for ${sessionId}:`,
          error
        );
      }
    })()
      .finally(() => {
        this.placeholderPreparationPromises.delete(cacheKey);
        this.placeholderPreparedSessions.add(cacheKey);
      });

    this.placeholderPreparationPromises.set(cacheKey, preparation);
    await preparation;
  }

  private shouldMarkStreamPending(entry: any): boolean {
    if (!entry || typeof entry !== 'object') {
      return false;
    }

    const streamType = typeof entry.streamType === 'string' ? entry.streamType : 'other';
    if (!['browser', 'app', 'desktop'].includes(streamType)) {
      return false;
    }

    const recordingInfo = entry.recording ?? null;
    const hasRecording =
      Boolean(recordingInfo?.current?.src) ||
      (entry.media &&
        typeof entry.media === 'object' &&
        entry.media.kind === 'video' &&
        entry.media.path);

    const metadata =
      entry.media && typeof entry.media === 'object'
        ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
        : null;

    const alreadyPending =
      recordingInfo?.pending === true ||
      (metadata && (metadata as Record<string, unknown>).recordingPending === true);

    return !hasRecording && !alreadyPending;
  }

  private markStreamRecordingPending(
    agentId: string,
    sessionId: string,
    streamId: string,
    entry: Record<string, any>
  ): void {
    const streamType =
      (typeof entry.streamType === 'string' ? entry.streamType : null) ?? 'desktop';
    const title =
      (typeof entry.title === 'string' && entry.title.trim().length > 0
        ? entry.title.trim()
        : undefined) ?? this.defaultTitleForStream(streamType);

    const existingMedia =
      entry.media && typeof entry.media === 'object'
        ? ({ ...entry.media } as LiveStreamMedia)
        : ({
            kind: 'text',
            label: title,
            text: 'Replay is still rendering. This view will refresh automatically once ready.',
            format: 'plain',
            metadata: {},
          } as LiveStreamMedia);

    const metadata =
      existingMedia && typeof (existingMedia as any).metadata === 'object'
        ? { ...((existingMedia as any).metadata as Record<string, unknown>) }
        : {};
    metadata.recordingPending = true;
    metadata.streamKind = (metadata.streamKind as string | undefined) ?? streamType;

    // Generate expected recording path so frontend can start polling it immediately
    const desktopService = container.resolve(DesktopService);
    const targetCategory = streamType === 'app' ? 'app' : 'desktop';
    const expectedRecordingPath = desktopService.generateExpectedRecordingPath(
      sessionId,
      agentId,
      streamId,
      targetCategory
    );
    metadata.recordingPath = expectedRecordingPath;

    (existingMedia as any).metadata = metadata;

    this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      streamType: streamType as 'browser' | 'app' | 'desktop',
      title,
      status: entry.status ?? 'ended',
      updatedAt: Date.now(),
      media: existingMedia,
      recording: {
        current: entry.recording?.current ?? null,
        history: entry.recording?.history ?? undefined,
        pending: true,
      },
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
          `⚠️ [SessionReplayService] Deferred session finalization failed for ${sessionId}:`,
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

    console.log(`🎬 [SessionReplayService] Starting deferred finalization for session: ${sessionId}`);

    if (browserService) {
      try {
        const recordingInfo = await browserService.finalizeSessionReplay(sessionId, agentId);
        await this.promoteBrowserStreamsToReplay(agentId, sessionId, recordingInfo);
      } catch (error) {
        console.warn(
          `⚠️ [SessionReplayService] Failed to finalize browser session ${sessionId}:`,
          error
        );
      }
    }

    try {
      await this.finalizeDesktopStreams(
        agentId,
        sessionId,
        storageManager,
        desktopCapturerService,
        desktopService
      );
    } catch (error) {
      console.warn(
        `⚠️ [SessionReplayService] Failed to finalize desktop session ${sessionId}:`,
        error
      );
    }

    if (terminalService) {
      try {
        const terminalIds = terminalService.getTerminalIdsFromStorage(agentId, sessionId);
        console.log(
          `🔍 [SessionReplayService] Found ${terminalIds.length} terminal(s) in storage for session ${sessionId}`
        );
        for (const terminalId of terminalIds) {
          try {
            const backlog = await terminalService.getTerminalBacklogSnapshot(
              terminalId,
              sessionId,
              agentId
            );
            await this.finalizeTerminalStreams(agentId, sessionId, terminalId, backlog);
          } catch (terminalError) {
            console.warn(
              `⚠️ [SessionReplayService] Failed to capture terminal backlog for ${terminalId}:`,
              terminalError
            );
          }
        }
      } catch (error) {
        console.warn(
          `⚠️ [SessionReplayService] Failed to capture terminal backlog for ${sessionId}:`,
          error
        );
      }
    }

    this.finalizeResidualStreams(agentId, sessionId);

    console.log(
      `🔔 [SessionReplayService] Session finalization complete, broadcasting updated state for ${sessionId}`
    );
    notifyActiveSessionsChanged();
  }

  private tryResolveRemoteAccessService(): RemoteAccessService | null {
    try {
      if (container.isRegistered('RemoteAccessService')) {
        return container.resolve<RemoteAccessService>('RemoteAccessService');
      }
    } catch (error) {
      console.debug(
        'ℹ️  [SessionReplayService] RemoteAccessService resolution failed:',
        error instanceof Error ? error.message : error
      );
    }
    return null;
  }

  private async promoteBrowserStreamsToReplay(
    agentId: string,
    sessionId: string,
    recordingInfo?: RecordingAssetInfo
  ): Promise<void> {
    const state = this.liveStreamStateService.loadState(agentId, sessionId);
    const entries = Object.entries(state).filter(([, entry]) => entry.streamType === 'browser');
    if (entries.length === 0) {
      return;
    }

    const statusMessage = 'App closed.';

    for (const [streamId, entry] of entries) {
      const baseTitle =
        (typeof entry?.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : undefined) ??
        (entry?.media && typeof entry.media?.label === 'string' && entry.media.label.trim().length > 0
          ? entry.media.label.trim()
          : undefined) ??
        'Browser';

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'browser',
        title: baseTitle,
        status: 'ended',
        statusMessage,
        recordingPath: recordingInfo?.recordingPath ?? null,
        thumbnailPath: recordingInfo?.thumbnailPath ?? null,
        existingMedia: entry.media,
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
          `⚠️ [SessionReplayService] Failed to stop desktop captures for ${sessionId}:`,
          error
        );
      }
    }

    const state = this.liveStreamStateService.loadState(agentId, sessionId);
    const entries = Object.entries(state).filter(([, entry]) => {
      const streamType = entry.streamType;
      return streamType === 'app' || streamType === 'desktop';
    });
    if (entries.length === 0) {
      return;
    }

    for (const [streamId, entry] of entries) {
      const entryStreamType =
        entry.streamType === 'app' || entry.streamType === 'desktop'
          ? (entry.streamType as 'app' | 'desktop')
          : 'desktop';
      const defaultLabel = entryStreamType === 'app' ? 'App Stream' : 'Desktop Stream';
      const statusMessage = 'Desktop stream ended.';
      const existingMedia = entry.media as Record<string, unknown> | null | undefined;

      // Generate video from saved frames using desktopService
      let recordingInfo: RecordingAssetInfo | null = null;
      if (desktopService) {
        // Idempotency check: skip if recording already exists
        const existingRecording = entry.recording?.current;
        const existingRecordingSrc =
          existingRecording && typeof existingRecording === 'object'
            ? (existingRecording as { src?: string | null }).src
            : undefined;
        const hasVideoRecording =
          typeof existingRecordingSrc === 'string' &&
          existingRecordingSrc.trim().length > 0 &&
          this.isVideoRecordingAsset(existingRecordingSrc);

        if (hasVideoRecording) {
          console.log(
            `⏭️  [SessionReplayService] Skipping video generation for ${streamId} - recording already exists: ${existingRecording.src}`
          );
          recordingInfo = {
            recordingPath: existingRecording.src,
            thumbnailPath:
              'thumbnail' in existingRecording && typeof existingRecording.thumbnail === 'string'
                ? existingRecording.thumbnail
                : undefined,
            durationMs:
              'durationMs' in existingRecording && typeof existingRecording.durationMs === 'number'
                ? existingRecording.durationMs
                : undefined,
          };
        } else {
          const lastFramePath = this.resolveDesktopMediaLocalPath(
            storageManager,
            agentId,
            sessionId,
            existingMedia,
            streamId
          );
          if (!lastFramePath || !fs.existsSync(lastFramePath)) {
            console.warn(
              `⚠️ [SessionReplayService] No local frame available for ${streamId}; skipping replay synthesis`
            );
          } else {
            try {
              console.log(
                `🎥 [SessionReplayService] Generating video recording for ${streamId} from frame: ${lastFramePath}`
              );

              // Extract expected filename from metadata if it was pre-generated
              const expectedRecordingPath =
                existingMedia?.metadata &&
                typeof (existingMedia.metadata as Record<string, unknown>).recordingPath === 'string'
                  ? ((existingMedia.metadata as Record<string, unknown>).recordingPath as string)
                  : null;
              let expectedFilename = expectedRecordingPath
                ? decodeURIComponent(expectedRecordingPath.split('/').pop() ?? '')
                : undefined;

              // Ensure video filename has .mp4 extension when synthesizing from frames
              // If the existing filename has an image extension (.jpg, .png, etc.), replace it with .mp4
              if (expectedFilename && /\.(jpg|jpeg|png|webp)$/i.test(expectedFilename)) {
                expectedFilename = expectedFilename.replace(/\.(jpg|jpeg|png|webp)$/i, '.mp4');
              }

              recordingInfo = await desktopService.ensureDesktopRecordingAssetsFromImage(
                sessionId,
                agentId,
                streamId,
                lastFramePath,
                {
                  maxWidth: entryStreamType === 'app' ? 2048 : 1920,
                  fps: entryStreamType === 'app' ? 10 : 6,
                  preset: entryStreamType === 'app' ? 'faster' : 'veryfast',
                  targetCategory: entryStreamType === 'app' ? 'app' : 'desktop',
                  videoFilename: expectedFilename,
                }
              );
              if (recordingInfo?.recordingPath) {
                console.log(
                  `✅ [SessionReplayService] Video generated successfully for ${streamId}: ${recordingInfo.recordingPath} (${recordingInfo.durationMs}ms)`
                );
              } else {
                console.warn(
                  `⚠️ [SessionReplayService] Video generation returned no recording path for ${streamId}`
                );
              }
            } catch (error) {
              console.warn(
                `⚠️ [SessionReplayService] Failed to finalize desktop recording for ${streamId}:`,
                error
              );
            }
          }
        }
      }

      const hasRecordingAsset =
        Boolean(recordingInfo?.recordingPath && recordingInfo.recordingPath.trim().length > 0) ||
        Boolean(recordingInfo?.thumbnailPath && recordingInfo.thumbnailPath.trim().length > 0);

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

      if (!hasRecordingAsset && !hasExistingMedia) {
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

      if (
        sanitizedExistingMedia &&
        typeof (sanitizedExistingMedia as any).metadata === 'object' &&
        (sanitizedExistingMedia as any).metadata !== null
      ) {
        delete (sanitizedExistingMedia as any).metadata.recordingPending;
      }

      const timestampMs =
        recordingInfo && recordingInfo.recordingPath
          ? Date.now()
          : typeof entry.updatedAt === 'number'
            ? entry.updatedAt
            : Date.now(); // When no recording is synthesized we preserve the stream's last update time.

      if (recordingInfo?.recordingPath) {
        console.log(
          `📤 [SessionReplayService] Promoting video recording for ${streamId} with kind=video`
        );
        this.liveStreamStateService.promoteRecordingAsset(agentId, sessionId, streamId, {
          recordingPath: recordingInfo.recordingPath,
          thumbnailPath: recordingInfo.thumbnailPath ?? undefined,
          durationMs: recordingInfo.durationMs,
        });
      }

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: entryStreamType,
        title: entry.title ?? defaultLabel,
        status: 'ended',
        statusMessage,
        recordingPath: recordingInfo?.recordingPath ?? null,
        thumbnailPath: recordingInfo?.thumbnailPath ?? null,
        existingMedia: sanitizedExistingMedia,
        timestampMs,
        recordingDurationMs: recordingInfo?.durationMs,
      });
    }
  }

  private isVideoRecordingAsset(value: string | null | undefined): boolean {
    if (!value || typeof value !== 'string') {
      return false;
    }

    const normalized = value.trim();
    if (!normalized) {
      return false;
    }

    const lower = normalized.toLowerCase();
    const valueWithoutParams = lower.split(/[?#]/)[0];
    const extension = path.extname(valueWithoutParams);
    const videoExtensions = ['.mp4', '.mov', '.webm', '.m4v', '.mpg', '.mpeg', '.avi', '.mkv'];

    if (extension && videoExtensions.includes(extension)) {
      return true;
    }

    return false;
  }

  private finalizeResidualStreams(agentId: string, sessionId: string): void {
    const state = this.liveStreamStateService.loadState(agentId, sessionId);

    for (const [streamId, entry] of Object.entries(state)) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const status = typeof entry.status === 'string' ? (entry.status as StreamStatus) : 'running';
      if (status === 'ended') {
        continue;
      }

      const streamType: ReplayStreamType =
        entry.streamType === 'browser' ||
        entry.streamType === 'app' ||
        entry.streamType === 'desktop' ||
        entry.streamType === 'terminal' ||
        entry.streamType === 'image_annotation'
          ? (entry.streamType as ReplayStreamType)
          : 'other';

      const title =
        typeof entry.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : this.defaultTitleForStream(streamType);

      const recordingPath =
        typeof entry.recordingPath === 'string' && entry.recordingPath.trim().length > 0
          ? entry.recordingPath
          : typeof entry.recording?.current?.src === 'string'
            ? entry.recording.current.src
            : null;

      const thumbnailPath =
        typeof entry.thumbnailPath === 'string' && entry.thumbnailPath.trim().length > 0
          ? entry.thumbnailPath
          : typeof entry.recording?.current?.thumbnail === 'string'
            ? entry.recording.current.thumbnail
            : null;

      const recordingDurationMs =
        typeof entry.recording?.current?.durationMs === 'number'
          ? entry.recording.current.durationMs
          : undefined;

      const turnIndex =
        typeof entry.recording?.current?.turnIndex === 'number'
          ? entry.recording.current.turnIndex
          : undefined;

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
        recordingPath: recordingPath ?? null,
        thumbnailPath: thumbnailPath ?? null,
        existingMedia: (entry.media as Record<string, unknown> | null | undefined) ?? undefined,
        timestampMs: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
        recordingDurationMs,
        turnIndex,
      });
    }
  }

  private async finalizeTerminalStreams(
    agentId: string,
    sessionId: string,
    terminalId: string | undefined,
    backlog: string
  ): Promise<void> {
    const state = this.liveStreamStateService.loadState(agentId, sessionId);
    const trimmedTerminalId =
      terminalId && terminalId.trim().length > 0 ? terminalId.trim() : undefined;
    const sanitizedTerminalId = trimmedTerminalId ? sanitizeStreamId(trimmedTerminalId) : null;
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
      } else if (existingMediaRecord && existingMediaRecord.kind === 'text') {
        const existingText =
          typeof existingMediaRecord.text === 'string'
            ? (existingMediaRecord.text as string)
            : '';
        combinedMedia = {
          kind: 'text',
          text: existingText || statusMessage,
          label: entry.title ?? 'Terminal',
          format:
            typeof existingMediaRecord.format === 'string'
              ? (existingMediaRecord.format as string)
              : 'ansi',
          metadata: terminalMetadata,
        };
      } else if (existingMediaRecord) {
        const existingMetadata =
          existingMediaRecord.metadata && typeof existingMediaRecord.metadata === 'object'
            ? (existingMediaRecord.metadata as Record<string, unknown>)
            : {};
        combinedMedia = {
          ...existingMediaRecord,
          metadata: {
            ...existingMetadata,
            ...terminalMetadata,
          },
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

      if (backlogAsset) {
        terminalMetadata.terminalBacklogPath = backlogAsset.assetUri;
      }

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
    if (content.length <= SessionReplayService.MAX_TERMINAL_SNAPSHOT_CHARS) {
      return content;
    }
    return content.slice(-SessionReplayService.MAX_TERMINAL_SNAPSHOT_CHARS);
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
      const sanitizedStream = sanitizeStreamId(streamId) || 'terminal';
      const relativeDir = path.join('terminal-assets');
      const directory = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, relativeDir],
        { ensureDirectory: true }
      );

      const fileName = `${sanitizedStream}.ansi`;
      const filePath = path.join(directory, fileName);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, backlog, 'utf-8');

      const assetUri = this.buildSessionAssetUri(agentId, sessionId, [
        'terminal-assets',
        fileName,
      ]);
      return { assetUri };
    } catch (error) {
      console.warn(
        `⚠️ [SessionReplayService] Failed to persist terminal backlog asset for ${streamId}:`,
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

  private resolveDesktopMediaLocalPath(
    storageManager: FileStorageManager,
    agentId: string,
    sessionId: string,
    media: Record<string, unknown> | null | undefined,
    streamId?: string
  ): string | null {
    if (!media || typeof media !== 'object') {
      return null;
    }

    const metadata =
      media.metadata && typeof media.metadata === 'object'
        ? (media.metadata as Record<string, unknown>)
        : null;

    const resolveCandidatePath = (input?: unknown): string | null => {
      if (typeof input !== 'string') {
        return null;
      }
      const raw = input.trim();
      if (!raw) {
        return null;
      }

      const normalizeSessionAsset = (agentSegment: string, sessionSegment: string, rest: string[]): string => {
        const decodedAgent = decodeURIComponent(agentSegment);
        const decodedSession = decodeURIComponent(sessionSegment);
        const decodedRest = rest.map(segment => decodeURIComponent(segment));
        return storageManager.getFullFilePath(
          ['agents', decodedAgent, 'sessions', decodedSession, ...decodedRest],
          { ensureParent: false }
        );
      };

      if (raw.startsWith('file://')) {
        try {
          const hostPath = fileURLToPath(raw);
          return hostPath;
        } catch {
          return null;
        }
      }

      if (raw.startsWith('aglit-session://')) {
        const relative = raw.replace('aglit-session://', '');
        const segments = relative.split('/').filter(Boolean).map(segment => decodeURIComponent(segment));
        return storageManager.getFullFilePath(segments, { ensureParent: false });
      }

      if (raw.startsWith('/session-assets/')) {
        const parts = raw.split('/').filter(Boolean);
        if (parts.length >= 3) {
          const [, agentSegment, sessionSegment, ...rest] = parts;
          if (agentSegment && sessionSegment && rest.length > 0) {
            return normalizeSessionAsset(agentSegment, sessionSegment, rest);
          }
        }
        return null;
      }

      if (raw === '~') {
        return os.homedir();
      }
      if (raw.startsWith('~/')) {
        return path.join(os.homedir(), raw.slice(2));
      }

      if (path.isAbsolute(raw)) {
        return raw;
      }

      return null;
    };

    const preferHostPaths: Array<string | undefined> = [
      typeof metadata?.localPath === 'string' ? (metadata.localPath as string) : undefined,
      typeof metadata?.previewFrameLocalPath === 'string'
        ? (metadata.previewFrameLocalPath as string)
        : undefined,
      typeof metadata?.hostPath === 'string' ? (metadata.hostPath as string) : undefined,
      typeof metadata?.assetPath === 'string' ? (metadata.assetPath as string) : undefined,
      typeof metadata?.sharedPath === 'string' ? (metadata.sharedPath as string) : undefined,
      typeof metadata?.frameLocalPath === 'string' ? (metadata.frameLocalPath as string) : undefined,
      typeof metadata?.recordingLocalPath === 'string'
        ? (metadata.recordingLocalPath as string)
        : undefined,
    ];

    for (const candidate of preferHostPaths) {
      const resolved = resolveCandidatePath(candidate);
      if (resolved && fs.existsSync(resolved)) {
        return resolved;
      }
    }

    const assetCandidates: Array<string | undefined> = [
      typeof media.path === 'string' ? (media.path as string) : undefined,
      typeof metadata?.sessionAssetUri === 'string' ? (metadata.sessionAssetUri as string) : undefined,
      typeof metadata?.previewFramePath === 'string' ? (metadata.previewFramePath as string) : undefined,
      typeof metadata?.recordingPath === 'string' ? (metadata.recordingPath as string) : undefined,
      typeof metadata?.previewFrameSharedPath === 'string'
        ? (metadata.previewFrameSharedPath as string)
        : undefined,
      typeof metadata?.recordingAssetUri === 'string'
        ? (metadata.recordingAssetUri as string)
        : undefined,
      typeof metadata?.previewFrameAssetUri === 'string'
        ? (metadata.previewFrameAssetUri as string)
        : undefined,
    ];

    for (const candidate of assetCandidates) {
      const resolved = resolveCandidatePath(candidate);
      if (resolved && fs.existsSync(resolved)) {
        return resolved;
      }
    }

    const metadataStreamId =
      typeof metadata?.streamId === 'string' && metadata.streamId.trim().length > 0
        ? metadata.streamId.trim()
        : null;
    const sanitizedStreamId =
      (typeof metadata?.streamSanitizedId === 'string' && metadata.streamSanitizedId.trim().length > 0
        ? metadata.streamSanitizedId.trim()
        : null) ||
      (metadataStreamId ? sanitizeStreamId(metadataStreamId) : null) ||
      (streamId ? sanitizeStreamId(streamId) : null);

    if (sanitizedStreamId) {
      const framesDir = storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
        { ensureParent: false }
      );
      try {
        const frameFiles = fs
          .readdirSync(framesDir, { withFileTypes: true })
          .filter(entry => entry.isFile())
          .map(entry => entry.name)
          .filter(name => /^frame-\d+\.(png|jpe?g)$/i.test(name))
          .sort();
        const latest = frameFiles.length > 0 ? frameFiles[frameFiles.length - 1] : undefined;
        if (latest) {
          const fullPath = path.join(framesDir, latest);
          if (fs.existsSync(fullPath)) {
            return fullPath;
          }
        }
      } catch {
        // ignore lookup failures
      }
    }

    return null;
  }

  private static normalizeStreamType(streamType: ReplayStreamType): ReplayStreamType {
    switch (streamType) {
      case 'browser':
      case 'app':
      case 'desktop':
      case 'terminal':
      case 'image_annotation':
      case 'other':
        return streamType;
      default:
        return 'other';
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
        `⚠️ [SessionReplayService] Failed to infer agent for session ${sessionId}:`,
        error
      );
    }

    return null;
  }

}
