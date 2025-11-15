import { BrowserService } from '../../core/browser-service';
import { DesktopCapturerService } from '../../core/desktop-capturer-service';
import { DesktopService } from '../../core/desktop-service';
import { FileStorageManager } from '../../core/file-storage-manager';
import { StreamStateRepository } from '../../live-stream/stream-state-repository';
import type { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import { DESKTOP_STREAM_FRAME_INTERVAL_MS, FrameThrottleState } from '../utils/stream-throttle';
import { deriveDesktopStreamId } from '../utils/tool-event-utils';
import { extractAppNameFromTool, resolveDesktopMediaLocalPath } from './stream-controller-utils';
import { AppStreamState, InvocationStreamRegistry } from './stream-registry';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const DISABLE_APP_STREAMS = process.env.AGLIT_DISABLE_APP_STREAMS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

const MIN_APP_CAPTURE_DIMENSION = 96;

const coerceDimension = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const computeWindowArea = (window: Record<string, unknown> | null | undefined): number => {
  if (!window || typeof window !== 'object') {
    return 0;
  }
  const bounds = window.bounds as { width?: number; height?: number } | undefined;
  if (!bounds) {
    return 0;
  }
  const width = coerceDimension(bounds.width);
  const height = coerceDimension(bounds.height);
  return Math.max(0, width) * Math.max(0, height);
};

const isCaptureableWindow = (window: Record<string, unknown>): boolean => {
  if (window.visible === false) {
    return false;
  }
  if (window.isOnScreen === false) {
    return false;
  }
  const bounds = window.bounds as { width?: number; height?: number } | undefined;
  if (!bounds) {
    return true;
  }
  const width = coerceDimension(bounds.width);
  const height = coerceDimension(bounds.height);
  return width >= MIN_APP_CAPTURE_DIMENSION && height >= MIN_APP_CAPTURE_DIMENSION;
};

const deriveStreamLabel = (
  window: Record<string, unknown>,
  derivedAppName?: string | null
): string => {
  const windowTitle =
    typeof window.name === 'string' && window.name.trim().length > 0 ? window.name.trim() : '';
  const appLabel =
    typeof window.appName === 'string' && window.appName.trim().length > 0
      ? window.appName.trim()
      : derivedAppName && derivedAppName.trim().length > 0
        ? derivedAppName.trim()
        : '';

  if (
    windowTitle &&
    appLabel &&
    windowTitle.localeCompare(appLabel, undefined, { sensitivity: 'base' }) !== 0
  ) {
    return `${windowTitle} — ${appLabel}`;
  }

  return windowTitle || appLabel || 'App Stream';
};

interface AppStreamControllerDeps {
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

export interface AppStreamController {
  resolveStreamKeyFromPayload: (payload: any) => string | null;
  startAppStream: (toolEventData: any) => Promise<void>;
  stopAppStream: (reason?: string, targetStreamKey?: string | null) => Promise<void>;
}

const getAppStreamKey = (bundleId: string): string => {
  const sanitized = bundleId && bundleId.trim().length > 0 ? bundleId.trim() : 'unknown';
  return `app:${sanitized}`;
};

const extractBundleIdFromPayload = (payload: any): string | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const metadata =
    payload.metadata && typeof payload.metadata === 'object'
      ? (payload.metadata as Record<string, unknown>)
      : null;

  const metadataBundle =
    metadata && typeof metadata.desktopAppleBundleId === 'string'
      ? metadata.desktopAppleBundleId.trim()
      : metadata && typeof metadata.appBundleId === 'string'
        ? metadata.appBundleId.trim()
        : metadata && typeof metadata.bundleId === 'string'
          ? metadata.bundleId.trim()
          : null;

  // Skip desktop.fullscreen - it should be handled by desktop stream controller
  if (metadataBundle && metadataBundle !== 'desktop.fullscreen') {
    return metadataBundle;
  }

  const directBundle =
    typeof payload.desktopAppleBundleId === 'string'
      ? payload.desktopAppleBundleId.trim()
      : typeof payload.appBundleId === 'string'
        ? payload.appBundleId.trim()
        : typeof payload.bundleId === 'string'
          ? payload.bundleId.trim()
          : null;

  // Skip desktop.fullscreen - it should be handled by desktop stream controller
  if (directBundle && directBundle !== 'desktop.fullscreen') {
    return directBundle;
  }

  const toolName =
    typeof payload.toolName === 'string'
      ? payload.toolName
      : typeof payload.tool === 'string'
        ? payload.tool
        : null;
  if (toolName && toolName.includes('__')) {
    const [, rawBundle] = toolName.split('__');
    if (rawBundle && rawBundle.trim().length > 0) {
      return rawBundle.trim();
    }
  }

  const args =
    payload.arguments && typeof payload.arguments === 'object'
      ? (payload.arguments as Record<string, unknown>)
      : null;
  if (args) {
    const argBundle =
      typeof args.bundleId === 'string'
        ? args.bundleId.trim()
        : typeof args.appBundleId === 'string'
          ? args.appBundleId.trim()
          : null;
    if (argBundle && argBundle !== 'desktop.fullscreen') {
      return argBundle;
    }
  }

  return null;
};

export const createAppStreamController = (deps: AppStreamControllerDeps): AppStreamController => {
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

  const setStreamState = (streamKey: string, state: AppStreamState) => {
    streamRegistry.setDesktopStreamState(sessionId, streamKey, state);
  };

  const getStreamState = (streamKey: string): AppStreamState | undefined => {
    const state = streamRegistry.getDesktopStreamState(sessionId, streamKey);
    return state?.streamKind === 'app' ? (state as AppStreamState) : undefined;
  };

  const deleteStreamState = (streamKey: string) => {
    streamRegistry.deleteDesktopStreamState(sessionId, streamKey);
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

    const streamMode =
      (metadata?.desktopStreamMode as string | undefined) ??
      (metadata?.streamMode as string | undefined) ??
      (typeof payload.streamMode === 'string' ? payload.streamMode : undefined);

    if (streamMode && streamMode.trim().toLowerCase() === 'desktop') {
      return null;
    }

    const bundleId = extractBundleIdFromPayload(payload);
    if (bundleId) {
      return getAppStreamKey(bundleId);
    }

    return null;
  };

  const startAppStream = async (toolEventData: any): Promise<void> => {
    if (DISABLE_APP_STREAMS) {
      verboseLog('⏸️ [AppStreamController] app streams disabled via AGLIT_DISABLE_APP_STREAMS');
      return;
    }

    verboseLog('🎬 [AppStreamController] startAppStream called', {
      toolName: toolEventData?.toolName,
      hasDesktopCapturerService: !!desktopCapturerService,
      sessionId,
    });

    if (!desktopCapturerService) {
      verboseLog('⚠️ [AppStreamController] desktopCapturerService unavailable');
      return;
    }

    const bundleId = extractAppNameFromTool(toolEventData);
    verboseLog('🔍 [AppStreamController] Extracted bundle ID:', { bundleId, toolEventData });
    if (!bundleId || bundleId.trim().length === 0) {
      verboseLog('⚠️ [AppStreamController] Missing bundle ID, skipping app stream start');
      return;
    }

    const streamKey = getAppStreamKey(bundleId);
    const existingStream = getStreamState(streamKey);
    if (existingStream) {
      verboseLog('♻️ [AppStreamController] Reusing existing app stream:', sessionId, streamKey);
      return;
    }

    if (desktopCapturerService) {
      try {
        await desktopCapturerService.openApplication(bundleId);
      } catch (error) {
        console.warn(
          `⚠️ [AppStreamController] Failed to open bundle ${bundleId} in background:`,
          error
        );
      }
    }

    verboseLog(`🔍 [AppStreamController] Looking for windows for bundle ID: ${bundleId}`);

    // Helper to call listWindows with timeout
    // Increased timeout from 10s to 20s to accommodate sequential desktopCapturer.getSources (8s) + enumerateWindows (8s)
    const listWindowsWithTimeout = async (bundle: string, timeoutMs: number = 20000) => {
      const timeoutPromise = new Promise<any[]>((_, reject) => {
        setTimeout(
          () => reject(new Error(`listWindows() timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      });
      return Promise.race([desktopCapturerService.listWindows(bundle), timeoutPromise]);
    };

    let windows: any[] = [];
    let lastListWindowsError: unknown = null;
    try {
      windows = await listWindowsWithTimeout(bundleId);
    } catch (error) {
      console.error(`❌ [AppStreamController] listWindows failed:`, error);
      windows = [];
      lastListWindowsError = error;
    }

    if (windows.length > 0) {
      console.log('🪟 [AppStreamController] listWindows returned windows', {
        bundleId,
        count: windows.length,
        windows: windows.slice(0, 10).map(window => ({
          id: window.id,
          title: window.name || window.title,
          visible: window.visible,
          onScreen: window.isOnScreen,
          frontmost: window.frontmost,
          bounds: window.bounds,
        })),
      });
    } else {
      console.log('🪟 [AppStreamController] listWindows returned no windows', {
        bundleId,
      });
    }

    if (windows.length === 0) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        verboseLog(`🔄 [AppStreamController] Retry ${attempt}/3 for ${bundleId}`);
        await new Promise(resolve => setTimeout(resolve, 1000));
        try {
          windows = await listWindowsWithTimeout(bundleId);
          if (windows.length > 0) {
            verboseLog(
              `✅ [AppStreamController] Found ${windows.length} window(s) on retry ${attempt}`
            );
            break;
          }
        } catch (error) {
          console.error(`❌ [AppStreamController] listWindows retry ${attempt} failed:`, error);
          lastListWindowsError = error;
        }
      }
    }

    if (windows.length === 0) {
      console.warn(`⚠️ [AppStreamController] No windows found for bundle ID: ${bundleId}`);
      let warningMessage = `Unable to find any windows for ${bundleId}. The app stream will not start.`;
      if (lastListWindowsError) {
        const errorMessage =
          lastListWindowsError instanceof Error
            ? lastListWindowsError.message
            : String(lastListWindowsError);
        if (errorMessage) {
          const normalized = errorMessage.toLowerCase();
          if (normalized.includes('screen recording permission')) {
            warningMessage = `Screen Recording permission is required to capture ${bundleId}. Enable it for Aglit AI in System Settings › Privacy & Security › Screen Recording, then restart the desktop app.`;
          } else if (normalized.includes('timed out')) {
            warningMessage = `Timed out while locating windows for ${bundleId}. The app may be taking longer to launch. Confirm the app is open and grant Screen Recording permission to Aglit AI.`;
          }
        }
      }

      console.warn(`⚠️ [AppStreamController] ${warningMessage}`);
      // Don't send desktop_stream_end - the stream never started, so don't pretend it ended
      // This prevents premature termination of video streams for sessions that are still active
      return;
    }

    verboseLog(
      `✅ [AppStreamController] Found ${windows.length} window(s) for ${bundleId}:`,
      windows.map(window => window.name)
    );

    const captureableWindows = windows.filter(isCaptureableWindow);
    const windowPool = captureableWindows.length > 0 ? captureableWindows : windows;

    // Log all windows before prioritization for debugging
    console.log(
      `🪟 [AppStreamController] Window candidates for ${bundleId}:`,
      windowPool.map((w: any) => ({
        id: w.id,
        title: w.name || w.title,
        frontmost: w.frontmost,
        area: computeWindowArea(w),
        bounds: w.bounds,
      }))
    );

    const prioritizedWindows = windowPool
      .sort((a: any, b: any) => {
        const aFront = a.frontmost ? 1 : 0;
        const bFront = b.frontmost ? 1 : 0;
        if (bFront !== aFront) {
          return bFront - aFront;
        }
        const areaDelta = computeWindowArea(b) - computeWindowArea(a);
        if (areaDelta !== 0) {
          return areaDelta;
        }
        const aUpdated = typeof a.updated_at === 'number' ? a.updated_at : 0;
        const bUpdated = typeof b.updated_at === 'number' ? b.updated_at : 0;
        if (aUpdated !== bUpdated) {
          return bUpdated - aUpdated;
        }
        const aNameLength = typeof a.name === 'string' ? a.name.length : 0;
        const bNameLength = typeof b.name === 'string' ? b.name.length : 0;
        return bNameLength - aNameLength;
      })
      .slice(0, 1); // Only capture the first (frontmost/largest) window

    // Log selected window
    if (prioritizedWindows.length > 0) {
      const selected = prioritizedWindows[0];
      console.log(`✅ [AppStreamController] Selected window for ${bundleId}:`, {
        id: selected.id,
        title: selected.name || selected.title,
        frontmost: selected.frontmost,
        area: computeWindowArea(selected),
        reason: selected.frontmost
          ? 'frontmost'
          : `largest area (${computeWindowArea(selected)}px)`,
      });
    }

    if (prioritizedWindows.length === 0 && windows.length > 0) {
      prioritizedWindows.push(windows[0]);
    }

    if (prioritizedWindows.length < windowPool.length) {
      verboseLog(
        `ℹ️ [AppStreamController] Limiting app stream captures for ${bundleId} to ${prioritizedWindows.length} window(s) (of ${windowPool.length} available)`
      );
    }

    const toolName = toolEventData?.toolName ?? null;
    const unsubscribeFunctions: Array<() => Promise<void>> = [];
    const streamEntries: Array<{
      streamId: string;
      windowId: string;
      windowIndex: number;
      windowNumber: number;
      label?: string | null;
    }> = [];

    for (let windowIndex = 0; windowIndex < prioritizedWindows.length; windowIndex++) {
      const window = prioritizedWindows[windowIndex];
      const windowNumber = windowIndex + 1;
      const streamId = deriveDesktopStreamId(sessionId, {
        appBundleId: bundleId ?? undefined,
        windowId: window.id,
        metadata: {
          desktopAppleBundleId: bundleId ?? undefined,
          windowId: window.id,
        },
      } as Record<string, unknown>);

      // Derive app name from bundle ID if not provided
      const derivedAppName = bundleId
        ? bundleId
            .split('.')
            .pop()
            ?.split(/[-_]/)
            .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(' ')
        : undefined;

      const streamLabel = deriveStreamLabel(window, derivedAppName ?? null);
      const effectiveToolName = streamLabel;

      streamEntries.push({
        streamId,
        windowId: window.id,
        windowIndex,
        windowNumber,
        label: streamLabel,
      });

      safeWrite({
        type: 'desktop_stream_begin',
        data: {
          sessionId,
          streamId,
          toolName: effectiveToolName,
          appBundleId: bundleId,
          appName: window.appName ?? derivedAppName ?? streamLabel,
          windowId: window.id,
          windowTitle: window.name,
          windowIndex,
          windowNumber,
          totalWindows: windows.length,
          bounds: window.bounds ?? null,
          label: streamLabel,
          streamMode: 'app',
        },
      });

      if (agentId) {
        void streamControllerService.persistStreamSnapshot({
          agentId,
          sessionId,
          streamId,
          streamType: 'app',
          snapshot: {
            title: streamLabel,
            status: 'running',
            updatedAt: Date.now(),
            media: {
              kind: 'text',
              text: 'Replay generating…',
              label: streamLabel,
              format: 'plain',
              metadata: {
                desktopAppleBundleId: bundleId,
                windowId: window.id,
                windowIndex,
                windowNumber,
                streamKind: 'app',
              },
            },
          },
        });
      }
    }

    for (const streamEntry of streamEntries) {
      try {
        const unsubscribe = await desktopCapturerService.startWindowCapture(
          streamEntry.windowId,
          frame => {
            const streamLabel = streamEntry.label ?? streamEntries[0]?.label ?? 'App Stream';
            const metadata: Record<string, unknown> = {
              ...(frame.metadata ?? {}),
              streamMode: 'app',
              streamLabel,
              desktopAppleBundleId: bundleId ?? undefined,
              windowId: streamEntry.windowId,
              windowIndex: streamEntry.windowIndex,
              windowNumber: streamEntry.windowNumber,
            };
            metadata.streamKind = 'app';
            const throttleKey = `${sessionId}:desktop:${streamEntry.windowId}`;
            enqueueFrameEmission(
              desktopFrameThrottle,
              throttleKey,
              DESKTOP_STREAM_FRAME_INTERVAL_MS,
              async () => {
                if (agentId && typeof frame.data === 'string' && frame.data.length > 0) {
                  const now = Date.now();
                  const lastPersist = lastFramePersistTimestamp.get(streamEntry.streamId) ?? 0;
                  if (now - lastPersist >= 1000) {
                    try {
                      const persisted = liveStreamStateService.persistFrameAsset(
                        agentId,
                        sessionId,
                        streamEntry.streamId,
                        frame.format,
                        frame.data
                      );
                      if (persisted) {
                        lastFramePersistTimestamp.set(streamEntry.streamId, now);
                        metadata.previewFramePath = persisted.path;
                        metadata.previewFrameLocalPath = persisted.localPath;
                        metadata.recordingPath = persisted.path;
                        metadata.recordingLocalPath = persisted.localPath;
                        metadata.recordingUpdatedAt = now;
                        try {
                          await streamControllerService.persistStreamSnapshot({
                            agentId,
                            sessionId,
                            streamId: streamEntry.streamId,
                            streamType: 'app',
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
                            `⚠️ [AppStreamController] Failed to persist live stream snapshot for ${streamEntry.streamId}:`,
                            snapshotError
                          );
                        }
                      } else {
                        console.warn(
                          `⚠️ [AppStreamController] persistFrameAsset returned null for ${streamEntry.streamId}`
                        );
                      }
                    } catch (persistError) {
                      console.warn(
                        `⚠️ [AppStreamController] Failed to persist frame for ${streamEntry.streamId}:`,
                        persistError
                      );
                    }
                  }
                } else if (!agentId) {
                  console.warn(
                    `⚠️ [AppStreamController] Cannot persist frame - agentId is missing for ${streamEntry.streamId}`
                  );
                } else if (typeof frame.data !== 'string' || frame.data.length === 0) {
                  console.warn(
                    `⚠️ [AppStreamController] Cannot persist frame - invalid frame.data for ${streamEntry.streamId} (type: ${typeof frame.data}, length: ${typeof frame.data === 'string' ? frame.data.length : 'N/A'})`
                  );
                }

                // Send frame path instead of inline data to avoid SSE size limits
                // Frame is already persisted above, use the path from metadata
                const framePath = metadata.previewFramePath;

                safeWrite({
                  type: 'app_stream_frame',
                  data: {
                    sessionId,
                    streamId: streamEntry.streamId,
                    appBundleId: bundleId,
                    toolName: toolName ?? streamEntry.label ?? 'App Stream',
                    windowId: streamEntry.windowId,
                    windowIndex: streamEntry.windowIndex,
                    windowNumber: streamEntry.windowNumber,
                    frame: framePath || null,
                    format: frame.format,
                    metadata,
                    label: streamLabel,
                    streamMode: 'app',
                  },
                });
              }
            );

            const state = getStreamState(streamKey);
            if (state && !state.firstFrameSent) {
              state.firstFrameSent = true;
              setStreamState(streamKey, state);
            }
          },
          {
            format: 'jpeg',
            quality: 60,
            width: 1280,
            height: 720,
          }
        );
        unsubscribeFunctions.push(unsubscribe);
      } catch (error) {
        console.warn(
          `⚠️ [AppStreamController] Failed to start capture for window ${streamEntry.windowId}:`,
          error
        );
      }
    }

    const stateToolName = toolName ?? streamEntries[0]?.label ?? 'App Stream';

    setStreamState(streamKey, {
      stops: unsubscribeFunctions,
      toolName: stateToolName,
      appBundleId: bundleId,
      windowIds: streamEntries.map(entry => entry.windowId),
      windowCount: streamEntries.length,
      firstFrameSent: false,
      streams: streamEntries,
      streamKind: 'app',
      streamKey,
      startedAt: Date.now(),
    });
  };

  const stopAppStream = async (reason?: string, targetStreamKey?: string | null): Promise<void> => {
    console.log(`🛑 [AppStreamController] stopAppStream called for session ${sessionId}`, {
      reason,
      targetStreamKey,
    });

    const streams = streamRegistry
      .listDesktopStreamStates(sessionId)
      .filter((pair): pair is [string, AppStreamState] => {
        return pair[1].streamKind === 'app';
      });

    console.log(
      `🛑 [AppStreamController] Found ${streams.length} app stream(s) to stop:`,
      streams.map(([key]) => key)
    );

    if (!streams.length) {
      console.log(`⚠️ [AppStreamController] No app streams found to stop for session ${sessionId}`);
      return;
    }

    const normalizedTargetKey = targetStreamKey?.trim();
    const targetPairs = normalizedTargetKey
      ? streams.filter(([key, state]) => {
          if (key === normalizedTargetKey) {
            return true;
          }
          // Also allow callers to target the sanitized streamId persisted on disk
          return state.streams?.some(entry => entry.streamId === normalizedTargetKey);
        })
      : streams;

    if (!targetPairs.length) {
      return;
    }

    // Frame-based playback only - no video generation
    // Removed browserService.ensureSessionRecordingAssets() call

    const existingAppState =
      agentId && typeof agentId === 'string'
        ? liveStreamStateService.loadState(agentId, sessionId)
        : null;

    for (const [streamKey, activeStream] of targetPairs) {
      (activeStream.windowIds ?? []).forEach(windowId => {
        clearFrameThrottle(desktopFrameThrottle, `${sessionId}:desktop:${windowId}`);
      });

      deleteStreamState(streamKey);
      for (const entry of activeStream.streams ?? []) {
        lastFramePersistTimestamp.delete(entry.streamId);
      }

      verboseLog(`🛑 [AppStreamController] Stopping ${activeStream.stops.length} app capture(s)`);

      for (let index = 0; index < activeStream.stops.length; index++) {
        try {
          await activeStream.stops[index]();
          verboseLog(
            `✅ [AppStreamController] Stopped capture ${index + 1}/${activeStream.stops.length}`
          );
        } catch (error) {
          console.warn(
            `⚠️ [AppStreamController] Failed to stop app capture ${index + 1}/${activeStream.stops.length}:`,
            error
          );
        }
      }

      const streamStatus = reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended';
      const statusMessage =
        reason === 'window_not_found'
          ? 'App stream ended because no windows were available.'
          : reason === 'error'
            ? 'App stream ended due to an error.'
            : 'App stream ended.';

      for (const entry of activeStream.streams) {
        const streamLabel = entry.label ?? activeStream.toolName ?? 'App Stream';

        const streamMetadata = {
          streamMode: 'app',
          streamKind: 'app',
          desktopAppleBundleId: activeStream.appBundleId ?? null,
          windowId: entry.windowId,
          windowIndex: entry.windowIndex,
          windowNumber: entry.windowNumber,
          windowCount: activeStream.windowCount,
          reason: reason ?? null,
        };

        safeWrite({
          type: 'desktop_stream_end',
          data: {
            sessionId,
            streamId: entry.streamId,
            toolName: streamLabel,
            appBundleId: activeStream.appBundleId ?? null,
            windowId: entry.windowId,
            windowIndex: entry.windowIndex,
            windowNumber: entry.windowNumber,
            windowCount: activeStream.windowCount,
            reason: reason ?? null,
            message: statusMessage,
            streamMode: 'app',
            metadata: streamMetadata,
            media: {
              kind: 'text',
              text: statusMessage,
              label: streamLabel,
              format: 'plain',
              metadata: streamMetadata,
            },
          },
        });

        if (!agentId) {
          continue;
        }

        try {
          if (!desktopService || !agentId) {
            continue;
          }

          const existingEntry = existingAppState?.[entry.streamId] ?? null;

          if (streamStatus === 'error') {
            streamControllerService.persistReplaySnapshot({
              agentId,
              sessionId,
              streamId: entry.streamId,
              streamType: 'app',
              title: streamLabel,
              status: 'error',
              statusMessage: statusMessage ?? 'App stream ended due to an error.',
              existingMedia: (existingEntry?.media as Record<string, unknown> | null) ?? {
                kind: 'text',
                text: statusMessage ?? 'App stream ended due to an error.',
                label: streamLabel,
                format: 'plain',
                metadata: null,
              },
            });
            continue;
          }

          const hasExistingRecording =
            Boolean(existingEntry?.recording?.current?.src) ||
            (existingEntry?.media?.kind === 'video' && existingEntry.media?.src);

          if (!hasExistingRecording) {
            await streamControllerService.persistStreamSnapshot({
              agentId,
              sessionId,
              streamId: entry.streamId,
              streamType: 'app',
              snapshot: {
                title: streamLabel,
                status: streamStatus,
                media: {
                  kind: 'text',
                  text: 'Preparing app replay…',
                  label: streamLabel,
                  format: 'plain',
                  metadata: {
                    streamKind: 'app',
                    desktopAppleBundleId: activeStream.appBundleId ?? null,
                    windowId: entry.windowId ?? null,
                    windowIndex: entry.windowIndex ?? null,
                    windowNumber: entry.windowNumber ?? null,
                  },
                },
              },
            });
          }

          const existingEntryMedia = existingEntry
            ? (existingEntry.media as Record<string, unknown> | null)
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
              const streamStartTime = activeStream.startedAt ?? Date.now();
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
                `🎞️ [AppStreamController] Collected ${frames.length} frames for ${entry.streamId}`
              );

              // Use last frame as thumbnail (or existing media if no frames)
              const thumbnailPath =
                frames.length > 0
                  ? (frames[frames.length - 1]?.path ?? null)
                  : existingEntry?.media?.kind === 'image'
                    ? existingEntry.media.path
                    : null;
              const recordingDurationMs = actualDurationMs;

              // Store frames in metadata for frame-by-frame playback
              const frameMetadata = {
                streamKind: 'app',
                desktopAppleBundleId: activeStream.appBundleId ?? null,
                windowId: entry.windowId ?? null,
                windowIndex: entry.windowIndex ?? null,
                windowNumber: entry.windowNumber ?? null,
                recordingDurationMs,
                frames: frames.map(f => ({ path: f.path, index: f.index, timestamp: f.timestamp })),
                frameCount: frames.length,
                playbackMode: 'frames', // Indicate this uses frame scrubbing, not video
              };

              const snapshotResult = streamControllerService.persistReplaySnapshot({
                agentId,
                sessionId,
                streamId: entry.streamId,
                streamType: 'app',
                title: streamLabel,
                status: streamStatus,
                statusMessage: statusMessage ?? `${frames.length} frames captured`,
                existingMedia:
                  existingEntry?.media && existingEntry.media.kind !== 'text'
                    ? (existingEntry.media as Record<string, unknown>)
                    : {
                        kind: 'image',
                        path: thumbnailPath,
                        mimeType: 'image/jpeg',
                        label: streamLabel,
                        metadata: frameMetadata,
                      },
              });

              if (snapshotResult.kind === 'recording') {
                verboseLog(
                  `🎞️ [AppStreamController] Stored ${frames.length} frames for ${entry.streamId}`
                );
              }
            } catch (generationError) {
              const message =
                generationError instanceof Error
                  ? generationError.message
                  : String(generationError ?? 'Unknown error');
              console.warn(
                `⚠️ [AppStreamController] Failed to generate app replay for ${entry.streamId}:`,
                message
              );

              streamControllerService.persistReplaySnapshot({
                agentId,
                sessionId,
                streamId: entry.streamId,
                streamType: 'app',
                title: streamLabel,
                status: 'error',
                statusMessage: message,
                existingMedia: {
                  kind: 'text',
                  text: `Unable to generate app replay: ${message}`,
                  label: streamLabel,
                  format: 'plain',
                  metadata: null,
                },
              });
            }
          };

          void asyncGenerate();
        } catch (persistError) {
          console.warn(
            `⚠️ [AppStreamController] Failed to persist app stream end snapshot for ${entry.streamId}:`,
            persistError
          );
        }
      }
    }
  };

  return {
    resolveStreamKeyFromPayload,
    startAppStream,
    stopAppStream,
  };
};
