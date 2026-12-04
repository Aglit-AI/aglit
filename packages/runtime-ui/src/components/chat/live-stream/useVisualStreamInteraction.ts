import type { DeviceControlEvent } from '@aglit-ai/types/device-control';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { createRemoteDesktopInputFallbackScheduler } from './remoteDesktopInputFallbackScheduler';

// ============================================================================
// Types
// ============================================================================

/** Stream type for determining which tools to use */
export type VisualStreamType = 'desktop' | 'app' | 'browser';

/** Click types supported by desktop and app tools */
export type ClickType = 'left' | 'right' | 'double';
export type GestureType = 'touchpad_expand' | 'show_desktop';

/** Scroll direction for desktop and app tools */
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** Parameters for the hook */
export interface UseVisualStreamInteractionParams {
  /** Session ID for the current session */
  sessionId: string;
  /** Stable live-stream ID owning this input surface */
  streamId: string;
  /** WebRTC signaling session bound to the input data channel */
  webrtcSessionId: string;
  /** Agent ID for tool execution */
  employeeId: string;
  /** Explicit device owning the stream when viewed through remote access */
  deviceId?: string;
  registeredDeviceId?: string;
  supportedInputs?: readonly DeviceControlEvent['type'][];
  /** Stream type (desktop or app) */
  streamType: VisualStreamType;
  /** Bundle ID for app streams (e.g., "com.apple.finder") */
  appId?: string;
  /** Window ID for app streams */
  windowId?: string;
  /** Tab ID for browser extension streams */
  tabId?: number;
  /** Display ID for desktop streams */
  displayId?: number;
  /** Pixel width of the source frame used for coordinate selection */
  screenshotWidth?: number;
  /** Pixel height of the source frame used for coordinate selection */
  screenshotHeight?: number;
  /** Whether interactions are enabled */
  enabled?: boolean;
  /** Optional direct transport for low-latency WebRTC input */
  directInputTransport?: {
    isReady: (transport?: 'reliable' | 'volatile') => boolean;
    sendReliable: (payload: Record<string, unknown>) => boolean;
    sendVolatile?: (payload: Record<string, unknown>) => boolean;
    subscribeReliableDeliveryFailures?: (
      handler: (payload: Record<string, unknown>) => void
    ) => () => void;
  };
  /** Optional fallback when WebRTC direct input transport is unavailable */
  directInputFallback?: (payload: Record<string, unknown>) => Promise<void>;
  /** Prefer the ordered fallback lane even when a direct channel reports open. */
  preferFallbackInputTransport?: boolean;
  /**
   * Require the direct transport and fail closed when it is unavailable.
   * WebRTC stream controls use this to guarantee that input never crosses the HTTP fallback path.
   */
  requireDirectInputTransport?: boolean;
}

/** Click event parameters */
export interface ClickParams {
  /** X coordinate */
  x: number;
  /** Y coordinate */
  y: number;
  /** Click type (default: 'left') */
  clickType?: ClickType;
  /** Coordinate system for the provided x/y */
  coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
  /** Reason for the action (shown in live stream footer) */
  reason?: string;
}

/** Scroll event parameters */
export interface ScrollParams {
  /** Scroll direction or delta values */
  direction?: ScrollDirection;
  /** Delta X for browser (positive = right) */
  deltaX?: number;
  /** Delta Y for browser (positive = down) */
  deltaY?: number;
  /** Scroll amount in pixels for desktop/app (default: 100) */
  amount?: number;
  /** X coordinate for scroll origin */
  x?: number;
  /** Y coordinate for scroll origin */
  y?: number;
  /** Coordinate system for the optional scroll origin */
  coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
}

export interface GestureParams {
  gestureType: GestureType;
  x?: number;
  y?: number;
  coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
}

/** Type event parameters */
export interface TypeParams {
  /** Text to type */
  text: string;
  /** Reason for typing (shown in live stream footer) */
  reason?: string;
  /** Whether the text is sensitive and should not be persisted verbatim */
  sensitive?: boolean;
  /** Never send a selected password through the HTTP/tool fallback. */
  directOnly?: boolean;
}

