/// <reference types="jest" />
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { getContainedMediaContentRect, getCoveredMediaContentRect } from './mediaContentRect';
import { useVisualStreamInteraction } from './useVisualStreamInteraction';

const executeToolMock = jest.fn();

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

const ClickHarness = ({
  streamType,
  windowId,
  tabId,
  directInputFallback,
}: {
  streamType: 'browser' | 'app';
  windowId?: string;
  tabId?: number;
  directInputFallback?: (payload: Record<string, unknown>) => Promise<void>;
}) => {
  const interaction = useVisualStreamInteraction({
    sessionId: 'session-1',
    streamId: 'stream-1',
    webrtcSessionId: 'webrtc-1',
    agentId: 'agent-1',
    streamType,
    windowId,
    tabId,
    appId: streamType === 'app' ? 'com.google.Chrome' : 'browser',
    enabled: true,
    directInputFallback,
  });

  return (
    <>
      <button type="button" onClick={() => void interaction.click({ x: 10, y: 20 })}>
        Click
      </button>
      <button
        type="button"
        onClick={() => void interaction.scroll({ deltaX: 0, deltaY: 120, x: 10, y: 20 })}
      >
        Scroll
      </button>
      <button type="button" onClick={() => void interaction.type({ text: 'hello' })}>
        Type
      </button>
    </>
  );
};

const DirectInputHarness = ({
  directInputTransport,
  directInputFallback,
  preferFallbackInputTransport = false,
  requireDirectInputTransport = false,
}: {
  directInputTransport: {
    isReady: (transport?: 'reliable' | 'volatile') => boolean;
    sendReliable: (payload: Record<string, unknown>) => boolean;
    sendVolatile: (payload: Record<string, unknown>) => boolean;
    subscribeReliableDeliveryFailures?: (
      handler: (payload: Record<string, unknown>) => void
    ) => () => void;
  };
  directInputFallback?: (payload: Record<string, unknown>) => Promise<void>;
  preferFallbackInputTransport?: boolean;
  requireDirectInputTransport?: boolean;
}) => {
  const interaction = useVisualStreamInteraction({
    sessionId: 'session-1',
    streamId: 'stream-1',
    webrtcSessionId: 'webrtc-1',
    agentId: 'agent-1',
    streamType: 'desktop',
    displayId: 2,
    enabled: true,
    directInputTransport,
    directInputFallback,
    preferFallbackInputTransport,
    requireDirectInputTransport,
  });

  return (
    <>
      <button
        type="button"
        onClick={() =>
          void interaction.click({
            x: 100,
            y: 120,
            clickType: 'left',
            coordinateSystem: 'display',
          })
        }
      >
        Direct click
      </button>
      <button
        type="button"
        onClick={() =>
          void interaction.move({
            x: 100,
            y: 120,
            coordinateSystem: 'display',
          })
        }
      >
        Direct move
      </button>
      <button
        type="button"
        onClick={() => {
          void interaction.move({ x: 110, y: 120, coordinateSystem: 'display' });
          void interaction.move({ x: 150, y: 160, coordinateSystem: 'display' });
          void interaction.move({ x: 190, y: 200, coordinateSystem: 'display' });
        }}
      >
        Direct move burst
      </button>
      <button
        type="button"
        onClick={() => {
          void interaction.mouseDown({
            x: 100,
            y: 120,
            clickType: 'left',
            coordinateSystem: 'display',
          });
          void interaction.mouseDrag({
            x: 150,
            y: 160,
            clickType: 'left',
            coordinateSystem: 'display',
          });
          void interaction.mouseDrag({
            x: 190,
            y: 200,
            clickType: 'left',
            coordinateSystem: 'display',
          });
          void interaction.mouseUp({
            x: 220,
            y: 230,
            clickType: 'left',
            coordinateSystem: 'display',
          });
        }}
      >
        Direct streaming drag
      </button>
      <button
        type="button"
        onClick={() =>
          void interaction.drag({
            fromX: 100,
            fromY: 120,
            toX: 220,
            toY: 260,
            coordinateSystem: 'display',
          })
        }
      >
        Direct drag
      </button>
      <button
        type="button"
        onClick={() =>
          void interaction.scroll({
            deltaX: 0,
            deltaY: 180,
            x: 100,
            y: 120,
            coordinateSystem: 'display',
          })
        }
      >
        Direct scroll
      </button>
      <button
        type="button"
        onClick={() => {
          void interaction.scroll({ deltaX: 0, deltaY: 20, coordinateSystem: 'display' });
          void interaction.scroll({ deltaX: 0, deltaY: 30, coordinateSystem: 'display' });
          void interaction.scroll({ deltaX: 0, deltaY: 40, coordinateSystem: 'display' });
        }}
      >
        Direct scroll burst
      </button>
      <button
        type="button"
        onClick={() => {
          void interaction.type({ text: 'A' });
          void interaction.type({ text: 'B' });
          void interaction.type({ text: 'C' });
        }}
      >
        Direct type burst
      </button>
      <button
        type="button"
        onClick={() =>
          void interaction.key({
            key: 'c',
            modifiers: { control: true },
          })
        }
      >
        Direct control key
      </button>
      <button type="button" onClick={() => void interaction.clipboard({ text: 'clipboard text' })}>
        Direct clipboard
      </button>
    </>
  );
};

