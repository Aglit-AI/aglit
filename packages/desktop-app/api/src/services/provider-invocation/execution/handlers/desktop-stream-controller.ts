import { sanitizeStreamId } from '../../../../utils/stream-snapshot-utils';
import { BrowserService } from '../../../core/browser-service';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { LiveStreamStateService } from '../../../live-stream/live-stream-state-service';
import { SessionReplayService } from '../../../live-stream/session-replay-service';
import { DesktopService } from '../../../tool/first-party-providers/desktop/desktop-service';
import {
  DESKTOP_STREAM_FRAME_INTERVAL_MS,
  FrameThrottleState,
} from '../utils/stream-throttle';
import { deriveDesktopStreamId } from '../utils/tool-event-utils';
import {
  resolveDesktopMediaLocalPath
} from './stream-controller-utils';
import { DesktopStreamState, InvocationStreamRegistry } from './stream-registry';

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
    console.log('🎬 [DesktopStreamController] startDesktopStream called', {
      toolName: toolEventData?.toolName,
      hasDesktopCapturerService: !!desktopCapturerService,
      hasDesktopService: !!desktopService,
      sessionId,
    });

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

    console.log('✨ [DesktopStreamController] Creating new desktop stream for all displays');

    // Desktop tools stream all displays by default
    let displays: any[] = [];
    try {
      if (desktopService) {
        console.log('📞 [DesktopStreamController] Calling getDisplays()...');
        // Add timeout to prevent hanging - increased from 5s to 15s to accommodate IPC delays
        const timeoutPromise = new Promise<any[]>((_, reject) => {
          setTimeout(() => reject(new Error('getDisplays() timed out after 15s')), 15000);
        });
        displays = await Promise.race([
          desktopService.getDisplays(),
          timeoutPromise
        ]);
        console.log('🖥️ [DesktopStreamController] Got displays:', {
          displaysCount: displays.length,
          displays: displays.map(d => ({ id: d.id, bounds: d.bounds })),
        });
      } else {
        console.warn('⚠️ [DesktopStreamController] desktopService not available, using default display');
      }
    } catch (displayError) {
      console.error('❌ [DesktopStreamController] Failed to get displays:', displayError);
      displays = [];
    }
    const displayIds = displays.length > 0 ? displays.map(d => d.id) : [1];
    const displayInfoMap = new Map(displays.map(d => [d.id, d]));
    console.log('🎯 [DesktopStreamController] Will stream displays:', displayIds);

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

      console.log('📡 [DesktopStreamController] About to emit desktop_stream_begin:', {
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

        // Start continuous video recording
        await sessionReplayService.startStreamRecording(streamId, agentId, sessionId, {
          fps: 10,
          maxWidth: 1280,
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
                              path: persisted.path,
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

              // Feed frame to continuous recording
              if (agentId && typeof frame.data === 'string' && frame.data.length > 0) {
                void sessionReplayService.feedFrameToRecording(
                  streamId,
                  agentId,
                  sessionId,
                  frame.data,
                  frame.format
                );
              }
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

      // Stop recording for this stream
      let recordingFromContinuousCapture: { recordingPath?: string; thumbnailPath?: string } | null =
        null;
      if (agentId) {
        try {
          recordingFromContinuousCapture = await sessionReplayService.stopStreamRecording(
            entry.streamId,
            agentId,
            sessionId
          );
        } catch (recordingError) {
          console.warn(
            `⚠️ [DesktopStreamController] Failed to stop recording for ${entry.streamId}:`,
            recordingError
          );
        }
      }

      try {
        const placeholderLabel = entry.label ?? targetState.toolName ?? 'Desktop Stream';
        const placeholderText = 'Replay generating…';
        const rawExistingEntry =
          existingDesktopState && existingDesktopState[entry.streamId]
            ? (existingDesktopState[entry.streamId] as Record<string, unknown>)
            : null;
        const existingMedia =
          rawExistingEntry && typeof rawExistingEntry['media'] === 'object'
            ? ((rawExistingEntry['media'] as Record<string, unknown>) ?? null)
            : null;
        const existingMediaKind =
          existingMedia && typeof existingMedia['kind'] === 'string'
            ? ((existingMedia['kind'] as string).toLowerCase() as string)
            : null;
        const existingMediaMetadata =
          existingMedia && typeof existingMedia['metadata'] === 'object'
            ? ({ ...(existingMedia['metadata'] as Record<string, unknown>) } as Record<
                string,
                unknown
              >)
            : {};

        const now = Date.now();
        existingMediaMetadata.statusMessage = statusMessage;
        existingMediaMetadata.streamEndedAt = now;
        if (typeof existingMediaMetadata.previewCapturedAt !== 'number') {
          existingMediaMetadata.previewCapturedAt = now;
        }
        if (cachedPreview) {
          existingMediaMetadata.previewFramePath =
            existingMediaMetadata.previewFramePath ?? cachedPreview.path;
          existingMediaMetadata.previewFrameLocalPath =
            existingMediaMetadata.previewFrameLocalPath ?? cachedPreview.localPath;
        }

        const resolvedPreviewPath = (() => {
          const directPath =
            existingMedia &&
            typeof existingMedia['path'] === 'string' &&
            (existingMedia['path'] as string).trim()
              ? ((existingMedia['path'] as string).trim())
              : null;
          if (directPath) {
            return directPath;
          }
          const metadataPath =
            typeof existingMediaMetadata.previewFramePath === 'string' &&
            existingMediaMetadata.previewFramePath.trim().length > 0
              ? (existingMediaMetadata.previewFramePath as string)
              : typeof existingMediaMetadata.sessionAssetUri === 'string' &&
                  existingMediaMetadata.sessionAssetUri.trim().length > 0
                ? (existingMediaMetadata.sessionAssetUri as string)
                : null;
          if (metadataPath) {
            return metadataPath;
          }
          return cachedPreview?.path ?? null;
        })();
        if (resolvedPreviewPath) {
          if (
            typeof existingMediaMetadata.previewFramePath !== 'string' ||
            !(existingMediaMetadata.previewFramePath as string).trim()
          ) {
            existingMediaMetadata.previewFramePath = resolvedPreviewPath;
          }
          if (
            typeof existingMediaMetadata.sessionAssetUri !== 'string' ||
            !(existingMediaMetadata.sessionAssetUri as string).trim()
          ) {
            existingMediaMetadata.sessionAssetUri = resolvedPreviewPath;
          }
        }

        if (cachedPreview && cachedPreview.path) {
          if (
            typeof existingMediaMetadata.previewFrameSharedPath !== 'string' ||
            !(existingMediaMetadata.previewFrameSharedPath as string).trim()
          ) {
            existingMediaMetadata.previewFrameSharedPath = cachedPreview.path;
          }
        }

        const snapshotMetadata =
          Object.keys(existingMediaMetadata).length > 0 ? { ...existingMediaMetadata } : {};

        if (resolvedPreviewPath) {
          snapshotMetadata.previewFramePath =
            typeof snapshotMetadata.previewFramePath === 'string' &&
            snapshotMetadata.previewFramePath.trim().length > 0
              ? snapshotMetadata.previewFramePath
              : resolvedPreviewPath;
          snapshotMetadata.sessionAssetUri =
            typeof snapshotMetadata.sessionAssetUri === 'string' &&
            snapshotMetadata.sessionAssetUri.trim().length > 0
              ? snapshotMetadata.sessionAssetUri
              : resolvedPreviewPath;
        }
        if (cachedPreview?.localPath) {
          snapshotMetadata.previewFrameLocalPath =
            typeof snapshotMetadata.previewFrameLocalPath === 'string' &&
            snapshotMetadata.previewFrameLocalPath.trim().length > 0
              ? snapshotMetadata.previewFrameLocalPath
              : cachedPreview.localPath;
        }

        const snapshotText =
          placeholderText && placeholderText.trim().length > 0
            ? placeholderText
            : 'Replay generating…';

        const snapshotMedia = {
          kind: 'text' as const,
          text: snapshotText,
          label: placeholderLabel,
          format: 'plain',
          metadata: Object.keys(snapshotMetadata).length > 0 ? snapshotMetadata : null,
        };

        // Don't overwrite existing video/image media with placeholder text
        // This preserves videos if they were already generated or if the session is being restored
        const shouldSavePlaceholder =
          existingMediaKind !== 'video' && existingMediaKind !== 'image';

        if (shouldSavePlaceholder) {
          liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, entry.streamId, {
            streamType: 'desktop',
            title: placeholderLabel,
            status: streamStatus,
            media: snapshotMedia,
          });
        } else {
          console.log(
            `ℹ️  [DesktopStreamController] Preserving existing ${existingMediaKind} media for ${entry.streamId}, skipping placeholder`
          );
        }

        if (!desktopService || !agentId) {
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
            // Priority 1: Use recording from continuous capture if available
            let recordingInfo = recordingFromContinuousCapture ?? undefined;

            // Priority 2: Check if video already exists in state
            if (!recordingInfo && existingMediaKind === 'video' && existingMedia) {
              const existingPath =
                typeof existingMedia['path'] === 'string' ? existingMedia['path'] : null;
              const existingMetadata =
                existingMedia && typeof existingMedia['metadata'] === 'object'
                  ? (existingMedia['metadata'] as Record<string, unknown>)
                  : null;
              const existingRecordingPath =
                existingMetadata && typeof existingMetadata['recordingPath'] === 'string'
                  ? existingMetadata['recordingPath']
                  : null;
              const existingThumbnailPath =
                existingMetadata && typeof existingMetadata['thumbnailPath'] === 'string'
                  ? existingMetadata['thumbnailPath']
                  : null;

              if (existingRecordingPath) {
                console.log(
                  `ℹ️  [DesktopStreamController] Using existing video from state for ${entry.streamId}: ${existingRecordingPath}`
                );
                recordingInfo = {
                  recordingPath: existingRecordingPath,
                  thumbnailPath: existingThumbnailPath ?? undefined,
                };
              }
            }

            // Priority 3: Fallback to generating from last frame
            if (!recordingInfo && desktopService) {
              // Calculate actual stream duration
              const streamStartTime = targetState.startedAt ?? Date.now();
              const streamEndTime = Date.now();
              const actualDurationMs = streamEndTime - streamStartTime;
              const durationSeconds = Math.max(0.5, Math.min(30, actualDurationMs / 1000));

              const sanitizedToken = sanitizeStreamId(entry.streamId ?? 'desktop');
              const timestamp = Date.now();

              recordingInfo =
                (await desktopService.ensureDesktopRecordingAssetsFromImage(
                  sessionId,
                  agentId,
                  entry.streamId,
                  lastFramePath,
                  {
                    videoFilename: `${sanitizedToken}-${timestamp}.mp4`,
                    thumbnailFilename: `${sanitizedToken}-${timestamp}.png`,
                    maxWidth: 1280,
                    durationSeconds,
                    fps: 12,
                    preset: 'ultrafast',
                  }
                )) ?? sharedBrowserRecordingInfo ?? undefined;
            }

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
              existingMedia: snapshotMedia,
            });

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

        // Wait for video generation to complete before returning
        // This ensures the video is persisted before the session can be reopened
        await asyncGenerate();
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