export interface ClipboardParams {
  /** Text to write to the remote clipboard */
  text: string;
  /** Whether the text should be redacted from persisted input logs */
  sensitive?: boolean;
}

/** Key event parameters */
export interface KeyParams {
  /** Single key name or key chord/sequnce element */
  key: string;
  /** Optional source hint */
  reason?: string;
  /** Optional modifiers for key event */
  modifiers?: {
    shift?: boolean;
    control?: boolean;
    option?: boolean;
    command?: boolean;
  };
  /** Number of identical unmodified key presses to send in this ordered packet. */
  repeat?: number;
}

/** File drop event parameters */
export interface FileDropParams {
  name: string;
  mimeType?: string;
  size?: number;
  dataBase64?: string;
  transferId?: string;
  chunkIndex?: number;
  chunkCount?: number;
  x?: number;
  y?: number;
  coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
  reason?: string;
}

/** Result from the hook */
export interface UseVisualStreamInteractionResult {
  /** Send a mouse move event */
  move: (params: Omit<ClickParams, 'clickType' | 'reason'>) => Promise<void>;
  /** Press the primary mouse button at a coordinate */
  mouseDown: (params: Omit<ClickParams, 'reason'>) => Promise<void>;
  /** Move the pointer while the primary mouse button is held */
  mouseDrag: (params: Omit<ClickParams, 'reason'> & { reliable?: boolean }) => Promise<void>;
  /** Release the primary mouse button at a coordinate */
  mouseUp: (params: Omit<ClickParams, 'reason'>) => Promise<void>;
  /** Send a click event */
  click: (params: ClickParams) => Promise<void>;
  /** Send a drag event */
  drag: (params: {
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
  }) => Promise<void>;
  /** Send a scroll event */
  scroll: (params: ScrollParams) => Promise<void>;
  /** Send a desktop gesture event */
  gesture: (params: GestureParams) => Promise<void>;
  /** Send a type event */
  type: (params: TypeParams) => Promise<void>;
  /** Write text to the remote clipboard */
  clipboard: (params: ClipboardParams) => Promise<void>;
  /** Send a key event */
  key: (params: KeyParams) => Promise<void>;
  /** Send a file drop event */
  fileDrop: (params: FileDropParams) => Promise<void>;
  /** Whether the hook is ready for interactions */
  isReady: boolean;
}

const directInputUnavailableLastWarnAt = new Map<string, number>();

const warnDirectInputUnavailable = (
  action: 'move' | 'click' | 'scroll' | 'type' | 'clipboard' | 'key' | 'fileDrop',
  streamType: VisualStreamType
): void => {
  if (action === 'move') {
    return;
  }
  const key = `${streamType}:${action}`;
  const now = Date.now();
  const minIntervalMs = action === 'scroll' ? 5_000 : 1_000;
  const lastWarnAt = directInputUnavailableLastWarnAt.get(key) ?? 0;
  if (now - lastWarnAt < minIntervalMs) {
    return;
  }
  directInputUnavailableLastWarnAt.set(key, now);
  console.warn('[VisualStreamInteraction] WebRTC direct input unavailable', {
    action,
    streamType,
  });
};

const logDirectInputDispatch = (
  action:
    | 'mouseDown'
    | 'mouseDrag'
    | 'mouseUp'
    | 'click'
    | 'drag'
    | 'scroll'
    | 'gesture'
    | 'type'
    | 'clipboard'
    | 'key'
    | 'fileDrop',
  payload: Record<string, unknown>
): void => {
  if (
    typeof window === 'undefined' ||
    (!window.location.search.includes('debugInputEvents=1') &&
      window.localStorage.getItem('aglit.debugInputEvents') !== '1')
  ) {
    return;
  }
  console.log('[VisualStreamInteraction] WebRTC direct input dispatched', {
    action,
    ...payload,
  });
};

const logDirectInputTransportTelemetry = (details: Record<string, unknown>): void => {
  if (
    typeof window === 'undefined' ||
    (!window.location.search.includes('debugInputEvents=1') &&
      window.localStorage.getItem('aglit.debugInputEvents') !== '1')
  ) {
    return;
  }
  console.log('[VisualStreamInteraction] input-transport', details);
};

