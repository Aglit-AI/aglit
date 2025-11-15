import { BrowserService } from '../../core/browser-service';
import { DesktopCapturerService } from '../../core/desktop-capturer-service';
import { DesktopService } from '../../core/desktop-service';
import { FileStorageManager } from '../../core/file-storage-manager';
import { StreamStateRepository } from '../../live-stream/stream-state-repository';
import type { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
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
  liveStreamStateService: StreamStateRepository;
  streamControllerService: LiveStreamControllerService;
  storageManager: FileStorageManager;
  desktopFrameThrottle: Map<string, FrameThrottleState>;
  clearFrameThrottle: (map: Map<string, FrameThrottleState>, key: string) => void;
  enqueueFrameEmission: (
    map: Map<string, FrameThrottleState>,
    key: string,
    interval: number,
    emit: () => void | Promise<void>
  ) => void;
  safeWrite: (event: Record<string, unknown>) => void;
}

export interface DesktopStreamController {
  resolveStreamKeyFromPayload: (payload: any) => string | null;
  startDesktopStream: (toolEventData: any) => Promise<void>;
  stopDesktopStream: (reason?: string, targetStreamKey?: string | null) => Promise<void>;
}

const DESKTOP_STREAM_KEY = 'desktop';

export const shouldShowDesktopPreparingPlaceholder = (
  existingState: Record<string, unknown> | null,
  streamId: string
): boolean => {
  if (!existingState) {
    return true;
  }
  const rawEntry = existingState[streamId];
  if (!rawEntry || typeof rawEntry !== 'object') {
    return true;
  }

  const entry = rawEntry as Record<string, unknown>;
  const status = typeof entry['status'] === 'string' ? (entry['status'] as string) : null;
  if (!status || status !== 'ended') {
    return true;
  }

  const media =
    entry['media'] && typeof entry['media'] === 'object'
      ? (entry['media'] as Record<string, unknown>)
      : null;
  const recording =
    entry['recording'] && typeof entry['recording'] === 'object'
      ? (entry['recording'] as Record<string, unknown>)
      : null;

  let hasPersistedReplay = Boolean(recording);

  if (media) {
    const mediaKind =
      typeof media['kind'] === 'string' ? (media['kind'] as string).toLowerCase() : '';
    const mediaPath = typeof media['path'] === 'string' ? (media['path'] as string) : '';
    if (mediaKind && mediaKind !== 'text' && mediaPath.length > 0) {
      hasPersistedReplay = true;
    }

    const metadata =
      media['metadata'] && typeof media['metadata'] === 'object'
        ? (media['metadata'] as Record<string, unknown>)
        : null;
    if (metadata) {
      const frameCount = metadata['frameCount'];
      if (typeof frameCount === 'number' && frameCount > 0) {
        hasPersistedReplay = true;
      }
      const frames = metadata['frames'];
      if (Array.isArray(frames) && frames.length > 0) {
        hasPersistedReplay = true;
      }
    }
  }

  return !hasPersistedReplay;
};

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
    streamControllerService,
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

  const lastFramePersistTimestamp = new Map<string, number>();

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
    const toolName = typeof toolEventData?.toolName === 'string' ? toolEventData.toolName : '';
    const isDesktopTool = toolName.startsWith('1p_desktop_');
    const isAppTool = toolName.startsWith('1p_app_');
    const metadata =
      toolEventData?.metadata && typeof toolEventData.metadata === 'object'
        ? (toolEventData.metadata as Record<string, unknown>)
        : null;
    const streamModeHint = (() => {
      const rawMode =
        (metadata?.desktopStreamMode as string | undefined) ??
        (metadata?.streamMode as string | undefined) ??
        (typeof toolEventData?.streamMode === 'string' ? toolEventData.streamMode : undefined);
      return rawMode?.toLowerCase();
    })();
    const forceDesktopStream = streamModeHint === 'desktop' || streamModeHint === 'display';

    if (!isDesktopTool && !isAppTool && !forceDesktopStream) {
      verboseLog('⚠️ [DesktopStreamController] Not a desktop/app provider tool', { toolName });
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

    const existingLiveStreamState: Record<string, unknown> | null =
      agentId && typeof agentId === 'string'
        ? (liveStreamStateService.loadState(agentId, sessionId) as Record<string, unknown>)
        : null;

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
      const displayInfo = displayInfoMap.get(displayId);
      const captureOptions = (() => {
        const bounds = displayInfo?.bounds;
        if (!bounds || typeof bounds.width !== 'number' || typeof bounds.height !== 'number') {
          return undefined;
        }
        if (bounds.width <= 0 || bounds.height <= 0) {
          return undefined;
        }
        return {
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        };
      })();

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
        const showPreparing = shouldShowDesktopPreparingPlaceholder(
          existingLiveStreamState,
          streamId
        );

        if (showPreparing) {
          await streamControllerService.persistStreamSnapshot({
            agentId,
            sessionId,
            streamId,
            streamType: 'desktop',
            snapshot: {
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
            },
          });
        } else {
          verboseLog(
            '♻️ [DesktopStreamController] Preserving previous desktop snapshot until new frames arrive',
            {
              streamId,
              sessionId,
            }
          );
        }

        // Frames are automatically persisted every 1.5s - no continuous recording needed
      }

      const unsubscribe = await desktopCapturerService.startDisplayCapture(
        displayId,
        frame => {
          const metadata: Record<string, unknown> = {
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
            async () => {
              ensureFirstFrameSent();
              if (agentId && typeof frame.data === 'string' && frame.data.length > 0) {
                const now = Date.now();
                const lastPersist = lastFramePersistTimestamp.get(streamId) ?? 0;
                if (now - lastPersist >= 1000) {
                  try {
                    const persisted = liveStreamStateService.persistFrameAsset(
                      agentId,
                      sessionId,
                      streamId,
                      frame.format,
                      frame.data
                    );
                    if (persisted) {
                      lastFramePersistTimestamp.set(streamId, now);
                      metadata.previewFramePath = persisted.path;
                      metadata.previewFrameLocalPath = persisted.localPath;
                      metadata.recordingPath = persisted.path;
                      metadata.recordingLocalPath = persisted.localPath;
                      metadata.recordingUpdatedAt = now;
                      try {
                        await streamControllerService.persistStreamSnapshot({
                          agentId,
                          sessionId,
                          streamId,
                          streamType: 'desktop',
                          snapshot: {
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
                                previewCapturedAt: now,
                              },
                            },
                            recording: {
                              current: {
                                src: persisted.path,
                                thumbnail: persisted.path,
                                updatedAt: now,
                              },
                              pending: true,
                            },
                          },
                        });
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
                }
              }

              // Send frame path instead of inline data to avoid SSE size limits
              // Frame is already persisted above, use the path from metadata
              const framePath = metadata.previewFramePath;

              safeWrite({
                type: 'desktop_stream_frame',
                data: {
                  sessionId,
                  streamId,
                  windowId,
                  windowIndex: index,
                  windowNumber: index + 1,
                  frame: framePath || null,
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
          width: captureOptions?.width ?? displayInfo?.bounds.width ?? 1920,
          height: captureOptions?.height ?? displayInfo?.bounds.height ?? 1080,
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

    // Frame-based playback only - no video generation
    // Removed browserService.ensureSessionRecordingAssets() call

    const existingDesktopState =
      agentId && typeof agentId === 'string'
        ? liveStreamStateService.loadState(agentId, sessionId)
        : null;

    for (const entry of streamsForReplay) {
      lastFramePersistTimestamp.delete(entry.streamId);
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
          streamControllerService.persistReplaySnapshot({
            agentId,
            sessionId,
            streamId: entry.streamId,
            streamType: 'desktop',
            title: placeholderLabel,
            status: 'error',
            statusMessage: statusMessage ?? 'Desktop stream ended due to an error.',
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

        baseMetadata.streamKind = 'desktop';
        baseMetadata.windowId = entry.windowId;
        baseMetadata.windowIndex = entry.windowIndex;
        baseMetadata.windowNumber = entry.windowNumber;
        baseMetadata.statusMessage = statusMessage;

        if (!hasExistingRecording) {
          await streamControllerService.persistStreamSnapshot({
            agentId,
            sessionId,
            streamId: entry.streamId,
            streamType: 'desktop',
            snapshot: {
              title: placeholderLabel,
              status: streamStatus,
              media: {
                kind: 'text',
                text: 'Preparing desktop replay…',
                label: placeholderLabel,
                format: 'plain',
                metadata: {
                  ...baseMetadata,
                },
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

            // Wait for all pending frame writes to complete before collecting metadata
            await liveStreamStateService.waitForPendingFrameWrites(
              agentId,
              sessionId,
              entry.streamId
            );

            // Collect all frames instead of generating video
            const frames = liveStreamStateService.collectFrameMetadata(
              agentId,
              sessionId,
              entry.streamId
            );

            console.log(
              `🎞️ [DesktopStreamController] Collected ${frames.length} frames for ${entry.streamId}`
            );

            if (frames.length === 0) {
              streamControllerService.persistReplaySnapshot({
                agentId,
                sessionId,
                streamId: entry.streamId,
                streamType: 'desktop',
                title: placeholderLabel,
                status: streamStatus,
                statusMessage: 'No frames captured for this stream.',
                existingMedia: {
                  kind: 'text',
                  text: 'No frames were captured for this stream.',
                  label: placeholderLabel,
                  format: 'plain',
                  metadata: null,
                },
              });
              return;
            }

            // Use first frame as thumbnail
            const thumbnailPath = frames[0]?.path ?? null;
            const recordingDurationMs = actualDurationMs;

            // Store frames in metadata for frame-by-frame playback
            const frameMetadata = {
              ...baseMetadata,
              recordingDurationMs,
              frames: frames.map(f => ({ path: f.path, index: f.index, timestamp: f.timestamp })),
              frameCount: frames.length,
              playbackMode: 'frames', // Indicate this uses frame scrubbing, not video
            };

            const snapshotResult = streamControllerService.persistReplaySnapshot({
              agentId,
              sessionId,
              streamId: entry.streamId,
              streamType: 'desktop',
              title: placeholderLabel,
              status: streamStatus,
              statusMessage: statusMessage ?? `${frames.length} frames captured`,
              existingMedia:
                existingMedia && existingMedia['kind'] && existingMedia['kind'] !== 'text'
                  ? existingMedia
                  : {
                      kind: 'image',
                      path: thumbnailPath,
                      mimeType: 'image/jpeg',
                      label: placeholderLabel,
                      metadata: frameMetadata,
                    },
            });

            if (snapshotResult.kind === 'recording') {
              verboseLog(
                `🎞️ [DesktopStreamController] Stored ${frames.length} frames for ${entry.streamId}`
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

            streamControllerService.persistReplaySnapshot({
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
