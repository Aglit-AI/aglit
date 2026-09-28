/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, useRef } from 'react';

import { RuntimeApiEndpoint, type VisualFrame } from '@aglit-ai/types';

import { runtimeAPI } from '../../../api/runtime-api';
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

const makeDataChannel = (
  payloads: SentInputPayload[],
  backpressure?: { bufferedAmount: number },
  onDeliveryFailureSubscription?: (handler: (payload: Record<string, unknown>) => void) => void
): RTCDataChannel => {
  const channel = {
    readyState: 'open' as const,
    send: jest.fn((raw: string) => {
      payloads.push(JSON.parse(raw) as SentInputPayload);
    }),
    subscribeReliableDeliveryFailures: jest.fn(
      (handler: (payload: Record<string, unknown>) => void) => {
        onDeliveryFailureSubscription?.(handler);
        return () => undefined;
      }
    ),
  };
  Object.defineProperty(channel, 'bufferedAmount', {
    configurable: true,
    get: () => backpressure?.bufferedAmount ?? 0,
  });
  return channel as unknown as RTCDataChannel;
};

const readBlobText = (blob: Blob): Promise<string> => {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'));
    reader.readAsText(blob);
  });
};

const InteractionHarness = ({
  payloads,
  remotePlatform = 'macos',
  containerRect = { x: 0, y: 0, width: 100, height: 100 },
  videoRect = { x: 0, y: 0, width: 100, height: 100 },
  videoNaturalSize = { width: 100, height: 100 },
  videoObjectFit = 'fill',
  currentFrame = frame,
  directInputReady = true,
  inputHandshakeReady = true,
  volatileInputMode = 'dedicated',
  deviceId,
  sessionId = 'session-1',
  streamId = 'stream-1',
  webrtcSessionId = 'webrtc-1',
  desktopDisplayId = 1,
  workspaceId,
  volatileBackpressure,
  isInteractive = true,
  onDeliveryFailureSubscription,
}: {
  payloads: SentInputPayload[];
  remotePlatform?: string;
  containerRect?: TestRect;
  videoRect?: TestRect;
  videoNaturalSize?: { width: number; height: number };
  videoObjectFit?: string;
  currentFrame?: VisualFrame | null;
  directInputReady?: boolean;
  inputHandshakeReady?: boolean;
  volatileInputMode?: 'dedicated' | 'aliased' | 'unavailable';
  deviceId?: string;
  sessionId?: string;
  streamId?: string;
  webrtcSessionId?: string;
  desktopDisplayId?: number;
  workspaceId?: string;
  volatileBackpressure?: { bufferedAmount: number };
  isInteractive?: boolean;
  onDeliveryFailureSubscription?: (handler: (payload: Record<string, unknown>) => void) => void;
}) => {
  const reliableChannelRef = useRef<RTCDataChannel | null>(
    directInputReady
      ? makeDataChannel(
          payloads,
          volatileInputMode === 'aliased' ? volatileBackpressure : undefined,
          onDeliveryFailureSubscription
        )
      : null
  );
  const volatileChannelRef = useRef<RTCDataChannel | null>(
    !directInputReady || volatileInputMode === 'unavailable'
      ? null
      : volatileInputMode === 'aliased'
        ? reliableChannelRef.current
        : makeDataChannel(payloads, volatileBackpressure)
  );
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const interactions = useWebRtcLiveStreamInteractions({
    agentId: 'agent-1',
    appId: 'desktop',
    currentFrame,
    desktopDisplayId,
    deviceId,
    hasInteractionContext: true,
    isInteractive,
    isPreview: false,
    sessionId,
    streamId,
    webrtcSessionId,
    streamType: 'desktop',
    remotePlatform,
    webRtcInputReliableChannelRef: reliableChannelRef,
    webRtcInputVolatileChannelRef: volatileChannelRef,
    webRtcInputReady: inputHandshakeReady,
    webRtcVideoRef: videoRef,
    workspaceId,
  });

  return createElement(
    'div',
    {
      'data-testid': 'stream',
      ref: (node: HTMLDivElement | null) => {
        interactions.interactiveContainerRef.current = node;
        if (node) {
          defineRect(node, containerRect);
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
      onPointerCancel: interactions.handlePointerCancel,
      onLostPointerCapture: interactions.handleLostPointerCapture,
      onTouchStart: interactions.handleTouchStart,
      onTouchMove: interactions.handleTouchMove,
      onTouchEnd: interactions.handleTouchEnd,
      onTouchCancel: interactions.handleTouchCancel,
      onWheel: interactions.handleWheel,
      onKeyDown: interactions.handleKeyDown,
    },
    createElement('video', {
      ref: (node: HTMLVideoElement | null) => {
        videoRef.current = node;
        if (node) {
          defineRect(node, videoRect);
          Object.defineProperty(node, 'videoWidth', {
            configurable: true,
            value: videoNaturalSize.width,
          });
          Object.defineProperty(node, 'videoHeight', {
            configurable: true,
            value: videoNaturalSize.height,
          });
        }
      },
      style: { objectFit: videoObjectFit },
    }),
    createElement('input', {
      'data-testid': 'keyboard-capture',
      ref: (node: HTMLInputElement | null) => {
        interactions.keyboardCaptureInputRef.current = node;
      },
      onKeyDown: interactions.handleKeyDown,
      onInput: (event: React.FormEvent<HTMLInputElement>) => {
        const text = event.currentTarget.value;
        event.currentTarget.value = '';
        interactions.handleKeyboardCaptureInput(text);
      },
    }),
    createElement('textarea', {
      'data-testid': 'native-keyboard-capture',
      onKeyDown: interactions.handleNativeKeyboardKeyDown,
    }),
    createElement('input', {
      'data-testid': 'type-input',
      ref: interactions.typeInputRef,
      value: interactions.typeInput,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
        interactions.setTypeInput(event.target.value),
    }),
    createElement(
      'button',
      {
        'data-testid': 'type-submit',
        type: 'button',
        onClick: interactions.handleTypeSubmit,
      },
      'Type'
    ),
    createElement(
      'button',
      {
        'data-testid': 'control-c',
        type: 'button',
        onClick: interactions.handleRemoteControlCopyShortcut,
      },
      'Ctrl+C'
    ),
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

const fireTouchPointerDown = (
  target: HTMLElement,
  input: { pointerId: number; clientX: number; clientY: number }
): void => {
  const event = new Event('pointerdown', { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: input.pointerId },
    pointerType: { value: 'touch' },
    isPrimary: { value: true },
    button: { value: 0 },
    buttons: { value: 1 },
    clientX: { value: input.clientX },
    clientY: { value: input.clientY },
  });
  fireEvent(target, event);
};

const clickStreamToAcquireKeyboardOwnership = (stream: HTMLElement): void => {
  fireEvent.pointerDown(stream, {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: 50,
    clientY: 50,
  });
  fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 50, clientY: 50 });
  fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 50 });
};