// ============================================================================
// Helper: Determine stream type from appId
// ============================================================================

export function getVisualStreamType(appId: string, explicitType?: string | null): VisualStreamType {
  if (explicitType === 'desktop' || explicitType === 'browser' || explicitType === 'app') {
    return explicitType;
  }

  const normalizedAppId = appId?.toLowerCase?.() ?? '';
  if (
    normalizedAppId === 'com.google.chrome' ||
    normalizedAppId === 'com.google.chrome.beta' ||
    normalizedAppId === 'com.google.chrome.canary' ||
    normalizedAppId === 'com.google.chrome.dev'
  ) {
    return 'browser';
  }
  switch (appId) {
    case WELL_KNOWN_APP_IDS.DESKTOP:
      return 'desktop';
    case 'browser':
      return 'browser';
    default:
      // Any bundle ID is an app
      return 'app';
  }
}

// ============================================================================
// Hook Implementation
// ============================================================================

/** Undefined preserves legacy desktop support; a declaration admits only those events. */
export const supportsDeviceControlInput = (
  supportedInputs: readonly DeviceControlEvent['type'][] | undefined,
  type: unknown
): boolean => supportedInputs === undefined ||
  supportedInputs.some(input => input === type);

/**
 * Hook for handling visual stream interactions (click, scroll, type).
 * Maps user interactions to the appropriate tool calls based on stream type.
 */