describe('useVisualStreamInteraction', () => {
  beforeEach(() => {
    executeToolMock.mockReset();
  });

  it('does not fall back to tool execution for browser clicks', async () => {
    render(<ClickHarness streamType="browser" windowId="644907453" tabId={644907453} />);

    fireEvent.click(screen.getByText('Click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it('does not fall back to tool execution for browser scroll', async () => {
    render(<ClickHarness streamType="browser" windowId="644907453" tabId={644907453} />);

    fireEvent.click(screen.getByText('Scroll'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it('uses the direct input fallback for browser clicks when transport is unavailable', async () => {
    const fallbackMock = jest.fn(async () => undefined);
    render(
      <ClickHarness
        streamType="browser"
        windowId="644907453"
        tabId={644907453}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'click',
        x: 10,
        y: 20,
        target: expect.objectContaining({
          streamType: 'browser',
          chatSessionId: 'session-1',
          streamId: 'stream-1',
          webrtcSessionId: 'webrtc-1',
          tabId: 644907453,
          windowId: '644907453',
        }),
      })
    );
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it('uses the direct input fallback for typing when transport is unavailable', async () => {
    const fallbackMock = jest.fn(async () => undefined);
    render(
      <ClickHarness
        streamType="browser"
        windowId="644907453"
        tabId={644907453}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Type'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'type',
        text: 'hello',
        target: expect.objectContaining({
          streamType: 'browser',
          tabId: 644907453,
          windowId: '644907453',
        }),
      })
    );
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it('sends desktop display-coordinate clicks over the reliable WebRTC channel', async () => {
    const sendReliable = jest.fn(() => true);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable,
          sendVolatile: jest.fn(() => true),
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendReliable).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'click',
        x: 100,
        y: 120,
        clickType: 'left',
        coordinateSystem: 'display',
        target: expect.objectContaining({
          streamType: 'desktop',
          chatSessionId: 'session-1',
          streamId: 'stream-1',
          webrtcSessionId: 'webrtc-1',
          displayId: 2,
        }),
      })
    );
  });

  it('prefers the ordered fallback when an embedded client cannot trust an open channel', async () => {
    const sendReliable = jest.fn(() => true);
    const fallbackMock = jest.fn(async () => undefined);
    render(
      <DirectInputHarness
        preferFallbackInputTransport
        directInputTransport={{
          isReady: () => true,
          sendReliable,
          sendVolatile: jest.fn(() => true),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendReliable).not.toHaveBeenCalled();
    expect(fallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'click',
        seq: 1,
        inputDebugId: expect.any(String),
        target: expect.objectContaining({
          streamType: 'desktop',
          chatSessionId: 'session-1',
          displayId: 2,
        }),
      })
    );
  });

  it('never falls back reliable desktop input when direct transport is required', async () => {
    const fallbackMock = jest.fn(async () => undefined);
    let reportDeliveryFailure: ((payload: Record<string, unknown>) => void) | undefined;
    render(
      <DirectInputHarness
        requireDirectInputTransport
        directInputTransport={{
          isReady: () => false,
          sendReliable: jest.fn(() => false),
          sendVolatile: jest.fn(() => false),
          subscribeReliableDeliveryFailures: handler => {
            reportDeliveryFailure = handler;
            return () => undefined;
          },
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct click'));
    reportDeliveryFailure?.({ type: 'click', x: 100, y: 120 });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(reportDeliveryFailure).toBeUndefined();
    expect(fallbackMock).not.toHaveBeenCalled();
  });

  it('falls back when the reliable WebRTC channel throws during send', async () => {
    const fallbackMock = jest.fn(async () => undefined);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable: jest.fn(() => {
            throw new Error('channel closed');
          }),
          sendVolatile: jest.fn(() => true),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'click',
        x: 100,
        y: 120,
        clickType: 'left',
        coordinateSystem: 'display',
        target: expect.objectContaining({
          streamType: 'desktop',
          displayId: 2,
        }),
      })
    );
  });

  it('sends desktop display-coordinate drags over the reliable WebRTC channel', async () => {
    const sendReliable = jest.fn(() => true);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable,
          sendVolatile: jest.fn(() => true),
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct drag'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendReliable).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'drag',
        fromX: 100,
        fromY: 120,
        toX: 220,
        toY: 260,
        coordinateSystem: 'display',
        target: expect.objectContaining({
          streamType: 'desktop',
          displayId: 2,
        }),
      })
    );
  });

  it('sends desktop display-coordinate moves over the volatile WebRTC channel', async () => {
    const sendVolatile = jest.fn(() => true);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable: jest.fn(() => true),
          sendVolatile,
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct move'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendVolatile).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'move',
        x: 100,
        y: 120,
        coordinateSystem: 'display',
        target: expect.objectContaining({
          streamType: 'desktop',
          displayId: 2,
        }),
      })
    );
  });

  it('sends desktop display-coordinate scroll origins over the volatile WebRTC channel', async () => {
    const sendVolatile = jest.fn(() => true);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable: jest.fn(() => true),
          sendVolatile,
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct scroll'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendVolatile).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scroll',
        deltaX: 0,
        deltaY: 180,
        x: 100,
        y: 120,
        coordinateSystem: 'display',
        target: expect.objectContaining({
          streamType: 'desktop',
          displayId: 2,
        }),
      })
    );
  });

  it('uses the reliable channel when the volatile scroll channel is unavailable', async () => {
    const sendReliable = jest.fn(() => true);
    const sendVolatile = jest.fn(() => false);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: transport => transport !== 'volatile',
          sendReliable,
          sendVolatile,
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct scroll'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendVolatile).not.toHaveBeenCalled();
    expect(sendReliable).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scroll', deltaY: 180 })
    );
  });

  it('uses the bounded input fallback when both WebRTC scroll channels are unavailable', async () => {
    const fallbackMock = jest.fn(async () => undefined);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => false,
          sendReliable: jest.fn(() => false),
          sendVolatile: jest.fn(() => false),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct scroll'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scroll', deltaY: 180 })
    );
  });

  it('keeps only the latest queued pointer position while an HTTP fallback is in flight', async () => {
    let releaseFirst!: () => void;
    const firstRequest = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    const fallbackMock = jest.fn(async (_payload: Record<string, unknown>): Promise<void> => {
      callCount += 1;
      if (callCount === 1) await firstRequest;
    });
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => false,
          sendReliable: jest.fn(() => false),
          sendVolatile: jest.fn(() => false),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct move burst'));
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(1));
    releaseFirst();
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(2));

    expect(fallbackMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ x: 110, y: 120 }));
    expect(fallbackMock.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ x: 190, y: 200 }));
  });

  it('accumulates queued scroll deltas while an HTTP fallback is in flight', async () => {
    let releaseFirst!: () => void;
    const firstRequest = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    const fallbackMock = jest.fn(async (_payload: Record<string, unknown>): Promise<void> => {
      callCount += 1;
      if (callCount === 1) await firstRequest;
    });
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => false,
          sendReliable: jest.fn(() => false),
          sendVolatile: jest.fn(() => false),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct scroll burst'));
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(1));
    releaseFirst();
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(2));

    expect(fallbackMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ deltaY: 20 }));
    expect(fallbackMock.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ deltaY: 70 }));
  });

  it('coalesces adjacent queued typing while preserving text order', async () => {
    let releaseFirst!: () => void;
    const firstRequest = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    const fallbackMock = jest.fn(async (_payload: Record<string, unknown>): Promise<void> => {
      callCount += 1;
      if (callCount === 1) await firstRequest;
    });
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => false,
          sendReliable: jest.fn(() => false),
          sendVolatile: jest.fn(() => false),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct type burst'));
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(1));
    releaseFirst();
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(2));

    expect(fallbackMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ text: 'A' }));
    expect(fallbackMock.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ text: 'BC' }));
  });

  it('preserves mouse-down drag mouse-up ordering while coalescing drag positions', async () => {
    let releaseFirst!: () => void;
    const firstRequest = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    const fallbackMock = jest.fn(async (_payload: Record<string, unknown>): Promise<void> => {
      callCount += 1;
      if (callCount === 1) await firstRequest;
    });
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => false,
          sendReliable: jest.fn(() => false),
          sendVolatile: jest.fn(() => false),
        }}
        directInputFallback={fallbackMock}
      />
    );

    fireEvent.click(screen.getByText('Direct streaming drag'));
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(1));
    releaseFirst();
    await waitFor(() => expect(fallbackMock).toHaveBeenCalledTimes(3));

    expect(fallbackMock.mock.calls.map((call: [Record<string, unknown>]) => call[0]?.type)).toEqual(
      ['mouseDown', 'mouseDrag', 'mouseUp']
    );
    expect(fallbackMock.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ x: 190, y: 200 }));
  });

  it('sends aggregate keyboard commands over the reliable WebRTC channel', async () => {
    const sendReliable = jest.fn(() => true);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable,
          sendVolatile: jest.fn(() => true),
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct control key'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendReliable).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'key',
        key: 'c',
        modifiers: { control: true },
        target: expect.objectContaining({
          streamType: 'desktop',
          displayId: 2,
        }),
      })
    );
  });

  it('sends clipboard updates over the reliable WebRTC channel', async () => {
    const sendReliable = jest.fn(() => true);
    render(
      <DirectInputHarness
        directInputTransport={{
          isReady: () => true,
          sendReliable,
          sendVolatile: jest.fn(() => true),
        }}
      />
    );

    fireEvent.click(screen.getByText('Direct clipboard'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(sendReliable).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'clipboard',
        text: 'clipboard text',
        sensitive: true,
        target: expect.objectContaining({
          streamType: 'desktop',
          displayId: 2,
        }),
      })
    );
  });
});