describe('useWebRtcLiveStreamInteractions remote click semantics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(runtimeAPI.requestEndpoint).mockResolvedValue({} as never);
  });

  it('falls back exactly once to the authenticated runtime input route when the media channel is unavailable', async () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        directInputReady: false,
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      })
    );

    fireEvent.click(screen.getByTestId('stream'), { button: 0, clientX: 50, clientY: 60 });

    await waitFor(() => {
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledTimes(1);
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledWith(
        RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT,
        expect.objectContaining({
          input: {
            sessionId: 'session-1',
            body: expect.objectContaining({
              agentId: 'agent-1',
              type: 'click',
              x: 50,
              y: 60,
              coordinateSystem: 'screen',
              inputDebugId: expect.stringMatching(/^click-/),
            }),
          },
          query: {
            agentId: 'agent-1',
            workspaceId: 'workspace-1',
            deviceId: 'device-1',
          },
          transport: 'http',
        })
      );
    });
    expect(payloads).toHaveLength(0);
  });

  it('sends on the open DataChannel without waiting for a control handshake', async () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        directInputReady: true,
        inputHandshakeReady: false,
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      })
    );

    fireEvent.click(screen.getByTestId('stream'), { button: 0, clientX: 50, clientY: 60 });

    await waitFor(() => {
      expect(payloads.some(payload => payload.type === 'click')).toBe(true);
    });
    expect(runtimeAPI.requestEndpoint).not.toHaveBeenCalled();
  });

  it('replays the same delivery ID over authenticated HTTP when dispatch is not acknowledged', async () => {
    const payloads: SentInputPayload[] = [];
    let reportDeliveryFailure: ((payload: Record<string, unknown>) => void) | undefined;
    render(
      createElement(InteractionHarness, {
        payloads,
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
        onDeliveryFailureSubscription: handler => {
          reportDeliveryFailure = handler;
        },
      })
    );
    await waitFor(() => expect(reportDeliveryFailure).toBeDefined());
    fireEvent.click(screen.getByTestId('stream'), { button: 0, clientX: 50, clientY: 60 });
    const original = payloads.find(payload => payload.type === 'click');
    expect(original?.inputDebugId).toEqual(expect.stringMatching(/^click-/));

    reportDeliveryFailure?.(original!);
    await waitFor(() => expect(runtimeAPI.requestEndpoint).toHaveBeenCalledTimes(1));
    expect(runtimeAPI.requestEndpoint).toHaveBeenCalledWith(
      RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT,
      expect.objectContaining({
        input: {
          sessionId: 'session-1',
          body: { ...original, agentId: 'agent-1' },
        },
        query: {
          agentId: 'agent-1',
          workspaceId: 'workspace-1',
          deviceId: 'device-1',
        },
        transport: 'http',
      })
    );
  });

  it('keeps a printable keyboard batch intact across interaction rerenders', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      const marker = 'AGLE1259-CUJ-1784474782';
      const { rerender } = render(
        createElement(InteractionHarness, {
          payloads,
          workspaceId: 'workspace-1',
        })
      );
      const stream = screen.getByTestId('stream');
      stream.focus();

      for (const key of marker.slice(0, 12)) {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }
      rerender(
        createElement(InteractionHarness, {
          payloads,
          workspaceId: 'workspace-2',
        })
      );
      for (const key of marker.slice(12)) {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }

      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(payloads.filter(payload => payload.type === 'type')).toEqual([
        expect.objectContaining({
          type: 'type',
          text: marker,
          seq: expect.any(Number),
          inputDebugId: expect.stringMatching(/^type-/),
          target: expect.objectContaining({
            chatSessionId: 'session-1',
            streamId: 'stream-1',
            webrtcSessionId: 'webrtc-1',
          }),
        }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back a printable batch exactly once when the input channel is down', async () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      render(
        createElement(InteractionHarness, {
          payloads,
          directInputReady: false,
        })
      );
      const stream = screen.getByTestId('stream');
      stream.focus();
      for (const key of 'keep') {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }

      await act(async () => {
        jest.runOnlyPendingTimers();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(payloads.filter(payload => payload.type === 'type')).toHaveLength(0);
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledTimes(1);
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledWith(
        RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT,
        expect.objectContaining({
          input: expect.objectContaining({
            body: expect.objectContaining({
              type: 'type',
              text: 'keep',
              inputDebugId: expect.stringMatching(/^type-/),
            }),
          }),
          transport: 'http',
        })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps typed text before Enter on the ordered HTTP recovery path', async () => {
    let resolveTypeRequest: ((value: unknown) => void) | null = null;
    jest.mocked(runtimeAPI.requestEndpoint).mockImplementation((endpoint, options: any) => {
      if (
        endpoint === RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT &&
        options?.input?.body?.type === 'type'
      ) {
        return new Promise(resolve => {
          resolveTypeRequest = resolve;
        }) as never;
      }
      return Promise.resolve({}) as never;
    });
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        directInputReady: false,
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      })
    );
    const stream = screen.getByTestId('stream');
    stream.focus();

    fireEvent.keyDown(stream, { key: 'a', bubbles: true, cancelable: true });
    fireEvent.keyDown(stream, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });

    await waitFor(() => {
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledTimes(1);
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledWith(
        RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT,
        expect.objectContaining({
          input: expect.objectContaining({
            body: expect.objectContaining({ type: 'type', text: 'a' }),
          }),
        })
      );
    });

    resolveTypeRequest?.({});

    await waitFor(() => {
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledTimes(2);
      expect(runtimeAPI.requestEndpoint).toHaveBeenNthCalledWith(
        2,
        RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT,
        expect.objectContaining({
          input: expect.objectContaining({
            body: expect.objectContaining({ type: 'key', key: 'enter' }),
          }),
        })
      );
    });
    expect(payloads.filter(payload => payload.type === 'type' || payload.type === 'key')).toEqual(
      []
    );
  });

  it('forwards hardware printable and special keys from the hidden keyboard capture', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');
    const keyboardCapture = screen.getByTestId('keyboard-capture');

    clickStreamToAcquireKeyboardOwnership(stream);
    keyboardCapture.focus();
    fireEvent.keyDown(keyboardCapture, { key: 'Enter', code: 'Enter' });
    fireEvent.keyDown(keyboardCapture, { key: 'Backspace', code: 'Backspace' });
    fireEvent.keyDown(keyboardCapture, { key: 'Delete', code: 'Delete' });
    fireEvent.keyDown(keyboardCapture, { key: 'a', code: 'KeyA' });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'key', key: 'enter' }),
          expect.objectContaining({ type: 'key', key: 'backspace' }),
          expect.objectContaining({ type: 'key', key: 'delete' }),
          expect.objectContaining({ type: 'type', text: 'a' }),
        ])
      );
    });
    expect(
      payloads.filter(payload => payload.type === 'type' && payload.text === 'a')
    ).toHaveLength(1);
  });

  it('uses committed input text instead of keydown while composing', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');
    const keyboardCapture = screen.getByTestId('keyboard-capture');

    clickStreamToAcquireKeyboardOwnership(stream);
    keyboardCapture.focus();
    fireEvent.keyDown(keyboardCapture, {
      key: 'Process',
      code: 'KeyA',
      isComposing: true,
      keyCode: 229,
    });
    fireEvent.input(keyboardCapture, { target: { value: 'あ' } });

    await waitFor(() => {
      expect(payloads.filter(payload => payload.type === 'type')).toEqual([
        expect.objectContaining({ type: 'type', text: 'あ' }),
      ]);
    });
  });

  it('forwards desktop capture text when stream-only metadata has no display id', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, desktopDisplayId: undefined }));
    const stream = screen.getByTestId('stream');
    const keyboardCapture = screen.getByTestId('keyboard-capture');

    clickStreamToAcquireKeyboardOwnership(stream);
    keyboardCapture.focus();
    fireEvent.input(keyboardCapture, { target: { value: 'global text' } });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'type', text: 'global text' })])
      );
    });
  });

  it('proxies physical special keys while the native keyboard capture owns focus', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));
    const nativeCapture = screen.getByTestId('native-keyboard-capture');
    const cases = [
      ['Backspace', 'backspace'],
      ['Delete', 'delete'],
      ['Enter', 'enter'],
      ['Tab', 'tab'],
      ['Escape', 'escape'],
      ['Home', 'home'],
      ['End', 'end'],
      ['PageUp', 'pageup'],
      ['PageDown', 'pagedown'],
      ['ArrowUp', 'up'],
      ['ArrowDown', 'down'],
      ['ArrowLeft', 'left'],
      ['ArrowRight', 'right'],
      ['F1', 'f1'],
      ['F12', 'f12'],
    ] as const;

    nativeCapture.focus();
    for (const [key] of cases) {
      fireEvent.keyDown(nativeCapture, { key, code: key });
    }

    await waitFor(() => {
      expect(payloads).toHaveLength(cases.length);
    });
    expect(payloads).toEqual(cases.map(([, key]) => expect.objectContaining({ type: 'key', key })));
  });

  it('proxies physical Ctrl+C from the native keyboard capture as literal control', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));
    const nativeCapture = screen.getByTestId('native-keyboard-capture');

    nativeCapture.focus();
    fireEvent.keyDown(nativeCapture, {
      key: 'c',
      code: 'KeyC',
      ctrlKey: true,
    });

    await waitFor(() => {
      expect(payloads).toEqual([
        expect.objectContaining({
          type: 'key',
          key: 'c',
          modifiers: expect.objectContaining({ control: true }),
        }),
      ]);
    });
    expect(payloads[0].modifiers).not.toEqual(expect.objectContaining({ command: true }));
  });

  it('forwards a second rapid physical Ctrl+C instead of collapsing it into one chord', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));
    const nativeCapture = screen.getByTestId('native-keyboard-capture');

    nativeCapture.focus();
    fireEvent.keyDown(nativeCapture, {
      key: 'c',
      code: 'KeyC',
      ctrlKey: true,
    });
    fireEvent.keyDown(nativeCapture, {
      key: 'c',
      code: 'KeyC',
      ctrlKey: true,
    });

    await waitFor(() => {
      expect(payloads.filter(payload => payload.type === 'key')).toEqual([
        expect.objectContaining({
          type: 'key',
          key: 'c',
          modifiers: expect.objectContaining({ control: true }),
        }),
        expect.objectContaining({
          type: 'key',
          key: 'c',
          modifiers: expect.objectContaining({ control: true }),
        }),
      ]);
    });
  });

  it('keeps the hidden keyboard capture focused after Ctrl+C so typing continues', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));
    const stream = screen.getByTestId('stream');
    const keyboardCapture = screen.getByTestId('keyboard-capture');

    clickStreamToAcquireKeyboardOwnership(stream);
    keyboardCapture.focus();
    fireEvent.keyDown(keyboardCapture, {
      key: 'c',
      code: 'KeyC',
      ctrlKey: true,
    });

    expect(document.activeElement).toBe(keyboardCapture);

    fireEvent.input(keyboardCapture, { target: { value: 'next' } });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'key',
            key: 'c',
            modifiers: expect.objectContaining({ control: true }),
          }),
          expect.objectContaining({ type: 'type', text: 'next' }),
        ])
      );
    });
  });

  it('forwards unmodified Space through the reliable text lane', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');
    stream.focus();

    fireEvent.keyDown(stream, { key: ' ', code: 'Space', bubbles: true, cancelable: true });

    await waitFor(() => {
      expect(payloads).toEqual([expect.objectContaining({ type: 'type', text: ' ' })]);
    });
  });

  it('lets hidden capture Space emit exactly one hardware-key payload', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');
    const keyboardCapture = screen.getByTestId('keyboard-capture');

    clickStreamToAcquireKeyboardOwnership(stream);
    keyboardCapture.focus();
    fireEvent.keyDown(keyboardCapture, { key: ' ', code: 'Space' });

    await waitFor(() => {
      expect(
        payloads.filter(payload => payload.type === 'type' && payload.text === ' ')
      ).toHaveLength(1);
    });
    expect(
      payloads.filter(payload => payload.type === 'key' && payload.key === 'space')
    ).toHaveLength(0);
  });

  it('keeps modified Space on the key lane', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');
    stream.focus();

    fireEvent.keyDown(stream, {
      key: ' ',
      code: 'Space',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
      expect(payloads).toEqual([
        expect.objectContaining({
          type: 'key',
          key: 'space',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ]);
    });
  });

  it('discards a pending printable batch when the interaction surface unmounts', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      const { unmount } = render(createElement(InteractionHarness, { payloads }));
      const stream = screen.getByTestId('stream');
      stream.focus();

      for (const key of 'stale-text') {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }
      unmount();

      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(payloads.filter(payload => payload.type === 'type')).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('discards pending text when the explicit stream target changes', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      const { rerender } = render(
        createElement(InteractionHarness, {
          payloads,
          streamId: 'stream-1',
          webrtcSessionId: 'webrtc-1',
        })
      );
      let stream = screen.getByTestId('stream');
      stream.focus();
      for (const key of 'old-target') {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }

      rerender(
        createElement(InteractionHarness, {
          payloads,
          streamId: 'stream-2',
          webrtcSessionId: 'webrtc-2',
        })
      );
      stream = screen.getByTestId('stream');
      stream.focus();
      for (const key of 'new-target') {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }

      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(payloads.filter(payload => payload.type === 'type')).toEqual([
        expect.objectContaining({
          type: 'type',
          text: 'new-target',
          target: expect.objectContaining({
            streamId: 'stream-2',
            webrtcSessionId: 'webrtc-2',
          }),
        }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves pending text order when the WebRTC transport reconnects', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      const { rerender } = render(
        createElement(InteractionHarness, {
          payloads,
          streamId: 'stream-1',
          webrtcSessionId: 'webrtc-before-reconnect',
        })
      );
      let stream = screen.getByTestId('stream');
      stream.focus();
      for (const key of 'abc') {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }

      rerender(
        createElement(InteractionHarness, {
          payloads,
          streamId: 'stream-1',
          webrtcSessionId: 'webrtc-after-reconnect',
        })
      );
      stream = screen.getByTestId('stream');
      stream.focus();
      for (const key of 'def') {
        fireEvent.keyDown(stream, { key, bubbles: true, cancelable: true });
      }

      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(payloads.filter(payload => payload.type === 'type')).toEqual([
        expect.objectContaining({
          type: 'type',
          text: 'abcdef',
          target: expect.objectContaining({
            streamId: 'stream-1',
            webrtcSessionId: 'webrtc-after-reconnect',
          }),
        }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves copy of selected timeline text in the browser after the remote stream was clicked', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement('div', null,
      createElement(InteractionHarness, { payloads }),
      createElement('p', { 'data-testid': 'timeline-text' }, 'Copy this chat reply')
    ));
    clickStreamToAcquireKeyboardOwnership(screen.getByTestId('stream'));
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(screen.getByTestId('timeline-text'));
    selection.removeAllRanges();
    selection.addRange(range);
    const beforeCopy = payloads.length;
    try {
      const event = new KeyboardEvent('keydown', {
        key: 'c', metaKey: true, bubbles: true, cancelable: true,
      });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(payloads).toHaveLength(beforeCopy);
    } finally {
      selection.removeAllRanges();
    }
  });

  it('returns printable-key ownership to a local editor after the remote stream was clicked', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      const composerKeyDown = jest.fn();
      const pageKeyDown = jest.fn();
      const marker = 'AGLIT-REMOTE-OWNER';
      render(
        createElement(
          'div',
          { onKeyDown: pageKeyDown },
          createElement(InteractionHarness, { payloads }),
          createElement('textarea', {
            'data-testid': 'outer-composer',
            onKeyDown: composerKeyDown,
          })
        )
      );
      const stream = screen.getByTestId('stream');
      fireEvent.pointerDown(stream, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 50,
        clientY: 50,
      });
      fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 50, clientY: 50 });
      fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 50 });

      const composer = screen.getByTestId('outer-composer');
      composer.focus();
      for (const key of marker) {
        fireEvent.keyDown(composer, { key, bubbles: true, cancelable: true });
      }
      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(composerKeyDown).toHaveBeenCalledTimes(marker.length);
      expect(pageKeyDown).toHaveBeenCalledTimes(marker.length);
      expect(payloads.filter(payload => payload.type === 'type')).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps remote keyboard ownership after exclusive input flips off and back on', () => {
    const payloads: SentInputPayload[] = [];
    const { rerender } = render(
      createElement(InteractionHarness, { payloads, isInteractive: true })
    );
    const stream = screen.getByTestId('stream');
    clickStreamToAcquireKeyboardOwnership(stream);

    rerender(createElement(InteractionHarness, { payloads, isInteractive: false }));
    rerender(createElement(InteractionHarness, { payloads, isInteractive: true }));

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

  it('releases remote keyboard ownership on a deliberate outside pointer action', () => {
    jest.useFakeTimers();
    try {
      const payloads: SentInputPayload[] = [];
      const composerKeyDown = jest.fn();
      render(
        createElement(
          'div',
          null,
          createElement(InteractionHarness, { payloads }),
          createElement('textarea', {
            'data-testid': 'outer-composer',
            onKeyDown: composerKeyDown,
          })
        )
      );
      const stream = screen.getByTestId('stream');
      fireEvent.pointerDown(stream, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 50,
        clientY: 50,
      });
      fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 50, clientY: 50 });
      fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 50 });

      const composer = screen.getByTestId('outer-composer');
      fireEvent.pointerDown(composer, { pointerId: 2, pointerType: 'mouse', button: 0 });
      composer.focus();
      fireEvent.keyDown(composer, { key: 'x', bubbles: true, cancelable: true });
      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(composerKeyDown).toHaveBeenCalledTimes(1);
      expect(payloads.filter(payload => payload.type === 'type')).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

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

    expect(inputTypes(payloads)).not.toContain('focus');
    expect(nonFocusInputTypes(payloads)).toEqual(['click']);
    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 50,
        y: 60,
        clickType: 'left',
        coordinateSystem: 'screen',
      })
    );
  });

  it('treats separated iOS taps as clicks when Safari omits pointerup', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireTouchPointerDown(stream, {
      pointerId: 11,
      clientX: 25,
      clientY: 30,
    });
    fireEvent.touchEnd(stream, {
      touches: [],
      changedTouches: [{ identifier: 11, clientX: 25, clientY: 30 }],
    });

    fireTouchPointerDown(stream, {
      pointerId: 12,
      clientX: 75,
      clientY: 80,
    });
    fireEvent.touchEnd(stream, {
      touches: [],
      changedTouches: [{ identifier: 12, clientX: 75, clientY: 80 }],
    });

    expect(nonFocusInputTypes(payloads)).toEqual(['click', 'click']);
    expect(
      payloads.filter(payload => ['drag', 'mouseDown', 'mouseUp'].includes(payload.type))
    ).toEqual([]);
    expect(payloads.filter(payload => payload.type === 'click')).toEqual([
      expect.objectContaining({ x: 25, y: 30, clickType: 'left' }),
      expect.objectContaining({ x: 75, y: 80, clickType: 'left' }),
    ]);
  });

  it('routes Windows desktop clicks and moves through the direct transport', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'windows' }));
    const stream = screen.getByTestId('stream');

    fireEvent.mouseMove(stream, { buttons: 0, clientX: 30, clientY: 35 });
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

    expect(payloads.filter(payload => payload.type !== 'focus')).toEqual([
      expect.objectContaining({
        type: 'move',
        x: 30,
        y: 35,
        coordinateSystem: 'screen',
      }),
      expect.objectContaining({
        type: 'click',
        x: 50,
        y: 60,
        clickType: 'left',
        coordinateSystem: 'screen',
      }),
    ]);
  });

  it('maps mouse movement with the current display geometry after a resolution change', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 288, height: 180 },
        videoRect: { x: 0, y: 0, width: 288, height: 180 },
        videoNaturalSize: { width: 1440, height: 900 },
        currentFrame: {
          captureWidth: 1440,
          captureHeight: 900,
          viewportWidth: 1440,
          viewportHeight: 900,
          displayBounds: { x: 100, y: 50, width: 1440, height: 900 },
          devicePixelRatio: 1,
        } as unknown as VisualFrame,
      })
    );

    fireEvent.mouseMove(screen.getByTestId('stream'), {
      buttons: 0,
      clientX: 144,
      clientY: 90,
    });

    expect(payloads.find(payload => payload.type === 'move')).toEqual(
      expect.objectContaining({
        type: 'move',
        x: 820,
        y: 500,
        coordinateSystem: 'screen',
      })
    );
  });

  it('maps desktop clicks through the visible video content rect when the stream is letterboxed', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 240, height: 120 },
        videoRect: { x: 20, y: 10, width: 200, height: 100 },
        videoNaturalSize: { width: 100, height: 100 },
        videoObjectFit: 'contain',
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 120,
      clientY: 60,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 120, clientY: 60 });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 120,
      clientY: 60,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 120, clientY: 60 });
    fireEvent.click(stream, { button: 0, clientX: 120, clientY: 60 });

    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 50,
        y: 50,
        coordinateSystem: 'screen',
      })
    );
  });

  it('does not offset desktop clicks when decoded video is letterboxed inside a full-width element', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 320, height: 200 },
        videoRect: { x: 0, y: 0, width: 320, height: 200 },
        videoNaturalSize: { width: 3440, height: 900 },
        videoObjectFit: 'contain',
        currentFrame: {
          captureWidth: 3440,
          captureHeight: 900,
          viewportWidth: 1440,
          viewportHeight: 900,
          displayBounds: {
            x: 0,
            y: 0,
            width: 1440,
            height: 900,
          },
          devicePixelRatio: 1,
        } as unknown as VisualFrame,
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 100,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 160, clientY: 100 });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 160,
      clientY: 100,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 160, clientY: 100 });
    fireEvent.click(stream, { button: 0, clientX: 160, clientY: 100 });

    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 720,
        y: 450,
        coordinateSystem: 'screen',
      })
    );
  });

  it('maps hyper-wide live desktop video through display metadata instead of decoded dimensions', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 320, height: 200 },
        videoRect: { x: 0, y: 0, width: 320, height: 200 },
        videoNaturalSize: { width: 3440, height: 900 },
        videoObjectFit: 'contain',
        currentFrame: {
          captureWidth: 3440,
          captureHeight: 900,
          viewportWidth: 1440,
          viewportHeight: 900,
          displayBounds: {
            x: 0,
            y: 0,
            width: 1440,
            height: 900,
          },
          devicePixelRatio: 1,
        } as unknown as VisualFrame,
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 100,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 160, clientY: 100 });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 160,
      clientY: 100,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 160, clientY: 100 });
    fireEvent.click(stream, { button: 0, clientX: 160, clientY: 100 });

    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 720,
        y: 450,
        coordinateSystem: 'screen',
      })
    );
  });

  it('preserves remote coordinates when the padded chat viewport clips the desktop media', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 20, y: 40, width: 280, height: 140 },
        videoRect: { x: 0, y: 20, width: 320, height: 180 },
        videoNaturalSize: { width: 320, height: 180 },
        videoObjectFit: 'fill',
        currentFrame: {
          captureWidth: 320,
          captureHeight: 180,
          viewportWidth: 320,
          viewportHeight: 180,
          displayBounds: { x: 0, y: 0, width: 320, height: 180 },
          devicePixelRatio: 1,
        } as unknown as VisualFrame,
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: 40,
    });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 20,
      clientY: 40,
    });
    fireEvent.click(stream, { button: 0, clientX: 20, clientY: 40 });

    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 20,
        y: 20,
        coordinateSystem: 'screen',
      })
    );
  });

  it('maps cropped oversized live desktop video through the full decoded stream surface', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 320, height: 200 },
        videoRect: { x: -222, y: 0, width: 764, height: 200 },
        videoNaturalSize: { width: 3440, height: 900 },
        videoObjectFit: 'contain',
        currentFrame: {
          captureWidth: 3440,
          captureHeight: 900,
          viewportWidth: 1440,
          viewportHeight: 900,
          displayBounds: {
            x: 0,
            y: 0,
            width: 1440,
            height: 900,
          },
          devicePixelRatio: 1,
        } as unknown as VisualFrame,
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 100,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 0, clientY: 100 });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 0,
      clientY: 100,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 0, clientY: 100 });
    fireEvent.click(stream, { button: 0, clientX: 0, clientY: 100 });

    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 418,
        y: 450,
        coordinateSystem: 'screen',
      })
    );
  });

  it('maps separate taps to the zoomed desktop region instead of the full visible surface', () => {
    const payloads: SentInputPayload[] = [];
    const { rerender } = render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 100, height: 100 },
        videoRect: { x: 0, y: 0, width: 100, height: 100 },
      })
    );
    let stream = screen.getByTestId('stream');

    fireEvent.wheel(stream, { ctrlKey: true, deltaY: -1, clientX: 50, clientY: 50 });
    rerender(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 100, height: 100 },
        videoRect: { x: -4, y: -4, width: 108, height: 108 },
      })
    );
    stream = screen.getByTestId('stream');

    fireTouchPointerDown(stream, { pointerId: 21, clientX: 23, clientY: 23 });
    fireEvent.touchEnd(stream, {
      touches: [],
      changedTouches: [{ identifier: 21, clientX: 23, clientY: 23 }],
    });
    fireTouchPointerDown(stream, { pointerId: 22, clientX: 77, clientY: 77 });
    fireEvent.touchEnd(stream, {
      touches: [],
      changedTouches: [{ identifier: 22, clientX: 77, clientY: 77 }],
    });

    expect(payloads.filter(payload => payload.type === 'click')).toEqual([
      expect.objectContaining({ x: 25, y: 25, coordinateSystem: 'screen' }),
      expect.objectContaining({ x: 75, y: 75, coordinateSystem: 'screen' }),
    ]);
    expect(
      payloads.filter(payload => ['drag', 'mouseDown', 'mouseUp'].includes(payload.type))
    ).toEqual([]);
  });

  it('maps hyper-wide live desktop video through decoded dimensions before frame metadata arrives', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        containerRect: { x: 0, y: 0, width: 320, height: 200 },
        videoRect: { x: 0, y: 0, width: 320, height: 200 },
        videoNaturalSize: { width: 3440, height: 900 },
        videoObjectFit: 'contain',
        currentFrame: null,
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 100,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 160, clientY: 100 });
    fireEvent.pointerUp(stream, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: 160,
      clientY: 100,
    });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 160, clientY: 100 });
    fireEvent.click(stream, { button: 0, clientX: 160, clientY: 100 });

    expect(payloads.find(payload => payload.type === 'click')).toEqual(
      expect.objectContaining({
        type: 'click',
        x: 1720,
        y: 450,
        coordinateSystem: 'screen',
      })
    );
  });

  it('sends an explicit double-click on rapid stationary desktop clicks', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 50, clientY: 60 });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 60 });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 52, clientY: 61 });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 52, clientY: 61 });

    expect(
      payloads.filter(payload => payload.type === 'click').map(payload => payload.clickType)
    ).toEqual(['left', 'double']);
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'click',
          x: 52,
          y: 61,
          clickType: 'double',
          coordinateSystem: 'screen',
        }),
      ])
    );
  });

  it('syncs clipboard and forwards Command+V as a remote key chord', async () => {
    const payloads: SentInputPayload[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: jest.fn(async () => 'local clipboard text'),
      },
    });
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

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'clipboard',
            text: 'local clipboard text',
            sensitive: true,
          }),
          expect.objectContaining({
            type: 'key',
            key: 'v',
            modifiers: expect.objectContaining({ command: true }),
          }),
        ])
      );
    });
  });

  it('uses native paste event data when Clipboard API reads are unavailable', async () => {
    const payloads: SentInputPayload[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: jest.fn(async () => {
          throw new DOMException('Clipboard read permission denied', 'NotAllowedError');
        }),
      },
    });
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
    fireEvent.paste(stream, {
      clipboardData: {
        getData: (format: string) => (format === 'text/plain' ? 'native clipboard text' : ''),
      },
    });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'clipboard',
            text: 'native clipboard text',
            sensitive: true,
          }),
          expect.objectContaining({
            type: 'key',
            key: 'v',
            modifiers: expect.objectContaining({ command: true }),
          }),
        ])
      );
    });
    expect(navigator.clipboard.readText).not.toHaveBeenCalled();
  });

  it('forwards paste once when the hidden remote keyboard capture is focused', async () => {
    const payloads: SentInputPayload[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: jest.fn(async () => 'fallback clipboard text'),
      },
    });
    render(createElement(InteractionHarness, { payloads }));
    const keyboardCapture = screen.getByTestId('keyboard-capture');

    keyboardCapture.focus();
    fireEvent.keyDown(keyboardCapture, {
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: (format: string) => (format === 'text/plain' ? 'native clipboard text' : ''),
      },
    });
    keyboardCapture.dispatchEvent(pasteEvent);

    await waitFor(() => {
      expect(payloads.filter(payload => payload.type === 'clipboard')).toHaveLength(1);
      expect(payloads.filter(payload => payload.type === 'key')).toHaveLength(1);
    });
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(navigator.clipboard.readText).not.toHaveBeenCalled();
    expect(payloads).toEqual([
      expect.objectContaining({
        type: 'clipboard',
        text: 'native clipboard text',
        sensitive: true,
      }),
      expect.objectContaining({
        type: 'key',
        key: 'v',
        modifiers: expect.objectContaining({ command: true }),
      }),
    ]);
    expect(payloads.filter(payload => payload.type === 'type')).toHaveLength(0);
  });

  it('maps local Command+V to remote Ctrl+V for Windows desktop streams', async () => {
    const payloads: SentInputPayload[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: jest.fn(async () => 'local clipboard text'),
      },
    });
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'windows' }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'clipboard',
            text: 'local clipboard text',
            sensitive: true,
          }),
          expect.objectContaining({
            type: 'key',
            key: 'v',
            modifiers: expect.objectContaining({ control: true }),
          }),
        ])
      );
    });
    expect(payloads).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ])
    );
  });

  it('forwards Shift+Return after a real stream click acquires keyboard ownership', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    clickStreamToAcquireKeyboardOwnership(stream);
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

  it('forwards Command+C after a real stream click acquires keyboard ownership', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    clickStreamToAcquireKeyboardOwnership(stream);
    fireEvent.keyDown(window, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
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
  });

  it('preserves literal Ctrl+C for a Mac desktop instead of rewriting it as Command+C', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));
    const stream = screen.getByTestId('stream');

    clickStreamToAcquireKeyboardOwnership(stream);
    fireEvent.keyDown(window, {
      key: 'c',
      code: 'KeyC',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          key: 'c',
          modifiers: expect.objectContaining({ control: true }),
        }),
      ])
    );
    expect(payloads).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ])
    );
  });

  it('sends the mobile key-panel Ctrl+C action as a literal control chord', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));

    fireEvent.click(screen.getByTestId('control-c'));

    const keyPayloads = payloads.filter(payload => payload.type === 'key');
    expect(keyPayloads).toEqual([
      expect.objectContaining({
        type: 'key',
        key: 'c',
        modifiers: expect.objectContaining({ control: true }),
      }),
    ]);
    expect(keyPayloads[0].modifiers).not.toEqual(expect.objectContaining({ command: true }));
  });

  it('does not mirror local type-field keys after remote keyboard ownership is acquired', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(
        'div',
        null,
        createElement(InteractionHarness, { payloads }),
        createElement('textarea', { 'aria-label': 'Exact text input' })
      )
    );
    const stream = screen.getByTestId('stream');
    const localInput = screen.getByLabelText('Exact text input');

    clickStreamToAcquireKeyboardOwnership(stream);
    payloads.length = 0;
    localInput.focus();
    fireEvent.keyDown(localInput, {
      key: '.',
      code: 'Period',
      bubbles: true,
      cancelable: true,
    });

    expect(payloads).toEqual([]);
  });

  it('copies remote clipboard text back to the browser clipboard after Command+C', async () => {
    const payloads: SentInputPayload[] = [];
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText,
      },
    });
    jest.mocked(runtimeAPI.requestEndpoint).mockResolvedValue({
      success: true,
      text: 'remote copied text',
      mimeType: 'text/plain',
    } as never);
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'key',
            key: 'c',
            modifiers: expect.objectContaining({ command: true }),
          }),
        ])
      );
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledWith(
        RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_CLIPBOARD,
        expect.objectContaining({
          input: { sessionId: 'session-1' },
          query: { agentId: 'agent-1' },
        })
      );
      expect(writeText).toHaveBeenCalledWith('remote copied text');
    });
  });

  it('starts the browser clipboard write during Command+C while remote clipboard read is pending', async () => {
    const payloads: SentInputPayload[] = [];
    const write = jest.fn(async () => undefined);
    const originalClipboardItem = globalThis.ClipboardItem;
    const clipboardItems: Array<Record<string, Promise<Blob>>> = [];
    class TestClipboardItem {
      constructor(items: Record<string, Promise<Blob>>) {
        clipboardItems.push(items);
      }
    }
    Object.defineProperty(globalThis, 'ClipboardItem', {
      configurable: true,
      value: TestClipboardItem,
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write,
      },
    });
    let resolveRemoteClipboard: (value: unknown) => void = () => {};
    jest.mocked(runtimeAPI.requestEndpoint).mockImplementation(
      () =>
        new Promise(resolve => {
          resolveRemoteClipboard = resolve;
        }) as never
    );
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
      expect(write).toHaveBeenCalledTimes(1);
      expect(clipboardItems).toHaveLength(1);
    });
    await waitFor(() => {
      expect(runtimeAPI.requestEndpoint).toHaveBeenCalledWith(
        RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_CLIPBOARD,
        expect.objectContaining({
          input: { sessionId: 'session-1' },
          query: { agentId: 'agent-1' },
        })
      );
    });

    resolveRemoteClipboard({
      success: true,
      text: 'remote copied text',
      mimeType: 'text/plain',
    });
    const blob = await clipboardItems[0]['text/plain'];
    await expect(readBlobText(blob)).resolves.toBe('remote copied text');

    Object.defineProperty(globalThis, 'ClipboardItem', {
      configurable: true,
      value: originalClipboardItem,
    });
  });

  it('polls past a stale remote clipboard value after Command+C', async () => {
    const payloads: SentInputPayload[] = [];
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    let clipboardReadCount = 0;
    jest.mocked(runtimeAPI.requestEndpoint).mockImplementation(() => {
      clipboardReadCount += 1;
      const sentinel = String(payloads.find(payload => payload.type === 'clipboard')?.text ?? '');
      if (clipboardReadCount === 1) {
        return Promise.resolve({ success: true, text: sentinel }) as never;
      }
      return Promise.resolve({ success: true, text: 'fresh selected text' }) as never;
    });
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('fresh selected text');
    });
    expect(clipboardReadCount).toBeGreaterThanOrEqual(2);
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'clipboard' }),
        expect.objectContaining({
          type: 'key',
          key: 'c',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ])
    );
  });

  it('maps click-owned local Command+C to remote Ctrl+C for Windows desktop streams', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: 'windows' }));
    const stream = screen.getByTestId('stream');

    clickStreamToAcquireKeyboardOwnership(stream);
    fireEvent.keyDown(window, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'key',
            key: 'c',
            modifiers: expect.objectContaining({ control: true }),
          }),
        ])
      );
    });
    expect(payloads).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          modifiers: expect.objectContaining({ command: true }),
        }),
      ])
    );
  });

  it('preserves Command+C when the remote desktop platform is not known yet', async () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads, remotePlatform: '' }));
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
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
    expect(payloads[0].modifiers).not.toEqual(expect.objectContaining({ control: true }));
  });

  it('updates clipboard shortcut modifiers when a desktop stream changes from Windows to Mac', async () => {
    const payloads: SentInputPayload[] = [];
    const { rerender } = render(
      createElement(InteractionHarness, { payloads, remotePlatform: 'windows' })
    );
    const stream = screen.getByTestId('stream');

    stream.focus();
    fireEvent.keyDown(stream, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await waitFor(() => {
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'key',
            key: 'c',
            modifiers: expect.objectContaining({ control: true }),
          }),
        ])
      );
    });
    payloads.length = 0;
    jest.mocked(runtimeAPI.requestEndpoint).mockClear();
    rerender(createElement(InteractionHarness, { payloads, remotePlatform: 'macos' }));
    fireEvent.keyDown(stream, {
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });

    await waitFor(() => {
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
    const keyPayloads = payloads.filter(payload => payload.type === 'key' && payload.key === 'c');
    expect(keyPayloads).toEqual([
      expect.objectContaining({
        modifiers: expect.objectContaining({ command: true }),
      }),
    ]);
    expect(keyPayloads[0].modifiers).not.toEqual(expect.objectContaining({ control: true }));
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
        jest.advanceTimersByTime(80);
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

  it('sends the entire explicit type-mode value in one remote type payload', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const marker = 'AGLIT-ATOMIC-TYPE-0802-all-characters-arrive-together';

    fireEvent.change(screen.getByTestId('type-input'), { target: { value: marker } });
    fireEvent.click(screen.getByTestId('type-submit'));

    expect(payloads.filter(payload => payload.type === 'type')).toEqual([
      expect.objectContaining({
        type: 'type',
        text: marker,
      }),
    ]);
  });

  it('submits a native editor value that arrives before React state commits', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const marker = 'AGLIT-ATOMIC-NATIVE-TYPE-0802-C';
    const input = screen.getByTestId('type-input') as HTMLInputElement;

    input.value = marker;
    fireEvent.click(screen.getByTestId('type-submit'));

    expect(payloads.filter(payload => payload.type === 'type')).toEqual([
      expect.objectContaining({
        type: 'type',
        text: marker,
      }),
    ]);
  });

  it('keeps sending remote cursor moves after a click does not leave a stuck drag capture', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireEvent.pointerDown(stream, {
      pointerId: 8,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: 20,
    });
    fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 20, clientY: 20 });
    fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 20, clientY: 20 });
    payloads.length = 0;

    fireEvent.mouseMove(stream, { buttons: 0, clientX: 48, clientY: 52 });
    fireEvent.pointerMove(stream, {
      pointerId: 8,
      pointerType: 'mouse',
      buttons: 0,
      clientX: 48,
      clientY: 52,
    });

    expect(payloads.filter(payload => payload.type === 'move')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'move',
          x: 48,
          y: 52,
          coordinateSystem: 'screen',
        }),
      ])
    );
    expect(payloads.filter(payload => payload.type === 'mouseDrag')).toEqual([]);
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
        source: 'mouse',
      })
    );
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'move',
          x: 30,
          y: 35,
          coordinateSystem: 'screen',
        }),
      ])
    );
  });

  it('sends one hover move when Chrome emits pointermove and mousemove together', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    const pointerMove = new MouseEvent('pointermove', {
      bubbles: true,
      buttons: 0,
      clientX: 30,
      clientY: 35,
    });
    Object.defineProperty(pointerMove, 'pointerType', { value: 'mouse' });
    fireEvent(stream, pointerMove);
    fireEvent.mouseMove(stream, { buttons: 0, clientX: 30, clientY: 35 });

    expect(payloads.filter(payload => payload.type === 'move')).toHaveLength(1);
  });

  it('flushes the latest hover move after volatile backpressure drains', async () => {
    const payloads: SentInputPayload[] = [];
    const volatileBackpressure = { bufferedAmount: 65 * 1024 };
    render(createElement(InteractionHarness, { payloads, volatileBackpressure }));
    const stream = screen.getByTestId('stream');

    fireEvent.mouseMove(stream, { buttons: 0, clientX: 70, clientY: 80 });

    expect(payloads.filter(payload => payload.type === 'move')).toEqual([]);

    volatileBackpressure.bufferedAmount = 0;
    await act(async () => {
      await new Promise<void>(resolve => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => resolve());
          return;
        }
        setTimeout(() => resolve(), 20);
      });
    });

    expect(payloads.filter(payload => payload.type === 'move')).toEqual([
      expect.objectContaining({
        type: 'move',
        x: 70,
        y: 80,
        coordinateSystem: 'screen',
      }),
    ]);
  });

  it('sends coalesced motion over the aliased Cloudflare input channel', () => {
    const payloads: SentInputPayload[] = [];
    render(
      createElement(InteractionHarness, {
        payloads,
        volatileInputMode: 'aliased',
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.mouseMove(stream, { buttons: 0, clientX: 30, clientY: 35 });

    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'move',
          x: 30,
          y: 35,
          coordinateSystem: 'screen',
        }),
      ])
    );
    expect(runtimeAPI.requestEndpoint).not.toHaveBeenCalled();
  });

  it('keeps only the latest hover when the shared input channel has a small backlog', async () => {
    const payloads: SentInputPayload[] = [];
    const volatileBackpressure = { bufferedAmount: 2 * 1024 };
    render(
      createElement(InteractionHarness, {
        payloads,
        volatileInputMode: 'aliased',
        volatileBackpressure,
      })
    );
    const stream = screen.getByTestId('stream');

    fireEvent.mouseMove(stream, { buttons: 0, clientX: 30, clientY: 35 });
    fireEvent.mouseMove(stream, { buttons: 0, clientX: 70, clientY: 80 });
    expect(payloads.filter(payload => payload.type === 'move')).toEqual([]);

    volatileBackpressure.bufferedAmount = 0;
    await act(async () => {
      await new Promise<void>(resolve => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => resolve());
          return;
        }
        setTimeout(() => resolve(), 20);
      });
    });

    expect(payloads.filter(payload => payload.type === 'move')).toEqual([
      expect.objectContaining({ type: 'move', x: 70, y: 80 }),
    ]);
    expect(runtimeAPI.requestEndpoint).not.toHaveBeenCalled();
  });

  it('forwards desktop wheel events on the direct input channel', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    fireEvent.wheel(stream, {
      deltaX: 0,
      deltaY: 18,
      clientX: 40,
      clientY: 45,
      bubbles: true,
      cancelable: true,
    });
    fireEvent.wheel(stream, {
      deltaX: 3,
      deltaY: 22,
      clientX: 41,
      clientY: 46,
      bubbles: true,
      cancelable: true,
    });

    expect(payloads.filter(payload => payload.type === 'scroll')).toEqual([
      expect.objectContaining({
        type: 'scroll',
        deltaX: 0,
        deltaY: 18,
        x: 40,
        y: 45,
        coordinateSystem: 'screen',
      }),
      expect.objectContaining({
        type: 'scroll',
        deltaX: 3,
        deltaY: 22,
        x: 41,
        y: 46,
        coordinateSystem: 'screen',
      }),
    ]);
  });

  it('cancels native touch defaults and dispatches wheel input once through the caller', () => {
    const payloads: SentInputPayload[] = [];
    render(createElement(InteractionHarness, { payloads }));
    const stream = screen.getByTestId('stream');

    const touchStart = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(touchStart, 'touches', {
      configurable: true,
      value: [{ clientX: 20, clientY: 25 }],
    });
    Object.defineProperty(touchStart, 'changedTouches', {
      configurable: true,
      value: [{ clientX: 20, clientY: 25 }],
    });
    stream.dispatchEvent(touchStart);

    const wheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 45,
      deltaY: 18,
    });
    stream.dispatchEvent(wheel);

    expect(touchStart.defaultPrevented).toBe(true);
    // The player owns the non-passive wheel listener; the hook does not install a second one.
    expect(wheel.defaultPrevented).toBe(false);
    expect(payloads.filter(payload => payload.type === 'scroll')).toHaveLength(1);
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

    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'key',
          key: 'left',
          modifiers: expect.objectContaining({ command: true, option: true }),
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

  it('ends a stuck click-and-hold when the next press starts on another target', () => {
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
      fireEvent.mouseMove(stream, { buttons: 1, clientX: 40, clientY: 45 });
      const [[frameId, callback]] = Array.from(frameCallbacks.entries());
      frameCallbacks.delete(frameId);
      act(() => {
        callback(16);
      });

      payloads.length = 0;
      fireEvent.mouseMove(stream, { buttons: 0, clientX: 80, clientY: 15 });
      fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 70, clientY: 20 });

      expect(payloads.filter(payload => payload.type === 'mouseUp')).toEqual([
        expect.objectContaining({
          type: 'mouseUp',
          x: 40,
          y: 45,
          clickType: 'left',
        }),
      ]);
      expect(payloads.filter(payload => payload.type === 'mouseUp')).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'mouseUp',
            x: 70,
            y: 20,
          }),
        ])
      );
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      window.cancelAnimationFrame = originalCancelAnimationFrame;
    }
  });

  it('does not finish a completed resize at the next click after hover', () => {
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
      fireEvent.mouseMove(stream, { buttons: 1, clientX: 50, clientY: 55 });
      const [[frameId, callback]] = Array.from(frameCallbacks.entries());
      frameCallbacks.delete(frameId);
      act(() => {
        callback(16);
      });
      fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 55 });
      fireEvent.click(stream, { button: 0, clientX: 50, clientY: 55 });

      payloads.length = 0;
      fireEvent.mouseMove(stream, { buttons: 0, clientX: 80, clientY: 15 });
      fireEvent.mouseDown(stream, { button: 0, buttons: 1, clientX: 80, clientY: 15 });
      fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 80, clientY: 15 });
      fireEvent.click(stream, { button: 0, clientX: 80, clientY: 15 });

      expect(payloads.filter(payload => payload.type === 'mouseUp')).toEqual([]);
      expect(payloads.filter(payload => payload.type === 'click')).toEqual([
        expect.objectContaining({
          type: 'click',
          x: 80,
          y: 15,
          clickType: 'left',
        }),
      ]);
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      window.cancelAnimationFrame = originalCancelAnimationFrame;
    }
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
          coordinateSystem: 'screen',
        })
      );
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      window.cancelAnimationFrame = originalCancelAnimationFrame;
    }
  });

  it('flushes the last click-hold drag sample before mouseUp instead of sending a second atomic drag', () => {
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
      fireEvent.mouseMove(stream, { buttons: 1, clientX: 50, clientY: 55 });
      fireEvent.mouseUp(stream, { button: 0, buttons: 0, clientX: 50, clientY: 55 });
      fireEvent.click(stream, { button: 0, clientX: 50, clientY: 55 });

      expect(frameCallbacks.size).toBe(0);
      expect(nonFocusInputTypes(payloads)).toEqual(['mouseDown', 'mouseDrag', 'mouseUp']);
      expect(payloads.filter(payload => payload.type === 'mouseDrag')).toEqual([
        expect.objectContaining({
          type: 'mouseDrag',
          x: 50,
          y: 55,
          clickType: 'left',
        }),
      ]);
      expect(payloads.filter(payload => payload.type === 'drag')).toEqual([]);
      expect(payloads.filter(payload => payload.type === 'click')).toEqual([]);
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
        coordinateSystem: 'screen',
      }),
      expect.objectContaining({
        type: 'click',
        x: 44,
        y: 55,
        clickType: 'double',
        coordinateSystem: 'screen',
      }),
    ]);
  });
});
