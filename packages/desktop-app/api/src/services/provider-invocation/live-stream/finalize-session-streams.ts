import * as fs from 'fs';
import { fileURLToPath } from 'url';

import { buildReplaySnapshot } from '../../../streams/replay-snapshot';
import { BrowserService } from '../../core/browser-service';
import { DesktopCapturerService } from '../../core/desktop-capturer-service';
import { FileStorageManager } from '../../core/file-storage-manager';
import { TerminalService } from '../../core/terminal-service';
import { DesktopService } from '../../tool/first-party-providers/desktop/desktop-service';
import { LiveStreamStateService } from '../../live-stream/live-stream-state-service';

interface FinalizeSessionStreamsParams {
  sessionId: string;
  agentId?: string;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
  terminalService?: TerminalService;
  storageManager: FileStorageManager;
  liveStreamStateService: LiveStreamStateService;
}

export const finalizeSessionStreamsBeforeCancel = async ({
  sessionId,
  agentId,
  browserService,
  desktopService,
  desktopCapturerService,
  terminalService,
  storageManager,
  liveStreamStateService,
}: FinalizeSessionStreamsParams): Promise<void> => {
  if (!agentId) {
    return;
  }

  // Finalize browser recordings so that replays are available when hydrating the session later
  if (browserService) {
    try {
      const recordingInfo = await browserService.finalizeSessionReplay(sessionId, agentId);
      await promoteBrowserStreamsToReplay(
        liveStreamStateService,
        storageManager,
        agentId,
        sessionId,
        recordingInfo
      );
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to finalize browser session ${sessionId}:`,
        error
      );
    }
  }

  // Stop desktop captures and mark streams as ended
  try {
    await finalizeDesktopStreams(
      liveStreamStateService,
      storageManager,
      agentId,
      sessionId,
      desktopCapturerService,
      desktopService
    );
  } catch (error) {
    console.warn(
      `⚠️ [ProviderInvocationRouter] Failed to finalize desktop session ${sessionId}:`,
      error
    );
  }

  // Capture terminal backlog so the final transcript is preserved and marked as ended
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
          await finalizeTerminalStreams(
            liveStreamStateService,
            storageManager,
            agentId,
            sessionId,
            terminalId,
            backlog
          );
        } catch (terminalError) {
          console.warn(
            `⚠️ [ProviderInvocationRouter] Failed to capture terminal backlog for ${terminalId}:`,
            terminalError
          );
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to capture terminal backlog for ${sessionId}:`,
        error
      );
    }
  }
};

const promoteBrowserStreamsToReplay = async (
  liveStreamStateService: LiveStreamStateService,
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  recordingInfo?: { recordingPath?: string; thumbnailPath?: string }
): Promise<void> => {
  const state = liveStreamStateService.loadState(agentId, sessionId);
  const entries = Object.entries(state).filter(([, entry]) => entry.streamType === 'browser');
  if (entries.length === 0) {
    return;
  }

  const statusMessage = 'App closed.';

  for (const [streamId, entry] of entries) {
    const snapshotResult = buildReplaySnapshot({
      streamType: 'browser',
      title: entry.title ?? 'Browser',
      toolName: entry.toolName ?? entry.title ?? 'Browser',
      statusWithoutRecording: 'ended',
      statusMessage,
      reason: 'session_cancelled',
      recordingInfo,
      existingMedia: entry.media,
      extraMetadata: {
        statusMessage,
        reason: 'session_cancelled',
      },
    });

    liveStreamStateService.persistLiveStreamSnapshot(
      agentId,
      sessionId,
      streamId,
      snapshotResult.update
    );
  }
};

const resolveDesktopMediaLocalPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  media: Record<string, unknown> | null | undefined
): string | null => {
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
};

const finalizeDesktopStreams = async (
  liveStreamStateService: LiveStreamStateService,
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  desktopCapturerService?: DesktopCapturerService,
  desktopService?: DesktopService
): Promise<void> => {
  if (desktopCapturerService) {
    try {
      await desktopCapturerService.stopAllCaptures();
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to stop desktop captures for ${sessionId}:`,
        error
      );
    }
  }

  const state = liveStreamStateService.loadState(agentId, sessionId);
  const entries = Object.entries(state).filter(([, entry]) => {
    const streamType = entry.streamType;
    return streamType === 'app' || streamType === 'desktop';
  });
  if (entries.length === 0) {
    return;
  }

  for (const [streamId, entry] of entries) {
    const entryStreamType: 'app' | 'desktop' =
      entry.streamType === 'desktop' ? 'desktop' : 'app';
    const defaultLabel = entryStreamType === 'desktop' ? 'Desktop Stream' : 'App Stream';
    const statusMessage =
      entryStreamType === 'desktop'
        ? 'Desktop stream ended.'
        : 'App stream ended.';
    const existingMedia = entry.media as Record<string, unknown> | null | undefined;
    const fallbackMedia = existingMedia
      ? existingMedia
      : {
          kind: 'text' as const,
          text: statusMessage,
          label: entry.title ?? defaultLabel,
          format: 'plain',
          metadata: null,
        };

    let recordingInfo: { recordingPath?: string; thumbnailPath?: string } | null = null;
    if (desktopService) {
      const lastFramePath = resolveDesktopMediaLocalPath(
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
          `⚠️ [ProviderInvocationRouter] Failed to finalize desktop recording for ${streamId}:`,
          error
        );
      }
    }

    const snapshotResult = buildReplaySnapshot({
      streamType: entryStreamType,
      title: entry.title ?? defaultLabel,
      toolName: entry.toolName ?? entry.title ?? defaultLabel,
      statusWithoutRecording: 'ended',
      statusMessage,
      reason: 'session_cancelled',
      recordingInfo: recordingInfo ?? undefined,
      existingMedia: existingMedia ?? fallbackMedia,
      extraMetadata: {
        statusMessage,
        reason: 'session_cancelled',
      },
    });

    liveStreamStateService.persistLiveStreamSnapshot(
      agentId,
      sessionId,
      streamId,
      snapshotResult.update
    );
  }
};

const finalizeTerminalStreams = async (
  liveStreamStateService: LiveStreamStateService,
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  terminalId: string | undefined,
  backlog: string
): Promise<void> => {
  const state = liveStreamStateService.loadState(agentId, sessionId);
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

    const snapshotResult = buildReplaySnapshot({
      streamType: 'terminal',
      title: entry.title ?? 'Terminal',
      toolName: entry.toolName ?? entry.title ?? 'Terminal',
      statusWithoutRecording: 'ended',
      statusMessage,
      reason: 'session_cancelled',
      existingMedia: combinedMedia,
      extraMetadata: {
        statusMessage,
        reason: 'session_cancelled',
      },
    });

    liveStreamStateService.persistLiveStreamSnapshot(
      agentId,
      sessionId,
      streamId,
      snapshotResult.update
    );
  }
};