export function useVisualStreamInteraction({
  sessionId,
  streamId,
  webrtcSessionId,
  employeeId,
  deviceId,
  registeredDeviceId,
  supportedInputs,
  streamType,
  displayId,
  windowId,
  appId,
  tabId,
  enabled = true,
  directInputTransport,
  directInputFallback,
  preferFallbackInputTransport = false,
  requireDirectInputTransport = false,
}: UseVisualStreamInteractionParams): UseVisualStreamInteractionResult {
  const supportedInputsRef = useRef(supportedInputs);
  supportedInputsRef.current = supportedInputs;
  const supportedInputsKey = JSON.stringify(supportedInputs);
  const supportsInput = useCallback(
    (type: unknown) => supportsDeviceControlInput(supportedInputsRef.current, type),
    []
  );
  const directInputSequenceRef = useRef(0);
  const effectiveDirectInputStreamType = useMemo<VisualStreamType>(() => {
    if (
      streamType === 'app' &&
      typeof tabId === 'number' &&
      Number.isFinite(tabId) &&
      typeof windowId === 'string' &&
      windowId.trim().length > 0
    ) {
      return 'browser';
    }
    return streamType;
  }, [streamType, tabId, windowId]);
  const normalizedDisplayId = useMemo(
    () =>
      typeof displayId === 'number' && Number.isFinite(displayId) && displayId > 0
        ? Math.trunc(displayId)
        : undefined,
    [displayId]
  );

  // Determine if we have enough context for interactions
  const isReady = useMemo(() => {
    if (!enabled || !sessionId || !streamId || !webrtcSessionId) {
      return false;
    }
    let hasTargetContext = false;
    switch (effectiveDirectInputStreamType) {
      case 'desktop':
        hasTargetContext = Boolean(registeredDeviceId) || normalizedDisplayId !== undefined;
        break;
      case 'app':
        if (!employeeId) {
          return false;
        }
        hasTargetContext = Boolean(
          appId && typeof windowId === 'string' && windowId.trim().length > 0
        );
        break;
      case 'browser':
        if (!employeeId) {
          return false;
        }
        hasTargetContext = Boolean(
          typeof windowId === 'string' && windowId.trim().length > 0
            ? true
            : typeof tabId === 'number' && Number.isFinite(tabId)
        );
        break;
      default:
        return false;
    }
    if (!hasTargetContext) {
      return false;
    }
    return !requireDirectInputTransport || directInputTransport?.isReady('reliable') === true;
  }, [
    effectiveDirectInputStreamType,
    enabled,
    sessionId,
    streamId,
    webrtcSessionId,
    employeeId,
    appId,
    windowId,
    tabId,
    normalizedDisplayId,
    registeredDeviceId,
    directInputTransport,
    requireDirectInputTransport,
  ]);

  const buildDirectInputTarget = useCallback(
    () => ({
      streamType: effectiveDirectInputStreamType,
      chatSessionId: sessionId,
      streamId,
      webrtcSessionId,
      ...(deviceId ? { deviceId } : {}),
      ...(registeredDeviceId ? { registeredDeviceId } : {}),
      ...(appId ? { appId } : {}),
      ...(typeof windowId === 'string' && windowId.trim().length > 0
        ? { windowId: windowId.trim() }
        : {}),
      ...(typeof tabId === 'number' && Number.isFinite(tabId) ? { tabId } : {}),
      ...(normalizedDisplayId !== undefined ? { displayId: normalizedDisplayId } : {}),
    }),
    [
      appId,
      deviceId,
      registeredDeviceId,
      effectiveDirectInputStreamType,
      normalizedDisplayId,
      sessionId,
      streamId,
      tabId,
      webrtcSessionId,
      windowId,
    ]
  );

  const buildDirectInputPayload = useCallback(
    (payload: Record<string, unknown>) => {
      const seq = ++directInputSequenceRef.current;
      const sentAt = Date.now();
      const type = typeof payload.type === 'string' ? payload.type : 'input';
      return {
        seq,
        sentAt,
        clientSentAtEpochMs: sentAt,
        inputDebugId: `${type}-${sentAt.toString(36)}-${seq}`,
        target: buildDirectInputTarget(),
        ...payload,
      };
    },
    [buildDirectInputTarget]
  );

  const fallbackInputScheduler = useMemo(
    () => createRemoteDesktopInputFallbackScheduler(logDirectInputTransportTelemetry),
    []
  );
  const admittedFallback = useCallback(async (payload: Record<string, unknown>) => {
    if (!supportsInput(payload.type)) throw new Error('This device does not support that input event');
    await directInputFallback?.(payload);
  }, [directInputFallback, supportsInput]);
  fallbackInputScheduler.update(directInputFallback ? admittedFallback : undefined,
    buildDirectInputPayload, JSON.stringify(buildDirectInputTarget()));
  useEffect(() => {
    if (
      preferFallbackInputTransport ||
      requireDirectInputTransport ||
      !directInputTransport?.subscribeReliableDeliveryFailures
    ) {
      return;
    }
    return directInputTransport.subscribeReliableDeliveryFailures(payload => {
      // Never retry selected credentials through the HTTP/tool lane.
      if (payload.sensitive === true || !supportsInput(payload.type)) return;
      void fallbackInputScheduler.sendPreparedReliable(payload);
    });
  }, [
    directInputTransport,
    fallbackInputScheduler,
    preferFallbackInputTransport,
    requireDirectInputTransport,
    supportsInput,
  ]);

  const sendDirectInput = useCallback(
    (
      payload: Record<string, unknown>,
      options: { transport?: 'reliable' | 'volatile'; directOnly?: boolean } = {}
    ): boolean => {
      if (!supportsInput(payload.type) || (preferFallbackInputTransport && !options.directOnly)) {
        return false;
      }
      if (!directInputTransport?.isReady(options.transport)) {
        return false;
      }
      const enrichedPayload = buildDirectInputPayload(payload);
      try {
        if (options.transport === 'volatile' && directInputTransport.sendVolatile) {
          return directInputTransport.sendVolatile(enrichedPayload);
        }
        return directInputTransport.sendReliable(enrichedPayload);
      } catch (error) {
        const type = typeof payload.type === 'string' ? payload.type : 'unknown';
        if (type !== 'move' && type !== 'mouseDrag' && type !== 'scroll') {
          console.warn('[VisualStreamInteraction] WebRTC direct input send failed', {
            type,
            error,
          });
        }
        return false;
      }
    },
    [buildDirectInputPayload, directInputTransport, preferFallbackInputTransport, supportsInput]
  );

  const sendFallbackInput = useCallback(
    (payload: Record<string, unknown>): Promise<boolean> => {
      if (!supportsInput(payload.type) || requireDirectInputTransport) {
        return Promise.resolve(false);
      }
      return fallbackInputScheduler.sendReliable(payload);
    },
    [fallbackInputScheduler, requireDirectInputTransport, supportsInput]
  );

  const queueVolatileFallbackInput = useCallback(
    (payload: Record<string, unknown>): boolean => {
      if (!supportsInput(payload.type) || requireDirectInputTransport) {
        return false;
      }
      return fallbackInputScheduler.queueVolatile(payload);
    },
    [fallbackInputScheduler, requireDirectInputTransport, supportsInput]
  );

  // Codex sends complete gestures. Keep intermediate pointer samples local;
  // only the completed action enters transport and receives a dispatch ACK.
  const browserGesture = useRef<{x:number;y:number;startedAt:number;button:'left'|'right'} | null>(null);
  useEffect(() => { browserGesture.current = null; }, [sessionId,streamId,tabId,enabled,supportedInputsKey]);

  const move = useCallback(
    async ({
      x,
      y,
      coordinateSystem = effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window',
    }: Omit<ClickParams, 'clickType' | 'reason'>) => {
      if (!supportsInput('move')) return;
      if (!isReady) {
        return;
      }

      if (effectiveDirectInputStreamType === 'browser') return;
      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);
      const payload = {
        type: 'move',
        x: normalizedX,
        y: normalizedY,
        coordinateSystem,
      };
      if (
        sendDirectInput(payload, { transport: 'volatile' }) ||
        queueVolatileFallbackInput(payload)
      ) {
        return;
      }
      warnDirectInputUnavailable('move', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, queueVolatileFallbackInput, sendDirectInput]
  );

  // Click handler using p1_desktop tool
  const click = useCallback(
    async ({ x, y, clickType = 'left', coordinateSystem }: ClickParams) => {
      if (!supportsInput('click')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);

      if (
        sendDirectInput({
          type: 'click',
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem:
            coordinateSystem ??
            (effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window'),
        })
      ) {
        logDirectInputDispatch('click', {
          streamType: effectiveDirectInputStreamType,
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem:
            coordinateSystem ??
            (effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window'),
        });
        return;
      }
      if (
        await sendFallbackInput({
          type: 'click',
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem:
            coordinateSystem ??
            (effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window'),
        })
      ) {
        return;
      }
      void coordinateSystem;
      warnDirectInputUnavailable('click', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  const mouseDown = useCallback(
    async ({ x, y, clickType = 'left', coordinateSystem }: Omit<ClickParams, 'reason'>) => {
      if (effectiveDirectInputStreamType !== 'browser' && !supportsInput('mouseDown')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }
      if (effectiveDirectInputStreamType === 'browser') {
        browserGesture.current = {x:Math.round(x),y:Math.round(y),startedAt:Date.now(),button:clickType === 'right' ? 'right' : 'left'};
        return;
      }
      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);
      const resolvedCoordinateSystem =
        coordinateSystem ?? 'window';
      if (
        sendDirectInput({
          type: 'mouseDown',
          x: normalizedX,
          y: normalizedY,
          clickType: clickType === 'right' ? 'right' : 'left',
          coordinateSystem: resolvedCoordinateSystem,
        })
      ) {
        logDirectInputDispatch('mouseDown', {
          streamType: effectiveDirectInputStreamType,
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem: resolvedCoordinateSystem,
        });
        return;
      }
      if (
        await sendFallbackInput({
          type: 'mouseDown',
          x: normalizedX,
          y: normalizedY,
          clickType: clickType === 'right' ? 'right' : 'left',
          coordinateSystem: resolvedCoordinateSystem,
        })
      ) {
        return;
      }
      warnDirectInputUnavailable('click', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  const mouseUp = useCallback(
    async ({ x, y, clickType = 'left', coordinateSystem }: Omit<ClickParams, 'reason'>) => {
      if (effectiveDirectInputStreamType !== 'browser' && !supportsInput('mouseUp')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }
      if (effectiveDirectInputStreamType === 'browser') {
        const start = browserGesture.current; browserGesture.current = null;
        if (!start || Date.now() - start.startedAt > 60000) return;
        const moved = Math.hypot(x-start.x,y-start.y) > 2;
        if (moved && start.button === 'right') throw new Error('Native browser does not support right-button drags.');
        const payload = moved ? {type:'drag',fromX:start.x,fromY:start.y,toX:Math.round(x),toY:Math.round(y),coordinateSystem:'viewport'}
          : {type:'click',x:Math.round(x),y:Math.round(y),clickType:start.button,coordinateSystem:'viewport'};
        if (!supportsInput(payload.type)) return;
        if (!sendDirectInput(payload) && !await sendFallbackInput(payload)) warnDirectInputUnavailable('click','browser');
        return;
      }
      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);
      const resolvedCoordinateSystem =
        coordinateSystem ?? 'window';
      if (
        sendDirectInput({
          type: 'mouseUp',
          x: normalizedX,
          y: normalizedY,
          clickType: clickType === 'right' ? 'right' : 'left',
          coordinateSystem: resolvedCoordinateSystem,
        })
      ) {
        logDirectInputDispatch('mouseUp', {
          streamType: effectiveDirectInputStreamType,
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem: resolvedCoordinateSystem,
        });
        return;
      }
      if (
        await sendFallbackInput({
          type: 'mouseUp',
          x: normalizedX,
          y: normalizedY,
          clickType: clickType === 'right' ? 'right' : 'left',
          coordinateSystem: resolvedCoordinateSystem,
        })
      ) {
        return;
      }
      warnDirectInputUnavailable('click', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  const mouseDrag = useCallback(
    async ({
      x,
      y,
      clickType = 'left',
      coordinateSystem,
      reliable = false,
    }: Omit<ClickParams, 'reason'> & { reliable?: boolean }) => {
      if (!supportsInput('mouseDrag')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }
      if (effectiveDirectInputStreamType === 'browser') return;
      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);
      const resolvedCoordinateSystem =
        coordinateSystem ?? 'window';
      const payload = {
        type: 'mouseDrag',
        x: normalizedX,
        y: normalizedY,
        clickType: clickType === 'right' ? 'right' : 'left',
        coordinateSystem: resolvedCoordinateSystem,
      };
      if (sendDirectInput(payload, reliable ? {} : { transport: 'volatile' })) {
        logDirectInputDispatch('mouseDrag', {
          streamType: effectiveDirectInputStreamType,
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem: resolvedCoordinateSystem,
        });
        return;
      }
      // HTTP drag samples share mouseDown/mouseUp ordering. The scheduler
      // coalesces pending samples without letting them overtake the press.
      if (await sendFallbackInput(payload)) {
        return;
      }
      warnDirectInputUnavailable('move', effectiveDirectInputStreamType);
    },
    [
      effectiveDirectInputStreamType,
      isReady,
      supportsInput,
      queueVolatileFallbackInput,
      sendDirectInput,
      sendFallbackInput,
    ]
  );

  const drag = useCallback(
    async ({
      fromX,
      fromY,
      toX,
      toY,
      coordinateSystem = effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window',
    }: {
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
    }) => {
      if (!supportsInput('drag')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      if (
        sendDirectInput({
          type: 'drag',
          fromX: Math.round(fromX),
          fromY: Math.round(fromY),
          toX: Math.round(toX),
          toY: Math.round(toY),
          coordinateSystem,
        })
      ) {
        logDirectInputDispatch('drag', {
          streamType: effectiveDirectInputStreamType,
          fromX: Math.round(fromX),
          fromY: Math.round(fromY),
          toX: Math.round(toX),
          toY: Math.round(toY),
          coordinateSystem,
        });
        return;
      }
      if (
        await sendFallbackInput({
          type: 'drag',
          fromX: Math.round(fromX),
          fromY: Math.round(fromY),
          toX: Math.round(toX),
          toY: Math.round(toY),
          coordinateSystem,
        })
      ) {
        return;
      }
      warnDirectInputUnavailable('click', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  // Scroll handler using p1_desktop tool
  const scroll = useCallback(
    async ({ direction, deltaX, deltaY, amount = 100, x, y, coordinateSystem }: ScrollParams) => {
      if (!supportsInput('scroll')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      let derivedDirection = direction;
      if (!derivedDirection && (deltaX != null || deltaY != null)) {
        if (Math.abs(deltaY ?? 0) >= Math.abs(deltaX ?? 0)) {
          derivedDirection = (deltaY ?? 0) > 0 ? 'down' : 'up';
        } else {
          derivedDirection = (deltaX ?? 0) > 0 ? 'right' : 'left';
        }
      }

      if (!derivedDirection) {
        return;
      }

      const resolvedCoordinateSystem =
        coordinateSystem ?? (effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window');
      const payload = {
        type: 'scroll',
        deltaX,
        deltaY,
        ...(typeof x === 'number' ? { x: Math.round(x) } : {}),
        ...(typeof y === 'number' ? { y: Math.round(y) } : {}),
        coordinateSystem: resolvedCoordinateSystem,
      };
      if (sendDirectInput(payload, { transport: 'volatile' }) || sendDirectInput(payload)) {
        logDirectInputDispatch('scroll', {
          streamType: effectiveDirectInputStreamType,
          deltaX: deltaX ?? null,
          deltaY: deltaY ?? null,
          x: typeof x === 'number' ? Math.round(x) : null,
          y: typeof y === 'number' ? Math.round(y) : null,
          coordinateSystem: resolvedCoordinateSystem,
        });
        return;
      }
      if (queueVolatileFallbackInput(payload)) {
        return;
      }
      void derivedDirection;
      void amount;
      warnDirectInputUnavailable('scroll', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, queueVolatileFallbackInput, sendDirectInput]
  );

  const gesture = useCallback(
    async ({ gestureType, x, y, coordinateSystem }: GestureParams) => {
      if (!supportsInput('gesture')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      const resolvedCoordinateSystem =
        coordinateSystem ?? (effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window');
      const payload = {
        type: 'gesture',
        gestureType,
        ...(typeof x === 'number' ? { x: Math.round(x) } : {}),
        ...(typeof y === 'number' ? { y: Math.round(y) } : {}),
        coordinateSystem: resolvedCoordinateSystem,
      };

      if (sendDirectInput(payload)) {
        logDirectInputDispatch('gesture', {
          streamType: effectiveDirectInputStreamType,
          gestureType,
          x: typeof x === 'number' ? Math.round(x) : null,
          y: typeof y === 'number' ? Math.round(y) : null,
          coordinateSystem: resolvedCoordinateSystem,
        });
        return;
      }
      if (await sendFallbackInput(payload)) {
        return;
      }
      warnDirectInputUnavailable('click', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  // Type handler using p1_desktop tool
  const type = useCallback(
    async ({ text, reason, sensitive, directOnly }: TypeParams) => {
      if (!supportsInput('type')) {
        if (directOnly) throw new Error('This device does not support text input');
        return;
      }
      if (!isReady) {
        if (directOnly) throw new Error('Remote input is disconnected.');
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      if (
        sendDirectInput({
          type: 'type',
          text,
          ...(sensitive ? { sensitive: true } : {}),
        }, { directOnly })
      ) {
        logDirectInputDispatch('type', {
          streamType: effectiveDirectInputStreamType,
          text: sensitive ? '[redacted]' : text,
          sensitive: sensitive === true,
        });
        return;
      }
      if (directOnly) throw new Error('The private input channel is disconnected.');
      if (
        await sendFallbackInput({
          type: 'type',
          text,
          ...(sensitive ? { sensitive: true } : {}),
        })
      ) {
        return;
      }
      void text;
      void reason;
      void sensitive;
      warnDirectInputUnavailable('type', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  const clipboard = useCallback(
    async ({ text, sensitive = true }: ClipboardParams) => {
      if (!supportsInput('clipboard')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for clipboard sync');
        return;
      }

      const payload = {
        type: 'clipboard',
        text,
        ...(sensitive ? { sensitive: true } : {}),
      };

      if (sendDirectInput(payload)) {
        logDirectInputDispatch('clipboard', {
          streamType: effectiveDirectInputStreamType,
          textLength: text.length,
          sensitive: sensitive === true,
        });
        return;
      }
      if (await sendFallbackInput(payload)) {
        return;
      }
      warnDirectInputUnavailable('clipboard', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  // Key handler using p1_desktop tool action
  const key = useCallback(
    async ({ key, reason, modifiers, repeat }: KeyParams) => {
      if (!supportsInput('key')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      if (
        sendDirectInput({
          type: 'key',
          key: key.trim(),
          ...(modifiers ? { modifiers } : {}),
          ...(typeof repeat === 'number' && repeat > 1 ? { repeat: Math.min(32, repeat) } : {}),
        })
      ) {
        logDirectInputDispatch('key', {
          streamType: effectiveDirectInputStreamType,
          key: key.trim(),
          modifiers: modifiers ?? null,
        });
        return;
      }
      if (
        await sendFallbackInput({
          type: 'key',
          key: key.trim(),
          ...(modifiers ? { modifiers } : {}),
          ...(typeof repeat === 'number' && repeat > 1 ? { repeat: Math.min(32, repeat) } : {}),
        })
      ) {
        return;
      }
      void key;
      void reason;
      void modifiers;
      void repeat;
      warnDirectInputUnavailable('key', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput]
  );

  // File drop: delivers local file(s) over the direct (WebRTC) transport so the
  // remote host can write them to FS and feed them as input (path or DnD) to the
  // focused app/terminal at the provided coords. MVP uses inline base64 for the
  // content; the attachment side (chat) is handled by callers that have the
  // attachmentSessionId (they can setPendingAttachment with the original File).
  const fileDrop = useCallback(
    async (params: FileDropParams) => {
      if (!supportsInput('fileDrop')) return;
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for file drop');
        return;
      }

      const resolvedCoordinateSystem =
        params.coordinateSystem ??
        (effectiveDirectInputStreamType === 'browser' ? 'viewport' : 'window');

      const payload: Record<string, unknown> = {
        type: params.transferId ? 'fileDropChunkV1' : 'fileDrop',
        name: params.name,
        ...(params.mimeType ? { mimeType: params.mimeType } : {}),
        ...(typeof params.size === 'number' ? { size: params.size } : {}),
        ...(params.dataBase64 ? { dataBase64: params.dataBase64 } : {}),
        ...(params.transferId && typeof params.chunkIndex === 'number' && typeof params.chunkCount === 'number'
          ? { transferId: params.transferId, chunkIndex: params.chunkIndex, chunkCount: params.chunkCount }
          : {}),
        ...(typeof params.x === 'number' ? { x: Math.round(params.x) } : {}),
        ...(typeof params.y === 'number' ? { y: Math.round(params.y) } : {}),
        coordinateSystem: resolvedCoordinateSystem,
      };

      if (params.transferId) {
        if (requireDirectInputTransport || !directInputFallback ||
            !['desktop','app'].includes(effectiveDirectInputStreamType))
          throw Error('This surface does not allow versioned HTTP file transfers');
        // Await the original authenticated HTTP acceptance for each chunk. Never
        // downgrade it to a legacy fileDrop or retry it over a different transport.
        await directInputFallback(buildDirectInputPayload(payload));
        return;
      }

      if (sendDirectInput(payload)) {
        logDirectInputDispatch('fileDrop', {
          streamType: effectiveDirectInputStreamType,
          name: params.name,
          size: params.size ?? null,
        });
        return;
      }
      if (await sendFallbackInput(payload)) {
        return;
      }
      warnDirectInputUnavailable('fileDrop', effectiveDirectInputStreamType);
    },
    [effectiveDirectInputStreamType, isReady, supportsInput, sendDirectInput, sendFallbackInput,
      requireDirectInputTransport, directInputFallback, buildDirectInputPayload]
  );

  return {
    move,
    mouseDown,
    mouseDrag,
    mouseUp,
    click,
    drag,
    scroll,
    gesture,
    type,
    clipboard,
    key,
    fileDrop,
    isReady,
  };
}
