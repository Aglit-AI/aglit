import * as fs from 'fs';
import { fileURLToPath } from 'url';

import { inject, injectable } from 'tsyringe';

import type { LiveStreamType } from '@aglit-ai/types/dist/live-stream-types';

import { buildReplaySnapshot } from '../../streams/replay-snapshot';
import { BrowserService } from '../core/browser-service';
import { DesktopCapturerService } from '../core/desktop-capturer-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { TerminalService } from '../core/terminal-service';
import { DesktopService } from '../tool/first-party-providers/desktop/desktop-service';
import { LiveStreamStateService } from './live-stream-state-service';

type StreamStatus = 'running' | 'ended' | 'error';
type ReplayStreamType = Extract<
  LiveStreamType,
  'browser' | 'app' | 'desktop' | 'terminal' | 'annotation' | 'other'
>;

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
  constructor(
    @inject(LiveStreamStateService)
    private readonly liveStreamStateService: LiveStreamStateService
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

    this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...snapshotResult.update,
    });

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

    if (!agentId) {
      return;
    }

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
        const terminalIds = terminalService.getTerminalIds(sessionId);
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
      const fallbackMedia = existingMedia
        ? existingMedia
        : {
            kind: 'text' as const,
            // text: statusMessage,
            label: entry.title ?? defaultLabel,
            format: 'plain',
            metadata: null,
          };

      let recordingInfo: { recordingPath?: string; thumbnailPath?: string } | null = null;
      if (desktopService) {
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
        existingMedia: existingMedia ?? fallbackMedia,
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
      return;
    }

    const statusMessage = 'Terminal exited.';
    const normalizedBacklog = backlog && backlog.trim().length > 0 ? backlog : undefined;

    for (const [streamId, entry] of entries) {
      const existingMedia = entry.media;
      let combinedMedia = existingMedia;

      if (normalizedBacklog) {
        if (combinedMedia && combinedMedia.kind === 'text') {
          combinedMedia = { ...combinedMedia, text: normalizedBacklog };
        } else {
          combinedMedia = {
            kind: 'text' as const,
            text: normalizedBacklog,
            label: entry.title ?? 'Terminal',
            format: 'plain',
            metadata: (combinedMedia && combinedMedia.metadata) || null,
          };
        }
      } else if (!combinedMedia) {
        combinedMedia = {
          kind: 'text' as const,
          text: statusMessage,
          label: entry.title ?? 'Terminal',
          format: 'plain',
          metadata: null,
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

  private static normalizeStreamType(streamType: ReplayStreamType | LiveStreamType): ReplayStreamType {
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
}
