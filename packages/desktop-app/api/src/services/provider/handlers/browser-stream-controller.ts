import { BrowserService } from '../../core/browser-service';
import { StreamStateRepository } from '../../live-stream/stream-state-repository';
import type { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import {
  BROWSER_STREAM_FRAME_INTERVAL_DEFAULT_MS,
  BROWSER_STREAM_FRAME_INTERVAL_FOCUSED_MS,
  BROWSER_STREAM_SAMPLE_RATE_DEFAULT,
  BROWSER_STREAM_SAMPLE_RATE_FOCUSED,
  FrameThrottleState,
} from '../utils/stream-throttle';
import { deriveBrowserStreamId } from '../utils/tool-event-utils';
import { InvocationStreamRegistry } from './stream-registry';

const SESSION_READY_TIMEOUT_MS = 15_000;
const SESSION_READY_POLL_INTERVAL_MS = 100;

export interface BrowserStreamControllerDeps {
  agentId: string;
  sessionId: string;
  streamRegistry: InvocationStreamRegistry;
  browserService?: BrowserService;
  liveStreamStateService: StreamStateRepository;
  streamControllerService: LiveStreamControllerService;
  browserFrameThrottle: Map<string, FrameThrottleState>;
  clearFrameThrottle: (map: Map<string, FrameThrottleState>, key: string) => void;
  enqueueFrameEmission: (
    map: Map<string, FrameThrottleState>,
    key: string,
    interval: number,
    emit: () => void | Promise<void>
  ) => void;
  safeWrite: (event: Record<string, unknown>) => void;
}

export interface BrowserStreamController {
  startBrowserStream: (
    toolEventData: any,
    options?: { force?: boolean; label?: string | null }
  ) => Promise<void>;
  stopBrowserStream: (reason?: string) => Promise<void>;
}

export const createBrowserStreamController = (
  deps: BrowserStreamControllerDeps
): BrowserStreamController => {
  const {
    agentId,
    sessionId,
    streamRegistry,
    browserService,
    liveStreamStateService,
    streamControllerService,
    browserFrameThrottle,
    clearFrameThrottle,
    enqueueFrameEmission,
    safeWrite,
  } = deps;

  const browserThrottleKey = `${sessionId}:browser`;
  const lastFramePersistTimestamp = new Map<string, number>();

  const startBrowserStream = async (
    toolEventData: any,
    options?: { force?: boolean; label?: string | null }
  ): Promise<void> => {
    if (!browserService) {
      return;
    }

    if (streamRegistry.hasBrowserStream(sessionId)) {
      if (options?.force) {
        await stopBrowserStream('force_restart');
      } else {
        return;
      }
    }

    const metadataRecord =
      toolEventData?.metadata && typeof toolEventData.metadata === 'object'
        ? (toolEventData.metadata as Record<string, any>)
        : {};
    const configuredLabel =
      typeof options?.label === 'string' && options.label.trim().length > 0
        ? options.label.trim()
        : typeof metadataRecord.browserStreamLabel === 'string'
          ? metadataRecord.browserStreamLabel.trim()
          : '';
    const defaultBrowserLabel = 'Browser';
    const toolLabel = configuredLabel.length > 0 ? configuredLabel : defaultBrowserLabel;
    const focusRequested =
      toolEventData?.focus === true ||
      toolEventData?.focus === 'true' ||
      metadataRecord.focus === true ||
      metadataRecord.focus === 'true' ||
      options?.force === true;
    if (focusRequested) {
      metadataRecord.focus = true;
    }

    clearFrameThrottle(browserFrameThrottle, browserThrottleKey);
    const frameIntervalMs = focusRequested
      ? BROWSER_STREAM_FRAME_INTERVAL_FOCUSED_MS
      : BROWSER_STREAM_FRAME_INTERVAL_DEFAULT_MS;
    const frameSampleRate = focusRequested
      ? BROWSER_STREAM_SAMPLE_RATE_FOCUSED
      : BROWSER_STREAM_SAMPLE_RATE_DEFAULT;
    const frameQuality = focusRequested ? 65 : 60;
    console.log('[BrowserStreamController] Starting browser stream', {
      sessionId,
      toolLabel,
      focusRequested,
      frameIntervalMs,
      frameSampleRate,
      frameQuality,
    });

    const requestedBrowserId =
      typeof metadataRecord.browserId === 'string' && metadataRecord.browserId.trim().length > 0
        ? metadataRecord.browserId.trim()
        : undefined;
    let streamId = deriveBrowserStreamId(sessionId, {
      browserId: requestedBrowserId,
    });

    streamRegistry.setBrowserStream(sessionId, {
      stop: async () => {},
      toolName: toolLabel,
      streamId,
    });

    const ensureSessionReady = async (): Promise<boolean> => {
      if (!browserService) {
        return false;
      }

      const existingSession = browserService.getSession(sessionId);
      if (existingSession) {
        return true;
      }

      const deadline = Date.now() + SESSION_READY_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, SESSION_READY_POLL_INTERVAL_MS));
        if (browserService.getSession(sessionId)) {
          return true;
        }
      }

      return false;
    };

    if (!(await ensureSessionReady())) {
      console.warn(
        `⚠️ [BrowserStreamController] Timed out waiting for browser session ${sessionId} before starting screencast`
      );
      streamRegistry.deleteBrowserStream(sessionId);
      clearFrameThrottle(browserFrameThrottle, browserThrottleKey);
      return;
    }

    try {
      let frameSequence = 0;
      const session = browserService.getSession(sessionId);
      const browserId = session?.browserId || 'default';
      streamId = deriveBrowserStreamId(sessionId, { browserId });

      // Get viewport size from browser page (defaults to 1920x1080 if not available)
      let viewportWidth = 1920;
      let viewportHeight = 1080;
      if (session?.page) {
        const viewport = session.page.viewportSize();
        if (viewport) {
          viewportWidth = viewport.width;
          viewportHeight = viewport.height;
        }
      }

      const unsubscribe = await browserService.startScreencast(
        sessionId,
        frame => {
          const receivedAt = Date.now();
          const metadata = {
            ...(frame.metadata ?? {}),
            ...(focusRequested ? { focus: true } : {}),
            sequence: ++frameSequence,
            receivedAt,
            previewFramePath: undefined as string | undefined,
            previewFrameLocalPath: undefined as string | undefined,
            browserId,
          };

          const emit = async () => {
            const sentAt = Date.now();

            // Get current URL from browser page
            let currentUrl: string | undefined;
            try {
              currentUrl = browserService?.getDisplayUrlForSession(sessionId);
            } catch (urlError) {
              // URL retrieval failed, continue without it
            }

            const payloadMetadata = {
              ...metadata,
              sentAt,
              delayMs: Math.max(0, sentAt - receivedAt),
              ...(currentUrl ? { url: currentUrl } : {}),
            };

            // Persist frame to disk (every 1s) instead of sending base64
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
                    payloadMetadata.previewFramePath = persisted.path;
                    payloadMetadata.previewFrameLocalPath = persisted.localPath;

                    // Update state snapshot with frame path and URL
                    try {
                      await streamControllerService.persistStreamSnapshot({
                        agentId,
                        sessionId,
                        streamId,
                        streamType: 'browser',
                        snapshot: {
                          title: toolLabel,
                          status: 'running',
                          updatedAt: now,
                          ...(currentUrl ? { url: currentUrl } : {}),
                          media: {
                            kind: 'image',
                            path: persisted.path,
                            mimeType: persisted.mimeType,
                            label: toolLabel,
                            metadata: {
                              ...payloadMetadata,
                              previewCapturedAt: now,
                            },
                          },
                        },
                      });
                    } catch (snapshotError) {
                      console.warn(
                        `⚠️ [BrowserStreamController] Failed to update snapshot for ${streamId}:`,
                        snapshotError
                      );
                    }
                  }
                } catch (persistError) {
                  console.warn(
                    `⚠️ [BrowserStreamController] Failed to persist preview frame for ${streamId}:`,
                    persistError
                  );
                }
              }
            }

            // Send frame path instead of inline data to avoid SSE size limits
            const framePath = payloadMetadata.previewFramePath;

            safeWrite({
              type: 'browser_stream_frame',
              data: {
                sessionId,
                streamId,
                toolName: toolLabel,
                format: frame.format,
                frame: framePath || null,
                metadata: payloadMetadata,
                ...(focusRequested ? { focus: true } : {}),
              },
            });
          };

          enqueueFrameEmission(browserFrameThrottle, browserThrottleKey, frameIntervalMs, emit);
        },
        {
          format: 'jpeg',
          quality: 60,
          everyNthFrame: frameSampleRate,
          maxWidth: viewportWidth,
          maxHeight: viewportHeight,
        }
      );

      if (!streamRegistry.hasBrowserStream(sessionId)) {
        await unsubscribe();
        return;
      }

      streamRegistry.setBrowserStream(sessionId, {
        stop: unsubscribe,
        toolName: toolLabel,
        streamId,
      });

      safeWrite({
        type: 'browser_stream_begin',
        data: {
          sessionId,
          streamId,
          toolName: toolLabel,
          focus: focusRequested,
        },
      });
    } catch (error) {
      console.warn('⚠️ [BrowserStreamController] Failed to start browser screencast:', error);
      streamRegistry.deleteBrowserStream(sessionId);
      clearFrameThrottle(browserFrameThrottle, browserThrottleKey);
    }
  };

  const stopBrowserStream = async (reason?: string): Promise<void> => {
    const activeStream = streamRegistry.getBrowserStream(sessionId);
    if (!activeStream) {
      return;
    }

    streamRegistry.deleteBrowserStream(sessionId);
    clearFrameThrottle(browserFrameThrottle, browserThrottleKey);

    try {
      await activeStream.stop();
    } catch (error) {
      console.warn('⚠️ [BrowserStreamController] Failed to stop browser screencast:', error);
    }

    const exitMessage =
      reason === 'error' ? 'Browser stream ended due to an error.' : 'App closed.';

    safeWrite({
      type: 'browser_stream_end',
      data: {
        sessionId,
        streamId: activeStream.streamId ?? null,
        toolName: activeStream.toolName ?? null,
        reason: reason ?? null,
        message: exitMessage,
      },
    });
  };

  return {
    startBrowserStream,
    stopBrowserStream,
  };
};
