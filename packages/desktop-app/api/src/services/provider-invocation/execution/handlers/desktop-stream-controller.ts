import * as fs from 'fs';
import { fileURLToPath } from 'url';

import { BrowserService } from '../../../core/browser-service';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { DesktopService } from '../../../tool/first-party-providers/desktop/desktop-service';
import { LiveStreamStateService } from '../../../live-stream/live-stream-state-service';
import { buildReplaySnapshot } from '../../../../streams/replay-snapshot';
import { sanitizeStreamId } from '../../../../utils/stream-snapshot-utils';
import { deriveDesktopStreamId } from '../utils/tool-event-utils';
import {
  DESKTOP_STREAM_FRAME_INTERVAL_MS,
  FrameThrottleState,
} from '../utils/stream-throttle';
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

  const getDesktopStreamKey = (kind: 'app' | 'desktop', bundleId?: string | null): string => {
    if (kind === 'desktop') {
      return 'desktop';
    }
    const sanitized = bundleId && bundleId.trim().length > 0 ? bundleId.trim() : 'unknown';
    return `app:${sanitized}`;
  };

  const setDesktopStreamState = (streamKey: string, state: DesktopStreamState) => {
    streamRegistry.setDesktopStreamState(sessionId, streamKey, state);
  };

  const getDesktopStreamState = (streamKey: string): DesktopStreamState | undefined =>
    streamRegistry.getDesktopStreamState(sessionId, streamKey);

  const deleteDesktopStreamState = (streamKey: string) => {
    streamRegistry.deleteDesktopStreamState(sessionId, streamKey);
  };

  const listDesktopStreamStates = () => streamRegistry.listDesktopStreamStates(sessionId);

  const resolveDesktopBundleIdFromPayload = (payload: any): string | null => {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const metadata =
      payload.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : null;

    const metadataBundle =
      metadata && typeof metadata.desktopAppleBundleId === 'string'
        ? (metadata.desktopAppleBundleId as string)
        : null;
    if (metadataBundle && metadataBundle.trim().length > 0) {
      return metadataBundle.trim();
    }

    const directBundle =
      typeof payload.desktopAppleBundleId === 'string'
        ? (payload.desktopAppleBundleId as string)
        : null;
    if (directBundle && directBundle.trim().length > 0) {
      return directBundle.trim();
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

    return null;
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
      metadata && typeof metadata.desktopStreamMode === 'string'
        ? (metadata.desktopStreamMode as string)
        : null;
    if (streamMode && streamMode.trim().length > 0) {
      return getDesktopStreamKey('desktop');
    }

    const bundleId = resolveDesktopBundleIdFromPayload(payload);
    if (bundleId) {
      return getDesktopStreamKey('app', bundleId);
    }

    return null;
  };

  const startDesktopStream = async (toolEventData: any): Promise<void> => {
    console.log('🎬 [DesktopStreamController] startDesktopStream called:', toolEventData);
    if (!desktopCapturerService) {
      console.log('⚠️ [DesktopStreamController] desktopCapturerService unavailable');
      return;
    }

    const metadataRecord =
      toolEventData?.metadata && typeof toolEventData.metadata === 'object'
        ? (toolEventData.metadata as Record<string, unknown>)
        : {};
    const requestedStreamMode =
      typeof metadataRecord.desktopStreamMode === 'string'
        ? (metadataRecord.desktopStreamMode as string)
        : null;
    const requestedStreamKind: 'app' | 'desktop' =
      requestedStreamMode && requestedStreamMode.trim().length > 0 ? 'desktop' : 'app';

    const toolName = toolEventData?.toolName ?? null;
    const bundleId = extractAppNameFromTool(toolEventData);

    let streamKey: string | null = null;
    if (requestedStreamKind === 'desktop') {
      streamKey = getDesktopStreamKey('desktop');
    } else {
      if (!bundleId || bundleId.trim().length === 0) {
        console.log('⚠️ [DesktopStreamController] Missing bundle ID, skipping app stream start');
        return;
      }
      streamKey = getDesktopStreamKey('app', bundleId);
    }

    const existingStream = streamKey ? getDesktopStreamState(streamKey) : undefined;
    if (existingStream) {
      console.log(
        '♻️ [DesktopStreamController] Reusing existing desktop stream:',
        sessionId,
        streamKey
      );
      return;
    }

    if (requestedStreamKind === 'desktop') {
      const rawDisplayIds = Array.isArray(metadataRecord.desktopStreamDisplayIds)
        ? metadataRecord.desktopStreamDisplayIds
        : typeof metadataRecord.displayId === 'number'
          ? [metadataRecord.displayId]
          : typeof metadataRecord.display === 'number'
            ? [metadataRecord.display]
            : [];
      const displayIds = Array.from(
        new Set(
          rawDisplayIds
            .map(value => {
              if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
                return Math.trunc(value);
              }
              if (typeof value === 'string') {
                const parsed = parseInt(value, 10);
                if (Number.isFinite(parsed) && parsed > 0) {
                  return parsed;
                }
              }
              return undefined;
            })
            .filter((value): value is number => value !== undefined)
        )
      );
      if (displayIds.length === 0) {
        displayIds.push(1);
      }

      const currentStreamKey = streamKey!;
      const bundleForDesktop =
        typeof metadataRecord.desktopAppleBundleId === 'string'
          ? (metadataRecord.desktopAppleBundleId as string)
          : 'desktop.fullscreen';
      const labelBase =
        typeof metadataRecord.desktopStreamLabel === 'string' && metadataRecord.desktopStreamLabel.trim().length > 0
          ? (metadataRecord.desktopStreamLabel as string)
          : 'Desktop';

      setDesktopStreamState(currentStreamKey, {
        stops: [],
        toolName,
        appBundleId: bundleForDesktop,
        windowIds: [],
        windowCount: displayIds.length,
        firstFrameSent: false,
        streams: [],
        streamKind: 'desktop',
        streamKey: currentStreamKey,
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
        const windowId = `display-${displayId}`;
        const streamId = deriveDesktopStreamId(sessionId, {
          appBundleId: bundleForDesktop,
          displayId,
          metadata: {
            desktopStreamMode: 'desktop',
            displayId,
            desktopAppleBundleId: bundleForDesktop,
          },
        } as Record<string, unknown>);

        const streamLabel = `${labelBase} ${displayIds.length > 1 ? `#${index + 1}` : ''}`.trim();

        safeWrite({
          type: 'desktop_stream_begin',
          data: {
            sessionId,
            streamId,
            toolName,
            appBundleId: bundleForDesktop,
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
            toolName: toolName ?? streamLabel,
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
                desktopAppleBundleId: bundleForDesktop,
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
                  appBundleId: bundleForDesktop,
                  toolName,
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

      setDesktopStreamState(currentStreamKey, {
        stops: unsubscribeFunctions,
        toolName,
        appBundleId: bundleForDesktop,
        windowIds,
        windowCount: displayIds.length,
        firstFrameSent: false,
        streams: streamEntries,
        streamKind: 'desktop',
        streamKey: currentStreamKey,
      });

      return;
    }

    if (bundleId && desktopCapturerService) {
      // Optionally launch in background
      try {
        await desktopCapturerService.openApplication(bundleId);
      } catch (error) {
        console.warn(
          `⚠️ [DesktopStreamController] Failed to open bundle ${bundleId} in background:`,
          error
        );
      }
    }

    console.log(`🔍 [DesktopStreamController] Looking for windows for bundle ID: ${bundleId}`);
    let windows = bundleId ? await desktopCapturerService.listWindows(bundleId) : [];

    if (windows.length === 0 && bundleId) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        console.log(`🔄 [DesktopStreamController] Retry ${attempt}/3 for ${bundleId}`);
        await new Promise(resolve => setTimeout(resolve, 1000));
        windows = await desktopCapturerService.listWindows(bundleId);
        if (windows.length > 0) {
          console.log(
            `✅ [DesktopStreamController] Found ${windows.length} window(s) on retry ${attempt}`
          );
          break;
        }
      }
    }

    if (windows.length === 0) {
      console.warn(`⚠️ [DesktopStreamController] No windows found for bundle ID: ${bundleId}`);
      const endStreamId = deriveDesktopStreamId(sessionId, {
        metadata: { desktopAppleBundleId: bundleId },
      });
      safeWrite({
        type: 'desktop_stream_end',
        data: {
          sessionId,
          reason: 'window_not_found',
          appBundleId: bundleId,
          streamId: endStreamId,
          message: `Unable to find any windows for ${bundleId}. Open the app manually or check if it's installed.`,
        },
      });
      if (streamKey) {
        deleteDesktopStreamState(streamKey);
      }
      return;
    }

    console.log(
      `✅ [DesktopStreamController] Found ${windows.length} window(s) for ${bundleId}:`,
      windows.map(window => window.name)
    );

    const currentStreamKey = streamKey!;
    const unsubscribeFunctions: Array<() => Promise<void>> = [];
    const streamEntries: Array<{
      streamId: string;
      windowId: string;
      windowIndex: number;
      windowNumber: number;
      label?: string | null;
    }> = [];

    windows.forEach((window, windowIndex) => {
      const windowNumber = windowIndex + 1;
      const streamId = deriveDesktopStreamId(sessionId, {
        appBundleId: bundleId ?? undefined,
        windowId: window.id,
        metadata: {
          desktopAppleBundleId: bundleId ?? undefined,
          windowId: window.id,
        },
      } as Record<string, unknown>);
      const baseLabel =
        (typeof window.appName === 'string' && window.appName.trim().length > 0
          ? window.appName.trim()
          : undefined) ??
        (typeof window.name === 'string' && window.name.trim().length > 0
          ? window.name.trim()
          : undefined) ??
        'App Stream';
      const streamLabel = baseLabel;
      const effectiveToolName = toolName ?? streamLabel;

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
          appName: window.appName,
          windowId: window.id,
          windowTitle: window.name,
          windowIndex,
          windowNumber,
          totalWindows: windows.length,
          bounds: window.bounds ?? null,
        },
      });

      if (agentId) {
        liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: 'app',
          title: streamLabel,
          toolName: effectiveToolName,
          status: 'running',
          updatedAt: Date.now(),
          media: {
            kind: 'text',
            text: `Capturing ${streamLabel}…`,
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
        });
      }
    });

    for (const streamEntry of streamEntries) {
      try {
        const unsubscribe = await desktopCapturerService.startWindowCapture(
          streamEntry.windowId,
          frame => {
            const metadata = {
              ...(frame.metadata ?? {}),
            };
            const throttleKey = `${sessionId}:desktop:${streamEntry.windowId}`;
            enqueueFrameEmission(
              desktopFrameThrottle,
              throttleKey,
              DESKTOP_STREAM_FRAME_INTERVAL_MS,
              () => {
                safeWrite({
                  type: 'desktop_stream_frame',
                  data: {
                    sessionId,
                    streamId: streamEntry.streamId,
                    appBundleId: bundleId,
                    toolName,
                    windowId: streamEntry.windowId,
                    windowIndex: streamEntry.windowIndex,
                    windowNumber: streamEntry.windowNumber,
                    frame: frame.data,
                    format: frame.format,
                    metadata,
                  },
                });
              }
            );

            const state = getDesktopStreamState(currentStreamKey);
            if (state && !state.firstFrameSent) {
              state.firstFrameSent = true;
              setDesktopStreamState(currentStreamKey, state);
            }
          },
          {
            format: 'jpeg',
            quality: 60,
          }
        );
        unsubscribeFunctions.push(unsubscribe);
      } catch (error) {
        console.warn(
          `⚠️ [DesktopStreamController] Failed to start capture for window ${streamEntry.windowId}:`,
          error
        );
      }
    }

    const stateToolName =
      toolName ?? streamEntries[0]?.label ?? 'App Stream';

    setDesktopStreamState(currentStreamKey, {
      stops: unsubscribeFunctions,
      toolName: stateToolName,
      appBundleId: bundleId,
      windowIds: streamEntries.map(entry => entry.windowId),
      windowCount: streamEntries.length,
      firstFrameSent: false,
      streams: streamEntries,
      streamKind: 'app',
      streamKey: currentStreamKey,
    });
  };

  const stopDesktopStream = async (
    reason?: string,
    targetStreamKey?: string | null
  ): Promise<void> => {
    const normalizedKey =
      targetStreamKey && targetStreamKey.trim().length > 0 ? targetStreamKey.trim() : null;

    const targetPairs: Array<[string, DesktopStreamState]> =
      normalizedKey !== null
        ? (() => {
            const state = getDesktopStreamState(normalizedKey);
            return state ? [[normalizedKey, state]] : [];
          })()
        : listDesktopStreamStates();

    if (targetPairs.length === 0) {
      return;
    }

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

    for (const [streamKey, activeStream] of targetPairs) {
      (activeStream.windowIds ?? []).forEach(windowId => {
        clearFrameThrottle(desktopFrameThrottle, `${sessionId}:desktop:${windowId}`);
      });

      deleteDesktopStreamState(streamKey);

      console.log(
        `🛑 [DesktopStreamController] Stopping ${activeStream.stops.length} desktop capture(s)`
      );

      for (let index = 0; index < activeStream.stops.length; index++) {
        try {
          await activeStream.stops[index]();
          console.log(
            `✅ [DesktopStreamController] Stopped capture ${index + 1}/${activeStream.stops.length}`
          );
        } catch (error) {
          console.warn(
            `⚠️ [DesktopStreamController] Failed to stop desktop capture ${index + 1}/${activeStream.stops.length}:`,
            error
          );
        }
      }

      const streamTypeForReplay: 'app' | 'desktop' =
        activeStream.streamKind === 'desktop' ? 'desktop' : 'app';
      const defaultLabel = streamTypeForReplay === 'desktop' ? 'Desktop Stream' : 'App Stream';
      const streamStops =
        activeStream.streams && activeStream.streams.length > 0
          ? activeStream.streams
          : [
              {
                streamId: deriveDesktopStreamId(sessionId, {
                  appBundleId: activeStream.appBundleId ?? undefined,
                } as Record<string, unknown>),
                windowId: activeStream.windowIds?.[0] ?? 'unknown',
                windowIndex: 0,
                windowNumber: 1,
                label:
                  streamTypeForReplay === 'desktop'
                    ? 'Desktop 1 Stream'
                    : activeStream.toolName ?? defaultLabel,
              },
            ];

      const streamStatus =
        reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended';
      const statusMessage =
        reason === 'window_not_found'
          ? streamTypeForReplay === 'desktop'
            ? 'Desktop stream ended because no displays were available.'
            : 'App stream ended because no windows were available.'
          : reason === 'error'
            ? streamTypeForReplay === 'desktop'
              ? 'Desktop stream ended due to an error.'
              : 'App stream ended due to an error.'
            : null;

      for (const entry of streamStops) {
        const desktopIndex =
          streamTypeForReplay === 'desktop'
            ? typeof entry.windowIndex === 'number'
              ? entry.windowIndex + 1
              : typeof entry.windowNumber === 'number'
                ? entry.windowNumber
                : null
            : null;
        const streamLabel =
          streamTypeForReplay === 'desktop'
            ? desktopIndex
              ? `Desktop ${desktopIndex} Stream`
              : 'Desktop Stream'
            : entry.label ?? activeStream.toolName ?? defaultLabel;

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
          },
        });

        if (!agentId) {
          continue;
        }

        try {
          const baseMetadata: Record<string, unknown> = {
            appBundleId: activeStream.appBundleId ?? null,
            windowId: entry.windowId,
            windowIndex: entry.windowIndex,
            windowNumber: entry.windowNumber,
            windowCount: activeStream.windowCount,
            streamKind: activeStream.streamKind,
            recordingPending: false,
          };

          const placeholderLabel = streamLabel;
          const placeholderText =
            streamTypeForReplay === 'desktop'
              ? 'Generating desktop replay…'
              : 'Generating app replay…';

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

          liveStreamStateService.persistLiveStreamSnapshot(
            agentId,
            sessionId,
            entry.streamId,
            {
              streamType: streamTypeForReplay,
              title: placeholderLabel,
              toolName: placeholderLabel,
              status: streamStatus,
              media: placeholderMedia,
              recordingPath: recordingAssetUri ?? undefined,
              thumbnailPath: thumbnailAssetUri ?? undefined,
            }
          );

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
                    durationSeconds: 2,
                    fps: 12,
                    preset: 'ultrafast',
                  }
                )) ?? sharedBrowserRecordingInfo ?? undefined;

              if (!recordingInfo) {
                liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, entry.streamId, {
                  streamType: streamTypeForReplay,
                  title: placeholderLabel,
                  toolName: activeStream.toolName ?? placeholderLabel,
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
                });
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
                streamType: streamTypeForReplay,
                title: placeholderLabel,
                toolName: activeStream.toolName ?? placeholderLabel,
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
                streamType: streamTypeForReplay,
                title: placeholderLabel,
                toolName: activeStream.toolName ?? placeholderLabel,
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
            `⚠️ [DesktopStreamController] Failed to persist app stream end snapshot for ${entry.streamId}:`,
            persistError
          );
        }
      }
    }
  };

  return {
    resolveStreamKeyFromPayload,
    startDesktopStream,
    stopDesktopStream,
  };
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
  }

  const fallbackPath = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'recordings', 'desktop-last-frame.png'],
    { ensureParent: false }
  );
  return fs.existsSync(fallbackPath) ? fallbackPath : null;
};

const extractAppNameFromTool = (toolEventData: any): string | null => {
  if (!toolEventData) {
    return null;
  }

  if (
    toolEventData.metadata?.desktopAppleBundleId &&
    typeof toolEventData.metadata.desktopAppleBundleId === 'string'
  ) {
    return toolEventData.metadata.desktopAppleBundleId;
  }

  return null;
};
