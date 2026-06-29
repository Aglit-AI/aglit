/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement, useRef } from 'react';

import { type VisualFrame } from '@aglit-ai/types';

import { useWebRtcLiveStreamInteractions } from './useWebRtcLiveStreamInteractions';

jest.mock('../../../config/api', () => ({}));
jest.mock('../../../config/remote-route-paths', () => ({
  REMOTE_DEVICE_PATH_PREFIX: '/devices',
  extractRemoteDeviceRouteParams: jest.fn(() => null),
  isRemoteBrowserRoutePath: jest.fn(() => false),
  isRemoteChatRoutePath: jest.fn(() => false),
  isRemoteDevHostLocation: jest.fn(() => false),
  isRemoteDeviceOnlySurfaceRoutePath: jest.fn(() => false),
  isRemoteDeviceRoutePath: jest.fn(() => false),
  matchRemoteRoute: jest.fn(() => ({
    matched: false,
    routeId: null,
    page: 'new-chat',
    sessionId: null,
    deviceId: null,
    workspaceId: null,
  })),
}));
jest.mock('../../../config/remote-runtime', () => ({
  hasRemoteWorkspaceContext: jest.fn(() => false),
  isPublicRemoteRuntime: jest.fn(() => false),
}));

jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    requestEndpoint: jest.fn(),
  },
}));

type SentInputPayload = Record<string, unknown> & {
  type?: string;
};

const frame = {
  captureWidth: 100,
  captureHeight: 100,
  viewportWidth: 100,
  viewportHeight: 100,
  displayBounds: {
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  },
  devicePixelRatio: 1,
} as unknown as VisualFrame;

type TestRect = {
  x?: number;
  y?: number;
  left?: number;
  top?: number;
  width: number;
  height: number;
};

const defineRect = (element: Element, rect: TestRect): void => {
  const left = rect.x ?? rect.left ?? 0;
  const top = rect.y ?? rect.top ?? 0;
  const width = rect.width ?? 0;
  const height = rect.height ?? 0;
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () =>
      ({
        x: left,
        y: top,
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        toJSON: () => ({}),
      }) as DOMRect,
  });
};

const makeDataChannel = (payloads: SentInputPayload[]): RTCDataChannel =>
  ({
    readyState: 'open',
    bufferedAmount: 0,
    send: jest.fn((raw: string) => {
      payloads.push(JSON.parse(raw) as SentInputPayload);
    }),
  }) as unknown as RTCDataChannel;

const InteractionHarness = ({ payloads }: { payloads: SentInputPayload[] }) => {
  const reliableChannelRef = useRef<RTCDataChannel | null>(makeDataChannel(payloads));
  const volatileChannelRef = useRef<RTCDataChannel | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const interactions = useWebRtcLiveStreamInteractions({
    agentId: 'agent-1',
    appId: 'desktop',
    currentFrame: frame,
    desktopDisplayId: 1,
    hasInteractionContext: true,
    isInteractive: true,
    isPreview: false,
    sessionId: 'session-1',
    streamType: 'desktop',
    remotePlatform: 'macos',
    webRtcInputReliableChannelRef: reliableChannelRef,
    webRtcInputVolatileChannelRef: volatileChannelRef,
    webRtcVideoRef: videoRef,
  });

  return createElement(
    'div',
    {
      'data-testid': 'stream',
      ref: (node: HTMLDivElement | null) => {
        interactions.interactiveContainerRef.current = node;
        if (node) {
          defineRect(node, { x: 0, y: 0, width: 100, height: 100 });
          node.setPointerCapture = jest.fn();
          node.releasePointerCapture = jest.fn();
        }
      },
      tabIndex: 0,
      onClick: interactions.handleClick,
      onDoubleClick: interactions.handleDoubleClick,
      onMouseDown: interactions.handleMouseDown,
      onMouseMove: interactions.handleMouseMove,
      onMouseUp: interactions.handleMouseUp,
      onPointerDown: interactions.handlePointerDown,
      onPointerMove: interactions.handlePointerMove,
      onPointerUp: interactions.handlePointerUp,
      onKeyDown: interactions.handleKeyDown,
    },
    createElement('video', {
      ref: (node: HTMLVideoElement | null) => {
        videoRef.current = node;
        if (node) {
          defineRect(node, { x: 0, y: 0, width: 100, height: 100 });
        }
      },
      style: { objectFit: 'fill' },
    }),
    createElement(
      'output',
      { 'data-testid': 'cursor-overlay' },
      JSON.stringify(interactions.localCursorOverlay)
    )
  );
};

const inputTypes = (payloads: SentInputPayload[]): string[] =>
  payloads.flatMap(payload => (typeof payload.type === 'string' ? [payload.type] : []));

const nonFocusInputTypes = (payloads: SentInputPayload[]): string[] =>
  inputTypes(payloads).filter(type => type !== 'focus');

