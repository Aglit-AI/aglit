import { BrowserService } from '../../../core/browser-service';
import {
  BROWSER_STREAM_FRAME_INTERVAL_DEFAULT_MS,
  BROWSER_STREAM_FRAME_INTERVAL_FOCUSED_MS,
  BROWSER_STREAM_SAMPLE_RATE_DEFAULT,
  BROWSER_STREAM_SAMPLE_RATE_FOCUSED,
  FrameThrottleState,
} from '../utils/stream-throttle';
import { BrowserStreamState, InvocationStreamRegistry } from './stream-registry';
import { compressFrameIfNeeded } from './stream-controller-utils';

const SESSION_READY_TIMEOUT_MS = 15_000;
const SESSION_READY_POLL_INTERVAL_MS = 100;

export interface BrowserStreamControllerDeps {
  sessionId: string;
  streamRegistry: InvocationStreamRegistry;
  browserService?: BrowserService;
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
    sessionId,
    streamRegistry,
    browserService,
    browserFrameThrottle,
    clearFrameThrottle,
    enqueueFrameEmission,
    safeWrite,
  } = deps;

  const browserThrottleKey = `${sessionId}:browser`;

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

    streamRegistry.setBrowserStream(sessionId, {
      stop: async () => {},
      toolName: toolLabel,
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
      const unsubscribe = await browserService.startScreencast(
        sessionId,
        frame => {
          const receivedAt = Date.now();
          const metadata = {
            ...(frame.metadata ?? {}),
            ...(focusRequested ? { focus: true } : {}),
            sequence: ++frameSequence,
            receivedAt,
          };

          const emit = async () => {
            const sentAt = Date.now();
            const payloadMetadata = {
              ...metadata,
              sentAt,
              delayMs: Math.max(0, sentAt - receivedAt),
            };

            // Compress frame if needed to prevent SSE fragmentation
            const { frameData, format } = await compressFrameIfNeeded(frame.data, frame.format);

            safeWrite({
              type: 'browser_stream_frame',
              data: {
                sessionId,
                toolName: toolLabel,
                format,
                frame: frameData,
                metadata: payloadMetadata,
                ...(focusRequested ? { focus: true } : {}),
              },
            });
          };

          enqueueFrameEmission(browserFrameThrottle, browserThrottleKey, frameIntervalMs, emit);
        },
        {
          format: 'jpeg',
          quality: frameQuality,
          everyNthFrame: frameSampleRate,
        }
      );

      if (!streamRegistry.hasBrowserStream(sessionId)) {
        await unsubscribe();
        return;
      }

      streamRegistry.setBrowserStream(sessionId, {
        stop: unsubscribe,
        toolName: toolLabel,
      });

      safeWrite({
        type: 'browser_stream_begin',
        data: {
          sessionId,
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
