import { sanitizeStreamId } from '../../../../utils/stream-snapshot-utils';
import { BrowserService } from '../../../core/browser-service';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { LiveStreamStateService } from '../../../live-stream/live-stream-state-service';
import { SessionReplayService } from '../../../live-stream/session-replay-service';
import { DesktopService } from '../../../tool/first-party-providers/desktop/desktop-service';
import { DESKTOP_STREAM_FRAME_INTERVAL_MS, FrameThrottleState } from '../utils/stream-throttle';
import { deriveDesktopStreamId } from '../utils/tool-event-utils';
import { resolveDesktopMediaLocalPath } from './stream-controller-utils';
import { DesktopStreamState, InvocationStreamRegistry } from './stream-registry';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

interface DesktopStreamControllerDeps {
  sessionId: string;
  agentId?: string;
  streamRegistry: InvocationStreamRegistry;
  desktopCapturerService?: DesktopCapturerService;
  desktopService?: DesktopService;
  browserService?: BrowserService;
  liveStreamStateService: LiveStreamStateService;
  sessionReplayService: SessionReplayService;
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
    sessionReplayService,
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

  const previewFrameCache = new Map<
    string,
    { timestamp: number; path: string; mimeType: string; localPath: string }
  >();

  const resolveStreamKeyFromPayload = (payload: any): string | null => {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const metadata =
      payload.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : null;

    const streamMode = (() => {
      const candidates = [
        metadata?.desktopStreamMode,
        metadata?.streamMode,
        (payload as Record<string, unknown>).streamMode,
      ];
      for (const candidate of candidates) {
        if (typeof candidate === 'string') {
          const normalized = candidate.trim().toLowerCase();
          if (normalized === 'desktop') {
            return 'desktop';
          }
        }
      }
      return null;
    })();

    if (streamMode === 'desktop') {
      return DESKTOP_STREAM_KEY;
    }

    return null;
  };