describe('useWebRtcLiveStreamInteractions remote click semantics', () => {
  it('sends exactly one remote click for a stationary mouse click', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 50,
      clientY: 60,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 50, clientY: 60 });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 50,
      clientY: 60,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 60 });
    fireEvent.click(stream, { button: 0, clientX: 50, clientY: 60 });

    expect(nonFocusInputTypes(payloads)).toEqual(['click']);
    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 50,
        y: 60,
        clickType: 'left',
        coordinateSystem: 'display',
      })
    );
  });

  it('forwards Command+V as a remote key chord', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          key: 'v',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ])
    );
  });

  it('forwards Shift+Return from the window when the stream owns input focus', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(window, {
      key: 'Enter',
      code: 'Enter',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });

    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          key: 'enter',
          modifiers: expect.objectContaining({ shift: true }),
        }),
      ])
    );
  });

  it('forwards Command+C from the window when the stream owns input focus', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(window, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          key: 'c',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ])
    );
  });

  it('coalesces fast character typing into one remote type payload', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      render(createElement(InteractionHarness, { payloads }));
      const stream = screen.getByTestId('stream');

      stream.focus();
      fireEvent.keyDown(stream, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true });
      fireEvent.keyDown(stream, { key: 'b', code: 'KeyB', bubbles: true, cancelable: true });
      fireEvent.keyDown(stream, { key: 'c', code: 'KeyC', bubbles: true, cancelable: true });

      expect(payloads.filter(payload => payload.type === 'type')).toHaveLength(0);

      act(() => {
        jest.advanceTimersByTime(24);
      });

      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'type',
            text: 'abc',
          }),
        ])
      );
      expect(payloads.filter(payload => payload.type === 'type')).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('updates passthrough cursor and sends remote move on mousemove fallback hover', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireEvent.mouseMove(stream, { buttons: 0, clientX: 30, clientY: 35 });

    expect(screen.getByTestId('cursor-overlay').textContent).toBe(
      JSON.stringify({
        visible: true,
        x: 30,
        y: 35,
        pressed: false,
        pulseKey: 0,
        cursorShape: 'default',
      })
    );
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'move',
          x: 30,
          y: 35,
          coordinateSystem: 'display',
        }),
      ])
    );
  });

  it('uses fn as a local passthrough indicator for browser-reserved modified arrow chords', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(window, {
      key: 'Fn',
      code: 'Fn',
      bubbles: true,
      cancelable: true,
    });
    fireEvent.keyDown(window, {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    fireEvent.keyUp(window, {
      key: 'Fn',
      code: 'Fn',
      bubbles: true,
      cancelable: true,
    });

    expect(payloads).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          key: 'left',
        }),
      ])
    );
  });

  it('keeps drag input from producing a click', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: 25,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 20, clientY: 25 });
    fireEvent.mouseMove(stream, { buttons: 1, clientX: 40, clientY: 45 });
    fireEvent.pointerUp(stream, {
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 40,
      clientY: 45,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 40, clientY: 45 });
    fireEvent.click(stream, { button: 0, clientX: 40, clientY: 45 });

    expect(nonFocusInputTypes(payloads)).not.toContain('click');
    expect(nonFocusInputTypes(payloads).some(type => type === 'drag' || type === 'mouseDrag')).toBe(
      true
    );
  });

  it('coalesces streaming mouse drag moves to the latest animation frame', () => {
    const payloads: SentInputPayload[] = [];
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const originalCancelAnimationFrame = window.cancelAnimationFrame;
    const frameCallbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    window.requestAnimationFrame = jest.fn(callback => {
      const id = nextFrameId;
      nextFrameId += 1;
      frameCallbacks.set(id, callback);
      return id;
    });
    window.cancelAnimationFrame = jest.fn(id => {
      frameCallbacks.delete(id);
    });

    try {
      render(createElement(InteractionHarness, { payloads }));
      const stream = screen.getByTestId('stream');

      fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 10, clientY: 10 });
      fireEvent.mouseMove(stream, { buttons: 1, clientX: 20, clientY: 20 });
      fireEvent.mouseMove(stream, { buttons: 1, clientX: 35, clientY: 40 });
      fireEvent.mouseMove(stream, { buttons: 1, clientX: 50, clientY: 55 });

      expect(payloads.filter(payload => payload.type === 'mouseDrag')).toHaveLength(0);
      expect(frameCallbacks.size).toBe(1);

      const [[frameId, callback]] = Array.from(frameCallbacks.entries());
      frameCallbacks.delete(frameId);
      act(() => {
        callback(16);
      });

      const mouseDragPayloads = payloads.filter(payload => payload.type === 'mouseDrag');
      expect(mouseDragPayloads).toHaveLength(1);
      expect(mouseDragPayloads[0]).toEqual(
        expect.objectContaining({
          type: 'mouseDrag',
          x: 50,
          y: 55,
          clickType: 'left',
          coordinateSystem: 'display',
        })
      );
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      window.cancelAnimationFrame = originalCancelAnimationFrame;
    }
  });

  it('forwards browser double-click events as an explicit remote double-click', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    for (let i = 0; i < 2; i += 1) {
      fireEvent.pointerDown(stream, {
        pointerId: i + 3,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 44,
        clientY: 55,
      });
      fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 44, clientY: 55 });
      fireEvent.pointerUp(stream, {
        pointerId: i + 3,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: 44,
        clientY: 55,
      });
      fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 44, clientY: 55 });
      fireEvent.click(stream, { button: 0, detail: i + 1, clientX: 44, clientY: 55 });
    }
    fireEvent.doubleClick(stream, { button: 0, clientX: 44, clientY: 55 });

    expect(nonFocusInputTypes(payloads)).toEqual(['click', 'click']);
    expect(payloads.filter(payload => payload.type === 'click')).toEqual([
      expect.objectContaining({
        type: 'click',
        x: 44,
        y: 55,
        clickType: 'left',
        coordinateSystem: 'display',
      }),
      expect.objectContaining({
        type: 'click',
        x: 44,
        y: 55,
        clickType: 'double',
        coordinateSystem: 'display',
      }),
    ]);
  });
});
