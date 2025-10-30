import { BrowserService } from '../../../core/browser-service';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { DesktopService } from '../../../tool/first-party-providers/desktop/desktop-service';
import type { DisplayInfo } from '../../../tool/first-party-providers/desktop/types';
import { LiveStreamStateService } from '../../../live-stream/live-stream-state-service';
import { buildReplaySnapshot } from '../../../../streams/replay-snapshot';
import { sanitizeStreamId } from '../../../../utils/stream-snapshot-utils';
import { deriveDesktopStreamId } from '../utils/tool-event-utils';
import {
  DESKTOP_STREAM_FRAME_INTERVAL_MS,
  FrameThrottleState,
} from '../utils/stream-throttle';
import {
  extractAppNameFromTool,
  resolveDesktopMediaLocalPath,
} from './stream-controller-utils';
import { InvocationStreamRegistry, DesktopStreamState } from './stream-registry';

interface DesktopStreamControllerDeps {
  sessionId: string;
  agentId?: string;
  streamRegistry: InvocationStreamRegistry;
  desktopCapturerService?: DesktopCapturerService;
  desktopService?: DesktopService;
  browserService?: BrowserService;
  liveStreamStateService: LiveStreamStateService;
  storageManager: FileStorageManager;
  desktopFrameThrottle: Map<string, FrameThrottleState>;
  clearFrameThrottle: (map: Map<string, FrameThrottleState>, key: string) => void;
  enqueueFrameEmission: (
    map: Map<string, FrameThrottleState>,
    key: string,
    interval: number,
    emit: () => void
  ) => void;
  safeWrite: (event: Record<string, unknown>) => void;
}

export interface DesktopStreamController {
  resolveStreamKeyFromPayload: (payload: any) => string | null;
  startDesktopStream: (toolEventData: any) => Promise<void>;
  stopDesktopStream: (reason?: string, targetStreamKey?: string | null) => Promise<void>;
}

const DESKTOP_STREAM_KEY = 'desktop';

