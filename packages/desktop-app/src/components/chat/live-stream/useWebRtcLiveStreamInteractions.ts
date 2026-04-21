/* eslint-disable max-lines */
import type { KeyboardEvent, MouseEvent, PointerEvent, TouchEvent, WheelEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { VisualFrame } from '@aglit-ai/types';

import { type LiveStreamInteractionMode } from './live-stream-props';
import { getVisualStreamType, useVisualStreamInteraction } from './useVisualStreamInteraction';
import { getTouchDistance } from './visualStreamTouchUtils';
import {
  type ActiveTouchGestureState,
  type InteractionCoordinateSet,
  type ResolvedInteractionTarget,
  fixedDesktopModifierKeyRows,
  isMacPlatform,
  mapSpecialKeyFromKeyboardEvent,
} from './webRtcLiveStreamShared';

type UseWebRtcLiveStreamInteractionsOptions = {
  agentId?: string | null;
  appId?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  currentFrame: VisualFrame | null;
  desktopDisplayId?: number | null;
  hasInteractionContext: boolean;
  isInteractive: boolean;
  isPreview: boolean;
  sessionId?: string | null;
  streamType: ReturnType<typeof getVisualStreamType>;
  webRtcInputReliableChannelRef: React.MutableRefObject<RTCDataChannel | null>;
  webRtcInputVolatileChannelRef: React.MutableRefObject<RTCDataChannel | null>;
  webRtcVideoRef: React.MutableRefObject<HTMLVideoElement | null>;
};

type LocalCursorOverlayState = {
  visible: boolean;
  x: number;
  y: number;
  pressed: boolean;
  pulseKey: number;
};

const POINTER_MOVE_THROTTLE_MS = 8;

export const useWebRtcLiveStreamInteractions = ({
  agentId,
  appId,
  browserInteractionWindowId,
  browserTabId,
  currentFrame,
  desktopDisplayId,
  hasInteractionContext,
  isInteractive,
  isPreview,
  sessionId,
  streamType,
  webRtcInputReliableChannelRef,
  webRtcInputVolatileChannelRef,
  webRtcVideoRef,
}: UseWebRtcLiveStreamInteractionsOptions) => {
  const defaultMode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';
  const mode: LiveStreamInteractionMode = defaultMode;
  const [zoom, setZoom] = useState(1);
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);
  const [frameImageNaturalSize, setFrameImageNaturalSize] = useState({ width: 0, height: 0 });
  const [localCursorOverlay, setLocalCursorOverlay] = useState<LocalCursorOverlayState>({
    visible: false,
    x: 0,
    y: 0,
    pressed: false,
    pulseKey: 0,
  });

  const zoomRef = useRef(1);
  const interactiveContainerRef = useRef<HTMLDivElement | null>(null);
  const typeInputRef = useRef<HTMLInputElement | null>(null);
  const activeTouchGestureRef = useRef<ActiveTouchGestureState | null>(null);
  const suppressNextClickRef = useRef(false);
  const hoverFocusedRef = useRef(false);
  const pointerCaptureRef = useRef<number | null>(null);
  const pointerDragStartRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: 'viewport' | 'window' | 'display' | 'screen';
  } | null>(null);
  const pointerDragMovedRef = useRef(false);
  const pendingMoveTimeoutRef = useRef<number | null>(null);
  const lastPointerMoveSentAtRef = useRef(0);
  const pendingMoveEventRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: 'viewport' | 'window' | 'display' | 'screen';
    screenX: number;
    screenY: number;
  } | null>(null);
  const releaseCursorPressTimerRef = useRef<number | null>(null);

  const platformModifierKeys = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacPlatform() ? 'mac' : 'windows';
    return new Set(fixedDesktopModifierKeyRows(platform).map(item => item.key));
  }, []);
  const keyPanelRows = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacPlatform() ? 'mac' : 'windows';
    return fixedDesktopModifierKeyRows(platform);
  }, []);
  const modifierPanelRows = useMemo(
    () => keyPanelRows.filter(item => item.key !== 'escape'),
    [keyPanelRows]
  );

  const interaction = useVisualStreamInteraction({
    sessionId: sessionId ?? '',
    agentId: agentId ?? '',
    streamType,
    windowId: browserInteractionWindowId ?? undefined,
    appId: appId ?? undefined,
    displayId: desktopDisplayId ?? undefined,
    tabId: typeof browserTabId === 'number' ? browserTabId : undefined,
    screenshotWidth:
      currentFrame?.captureWidth ??
      (frameImageNaturalSize.width > 0 ? frameImageNaturalSize.width : undefined),
    screenshotHeight:
      currentFrame?.captureHeight ??
      (frameImageNaturalSize.height > 0 ? frameImageNaturalSize.height : undefined),
    enabled: isInteractive && hasInteractionContext,
    directInputTransport: {
      isReady: () =>
        (webRtcInputReliableChannelRef.current?.readyState === 'open' &&
          webRtcInputVolatileChannelRef.current?.readyState === 'open') ||
        webRtcInputReliableChannelRef.current?.readyState === 'open',
      sendReliable: payload => {
        const channel = webRtcInputReliableChannelRef.current;
        if (!channel || channel.readyState !== 'open') {
          return false;
        }
        try {
          channel.send(JSON.stringify(payload));
          return true;
        } catch {
          return false;
        }
      },
      sendVolatile: payload => {
        const channel = webRtcInputVolatileChannelRef.current;
        if (!channel || channel.readyState !== 'open') {
          return false;
        }
        if (channel.bufferedAmount > 64 * 1024) {
          return false;
        }
        try {
          channel.send(JSON.stringify(payload));
          return true;
        } catch {
          return false;
        }
      },
    },
  });
  const prefersBrowserViewportCoordinates =
    streamType === 'app' &&
    typeof browserTabId === 'number' &&
    Number.isFinite(browserTabId) &&
    typeof browserInteractionWindowId === 'string' &&
    browserInteractionWindowId.trim().length > 0;

  useEffect(() => {
    if (!showTypePanel) {
      return;
    }
    const focusTimer = window.setTimeout(() => {
      typeInputRef.current?.focus();
      typeInputRef.current?.select();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [showTypePanel]);

  useEffect(() => {
    if (isInteractive && interactiveContainerRef.current) {
      interactiveContainerRef.current.focus();
    }
  }, [isInteractive]);

  useEffect(() => {
    return () => {
      if (releaseCursorPressTimerRef.current != null) {
        window.clearTimeout(releaseCursorPressTimerRef.current);
        releaseCursorPressTimerRef.current = null;
      }
    };
  }, []);

  const updateZoom = useCallback((nextZoom: number) => {
    const clamped = Math.min(3, Math.max(1, nextZoom));
    zoomRef.current = clamped;
    setZoom(prev => (prev === clamped ? prev : clamped));
  }, []);

  const handleVideoLoadedMetadata = useCallback(() => {
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    const nextWidth = video.videoWidth || 0;
    const nextHeight = video.videoHeight || 0;
    setFrameImageNaturalSize(prev =>
      prev.width === nextWidth && prev.height === nextHeight
        ? prev
        : { width: nextWidth, height: nextHeight }
    );
  }, [webRtcVideoRef]);

  const updateLocalCursorOverlay = useCallback(
    (
      clientX: number,
      clientY: number,
      options?: {
        visible?: boolean;
        pressed?: boolean;
        pulse?: boolean;
      }
    ) => {
      const containerRect = interactiveContainerRef.current?.getBoundingClientRect();
      const media = webRtcVideoRef.current ?? interactiveContainerRef.current?.querySelector('img');
      const mediaRect = media?.getBoundingClientRect();
      if (!containerRect || !mediaRect || mediaRect.width <= 0 || mediaRect.height <= 0) {
        return;
      }
      const nextX =
        Math.min(Math.max(clientX, mediaRect.left), mediaRect.right) - containerRect.left;
      const nextY =
        Math.min(Math.max(clientY, mediaRect.top), mediaRect.bottom) - containerRect.top;
      setLocalCursorOverlay(prev => ({
        visible: options?.visible ?? true,
        x: nextX,
        y: nextY,
        pressed: options?.pressed ?? prev.pressed,
        pulseKey: options?.pulse ? prev.pulseKey + 1 : prev.pulseKey,
      }));
    },
    [webRtcVideoRef]
  );

  const hideLocalCursorOverlay = useCallback(() => {
    setLocalCursorOverlay(prev =>
      prev.visible || prev.pressed ? { ...prev, visible: false, pressed: false } : prev
    );
  }, []);

  const updateLocalCursorOverlayFromTarget = useCallback(
    (
      target: { x: number; y: number } | null,
      coordinateSystem: 'viewport' | 'window' | 'display' | 'screen',
      options?: {
        visible?: boolean;
        pressed?: boolean;
        pulse?: boolean;
      }
    ) => {
      if (!target) {
        return;
      }
      const containerRect = interactiveContainerRef.current?.getBoundingClientRect();
      const media = webRtcVideoRef.current ?? interactiveContainerRef.current?.querySelector('img');
      const mediaRect = media?.getBoundingClientRect();
      if (!containerRect || !mediaRect || mediaRect.width <= 0 || mediaRect.height <= 0) {
        return;
      }

      const devicePixelRatio =
        typeof currentFrame?.devicePixelRatio === 'number' && currentFrame.devicePixelRatio > 0
          ? currentFrame.devicePixelRatio
          : 1;
      const resolveDimension = (value?: number | null, fallback?: number): number => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          return value;
        }
        if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
          return fallback;
        }
        return 0;
      };

      const naturalWidth =
        (media instanceof HTMLVideoElement
          ? media.videoWidth
          : media instanceof HTMLImageElement
            ? media.naturalWidth
            : 0) ||
        frameImageNaturalSize.width ||
        currentFrame?.captureWidth ||
        mediaRect.width;
      const naturalHeight =
        (media instanceof HTMLVideoElement
          ? media.videoHeight
          : media instanceof HTMLImageElement
            ? media.naturalHeight
            : 0) ||
        frameImageNaturalSize.height ||
        currentFrame?.captureHeight ||
        mediaRect.height;

      let normalizedX = 0;
      let normalizedY = 0;

      if (coordinateSystem === 'viewport') {
        const viewportWidth = resolveDimension(
          currentFrame?.viewportWidth,
          naturalWidth / devicePixelRatio
        );
        const viewportHeight = resolveDimension(
          currentFrame?.viewportHeight,
          naturalHeight / devicePixelRatio
        );
        if (!viewportWidth || !viewportHeight) {
          return;
        }
        normalizedX = target.x / viewportWidth;
        normalizedY = target.y / viewportHeight;
      } else if (coordinateSystem === 'window' || coordinateSystem === 'display') {
        const surfaceWidth = resolveDimension(
          currentFrame?.displayBounds?.width,
          currentFrame?.viewportWidth ?? naturalWidth
        );
        const surfaceHeight = resolveDimension(
          currentFrame?.displayBounds?.height,
          currentFrame?.viewportHeight ?? naturalHeight
        );
        if (!surfaceWidth || !surfaceHeight) {
          return;
        }
        normalizedX = target.x / surfaceWidth;
        normalizedY = target.y / surfaceHeight;
      } else {
        const surfaceWidth = resolveDimension(currentFrame?.displayBounds?.width, naturalWidth);
        const surfaceHeight = resolveDimension(currentFrame?.displayBounds?.height, naturalHeight);
        const offsetX =
          typeof currentFrame?.displayBounds?.x === 'number' &&
          Number.isFinite(currentFrame.displayBounds.x)
            ? currentFrame.displayBounds.x
            : typeof currentFrame?.offsetX === 'number'
              ? currentFrame.offsetX
              : 0;
        const offsetY =
          typeof currentFrame?.displayBounds?.y === 'number' &&
          Number.isFinite(currentFrame.displayBounds.y)
            ? currentFrame.displayBounds.y
            : typeof currentFrame?.offsetY === 'number'
              ? currentFrame.offsetY
              : 0;
        if (!surfaceWidth || !surfaceHeight) {
          return;
        }
        normalizedX = (target.x - offsetX) / surfaceWidth;
        normalizedY = (target.y - offsetY) / surfaceHeight;
      }

      const nextX =
        Math.min(Math.max(normalizedX, 0), 1) * mediaRect.width +
        (mediaRect.left - containerRect.left);
      const nextY =
        Math.min(Math.max(normalizedY, 0), 1) * mediaRect.height +
        (mediaRect.top - containerRect.top);

      setLocalCursorOverlay(prev => ({
        visible: options?.visible ?? true,
        x: nextX,
        y: nextY,
        pressed: options?.pressed ?? prev.pressed,
        pulseKey: options?.pulse ? prev.pulseKey + 1 : prev.pulseKey,
      }));
    },
    [currentFrame, frameImageNaturalSize.height, frameImageNaturalSize.width, webRtcVideoRef]
  );

  const updateHoverFocus = useCallback(
    (focused: boolean) => {
      if (hoverFocusedRef.current === focused) {
        return;
      }
      hoverFocusedRef.current = focused;
      const channel = webRtcInputReliableChannelRef.current;
      if (channel && channel.readyState === 'open') {
        try {
          channel.send(
            JSON.stringify({
              type: 'focus',
              focused,
              seq: Date.now(),
              sentAt: Date.now(),
              target: {
                streamType,
                ...(appId ? { appId } : {}),
                ...(browserInteractionWindowId ? { windowId: browserInteractionWindowId } : {}),
                ...(typeof browserTabId === 'number' ? { tabId: browserTabId } : {}),
                ...(typeof desktopDisplayId === 'number' ? { displayId: desktopDisplayId } : {}),
              },
            })
          );
        } catch {
          // ignore transient data channel races
        }
      }
    },
    [
      appId,
      browserInteractionWindowId,
      browserTabId,
      desktopDisplayId,
      streamType,
      webRtcInputReliableChannelRef,
    ]
  );

  const convertToVideoCoordinates = useCallback(
    (clientX: number, clientY: number): InteractionCoordinateSet | null => {
      const media = webRtcVideoRef.current ?? interactiveContainerRef.current?.querySelector('img');
      if (!media) {
        return null;
      }

      const rect = media.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return null;
      }

      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) {
        return null;
      }

      const intrinsicWidth =
        media instanceof HTMLVideoElement
          ? media.videoWidth
          : media instanceof HTMLImageElement
            ? media.naturalWidth
            : 0;
      const intrinsicHeight =
        media instanceof HTMLVideoElement
          ? media.videoHeight
          : media instanceof HTMLImageElement
            ? media.naturalHeight
            : 0;
      const naturalWidth =
        intrinsicWidth || frameImageNaturalSize.width || currentFrame?.captureWidth || rect.width;
      const naturalHeight =
        intrinsicHeight ||
        frameImageNaturalSize.height ||
        currentFrame?.captureHeight ||
        rect.height;
      if (!naturalWidth || !naturalHeight) {
        return null;
      }

      const normalizedX = relX / rect.width;
      const normalizedY = relY / rect.height;
      const captureX = Math.min(Math.max(normalizedX * naturalWidth, 0), naturalWidth);
      const captureY = Math.min(Math.max(normalizedY * naturalHeight, 0), naturalHeight);

      const clampValue = (value: number, max: number) => Math.min(Math.max(value, 0), max);
      const coords: InteractionCoordinateSet = {};

      if (!currentFrame) {
        const directPoint = {
          x: Math.round(clampValue(captureX, naturalWidth)),
          y: Math.round(clampValue(captureY, naturalHeight)),
        };
        if (streamType === 'desktop') {
          coords.display = directPoint;
        } else if (streamType === 'app') {
          coords.window = directPoint;
        } else {
          coords.viewport = directPoint;
        }
        return coords;
      }

      const devicePixelRatio =
        typeof currentFrame.devicePixelRatio === 'number' && currentFrame.devicePixelRatio > 0
          ? currentFrame.devicePixelRatio
          : 1;
      const resolveDimension = (value?: number | null, fallback?: number): number => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          return value;
        }
        if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
          return fallback;
        }
        return 0;
      };

      const viewportWidth = resolveDimension(
        currentFrame.viewportWidth,
        naturalWidth / devicePixelRatio
      );
      const viewportHeight = resolveDimension(
        currentFrame.viewportHeight,
        naturalHeight / devicePixelRatio
      );
      if (viewportWidth && viewportHeight) {
        coords.viewport = {
          x: Math.round(clampValue(captureX / devicePixelRatio, viewportWidth)),
          y: Math.round(clampValue(captureY / devicePixelRatio, viewportHeight)),
        };
      }

      const surfaceWidth = resolveDimension(
        currentFrame.displayBounds?.width,
        currentFrame.viewportWidth ?? naturalWidth
      );
      const surfaceHeight = resolveDimension(
        currentFrame.displayBounds?.height,
        currentFrame.viewportHeight ?? naturalHeight
      );
      if (surfaceWidth && surfaceHeight) {
        const rounded = {
          x: Math.round(clampValue((captureX / naturalWidth) * surfaceWidth, surfaceWidth)),
          y: Math.round(clampValue((captureY / naturalHeight) * surfaceHeight, surfaceHeight)),
        };

        if (streamType === 'desktop') {
          coords.display = rounded;
        } else if (streamType === 'app') {
          coords.window = rounded;
        }

        const offsetX =
          typeof currentFrame.displayBounds?.x === 'number' &&
          Number.isFinite(currentFrame.displayBounds.x)
            ? currentFrame.displayBounds.x
            : typeof currentFrame.offsetX === 'number'
              ? currentFrame.offsetX
              : undefined;
        const offsetY =
          typeof currentFrame.displayBounds?.y === 'number' &&
          Number.isFinite(currentFrame.displayBounds.y)
            ? currentFrame.displayBounds.y
            : typeof currentFrame.offsetY === 'number'
              ? currentFrame.offsetY
              : undefined;
        if (offsetX !== undefined || offsetY !== undefined) {
          coords.screen = {
            x: Math.round(rounded.x + (offsetX ?? 0)),
            y: Math.round(rounded.y + (offsetY ?? 0)),
          };
        }
      }

      return coords.viewport || coords.window || coords.display || coords.screen ? coords : null;
    },
    [
      currentFrame,
      frameImageNaturalSize.height,
      frameImageNaturalSize.width,
      streamType,
      webRtcVideoRef,
    ]
  );

  const resolveInteractionPoints = useCallback(
    (coordSet: InteractionCoordinateSet | null): ResolvedInteractionTarget => {
      if (!coordSet) {
        return { target: null, screen: null, coordinateSystem: 'screen' };
      }

      const screenPoint =
        coordSet.screen ?? coordSet.display ?? coordSet.window ?? coordSet.viewport ?? null;

      if (streamType === 'desktop') {
        if (desktopDisplayId != null && coordSet.display) {
          return {
            target: coordSet.display,
            screen: screenPoint,
            coordinateSystem: 'display',
          };
        }
        return {
          target: screenPoint,
          screen: screenPoint,
          coordinateSystem: 'screen',
        };
      }

      if (prefersBrowserViewportCoordinates && coordSet.viewport) {
        return {
          target: coordSet.viewport,
          screen: screenPoint,
          coordinateSystem: 'viewport',
        };
      }

      if (coordSet.window) {
        return {
          target: coordSet.window,
          screen: screenPoint,
          coordinateSystem: 'window',
        };
      }

      if (coordSet.viewport) {
        return {
          target: coordSet.viewport,
          screen: screenPoint,
          coordinateSystem: 'viewport',
        };
      }

      return {
        target: screenPoint,
        screen: screenPoint,
        coordinateSystem: 'screen',
      };
    },
    [desktopDisplayId, prefersBrowserViewportCoordinates, streamType]
  );

  const triggerInteractionClick = useCallback(
    (clientX: number, clientY: number, clickType: 'left' | 'double' | 'right', reason: string) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const coords = convertToVideoCoordinates(clientX, clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        return;
      }

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType,
        reason,
        coordinateSystem,
      });
    },
    [convertToVideoCoordinates, interaction, isInteractive, resolveInteractionPoints]
  );

  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      triggerInteractionClick(
        event.clientX,
        event.clientY,
        event.button === 2 ? 'right' : 'left',
        'User click'
      );
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handlePointerEnter = useCallback(() => {
    if (!isInteractive || !interaction.isReady) {
      return;
    }
    interactiveContainerRef.current?.focus();
    updateHoverFocus(true);
  }, [interaction.isReady, isInteractive, updateHoverFocus]);

  const handlePointerLeave = useCallback(() => {
    if (pointerCaptureRef.current != null) {
      return;
    }
    updateHoverFocus(false);
    hideLocalCursorOverlay();
  }, [hideLocalCursorOverlay, updateHoverFocus]);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      interactiveContainerRef.current?.focus();
      updateHoverFocus(true);
      updateLocalCursorOverlay(event.clientX, event.clientY, {
        visible: true,
        pressed: true,
        pulse: true,
      });
      pointerCaptureRef.current = event.pointerId;
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      pointerDragStartRef.current =
        target != null
          ? {
              x: target.x,
              y: target.y,
              coordinateSystem,
            }
          : null;
      pointerDragMovedRef.current = false;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [
      convertToVideoCoordinates,
      interaction.isReady,
      isInteractive,
      resolveInteractionPoints,
      updateLocalCursorOverlay,
      updateHoverFocus,
    ]
  );

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (
        isInteractive &&
        interaction.isReady &&
        pointerDragStartRef.current &&
        pointerDragMovedRef.current &&
        target
      ) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 350);
        void interaction.drag({
          fromX: pointerDragStartRef.current.x,
          fromY: pointerDragStartRef.current.y,
          toX: target.x,
          toY: target.y,
          coordinateSystem,
        });
      } else if (
        isInteractive &&
        interaction.isReady &&
        target &&
        !pointerDragMovedRef.current &&
        event.button === 0 &&
        event.pointerType !== 'touch'
      ) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 350);
        void interaction.click({
          x: target.x,
          y: target.y,
          clickType: 'left',
          reason: 'User click',
          coordinateSystem,
        });
      }
      pointerDragStartRef.current = null;
      pointerDragMovedRef.current = false;
      if (pointerCaptureRef.current === event.pointerId) {
        pointerCaptureRef.current = null;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
      const video = webRtcVideoRef.current;
      const stillInside = video
        ? (() => {
            const rect = video.getBoundingClientRect();
            return (
              event.clientX >= rect.left &&
              event.clientX <= rect.right &&
              event.clientY >= rect.top &&
              event.clientY <= rect.bottom
            );
          })()
        : false;
      if (target) {
        updateLocalCursorOverlayFromTarget(target, coordinateSystem, {
          visible: stillInside,
          pressed: false,
        });
      } else {
        updateLocalCursorOverlay(event.clientX, event.clientY, {
          visible: stillInside,
          pressed: false,
        });
      }
      if (releaseCursorPressTimerRef.current != null) {
        window.clearTimeout(releaseCursorPressTimerRef.current);
      }
      releaseCursorPressTimerRef.current = window.setTimeout(() => {
        setLocalCursorOverlay(prev => (prev.pressed ? { ...prev, pressed: false } : prev));
      }, 120);
      updateHoverFocus(stillInside);
    },
    [
      convertToVideoCoordinates,
      interaction,
      isInteractive,
      resolveInteractionPoints,
      updateLocalCursorOverlay,
      updateHoverFocus,
      webRtcVideoRef,
    ]
  );

  const flushPendingPointerMove = useCallback(() => {
    pendingMoveTimeoutRef.current = null;
    const pending = pendingMoveEventRef.current;
    pendingMoveEventRef.current = null;
    if (!pending || !isInteractive || !interaction.isReady) {
      return;
    }
    lastPointerMoveSentAtRef.current =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    void interaction.move({
      x: pending.x,
      y: pending.y,
      coordinateSystem: pending.coordinateSystem,
    });
  }, [interaction, isInteractive]);

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      updateHoverFocus(true);
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        return;
      }
      updateLocalCursorOverlayFromTarget(target, coordinateSystem, { visible: true });
      if (pointerCaptureRef.current != null && pointerDragStartRef.current) {
        const deltaX = target.x - pointerDragStartRef.current.x;
        const deltaY = target.y - pointerDragStartRef.current.y;
        if (Math.hypot(deltaX, deltaY) > 3) {
          pointerDragMovedRef.current = true;
        }
        return;
      }
      pendingMoveEventRef.current = {
        x: target.x,
        y: target.y,
        coordinateSystem,
        screenX: screen?.x ?? target.x,
        screenY: screen?.y ?? target.y,
      };
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsedMs = now - lastPointerMoveSentAtRef.current;
      if (elapsedMs >= POINTER_MOVE_THROTTLE_MS && pendingMoveTimeoutRef.current == null) {
        flushPendingPointerMove();
        return;
      }
      if (pendingMoveTimeoutRef.current != null) {
        return;
      }
      pendingMoveTimeoutRef.current = window.setTimeout(
        flushPendingPointerMove,
        Math.max(0, POINTER_MOVE_THROTTLE_MS - elapsedMs)
      );
    },
    [
      convertToVideoCoordinates,
      flushPendingPointerMove,
      interaction,
      isInteractive,
      resolveInteractionPoints,
      updateLocalCursorOverlayFromTarget,
      updateHoverFocus,
    ]
  );

  const handleDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      triggerInteractionClick(event.clientX, event.clientY, 'double', 'User double-click');
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      event.preventDefault();
      triggerInteractionClick(event.clientX, event.clientY, 'right', 'User right-click');
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const zoomFactor = event.deltaY > 0 ? 0.92 : 1.08;
        updateZoom(zoomRef.current * zoomFactor);
        return;
      }

      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      const scrollOrigin =
        coordinateSystem === 'viewport' ||
        coordinateSystem === 'window' ||
        coordinateSystem === 'display'
          ? target
          : screen;

      void interaction.scroll({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        x: scrollOrigin?.x,
        y: scrollOrigin?.y,
      });
    },
    [convertToVideoCoordinates, interaction, isInteractive, resolveInteractionPoints, updateZoom]
  );

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      interactiveContainerRef.current?.focus();

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'pinch',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialZoom: zoomRef.current,
        };
        event.preventDefault();
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      activeTouchGestureRef.current = {
        kind: 'tap',
        startX: firstTouch.clientX,
        startY: firstTouch.clientY,
        moved: false,
      };
    },
    [interaction.isReady, isInteractive]
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (activeGesture.kind === 'pinch') {
        if (event.touches.length < 2) {
          return;
        }
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        const nextDistance = getTouchDistance(firstTouch, secondTouch);
        if (nextDistance > 0 && activeGesture.initialDistance > 0) {
          updateZoom(activeGesture.initialZoom * (nextDistance / activeGesture.initialDistance));
        }
        event.preventDefault();
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      const movement = Math.hypot(
        firstTouch.clientX - activeGesture.startX,
        firstTouch.clientY - activeGesture.startY
      );
      if (movement > 8) {
        activeTouchGestureRef.current = {
          ...activeGesture,
          moved: true,
        };
      }
    },
    [interaction.isReady, isInteractive, updateZoom]
  );

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        activeTouchGestureRef.current = null;
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'pinch',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialZoom: zoomRef.current,
        };
        return;
      }

      if (activeGesture.kind === 'pinch') {
        activeTouchGestureRef.current = null;
        return;
      }

      const touch = event.changedTouches[0] ?? event.touches[0];
      if (touch && !activeGesture.moved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 350);
        triggerInteractionClick(touch.clientX, touch.clientY, 'left', 'User tap');
      }
      activeTouchGestureRef.current = null;
      event.preventDefault();
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleTouchCancel = useCallback(() => {
    activeTouchGestureRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      updateHoverFocus(false);
      pointerDragStartRef.current = null;
      pointerDragMovedRef.current = false;
      if (pendingMoveTimeoutRef.current != null) {
        window.clearTimeout(pendingMoveTimeoutRef.current);
      }
    };
  }, [updateHoverFocus]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      if (!hoverFocusedRef.current && pointerCaptureRef.current == null) {
        return;
      }

      const mappedSpecialKey = mapSpecialKeyFromKeyboardEvent(event.key);
      if (mappedSpecialKey && platformModifierKeys.has(mappedSpecialKey)) {
        return;
      }

      if (mappedSpecialKey) {
        event.preventDefault();
        void interaction.key({
          key: mappedSpecialKey,
          reason: 'User key press',
          modifiers: {
            shift: event.shiftKey || undefined,
            control: event.ctrlKey || undefined,
            option: event.altKey || undefined,
            command: event.metaKey || undefined,
          },
        });
      } else if (event.key.length === 1) {
        event.preventDefault();
        void interaction.type({ text: event.key });
      } else if (event.key === 'Enter') {
        event.preventDefault();
        void interaction.type({ text: '\r' });
      } else if (event.key === 'Tab') {
        event.preventDefault();
        void interaction.type({ text: '\t' });
      }
    },
    [interaction, isInteractive, platformModifierKeys]
  );

  const handleTypeSubmit = useCallback(() => {
    const value = typeInput;
    if (!value || !interaction.isReady) {
      return;
    }
    if (pendingModifier) {
      if (value.length === 1) {
        void interaction.key({
          key: value,
          reason: 'User type from live stream key panel',
          modifiers: {
            command: pendingModifier === 'command' || undefined,
            option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
            control: pendingModifier === 'control' || undefined,
            shift: pendingModifier === 'shift' || undefined,
          },
        });
      } else {
        void interaction.type({
          text: value,
          reason: `User type from live stream key panel (${pendingModifier})`,
        });
      }
      setTypeInput('');
      setPendingModifier(null);
      window.setTimeout(() => {
        typeInputRef.current?.focus();
      }, 0);
      return;
    }
    void interaction.type({
      text: value,
      reason: 'User type from live stream key panel',
    });
    setTypeInput('');
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier, typeInput]);

  const handleReturnKeySubmit = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }

    void interaction.key({
      key: 'enter',
      reason: 'User return key from live stream key panel',
      modifiers: {
        command: pendingModifier === 'command' || undefined,
        option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
        control: pendingModifier === 'control' || undefined,
        shift: pendingModifier === 'shift' || undefined,
      },
    });
    setPendingModifier(null);
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier]);

  const handleFixedKey = useCallback(
    (key: string) => {
      if (!interaction.isReady) {
        return;
      }
      if (['command', 'control', 'option', 'alt', 'shift', 'fn'].includes(key)) {
        setPendingModifier(key);
        return;
      }
      void interaction.key({
        key,
        reason: 'User fixed key from live stream key panel',
        modifiers: {
          command: pendingModifier === 'command' || undefined,
          option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
          control: pendingModifier === 'control' || undefined,
          shift: pendingModifier === 'shift' || undefined,
        },
      });
      setPendingModifier(null);
    },
    [interaction, pendingModifier]
  );

  return {
    handleClick,
    handleContextMenu,
    handleDoubleClick,
    handleFixedKey,
    handleKeyDown,
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
    handlePointerMove,
    handlePointerUp,
    handleReturnKeySubmit,
    handleTouchCancel,
    handleTouchEnd,
    handleTouchMove,
    handleTouchStart,
    handleTypeSubmit,
    handleVideoLoadedMetadata,
    handleWheel,
    interactiveContainerRef,
    isInteractive: mode === 'interact' && !isPreview,
    keyPanelRows,
    localCursorOverlay,
    modifierPanelRows,
    pendingModifier,
    setShowTypePanel,
    setTypeInput,
    showTypePanel,
    typeInput,
    typeInputRef,
    zoom,
  };
};