  const startDesktopStream = async (toolEventData: any): Promise<void> => {
    verboseLog('🎬 [DesktopStreamController] startDesktopStream called', {
      toolName: toolEventData?.toolName,
      hasDesktopCapturerService: !!desktopCapturerService,
      hasDesktopService: !!desktopService,
      sessionId,
    });

    if (!desktopCapturerService) {
      verboseLog('⚠️ [DesktopStreamController] desktopCapturerService unavailable');
      return;
    }

    // Desktop provider tools (1p_desktop_*) should always trigger desktop streams
    const toolName = typeof toolEventData.toolName === 'string' ? toolEventData.toolName : '';
    if (!toolName.startsWith('1p_desktop_')) {
      verboseLog('⚠️ [DesktopStreamController] Not a desktop provider tool', { toolName });
      return;
    }

    const existing = getStreamState();
    if (existing) {
      verboseLog('♻️ [DesktopStreamController] Reusing existing desktop stream:', sessionId);
      return;
    }

    verboseLog('✨ [DesktopStreamController] Creating new desktop stream for all displays');

    // Desktop tools stream all displays by default
    let displays: any[] = [];
    try {
      if (desktopService) {
        verboseLog('📞 [DesktopStreamController] Calling getDisplays()...');
        // Add timeout to prevent hanging - increased from 5s to 15s to accommodate IPC delays
        const timeoutPromise = new Promise<any[]>((_, reject) => {
          setTimeout(() => reject(new Error('getDisplays() timed out after 15s')), 15000);
        });
        displays = await Promise.race([desktopService.getDisplays(), timeoutPromise]);
        verboseLog('🖥️ [DesktopStreamController] Got displays:', {
          displaysCount: displays.length,
          displays: displays.map(d => ({ id: d.id, bounds: d.bounds })),
        });
      } else {
        console.warn(
          '⚠️ [DesktopStreamController] desktopService not available, using default display'
        );
      }
    } catch (displayError) {
      console.error('❌ [DesktopStreamController] Failed to get displays:', displayError);
      displays = [];
    }
    const displayIds = displays.length > 0 ? displays.map(d => d.id) : [1];
    const displayInfoMap = new Map(displays.map(d => [d.id, d]));
    verboseLog('🎯 [DesktopStreamController] Will stream displays:', displayIds);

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

    const ensureFirstFrameSent = () => {
      const state = getStreamState();
      if (state && !state.firstFrameSent) {
        setStreamState({
          ...state,
          firstFrameSent: true,
        });
      }
    };

    for (let index = 0; index < displayIds.length; index++) {
      const displayId = displayIds[index];
      const windowId = `display-${displayId}`;
      const streamId = deriveDesktopStreamId(sessionId, {
        displayId,
      } as Record<string, unknown>);

      // Create label with display info
      const streamLabel = `Desktop #${index + 1}`;

      verboseLog('📡 [DesktopStreamController] About to emit desktop_stream_begin:', {
        displayId,
        windowId,
        streamId,
        streamLabel,
        index,
      });

      safeWrite({
        type: 'desktop_stream_begin',
        data: {
          sessionId,
          streamId,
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
          status: 'running',
          updatedAt: Date.now(),
          recording: {
            pending: true,
          },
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

        // Frames are automatically persisted every 1.5s - no continuous recording needed
      }

      const unsubscribe = await desktopCapturerService.startDisplayCapture(
        displayId,
        frame => {
          const metadata = {
            ...(frame.metadata ?? {}),
            displayId,
            streamMode: 'desktop',
            streamLabel,
            previewFramePath: undefined as string | undefined,
            previewFrameLocalPath: undefined as string | undefined,
          };
          const throttleKey = `${sessionId}:desktop:${windowId}`;
          enqueueFrameEmission(
            desktopFrameThrottle,
            throttleKey,
            DESKTOP_STREAM_FRAME_INTERVAL_MS,
            () => {
              ensureFirstFrameSent();
              if (agentId && typeof frame.data === 'string' && frame.data.length > 0) {
                const now = Date.now();
                const previous = previewFrameCache.get(streamId);
                const shouldPersist = !previous || now - previous.timestamp > 1500;
                if (shouldPersist) {
                  try {
                    const persisted = liveStreamStateService.persistFrameAsset(
                      agentId,
                      sessionId,
                      streamId,
                      frame.format,
                      frame.data
                    );
                    if (persisted) {
                      previewFrameCache.set(streamId, {
                        timestamp: now,
                        path: persisted.path,
                        mimeType: persisted.mimeType,
                        localPath: persisted.localPath,
                      });
                      metadata.previewFramePath = persisted.path;
                      metadata.previewFrameLocalPath = persisted.localPath;
                      try {
                        liveStreamStateService.persistLiveStreamSnapshot(
                          agentId,
                          sessionId,
                          streamId,
                          {
                            streamType: 'desktop',
                            title: streamLabel,
                            status: 'running',
                            updatedAt: now,
                            media: {
                              kind: 'image',
                              src: persisted.path,
                              mimeType: persisted.mimeType,
                              label: streamLabel,
                              metadata: {
                                ...metadata,
                                localPath: persisted.localPath,
                                previewCapturedAt: now,
                              },
                            },
                          }
                        );
                      } catch (snapshotError) {
                        console.warn(
                          `⚠️ [DesktopStreamController] Failed to update snapshot for ${streamId}:`,
                          snapshotError
                        );
                      }
                    }
                  } catch (persistError) {
                    console.warn(
                      `⚠️ [DesktopStreamController] Failed to persist preview frame for ${streamId}:`,
                      persistError
                    );
                  }
                } else if (previous) {
                  metadata.previewFramePath = previous.path;
                  metadata.previewFrameLocalPath = previous.localPath;
                }
              }

              safeWrite({
                type: 'desktop_stream_frame',
                data: {
                  sessionId,
                  streamId,
                  windowId,
                  windowIndex: index,
                  windowNumber: index + 1,
                  frame: frame.data,
                  format: frame.format,
                  metadata,
                  streamMode: 'desktop',
                  label: streamLabel,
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

    verboseLog(
      `🛑 [DesktopStreamController] Stopping ${targetState.stops.length} desktop capture(s)`
    );

    for (let index = 0; index < targetState.stops.length; index++) {
      try {
        await targetState.stops[index]();
        verboseLog(
          `✅ [DesktopStreamController] Stopped capture ${index + 1}/${targetState.stops.length}`
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopStreamController] Failed to stop desktop capture ${index + 1}/${targetState.stops.length}:`,
          error
        );
      }
    }

    const streamStatus = reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended';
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

  let sharedBrowserRecordingInfo: {
    recordingPath?: string;
    thumbnailPath?: string;
    durationMs?: number;
  } | null = null;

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
      const cachedPreview = previewFrameCache.get(entry.streamId);
      previewFrameCache.delete(entry.streamId);
      safeWrite({
        type: 'desktop_stream_end',
        data: {
          sessionId,
          streamId: entry.streamId,
          label: entry.label ?? targetState.toolName ?? 'Desktop Stream',
          windowId: entry.windowId,
          windowIndex: entry.windowIndex,
          windowNumber: entry.windowNumber,
          windowCount: targetState.windowCount,
          reason: reason ?? null,
          message: statusMessage,
          streamMode: 'desktop',
        },
      });

      if (!agentId) {
        continue;
      }

      try {
        const placeholderLabel = entry.label ?? targetState.toolName ?? 'Desktop Stream';
        const rawExistingEntry =
          existingDesktopState && existingDesktopState[entry.streamId]
            ? (existingDesktopState[entry.streamId] as Record<string, unknown>)
            : null;
        const existingMedia =
          rawExistingEntry && typeof rawExistingEntry['media'] === 'object'
            ? ((rawExistingEntry['media'] as Record<string, unknown>) ?? null)
            : null;
        const existingRecording =
          rawExistingEntry && typeof rawExistingEntry['recording'] === 'object'
            ? (rawExistingEntry['recording'] as Record<string, unknown>)
            : null;
        const hasExistingRecording =
          Boolean(
            existingRecording &&
              typeof existingRecording['current'] === 'object' &&
              existingRecording['current'] !== null
          ) ||
          (existingMedia &&
            typeof existingMedia['kind'] === 'string' &&
            (existingMedia['kind'] as string).toLowerCase() === 'video');

        if (streamStatus === 'error') {
          sessionReplayService.persistReplaySnapshot({
            agentId,
            sessionId,
            streamId: entry.streamId,
            streamType: 'desktop',
            title: placeholderLabel,
            status: 'error',
            statusMessage: statusMessage ?? 'Desktop stream ended due to an error.',
            recordingPath:
              existingRecording &&
              typeof existingRecording['current'] === 'object' &&
              existingRecording['current'] !== null &&
              typeof (existingRecording['current'] as { src?: string }).src === 'string'
                ? ((existingRecording['current'] as { src?: string }).src as string)
                : null,
            thumbnailPath:
              existingRecording &&
              typeof existingRecording['current'] === 'object' &&
              existingRecording['current'] !== null &&
              typeof (existingRecording['current'] as { thumbnail?: string }).thumbnail === 'string'
                ? ((existingRecording['current'] as { thumbnail?: string }).thumbnail as string)
                : null,
            existingMedia:
              existingMedia && existingMedia['kind'] && existingMedia['kind'] !== 'text'
                ? existingMedia
                : {
                    kind: 'text',
                    text: statusMessage ?? 'Desktop stream ended due to an error.',
                    label: placeholderLabel,
                    format: 'plain',
                    metadata: null,
                  },
          });
          continue;
        }

        if (!desktopService || !agentId) {
          continue;
        }

        const baseMetadata =
          existingMedia && typeof existingMedia['metadata'] === 'object'
            ? ({ ...(existingMedia['metadata'] as Record<string, unknown>) } as Record<
                string,
                unknown
              >)
            : {};

        if (cachedPreview?.path) {
          baseMetadata.previewFramePath =
            typeof baseMetadata.previewFramePath === 'string' &&
            baseMetadata.previewFramePath.trim().length > 0
              ? baseMetadata.previewFramePath
              : cachedPreview.path;
          baseMetadata.sessionAssetUri =
            typeof baseMetadata.sessionAssetUri === 'string' &&
            baseMetadata.sessionAssetUri.trim().length > 0
              ? baseMetadata.sessionAssetUri
              : cachedPreview.path;
        }
        if (cachedPreview?.localPath) {
          baseMetadata.previewFrameLocalPath =
            typeof baseMetadata.previewFrameLocalPath === 'string' &&
            baseMetadata.previewFrameLocalPath.trim().length > 0
              ? baseMetadata.previewFrameLocalPath
              : cachedPreview.localPath;
        }

        baseMetadata.streamKind = 'desktop';
        baseMetadata.windowId = entry.windowId;
        baseMetadata.windowIndex = entry.windowIndex;
        baseMetadata.windowNumber = entry.windowNumber;
        baseMetadata.statusMessage = statusMessage;

        if (!hasExistingRecording) {
          liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, entry.streamId, {
            streamType: 'desktop',
            title: placeholderLabel,
            status: streamStatus,
            recording: {
              pending: true,
            },
            media: {
              kind: 'text',
              text: 'Preparing desktop replay…',
              label: placeholderLabel,
              format: 'plain',
              metadata: {
                ...baseMetadata,
                recordingPending: true,
              },
            },
          });
        }

        const existingEntryMedia = existingMedia as Record<string, unknown> | null;
        const lastFramePath = resolveDesktopMediaLocalPath(
          storageManager,
          agentId,
          sessionId,
          existingEntryMedia
        );

        const asyncGenerate = async () => {
          try {
            const streamStartTime = targetState.startedAt ?? Date.now();
            const streamEndTime = Date.now();
            const actualDurationMs = streamEndTime - streamStartTime;
            const durationSeconds = Math.max(0.5, Math.min(30, actualDurationMs / 1000));

            const sanitizedLabel = sanitizeStreamId(placeholderLabel ?? 'desktop') || 'desktop';
            const sanitizedStreamId = sanitizeStreamId(entry.streamId) || 'stream';
            const timestamp = Date.now();
            const filenameBase = `${sanitizedStreamId}_${sanitizedLabel}_${timestamp}`;

            // CRITICAL: Wait for all pending frame writes to complete before video synthesis
            await LiveStreamStateService.waitForFrameWrites(agentId, sessionId, entry.streamId, 5000);

              const recordingInfo =
                (await desktopService.ensureDesktopRecordingAssetsFromImage(
                  sessionId,
                  agentId,
                  entry.streamId,
                  lastFramePath,
                  {
                    videoFilename: `${filenameBase}.mp4`,
                    thumbnailFilename: `${filenameBase}.png`,
                    maxWidth: 1920,
                    durationSeconds,
                    fps: 12,
                    preset: 'medium',
                    crf: 20,
                    maxBitrateKbps: 10000,
                  }
                )) ??
                sharedBrowserRecordingInfo ??
                undefined;
              const recordingDurationMs = recordingInfo?.durationMs;

            if (!recordingInfo) {
              sessionReplayService.persistReplaySnapshot({
                agentId,
                sessionId,
                streamId: entry.streamId,
                streamType: 'desktop',
                title: placeholderLabel,
                status: streamStatus,
                statusMessage: 'No desktop replay generated.',
                existingMedia: {
                  kind: 'text',
                  text: 'No desktop replay was generated for this stream.',
                  label: placeholderLabel,
                  format: 'plain',
                  metadata: null,
                },
              });
              return;
            }

              const snapshotResult = sessionReplayService.persistReplaySnapshot({
                agentId,
                sessionId,
                streamId: entry.streamId,
                streamType: 'desktop',
                title: placeholderLabel,
                status: streamStatus,
                statusMessage: statusMessage ?? undefined,
                recordingPath: recordingInfo.recordingPath ?? null,
                thumbnailPath: recordingInfo.thumbnailPath ?? null,
                existingMedia:
                  existingMedia && existingMedia['kind'] && existingMedia['kind'] !== 'text'
                    ? existingMedia
                    : {
                        kind: 'text',
                        text: 'Replay available once processing completes.',
                        label: placeholderLabel,
                        format: 'plain',
                        metadata: { ...baseMetadata, recordingPending: false, recordingDurationMs },
                      },
                recordingDurationMs,
              });

            if (snapshotResult.kind === 'recording' && recordingInfo.recordingPath) {
              verboseLog(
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

            sessionReplayService.persistReplaySnapshot({
              agentId,
              sessionId,
              streamId: entry.streamId,
              streamType: 'desktop',
              title: placeholderLabel,
              status: 'error',
              statusMessage: message,
              existingMedia: {
                kind: 'text',
                text: `Unable to generate desktop replay: ${message}`,
                label: placeholderLabel,
                format: 'plain',
                metadata: null,
              },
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