export const createDesktopStreamController = (
  deps: DesktopStreamControllerDeps
): DesktopStreamController => {
  const {
    sessionId,
    agentId,
    streamRegistry,
    desktopCapturerService,
    desktopService,
    browserService,
    liveStreamStateService,
    storageManager,
    desktopFrameThrottle,
    clearFrameThrottle,
    enqueueFrameEmission,
    safeWrite,
  } = deps;

  const getStreamState = (): DesktopStreamState | undefined =>
    streamRegistry.getDesktopStreamState(sessionId, DESKTOP_STREAM_KEY);

  const setStreamState = (state: DesktopStreamState): void => {
    streamRegistry.setDesktopStreamState(sessionId, DESKTOP_STREAM_KEY, state);
  };

  const deleteStreamState = (): void => {
    streamRegistry.deleteDesktopStreamState(sessionId, DESKTOP_STREAM_KEY);
  };

  const resolveStreamKeyFromPayload = (payload: any): string | null => {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const metadata =
      payload.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : null;

    const streamMode =
      (metadata?.desktopStreamMode as string | undefined) ??
      (metadata?.streamMode as string | undefined) ??
      (typeof payload.streamMode === 'string' ? payload.streamMode : undefined);

    if (streamMode && streamMode.trim().toLowerCase() === 'desktop') {
      return DESKTOP_STREAM_KEY;
    }

    return null;
  };

  const startDesktopStream = async (toolEventData: any): Promise<void> => {
    if (!desktopCapturerService) {
      console.log('⚠️ [DesktopStreamController] desktopCapturerService unavailable');
      return;
    }

    // Desktop provider tools (1p_desktop_*) should always trigger desktop streams
    const toolName = typeof toolEventData.toolName === 'string' ? toolEventData.toolName : '';
    if (!toolName.startsWith('1p_desktop_')) {
      console.log(
        '⚠️ [DesktopStreamController] Not a desktop provider tool',
        { toolName }
      );
      return;
    }

    const existing = getStreamState();
    if (existing) {
      console.log('♻️ [DesktopStreamController] Reusing existing desktop stream:', sessionId);
      return;
    }

    // Desktop tools stream all displays by default
    const displays = desktopService ? await desktopService.getDisplays() : [];
    const displayIds = displays.length > 0 ? displays.map(d => d.id) : [1];
    const displayInfoMap = new Map(displays.map(d => [d.id, d]));

    setStreamState({
      stops: [],
      toolName: toolEventData?.toolName ?? null,
      windowIds: [],
      windowCount: displayIds.length,
      firstFrameSent: false,
      streams: [],
      streamKind: 'desktop',
      streamKey: DESKTOP_STREAM_KEY,
      startedAt: Date.now(),
    });

    const unsubscribeFunctions: Array<() => Promise<void>> = [];
    const windowIds: string[] = [];
    const streamEntries: Array<{
      streamId: string;
      windowId: string;
      windowIndex: number;
      windowNumber: number;
      label?: string | null;
    }> = [];

    for (let index = 0; index < displayIds.length; index++) {
      const displayId = displayIds[index];
      const displayInfo: DisplayInfo | undefined = displayInfoMap.get(displayId);
      const windowId = `display-${displayId}`;
      const streamId = deriveDesktopStreamId(sessionId, {
        displayId,
      } as Record<string, unknown>);

      // Create label with display info
      let streamLabel: string;
      if (displayIds.length === 1) {
        streamLabel = displayInfo?.primary ? 'Desktop (Primary)' : 'Desktop Stream';
      } else {
        const suffix = displayInfo?.primary ? ' (Primary)' : '';
        const resolution = displayInfo?.resolution ? ` ${displayInfo.resolution}` : '';
        streamLabel = `Desktop #${index + 1}${suffix}${resolution}`;
      }

      safeWrite({
        type: 'desktop_stream_begin',
        data: {
          sessionId,
          streamId,
          toolName: streamLabel,
          windowId,
          windowIndex: index,
          windowNumber: index + 1,
          totalWindows: displayIds.length,
          displayId,
          streamMode: 'desktop',
          label: streamLabel,
        },
      });

      if (agentId) {
        liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: 'desktop',
          title: streamLabel,
          toolName: streamLabel,
          status: 'running',
          updatedAt: Date.now(),
          media: {
            kind: 'text',
            text: `Capturing ${streamLabel}…`,
            label: streamLabel,
            format: 'plain',
            metadata: {
              displayId,
              desktopStreamMode: 'desktop',
              streamLabel,
            },
          },
        });
      }

      const unsubscribe = await desktopCapturerService.startDisplayCapture(
        displayId,
        frame => {
          const metadata = {
            ...(frame.metadata ?? {}),
            displayId,
            streamMode: 'desktop',
            streamLabel,
          };
          const throttleKey = `${sessionId}:desktop:${windowId}`;
          enqueueFrameEmission(
            desktopFrameThrottle,
            throttleKey,
            DESKTOP_STREAM_FRAME_INTERVAL_MS,
            () => {
              safeWrite({
                type: 'desktop_stream_frame',
                data: {
                  sessionId,
                  streamId,
                  toolName: streamLabel,
                  windowId,
                  windowIndex: index,
                  windowNumber: index + 1,
                  frame: frame.data,
                  format: frame.format,
                  metadata,
                  streamMode: 'desktop',
                },
              });
            }
          );
        },
        {
          format: 'jpeg',
          quality: 60,
        }
      );

      unsubscribeFunctions.push(unsubscribe);
      windowIds.push(windowId);
      streamEntries.push({
        streamId,
        windowId,
        windowIndex: index,
        windowNumber: index + 1,
        label: streamLabel,
      });
    }

    setStreamState({
      stops: unsubscribeFunctions,
      toolName: streamEntries[0]?.label ?? toolEventData?.toolName ?? 'Desktop Stream',
      windowIds,
      windowCount: streamEntries.length,
      firstFrameSent: false,
      streams: streamEntries,
      streamKind: 'desktop',
      streamKey: DESKTOP_STREAM_KEY,
      startedAt: Date.now(),
    });
  };

  const stopDesktopStream = async (
    reason?: string,
    targetStreamKey?: string | null
  ): Promise<void> => {
    const normalizedKey =
      targetStreamKey && targetStreamKey.trim().length > 0 ? targetStreamKey.trim() : null;

    const targetState = getStreamState();
    if (!targetState) {
      return;
    }

    if (normalizedKey && normalizedKey !== DESKTOP_STREAM_KEY) {
      return;
    }

    targetState.windowIds.forEach(windowId => {
      clearFrameThrottle(desktopFrameThrottle, `${sessionId}:desktop:${windowId}`);
    });

    deleteStreamState();

    console.log(
      `🛑 [DesktopStreamController] Stopping ${targetState.stops.length} desktop capture(s)`
    );

    for (let index = 0; index < targetState.stops.length; index++) {
      try {
        await targetState.stops[index]();
        console.log(
          `✅ [DesktopStreamController] Stopped capture ${index + 1}/${targetState.stops.length}`
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopStreamController] Failed to stop desktop capture ${index + 1}/${targetState.stops.length}:`,
          error
        );
      }
    }

    const streamStatus =
      reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended';
    const statusMessage =
      reason === 'window_not_found'
        ? 'Desktop stream ended because no displays were available.'
        : reason === 'error'
          ? 'Desktop stream ended due to an error.'
          : 'Desktop stream ended.';

    const streamsForReplay = targetState.streams.length
      ? targetState.streams
      : [
          {
            streamId: deriveDesktopStreamId(sessionId, {} as Record<string, unknown>),
            windowId: targetState.windowIds[0] ?? 'display-1',
            windowIndex: 0,
            windowNumber: 1,
            label: targetState.toolName ?? 'Desktop Stream',
          },
        ];

    let sharedBrowserRecordingInfo:
      | {
          recordingPath?: string;
          thumbnailPath?: string;
        }
      | null = null;

    if (browserService && agentId) {
      try {
        sharedBrowserRecordingInfo = await browserService.ensureSessionRecordingAssets(
          sessionId,
          agentId
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopStreamController] Failed to ensure browser recording assets for ${sessionId}:`,
          error
        );
      }
    }

    const existingDesktopState =
      agentId && typeof agentId === 'string'
        ? liveStreamStateService.loadState(agentId, sessionId)
        : null;

    for (const entry of streamsForReplay) {
      safeWrite({
        type: 'desktop_stream_end',
        data: {
          sessionId,
          streamId: entry.streamId,
          toolName: entry.label ?? targetState.toolName ?? 'Desktop Stream',
          windowId: entry.windowId,
          windowIndex: entry.windowIndex,
          windowNumber: entry.windowNumber,
          windowCount: targetState.windowCount,
          reason: reason ?? null,
          message: statusMessage,
        },
      });

      if (!agentId) {
        continue;
      }

      try {
        const baseMetadata: Record<string, unknown> = {
          windowId: entry.windowId,
          windowIndex: entry.windowIndex,
          windowNumber: entry.windowNumber,
          windowCount: targetState.windowCount,
          streamKind: 'desktop',
          recordingPending: false,
        };

        const placeholderLabel = entry.label ?? targetState.toolName ?? 'Desktop Stream';
        const placeholderText = 'Generating desktop replay…';

        let recordingAssetId: string | null = null;
        let recordingAssetUri: string | null = null;
        let thumbnailAssetUri: string | null = null;

        const placeholderMetadata: Record<string, unknown> = {
          ...baseMetadata,
        };

        if (desktopService && agentId) {
          const sanitizedStreamToken = sanitizeStreamId(entry.streamId ?? 'desktop');
          recordingAssetId = `${sanitizedStreamToken}-${Date.now()}`;
          const videoFilename = `${recordingAssetId}.mp4`;
          const thumbnailFilename = `${recordingAssetId}.png`;
          recordingAssetUri = desktopService.generateSessionAssetUri(
            sessionId,
            agentId,
            videoFilename
          );
          thumbnailAssetUri = desktopService.generateSessionAssetUri(
            sessionId,
            agentId,
            thumbnailFilename
          );
          placeholderMetadata.recordingAssetId = recordingAssetId;
          placeholderMetadata.recordingPending = true;
          placeholderMetadata.recordingPendingSince = Date.now();
          placeholderMetadata.recordingPath = recordingAssetUri;
          placeholderMetadata.thumbnailPath = thumbnailAssetUri;
        }

        const placeholderMedia = {
          kind: 'text' as const,
          text:
            placeholderText && placeholderText.trim().length > 0
              ? placeholderText
              : 'Generating desktop replay…',
          label: placeholderLabel,
          format: 'plain',
          metadata: placeholderMetadata,
        };

        liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, entry.streamId, {
          streamType: 'desktop',
          title: placeholderLabel,
          toolName: placeholderLabel,
          status: streamStatus,
          media: placeholderMedia,
          recordingPath: recordingAssetUri ?? undefined,
          thumbnailPath: thumbnailAssetUri ?? undefined,
        });

        if (!desktopService || !agentId || !recordingAssetId) {
          continue;
        }

        const existingEntryMedia =
          existingDesktopState && existingDesktopState[entry.streamId]
            ? (existingDesktopState[entry.streamId].media as Record<string, unknown> | null)
            : null;
        const lastFramePath = resolveDesktopMediaLocalPath(
          storageManager,
          agentId,
          sessionId,
          existingEntryMedia
        );

        const asyncGenerate = async () => {
          try {
            // Calculate actual stream duration
            const streamStartTime = targetState.startedAt ?? Date.now();
            const streamEndTime = Date.now();
            const actualDurationMs = streamEndTime - streamStartTime;
            const durationSeconds = Math.max(2, Math.min(10, Math.ceil(actualDurationMs / 1000)));

            const recordingInfo =
              (await desktopService.ensureDesktopRecordingAssetsFromImage(
                sessionId,
                agentId,
                entry.streamId,
                lastFramePath,
                {
                  videoFilename: `${recordingAssetId}.mp4`,
                  thumbnailFilename: `${recordingAssetId}.png`,
                  maxWidth: 1280,
                  durationSeconds,
                  fps: 12,
                  preset: 'ultrafast',
                }
              )) ?? sharedBrowserRecordingInfo ?? undefined;

            if (!recordingInfo) {
              liveStreamStateService.persistLiveStreamSnapshot(
                agentId,
                sessionId,
                entry.streamId,
                {
                  streamType: 'desktop',
                  title: placeholderLabel,
                  toolName: placeholderLabel,
                  status: streamStatus,
                  media: {
                    kind: 'text',
                    text: 'Generating desktop replay…',
                    label: placeholderLabel,
                    format: 'plain',
                    metadata: {
                      ...placeholderMetadata,
                      recordingPending: false,
                      recordingError: 'No desktop replay generated',
                    },
                  },
                  recordingPath: recordingAssetUri ?? undefined,
                  thumbnailPath: thumbnailAssetUri ?? undefined,
                }
              );
              return;
            }

            const completionMetadata: Record<string, unknown> = {
              ...baseMetadata,
              recordingPending: false,
              recordingAssetId,
              recordingPath: recordingInfo.recordingPath ?? recordingAssetUri,
              thumbnailPath: recordingInfo.thumbnailPath ?? thumbnailAssetUri ?? null,
              recordingCompletedAt: Date.now(),
            };

            const snapshotResult = buildReplaySnapshot({
              streamType: 'desktop',
              title: placeholderLabel,
              toolName: placeholderLabel,
              statusWithoutRecording: streamStatus,
              statusMessage: statusMessage ?? undefined,
              reason: reason ?? null,
              recordingInfo,
              existingMedia: placeholderMedia,
              extraMetadata: completionMetadata,
            });

            liveStreamStateService.persistLiveStreamSnapshot(
              agentId,
              sessionId,
              entry.streamId,
              snapshotResult.update
            );

            if (snapshotResult.kind === 'recording' && recordingInfo.recordingPath) {
              console.log(
                `🎥 [DesktopStreamController] Persisted desktop recording for ${sessionId}: ${recordingInfo.recordingPath}`
              );
            }
          } catch (generationError) {
            const message =
              generationError instanceof Error
                ? generationError.message
                : String(generationError ?? 'Unknown error');
            console.warn(
              `⚠️ [DesktopStreamController] Failed to generate desktop replay for ${entry.streamId}:`,
              message
            );

            liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, entry.streamId, {
              streamType: 'desktop',
              title: placeholderLabel,
              toolName: placeholderLabel,
              status: 'error',
              media: {
                kind: 'text',
                text: `Unable to generate desktop replay: ${message}`,
                label: placeholderLabel,
                format: 'plain',
                metadata: {
                  ...placeholderMetadata,
                  recordingPending: false,
                  recordingError: message,
                },
              },
              recordingPath: recordingAssetUri ?? undefined,
              thumbnailPath: thumbnailAssetUri ?? undefined,
            });
          }
        };

        void asyncGenerate();
      } catch (persistError) {
        console.warn(
          `⚠️ [DesktopStreamController] Failed to persist desktop stream end snapshot for ${entry.streamId}:`,
          persistError
        );
      }
    }
  };

  return {
    resolveStreamKeyFromPayload,
    startDesktopStream,
    stopDesktopStream,
  };
};