describe('getContainedMediaContentRect', () => {
  it('removes horizontal letterboxing for contained mobile video', () => {
    const rect = getContainedMediaContentRect(
      {
        left: 0,
        top: 0,
        right: 1200,
        bottom: 600,
        width: 1200,
        height: 600,
      },
      { width: 800, height: 600 }
    );

    expect(rect.left).toBe(200);
    expect(rect.right).toBe(1000);
    expect(rect.width).toBe(800);
    expect(rect.height).toBe(600);
  });

  it('removes vertical letterboxing for contained mobile video', () => {
    const rect = getContainedMediaContentRect(
      {
        left: 0,
        top: 0,
        right: 600,
        bottom: 1200,
        width: 600,
        height: 1200,
      },
      { width: 600, height: 300 }
    );

    expect(rect.left).toBe(0);
    expect(rect.top).toBe(450);
    expect(rect.width).toBe(600);
    expect(rect.height).toBe(300);
  });
});

describe('getCoveredMediaContentRect', () => {
  it('extends vertically for covered wide mobile video', () => {
    const rect = getCoveredMediaContentRect(
      {
        left: 0,
        top: 0,
        right: 1200,
        bottom: 600,
        width: 1200,
        height: 600,
      },
      { width: 800, height: 600 }
    );

    expect(rect.left).toBe(0);
    expect(rect.top).toBe(-150);
    expect(rect.width).toBe(1200);
    expect(rect.height).toBe(900);
  });

  it('extends horizontally for covered tall mobile video', () => {
    const rect = getCoveredMediaContentRect(
      {
        left: 0,
        top: 0,
        right: 600,
        bottom: 1200,
        width: 600,
        height: 1200,
      },
      { width: 600, height: 300 }
    );

    expect(rect.left).toBe(-900);
    expect(rect.top).toBe(0);
    expect(rect.width).toBe(2400);
    expect(rect.height).toBe(1200);
  });
});
