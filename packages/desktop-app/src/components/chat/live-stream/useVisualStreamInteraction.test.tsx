/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react';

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
}: {
  directInputTransport: {
    isReady: () => boolean;
    sendReliable: (payload: Record<string, unknown>) => boolean;
    sendVolatile: (payload: Record<string, unknown>) => boolean;
  };
  directInputFallback?: (payload: Record<string, unknown>) => Promise<void>;
}) => {
  const interaction = useVisualStreamInteraction({
    sessionId: 'session-1',
    agentId: 'agent-1',
    streamType: 'desktop',
    displayId: 2,
    enabled: true,
    directInputTransport,
    directInputFallback,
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
        onClick={() =>
          void interaction.key({
            key: 'c',
            modifiers: { control: true },
          })
        }
      >
        Direct control key
      </button>
      <button
        type="button"
        onClick={() => void interaction.clipboard({ text: 'clipboard text' })}
      >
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
          displayId: 2,
        }),
      })
    );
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
