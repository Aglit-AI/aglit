import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { spawn, ChildProcess } from 'child_process';

import { container, inject, injectable } from 'tsyringe';

import { buildReplaySnapshot } from '../../streams/replay-snapshot';
import type { BuildReplaySnapshotResult } from '../../streams/replay-snapshot';
import { BrowserService } from '../core/browser-service';
import { DesktopCapturerService } from '../core/desktop-capturer-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { TerminalService } from '../core/terminal-service';
import { DesktopService } from '../tool/first-party-providers/desktop/desktop-service';
import { LiveStreamStateService } from './live-stream-state-service';
import { LiveStreamBroadcaster } from './live-stream-broadcaster';
import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import { sanitizeStreamId } from '../../utils/stream-snapshot-utils';
import type { RemoteAccessService } from '../remote/remote-access-service';

type StreamStatus = 'running' | 'ended' | 'error';
type ReplayStreamType = 'browser' | 'app' | 'desktop' | 'terminal' | 'annotation' | 'other';

interface StreamRecorder {
  streamId: string;
  agentId: string;
  sessionId: string;
  ffmpegProcess: ChildProcess;
  outputPath: string;
  thumbnailPath: string;
  frameCount: number;
  startTime: number;
  lastFrameTime: number;
  fps: number;
  lastFrameBuffer?: Buffer; // Cache last frame for thumbnail generation
}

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
  private activeRecorders: Map<string, StreamRecorder> = new Map();

  constructor(
    @inject(LiveStreamStateService)
    private readonly liveStreamStateService: LiveStreamStateService,
    @inject(LiveStreamBroadcaster)
    private readonly liveStreamBroadcaster: LiveStreamBroadcaster,
    @inject('StorageManager')
    private readonly storageManager: FileStorageManager
  ) {}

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
    } = options;

    const normalizedStreamType = SessionReplayService.normalizeStreamType(streamType);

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
      timestampMs,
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

  private snapshotMediaToLiveMedia(media: any, title: string): LiveStreamMedia | null {
    if (!media || typeof media !== 'object') {
      return null;
    }

    if ((media.kind === 'video' || media.kind === 'image') && typeof media.path === 'string') {
      return {
        kind: media.kind,
        src: media.path,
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

    if (browserService) {
      try {
        const recordingInfo = await browserService.finalizeSessionReplay(
          sessionId,
          resolvedAgentId
        );
        await this.promoteBrowserStreamsToReplay(resolvedAgentId, sessionId, recordingInfo);
      } catch (error) {
        console.warn(
          `⚠️ [SessionReplayService] Failed to finalize browser session ${sessionId}:`,
          error
        );
      }
    }

    try {
      await this.finalizeDesktopStreams(
        resolvedAgentId,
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
        const terminalIds = terminalService.getTerminalIds(sessionId);
        for (const terminalId of terminalIds) {
          try {
            const backlog = await terminalService.getTerminalBacklogSnapshot(
              terminalId,
              sessionId,
              resolvedAgentId
            );
            await this.finalizeTerminalStreams(
              resolvedAgentId,
              sessionId,
              terminalId,
              backlog
            );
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
    recordingInfo?: { recordingPath?: string; thumbnailPath?: string }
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

    // Stop all active recordings for this session
    const recordingResults = await this.stopAllRecordingsForSession(agentId, sessionId);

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

      // Check if we have a recording from continuous recording
      let recordingInfo: { recordingPath?: string; thumbnailPath?: string } | null =
        recordingResults.get(streamId) ?? null;

      // Fallback to old method if no continuous recording was made
      if (!recordingInfo && desktopService) {
        const lastFramePath = this.resolveDesktopMediaLocalPath(
          storageManager,
          agentId,
          sessionId,
          existingMedia
        );
        try {
          recordingInfo = await desktopService.ensureDesktopRecordingAssetsFromImage(
            sessionId,
            agentId,
            streamId,
            lastFramePath
          );
        } catch (error) {
          console.warn(
            `⚠️ [SessionReplayService] Failed to finalize desktop recording for ${streamId}:`,
            error
          );
        }
      }

      const hasRecordingAsset =
        Boolean(recordingInfo?.recordingPath && recordingInfo.recordingPath.trim().length > 0) ||
        Boolean(recordingInfo?.thumbnailPath && recordingInfo.thumbnailPath.trim().length > 0);

      const mediaKind =
        existingMedia && typeof existingMedia.kind === 'string'
          ? (existingMedia.kind as string)
          : null;
      const mediaPath =
        existingMedia && typeof existingMedia.path === 'string'
          ? (existingMedia.path as string)
          : null;
      const hasMediaAsset =
        Boolean(mediaKind && mediaKind !== 'text' && mediaPath && mediaPath.trim().length > 0);

      if (!hasRecordingAsset && !hasMediaAsset) {
        console.debug(
          `ℹ️  [SessionReplayService] Skipping snapshot for ${streamId}; no recording or media asset available`
        );
        continue;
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
        existingMedia,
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
      const fallbackStreamId = sanitizedTerminalId
        ? `${sessionId}:terminal_${sanitizedTerminalId}`
        : `${sessionId}:terminal`;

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
        backlog && backlog.trim().length > 0 ? backlog : 'Terminal exited.';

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

      if (normalizedBacklog) {
        combinedMedia = {
          kind: 'text',
          text: normalizedBacklog,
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

  private resolveDesktopMediaLocalPath(
    storageManager: FileStorageManager,
    agentId: string,
    sessionId: string,
    media: Record<string, unknown> | null | undefined
  ): string | null {
    if (!media || typeof media !== 'object') {
      return null;
    }

    const metadata =
      media.metadata && typeof media.metadata === 'object'
        ? (media.metadata as Record<string, unknown>)
        : null;

    const localPath = metadata && typeof metadata.localPath === 'string' ? metadata.localPath : null;
    if (localPath && fs.existsSync(localPath)) {
      return localPath;
    }

    const candidatePaths: (string | undefined)[] = [];

    if (typeof media.path === 'string') {
      candidatePaths.push(media.path);
    }
    if (metadata && typeof metadata.sessionAssetUri === 'string') {
      candidatePaths.push(metadata.sessionAssetUri as string);
    }

    for (const candidate of candidatePaths) {
      if (!candidate) {
        continue;
      }
      if (candidate.startsWith('file://')) {
        try {
          const hostPath = fileURLToPath(candidate);
          if (fs.existsSync(hostPath)) {
            return hostPath;
          }
        } catch {
          // ignore conversion errors
        }
        continue;
      }

      if (candidate.startsWith('aglit-session://')) {
        const relative = candidate.replace('aglit-session://', '');
        const segments = relative.split('/').filter(Boolean);
        const fullPath = storageManager.getFullFilePath(segments, { ensureParent: false });
        if (fs.existsSync(fullPath)) {
          return fullPath;
        }
        continue;
      }

      if (candidate.startsWith('/session-assets/')) {
        const [, , encodedAgent, encodedSession, ...rest] = candidate.split('/');
        if (encodedAgent && encodedSession && rest.length > 0) {
          const decodedAgent = decodeURIComponent(encodedAgent);
          const decodedSession = decodeURIComponent(encodedSession);
          const fullPath = storageManager.getFullFilePath(
            ['agents', decodedAgent, 'sessions', decodedSession, ...rest],
            { ensureParent: false }
          );
          if (fs.existsSync(fullPath)) {
            return fullPath;
          }
        }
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
      case 'annotation':
      case 'other':
        return streamType;
      default:
        return 'other';
    }
  }

  /**
   * Start recording a stream to video
   */
  async startStreamRecording(
    streamId: string,
    agentId: string,
    sessionId: string,
    options?: {
      fps?: number;
      maxWidth?: number;
    }
  ): Promise<boolean> {
    const recorderId = `${agentId}:${sessionId}:${streamId}`;

    if (this.activeRecorders.has(recorderId)) {
      console.log(`⚠️ [SessionReplayService] Recording already active for ${streamId}`);
      return false;
    }

    const fps = Math.min(Math.max(options?.fps ?? 10, 1), 30);
    const maxWidth = Math.max(options?.maxWidth ?? 1280, 320);

    const sessionPath = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'live-streams'],
      { ensureParent: false }
    );

    // Ensure the live-streams directory exists
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    const sanitized = streamId.replace(/[^a-zA-Z0-9-_]/g, '_');
    const timestamp = Date.now();
    const outputPath = path.join(sessionPath, `${sanitized}-${timestamp}.mp4`);
    const thumbnailPath = path.join(sessionPath, `${sanitized}-${timestamp}.png`);

    try {
      // Start ffmpeg process that reads frames from stdin
      // Optimized for SPEED over quality - recordings are for reference only
      const ffmpegProcess = spawn('ffmpeg', [
        '-y', // Overwrite output file
        '-f', 'image2pipe', // Read images from pipe
        '-framerate', String(fps), // Input framerate
        '-i', '-', // Read from stdin
        '-vf', `scale='min(${maxWidth},iw)':-2,setsar=1`, // Scale filter
        '-c:v', 'libx264', // H.264 codec
        '-preset', 'ultrafast', // Fast encoding preset
        '-tune', 'zerolatency', // Optimize for low latency encoding
        '-crf', '32', // Lower quality for faster encoding (18=high quality, 32=low quality, faster)
        '-g', '60', // Keyframe every 60 frames (reduces encoding complexity)
        '-threads', '4', // Use 4 threads for encoding
        '-pix_fmt', 'yuv420p', // Pixel format
        '-movflags', '+faststart', // Enable streaming
        outputPath
      ]);

      let errorOutput = '';

      ffmpegProcess.stderr?.on('data', (data) => {
        errorOutput += data.toString();
      });

      ffmpegProcess.on('error', (error) => {
        console.warn(`⚠️ [SessionReplayService] FFmpeg process error for ${streamId}:`, error);
      });

      ffmpegProcess.on('exit', (code) => {
        if (code !== 0) {
          console.warn(
            `⚠️ [SessionReplayService] FFmpeg exited with code ${code} for ${streamId}:`,
            errorOutput.slice(-500)
          );
        }
        this.activeRecorders.delete(recorderId);
      });

      const recorder: StreamRecorder = {
        streamId,
        agentId,
        sessionId,
        ffmpegProcess,
        outputPath,
        thumbnailPath,
        frameCount: 0,
        startTime: Date.now(),
        lastFrameTime: Date.now(),
        fps,
      };

      this.activeRecorders.set(recorderId, recorder);
      console.log(`🎥 [SessionReplayService] Started recording for ${streamId} -> ${outputPath}`);
      return true;
    } catch (error) {
      console.warn(`⚠️ [SessionReplayService] Failed to start recording for ${streamId}:`, error);
      return false;
    }
  }

  /**
   * Feed a frame to the active recording
   */
  async feedFrameToRecording(
    streamId: string,
    agentId: string,
    sessionId: string,
    frameData: string, // base64 or data URI
    format?: string
  ): Promise<boolean> {
    const recorderId = `${agentId}:${sessionId}:${streamId}`;
    const recorder = this.activeRecorders.get(recorderId);

    if (!recorder) {
      return false;
    }

    try {
      // Extract base64 data from data URI if needed
      let base64Data = frameData;
      if (frameData.startsWith('data:')) {
        const match = frameData.match(/^data:image\/[^;]+;base64,(.+)$/);
        if (match) {
          base64Data = match[1];
        }
      }

      // Convert base64 to buffer
      const frameBuffer = Buffer.from(base64Data, 'base64');

      // Write frame to ffmpeg stdin
      if (recorder.ffmpegProcess.stdin && !recorder.ffmpegProcess.stdin.destroyed) {
        const written = recorder.ffmpegProcess.stdin.write(frameBuffer);

        if (!written) {
          // Back pressure - skip this frame to avoid memory leak
          // Recording quality is not critical, live stream is what matters
          console.log(`⚠️ [SessionReplayService] Skipping frame due to backpressure: ${streamId}`);
          return false;
        }

        recorder.frameCount++;
        recorder.lastFrameTime = Date.now();

        // Cache last frame buffer (will be saved as thumbnail when recording stops)
        recorder.lastFrameBuffer = frameBuffer;

        // Save thumbnail periodically to have a fallback if process crashes
        // Only update every 30 frames to reduce I/O overhead
        if (recorder.frameCount === 1 || recorder.frameCount % 30 === 0) {
          try {
            await fs.promises.writeFile(recorder.thumbnailPath, frameBuffer);
          } catch (thumbnailError) {
            console.warn(
              `⚠️ [SessionReplayService] Failed to save thumbnail for ${streamId}:`,
              thumbnailError
            );
          }
        }

        return true;
      }

      return false;
    } catch (error) {
      console.warn(`⚠️ [SessionReplayService] Failed to feed frame to ${streamId}:`, error);
      return false;
    }
  }

  /**
   * Stop recording and finalize the video
   */
  async stopStreamRecording(
    streamId: string,
    agentId: string,
    sessionId: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string } | null> {
    const recorderId = `${agentId}:${sessionId}:${streamId}`;
    const recorder = this.activeRecorders.get(recorderId);

    if (!recorder) {
      console.log(`⚠️ [SessionReplayService] No active recording for ${streamId}`);
      return null;
    }

    try {
      // Check if we have any frames to encode
      if (recorder.frameCount === 0) {
        console.warn(
          `⚠️ [SessionReplayService] No frames recorded for ${streamId}, skipping encoding`
        );
        // Kill ffmpeg since there's no data to encode
        if (!recorder.ffmpegProcess.killed) {
          recorder.ffmpegProcess.kill('SIGTERM');
        }
        this.activeRecorders.delete(recorderId);
        return null;
      }

      // Set up exit handler BEFORE closing stdin to avoid race condition
      const exitPromise = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          console.warn(
            `⚠️ [SessionReplayService] FFmpeg encoding timeout for ${streamId} after 30s, killing process`
          );
          if (!recorder.ffmpegProcess.killed) {
            recorder.ffmpegProcess.kill('SIGKILL');
          }
          reject(new Error('FFmpeg encoding timeout'));
        }, 30000); // 30 second timeout

        recorder.ffmpegProcess.once('exit', (code) => {
          clearTimeout(timeout);
          if (code === 0 || code === null) {
            resolve();
          } else {
            // Don't fail on non-zero exit if we have output files
            if (fs.existsSync(recorder.outputPath) || fs.existsSync(recorder.thumbnailPath)) {
              console.warn(
                `⚠️ [SessionReplayService] FFmpeg exited with code ${code} for ${streamId}, but output files exist`
              );
              resolve();
            } else {
              reject(new Error(`FFmpeg exited with code ${code}`));
            }
          }
        });
      });

      // Now close stdin to signal end of input
      if (recorder.ffmpegProcess.stdin && !recorder.ffmpegProcess.stdin.destroyed) {
        recorder.ffmpegProcess.stdin.end();
      }

      // Wait for ffmpeg to finish encoding
      await exitPromise;

      // Save the last frame as the final thumbnail (ensures thumbnail is from last frame, not first)
      if (recorder.lastFrameBuffer) {
        try {
          await fs.promises.writeFile(recorder.thumbnailPath, recorder.lastFrameBuffer);
          console.log(`🖼️  [SessionReplayService] Saved last frame as thumbnail for ${streamId}`);
        } catch (thumbnailError) {
          console.warn(
            `⚠️ [SessionReplayService] Failed to save final thumbnail for ${streamId}:`,
            thumbnailError
          );
        }
      }

      const duration = (Date.now() - recorder.startTime) / 1000;
      console.log(
        `✅ [SessionReplayService] Stopped recording for ${streamId}: ${recorder.frameCount} frames, ${duration.toFixed(1)}s`
      );

      // Generate session asset URIs
      const recordingPath = fs.existsSync(recorder.outputPath)
        ? `aglit-session://agents/${agentId}/sessions/${sessionId}/live-streams/${path.basename(recorder.outputPath)}`
        : undefined;

      const thumbnailPath = fs.existsSync(recorder.thumbnailPath)
        ? `aglit-session://agents/${agentId}/sessions/${sessionId}/live-streams/${path.basename(recorder.thumbnailPath)}`
        : undefined;

      this.activeRecorders.delete(recorderId);

      if (!recordingPath && !thumbnailPath) {
        return null;
      }

      return {
        recordingPath,
        thumbnailPath,
      };
    } catch (error) {
      console.warn(`⚠️ [SessionReplayService] Failed to stop recording for ${streamId}:`, error);

      // Force kill ffmpeg if still running
      if (!recorder.ffmpegProcess.killed) {
        recorder.ffmpegProcess.kill('SIGKILL');
      }

      this.activeRecorders.delete(recorderId);
      return null;
    }
  }

  /**
   * Stop all active recordings for a session
   */
  async stopAllRecordingsForSession(
    agentId: string,
    sessionId: string
  ): Promise<Map<string, { recordingPath?: string; thumbnailPath?: string }>> {
    const results = new Map<string, { recordingPath?: string; thumbnailPath?: string }>();
    const prefix = `${agentId}:${sessionId}:`;

    const recordersToStop = Array.from(this.activeRecorders.entries())
      .filter(([id]) => id.startsWith(prefix))
      .map(([, recorder]) => recorder);

    for (const recorder of recordersToStop) {
      const result = await this.stopStreamRecording(
        recorder.streamId,
        recorder.agentId,
        recorder.sessionId
      );

      if (result) {
        results.set(recorder.streamId, result);
      }
    }

    return results;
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
