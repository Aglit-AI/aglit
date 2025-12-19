import { createBrowserStreamController } from '../../../../packages/desktop-app/api/src/services/provider-invocation/execution/handlers/browser-stream-controller';
import { InvocationStreamRegistry } from '../../../../packages/desktop-app/api/src/services/provider-invocation/execution/handlers/stream-registry';
import type { FrameThrottleState } from '../../../../packages/desktop-app/api/src/services/provider-invocation/execution/utils/stream-throttle';

describe('BrowserStreamController', () => {
  it('waits for a session before starting a screencast', async () => {
    const streamRegistry = new InvocationStreamRegistry();
    const browserFrameThrottle = new Map<string, FrameThrottleState>();
    const clearFrameThrottle = jest.fn((map: Map<string, FrameThrottleState>, key: string) => {
      map.delete(key);
    });
    const enqueueFrameEmission = jest.fn(
      (_map: Map<string, FrameThrottleState>, _key: string, _interval: number, emit: () => void) => {
        emit();
      }
    );
    const safeWrite = jest.fn();

    let sessionCalls = 0;
    const mockedSession = {} as any;
    const browserService = {
      getSession: jest.fn(() => {
        sessionCalls += 1;
        return sessionCalls >= 4 ? mockedSession : undefined;
      }),
      startScreencast: jest.fn(async () => {
        return async () => {};
      }),
    };

    const controller = createBrowserStreamController({
      sessionId: 'test-session',
      streamRegistry,
      browserService: browserService as unknown as Parameters<
        typeof createBrowserStreamController
      >[0]['browserService'],
      browserFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    });

    await controller.startBrowserStream({ toolName: 'test-tool' });

    expect(browserService.startScreencast).toHaveBeenCalledTimes(1);
    expect(sessionCalls).toBeGreaterThanOrEqual(4);
    expect(streamRegistry.getBrowserStream('test-session')).toBeDefined();
    expect(safeWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'browser_stream_begin',
        data: expect.objectContaining({
          sessionId: 'test-session',
          toolName: 'test-tool',
          focus: false,
          streamId: 'browser-stream-test-session',
        }),
      })
    );
  });
});
