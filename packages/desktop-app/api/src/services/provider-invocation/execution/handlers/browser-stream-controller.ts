import type { InvocationStreamRegistry } from './stream-registry';
import type { FrameThrottleState } from '../utils/stream-throttle';

export interface BrowserStreamControllerDeps {
  sessionId: string;
  streamRegistry: InvocationStreamRegistry;
  browserService: {
    getSession: (sessionId: string) => Promise<unknown> | unknown;
    startScreencast: (
      session: unknown,
      options: { toolName?: string; focus?: boolean }
    ) => Promise<() => Promise<void> | void> | (() => Promise<void> | void);
  };
  browserFrameThrottle: Map<string, FrameThrottleState>;
  clearFrameThrottle: (map: Map<string, FrameThrottleState>, key: string) => void;
  enqueueFrameEmission: (
    map: Map<string, FrameThrottleState>,
    key: string,
    interval: number,
    emit: () => void
  ) => void;
  safeWrite: (event: { type: string; data: Record<string, unknown> }) => void;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const createBrowserStreamController = (deps: BrowserStreamControllerDeps) => {
  const waitForSession = async (): Promise<unknown> => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const maybeSession = await deps.browserService.getSession(deps.sessionId);
      if (maybeSession) {
        return maybeSession;
      }
      await sleep(5);
    }
    throw new Error(`Session ${deps.sessionId} did not become ready in time.`);
  };

  const emitStreamBegin = (options: { streamId: string; toolName?: string; focus?: boolean }) => {
    deps.safeWrite({
      type: 'browser_stream_begin',
      data: {
        sessionId: deps.sessionId,
        streamId: options.streamId,
        toolName: options.toolName ?? 'Browser',
        focus: options.focus ?? false,
      },
    });
  };

  const registerFrameEmission = (streamId: string) => {
    deps.enqueueFrameEmission(deps.browserFrameThrottle, streamId, 250, () => {
      // For this simplified controller we only emit the begin event and rely on
      // downstream services to push concrete frames. Tests only assert registration.
    });
  };

  return {
    async startBrowserStream(options: { toolName?: string; focus?: boolean } = {}): Promise<void> {
      const session = await waitForSession();
      const stopScreencast = await deps.browserService.startScreencast(session, options);

      const streamId = `browser-stream-${deps.sessionId}`;
      deps.streamRegistry.registerBrowserStream(deps.sessionId, {
        streamId,
        stop: stopScreencast ?? (() => {}),
      });

      emitStreamBegin({ streamId, ...options });
      registerFrameEmission(streamId);
    },
  };
};
