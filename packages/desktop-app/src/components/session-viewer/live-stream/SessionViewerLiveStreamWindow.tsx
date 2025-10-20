import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import { Globe, Keyboard, Loader2 } from 'lucide-react';

import { usePageStore } from '../../../stores/pageStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import api from '../../../hooks/api';
import { useToast } from '../../../hooks/useToast';
import { Dialog } from '../../Dialog';
import { TerminalStreamView } from './TerminalStreamView';

type LiveStreamWindowMode = 'modal' | 'floating';

interface SessionViewerLiveStreamWindowProps {
  stream: SessionScreenCard;
  onDismiss: () => void;
  onMinimize: (streamId: string) => void;
  onClose: (streamId: string) => void;
  formatRelativeTime: (value: number | Date) => string;
  mode?: LiveStreamWindowMode;
}

const MIN_WINDOW_WIDTH = 420;
const MIN_WINDOW_HEIGHT = 280;
const DEFAULT_FLOATING_SIZE = { width: 520, height: 360 } as const;

export function SessionViewerLiveStreamWindow({
  stream,
  onDismiss,
  onMinimize,
  onClose,
  formatRelativeTime,
  mode = 'modal',
}: SessionViewerLiveStreamWindowProps) {
  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const markActive = useSessionStreamingStore(state => state.markActive);
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const streamKey = useMemo(() => {
    return stream.streamId ?? stream.id.replace(/^live:/, '');
  }, [stream]);

  const { success: showSuccess, error: showError } = useToast();
  const [isMaximized, setIsMaximized] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);
  const [showInteractionHint, setShowInteractionHint] = useState(true);
  const [isTextDialogOpen, setIsTextDialogOpen] = useState(false);
  const [textInputValue, setTextInputValue] = useState('');
  const [pressEnterAfterSend, setPressEnterAfterSend] = useState(true);
  const [isSendingText, setIsSendingText] = useState(false);

  const mediaElementRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);

  const getViewport = () => {
    if (typeof window === 'undefined') {
      return { width: 1280, height: 720 };
    }
    return { width: window.innerWidth, height: window.innerHeight };
  };

  const computeDefaultFloatingPosition = (size: { width: number; height: number }) => {
    const viewport = getViewport();
    const margin = 24;
    return {
      x: Math.max(margin, viewport.width - size.width - margin),
      y: Math.max(margin, viewport.height - size.height - margin),
    };
  };

  const [floatingSize, setFloatingSize] = useState<{width: number, height: number}>(() => DEFAULT_FLOATING_SIZE);
  const [floatingPosition, setFloatingPosition] = useState(() =>
    computeDefaultFloatingPosition(DEFAULT_FLOATING_SIZE)
  );
  const floatingSizeRef = useRef(floatingSize);

  const setMediaElementRef = useCallback(
    (node: HTMLVideoElement | HTMLImageElement | null) => {
      mediaElementRef.current = node;
    },
    []
  );

  useEffect(() => {
    floatingSizeRef.current = floatingSize;
  }, [floatingSize]);


  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const resizeStateRef = useRef<{
    startX: number;
    startY: number;
    originWidth: number;
    originHeight: number;
  } | null>(null);

  const owningSessionId = useMemo(() => {
    if (!streamKey) {
      return null;
    }
    for (const [sessionId, streams] of Object.entries(liveStreams)) {
      if (streams && streams[streamKey]) {
        return sessionId;
      }
    }
    return null;
  }, [liveStreams, streamKey]);

  const streamMedia = stream.media;
  const mediaMetadata = streamMedia?.metadata ?? null;
  const isBrowserStream = stream.kind === 'browser';
  const isDesktopStream = stream.kind === 'desktop';
  const isInteractiveStream = isBrowserStream || isDesktopStream;
  const isTerminalStream =
    stream.kind === 'terminal' ||
    (streamMedia?.kind === 'text' && streamMedia.format === 'ansi') ||
    stream.id.includes(':terminal');

  const desktopBundleId = useMemo(() => {
    if (!isDesktopStream || !mediaMetadata) {
      return null;
    }
    if (typeof mediaMetadata.bundleId === 'string') {
      return mediaMetadata.bundleId;
    }
    if (typeof mediaMetadata.appBundleId === 'string') {
      return mediaMetadata.appBundleId;
    }
    return null;
  }, [isDesktopStream, mediaMetadata]);

  const desktopBounds = useMemo(() => {
    if (!isDesktopStream || !mediaMetadata) {
      return null;
    }
    const candidate =
      (mediaMetadata.bounds as Record<string, unknown> | null | undefined) ??
      (mediaMetadata.windowBounds as Record<string, unknown> | null | undefined) ??
      null;
    if (!candidate) {
      return null;
    }
    const x = candidate && typeof candidate['x'] === 'number' ? (candidate['x'] as number) : null;
    const y = candidate && typeof candidate['y'] === 'number' ? (candidate['y'] as number) : null;
    const width =
      candidate && typeof candidate['width'] === 'number' ? (candidate['width'] as number) : null;
    const height =
      candidate && typeof candidate['height'] === 'number' ? (candidate['height'] as number) : null;
    if (x === null || y === null || width === null || height === null) {
      return null;
    }
    return { x, y, width, height };
  }, [isDesktopStream, mediaMetadata]);

  const canInteract = isInteractiveStream && mode === 'modal';

  const disableTextButton = !canInteract || isSendingText;
  const textInteractionTitle = !canInteract
    ? 'Expand the stream to full screen to interact'
    : isSendingText
      ? 'Sending text to the stream…'
      : isDesktopStream
        ? 'Send keyboard input to the application'
        : 'Send keyboard input to the browser';

  const lastPointerInfoRef = useRef<{
    streamX: number;
    streamY: number;
    globalX?: number;
    globalY?: number;
  } | null>(null);
  const scrollQueueRef = useRef<{
    deltaX: number;
    deltaY: number;
    timeoutId: number | null;
    pointerInfo: {
      streamX?: number;
      streamY?: number;
      globalX?: number;
      globalY?: number;
    } | null;
  }>({ deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null });
  const touchScrollRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    totalDistance: number;
  } | null>(null);

  useEffect(() => {
    if (!canInteract) {
      lastPointerInfoRef.current = null;
      touchScrollRef.current = null;
    }
  }, [canInteract]);

  useEffect(() => {
    return () => {
      const state = scrollQueueRef.current;
      if (state.timeoutId !== null) {
        window.clearTimeout(state.timeoutId);
      }
    };
  }, []);

  const computeStreamCoordinates = useCallback(
    (clientX: number, clientY: number) => {
      const mediaElement = mediaElementRef.current;
      if (!mediaElement) {
        return null;
      }

      const rect = mediaElement.getBoundingClientRect();

      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }

      const offsetX = clientX - rect.left;
      const offsetY = clientY - rect.top;

      let naturalWidth = rect.width;
      let naturalHeight = rect.height;

      if (mediaElement instanceof HTMLVideoElement) {
        if (mediaElement.videoWidth) {
          naturalWidth = mediaElement.videoWidth;
        }
        if (mediaElement.videoHeight) {
          naturalHeight = mediaElement.videoHeight;
        }
      } else if (mediaElement instanceof HTMLImageElement) {
        if (mediaElement.naturalWidth) {
          naturalWidth = mediaElement.naturalWidth;
        }
        if (mediaElement.naturalHeight) {
          naturalHeight = mediaElement.naturalHeight;
        }
      }

      if (!naturalWidth || !naturalHeight) {
        if (mediaMetadata) {
          if (typeof mediaMetadata.captureWidth === 'number') {
            naturalWidth = mediaMetadata.captureWidth;
          } else if (typeof mediaMetadata.width === 'number') {
            naturalWidth = mediaMetadata.width;
          } else if (typeof mediaMetadata.deviceWidth === 'number') {
            naturalWidth = mediaMetadata.deviceWidth;
          }

          if (typeof mediaMetadata.captureHeight === 'number') {
            naturalHeight = mediaMetadata.captureHeight;
          } else if (typeof mediaMetadata.height === 'number') {
            naturalHeight = mediaMetadata.height;
          } else if (typeof mediaMetadata.deviceHeight === 'number') {
            naturalHeight = mediaMetadata.deviceHeight;
          }
        }
      }

      if (!naturalWidth || !naturalHeight) {
        return null;
      }

      const streamX = (offsetX / rect.width) * naturalWidth;
      const streamY = (offsetY / rect.height) * naturalHeight;

      return {
        clientX,
        clientY,
        offsetX,
        offsetY,
        streamX,
        streamY,
        displayWidth: rect.width,
        displayHeight: rect.height,
        naturalWidth,
        naturalHeight,
      };
    },
    [mediaMetadata]
  );

  const convertCoordinatesToPointerInfo = useCallback(
    (coordinates: ReturnType<typeof computeStreamCoordinates>) => {
      if (!coordinates) {
        return null;
      }

      const pointerInfo: {
        streamX: number;
        streamY: number;
        globalX?: number;
        globalY?: number;
      } = {
        streamX: coordinates.streamX,
        streamY: coordinates.streamY,
      };

      if (isDesktopStream) {
        const bounds = desktopBounds;
        if (bounds) {
          const scaleX =
            bounds.width && coordinates.naturalWidth
              ? bounds.width / coordinates.naturalWidth
              : 1;
          const scaleY =
            bounds.height && coordinates.naturalHeight
              ? bounds.height / coordinates.naturalHeight
              : 1;
          pointerInfo.globalX = bounds.x + coordinates.streamX * scaleX;
          pointerInfo.globalY = bounds.y + coordinates.streamY * scaleY;
        } else {
          pointerInfo.globalX = coordinates.streamX;
          pointerInfo.globalY = coordinates.streamY;
        }
      }

      lastPointerInfoRef.current = pointerInfo;
      return pointerInfo;
    },
    [desktopBounds, isDesktopStream]
  );

  const performScroll = useCallback(
    async (
      deltaX: number,
      deltaY: number,
      pointerInfo?: { streamX?: number; streamY?: number; globalX?: number; globalY?: number } | null
    ) => {
      const roundedDeltaX = Math.round(deltaX);
      const roundedDeltaY = Math.round(deltaY);

      if (!roundedDeltaX && !roundedDeltaY) {
        return;
      }

      if (isBrowserStream) {
        if (!owningSessionId) {
          return;
        }
        try {
          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/browser/scroll',
            body: {
              sessionId: owningSessionId,
              streamId: streamKey,
              deltaX: roundedDeltaX,
              deltaY: roundedDeltaY,
            },
          });
        } catch (error) {
          console.error('Failed to send browser scroll', error);
        }
        return;
      }

      if (isDesktopStream) {
        if (!desktopBundleId) {
          return;
        }

        const targetInfo = pointerInfo ?? lastPointerInfoRef.current;
        const targetX =
          targetInfo?.globalX !== undefined ? Math.round(targetInfo.globalX) : undefined;
        const targetY =
          targetInfo?.globalY !== undefined ? Math.round(targetInfo.globalY) : undefined;

        const commands: Array<{ direction: 'up' | 'down' | 'left' | 'right'; amount: number }> = [];

        if (roundedDeltaY) {
          commands.push({
            direction: roundedDeltaY > 0 ? 'down' : 'up',
            amount: Math.min(Math.max(Math.abs(roundedDeltaY), 40), 1000),
          });
        }

        if (roundedDeltaX) {
          commands.push({
            direction: roundedDeltaX > 0 ? 'right' : 'left',
            amount: Math.min(Math.max(Math.abs(roundedDeltaX), 40), 1000),
          });
        }

        for (const command of commands) {
          try {
            await api.call({
              method: 'POST',
              path: '/live-stream-interactions/desktop/scroll',
              body: {
                bundleId: desktopBundleId,
                streamId: streamKey,
                direction: command.direction,
                amount: command.amount,
                x: targetX,
                y: targetY,
              },
            });
          } catch (error) {
            console.error('Failed to send desktop scroll', error);
          }
        }
      }
    },
    [desktopBundleId, isBrowserStream, isDesktopStream, owningSessionId, streamKey]
  );

  const flushScrollImmediately = useCallback(() => {
    const state = scrollQueueRef.current;
    if (state.timeoutId !== null) {
      window.clearTimeout(state.timeoutId);
    }

    if (state.deltaX || state.deltaY) {
      const { deltaX, deltaY, pointerInfo } = state;
      scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
      void performScroll(deltaX, deltaY, pointerInfo);
    } else {
      scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
    }
  }, [performScroll]);

  useEffect(() => {
    if (!canInteract) {
      flushScrollImmediately();
    }
  }, [canInteract, flushScrollImmediately]);

  useEffect(() => {
    return () => {
      flushScrollImmediately();
    };
  }, [flushScrollImmediately]);

  const queueScroll = useCallback(
    (
      deltaX: number,
      deltaY: number,
      pointerInfo?: { streamX?: number; streamY?: number; globalX?: number; globalY?: number } | null
    ) => {
      if (!canInteract) {
        return;
      }

      const state = scrollQueueRef.current;
      state.deltaX += deltaX;
      state.deltaY += deltaY;
      if (pointerInfo) {
        state.pointerInfo = pointerInfo;
      }

      setShowInteractionHint(false);

      if (state.timeoutId !== null) {
        return;
      }

      state.timeoutId = window.setTimeout(() => {
        const { deltaX: queuedX, deltaY: queuedY, pointerInfo: queuedPointer } =
          scrollQueueRef.current;
        scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
        void performScroll(queuedX, queuedY, queuedPointer);
      }, 60);
    },
    [canInteract, performScroll]
  );

  const handleInteractionPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteract) {
        return;
      }

      setShowInteractionHint(false);

      if (isDesktopStream) {
        
        ctx?.resume().catch(() => {});
      }

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // ignore capture failures
      }

      if (event.pointerType === 'touch') {
        touchScrollRef.current = {
          pointerId: event.pointerId,
          lastX: event.clientX,
          lastY: event.clientY,
          totalDistance: 0,
        };
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      convertCoordinatesToPointerInfo(coordinates);
    },
    [canInteract, convertCoordinatesToPointerInfo, computeStreamCoordinates, ensure, isDesktopStream]
  );

  const handleInteractionPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteract) {
        return;
      }

      if (event.pointerType === 'touch') {
        const touchState = touchScrollRef.current;
        if (!touchState || touchState.pointerId !== event.pointerId) {
          return;
        }

        if (isDesktopStream) {
          
          ctx?.resume().catch(() => {});
        }

        const deltaX = touchState.lastX - event.clientX;
        const deltaY = touchState.lastY - event.clientY;
        touchState.lastX = event.clientX;
        touchState.lastY = event.clientY;
        touchState.totalDistance += Math.abs(deltaX) + Math.abs(deltaY);

        const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
        const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
        queueScroll(deltaX * 2, deltaY * 2, pointerInfo);

        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (isDesktopStream) {
        
        ctx?.resume().catch(() => {});
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      convertCoordinatesToPointerInfo(coordinates);
    },
    [canInteract, convertCoordinatesToPointerInfo, computeStreamCoordinates, ensure, isDesktopStream, queueScroll]
  );

  const handleInteractionPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteract) {
        return;
      }

      if (touchScrollRef.current && touchScrollRef.current.pointerId === event.pointerId) {
        touchScrollRef.current = null;
        flushScrollImmediately();
      }

      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore release issues
      }
    },
    [canInteract, flushScrollImmediately]
  );

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (!canInteract) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (isDesktopStream) {
        
        ctx?.resume().catch(() => {});
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      queueScroll(event.deltaX, event.deltaY, pointerInfo);
    },
    [canInteract, computeStreamCoordinates, convertCoordinatesToPointerInfo, ensure, isDesktopStream, queueScroll]
  );

  const handleInteractionPointerUp = useCallback(
    async (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteract || isInteracting) {
        return;
      }

      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }

      const touchState = touchScrollRef.current;
      let shouldHandleClick = true;
      if (touchState && touchState.pointerId === event.pointerId) {
        shouldHandleClick = touchState.totalDistance < 20;
        touchScrollRef.current = null;
        if (!shouldHandleClick) {
          flushScrollImmediately();
        }
      }

      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore release failures
      }

      event.preventDefault();
      event.stopPropagation();

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);

      if (!coordinates || !shouldHandleClick) {
        return;
      }

      if (isBrowserStream) {
        if (!owningSessionId) {
          showError('Browser session is no longer active.');
          return;
        }

        try {
          setIsInteracting(true);
          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/browser/click',
            body: {
              sessionId: owningSessionId,
              streamId: streamKey,
              x: Math.round(pointerInfo?.streamX ?? coordinates.streamX),
              y: Math.round(pointerInfo?.streamY ?? coordinates.streamY),
            },
          });
          setShowInteractionHint(false);
          showSuccess('Click sent to browser');
        } catch (error) {
          console.error('Failed to send browser click', error);
          showError('Unable to click inside the browser stream.');
        } finally {
          setIsInteracting(false);
        }
        return;
      }

      if (isDesktopStream) {
        if (!desktopBundleId) {
          showError('Unable to determine which app to control.');
          return;
        }

        const targetX = pointerInfo?.globalX ?? coordinates.streamX;
        const targetY = pointerInfo?.globalY ?? coordinates.streamY;

        try {
          setIsInteracting(true);
          await api.call({
            method: 'POST',
            path: '/live-stream-interactions/desktop/click',
            body: {
              bundleId: desktopBundleId,
              streamId: streamKey,
              x: Math.round(targetX),
              y: Math.round(targetY),
            },
          });
          setShowInteractionHint(false);
          showSuccess('Click sent to application');
        } catch (error) {
          console.error('Failed to send desktop click', error);
          showError('Unable to click inside the application stream.');
        } finally {
          setIsInteracting(false);
        }
      }
    },
    [
      canInteract,
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      desktopBundleId,
      flushScrollImmediately,
      isBrowserStream,
      isDesktopStream,
      isInteracting,
      owningSessionId,
      showError,
      showSuccess,
      streamKey,
    ]
  );

  const openTextDialog = useCallback(() => {
    if (!canInteract) {
      return;
    }
    setShowInteractionHint(false);
    setTextInputValue('');
    setIsTextDialogOpen(true);
  }, [canInteract]);

  const closeTextDialog = useCallback(() => {
    setIsTextDialogOpen(false);
  }, []);

  const handleSubmitText = useCallback(async () => {
    if (!canInteract || isSendingText) {
      return;
    }

    if (isBrowserStream) {
      if (!owningSessionId) {
        showError('Browser session is no longer active.');
        return;
      }
      if (!textInputValue.trim() && !pressEnterAfterSend) {
        showError('Enter text or enable “Press Enter” before sending.');
        return;
      }
      try {
        setIsSendingText(true);
        await api.call({
          method: 'POST',
          path: '/live-stream-interactions/browser/type',
          body: {
            sessionId: owningSessionId,
            streamId: streamKey,
            text: textInputValue,
            pressEnter: pressEnterAfterSend,
          },
        });
        setShowInteractionHint(false);
        showSuccess('Text sent to browser');
        setTextInputValue('');
        setIsTextDialogOpen(false);
      } catch (error) {
        console.error('Failed to send browser text', error);
        showError('Unable to type inside the browser stream.');
      } finally {
        setIsSendingText(false);
      }
      return;
    }

    if (isDesktopStream) {
      if (!desktopBundleId) {
        showError('Unable to determine which app to control.');
        return;
      }
      if (!textInputValue.trim()) {
        showError('Enter text to send to the application.');
        return;
      }
      try {
        setIsSendingText(true);
        await api.call({
          method: 'POST',
          path: '/live-stream-interactions/desktop/type',
          body: {
            bundleId: desktopBundleId,
            streamId: streamKey,
            text: textInputValue,
          },
        });
        setShowInteractionHint(false);
        showSuccess('Text sent to application');
        setTextInputValue('');
        setIsTextDialogOpen(false);
      } catch (error) {
        console.error('Failed to send desktop text', error);
        showError('Unable to type inside the application stream.');
      } finally {
        setIsSendingText(false);
      }
    }
  }, [
    canInteract,
    desktopBundleId,
    isBrowserStream,
    isDesktopStream,
    owningSessionId,
    pressEnterAfterSend,
    isSendingText,
    showError,
    showSuccess,
    streamKey,
    textInputValue,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onDismiss();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onDismiss]);

  useEffect(() => {
    if (mode !== 'floating') {
      return;
    }

    const handleViewportChange = () => {
      const size = floatingSizeRef.current;
      setFloatingPosition(position => {
        const viewport = getViewport();
        const maxX = Math.max(16, viewport.width - size.width - 16);
        const maxY = Math.max(16, viewport.height - size.height - 16);
        return {
          x: Math.min(Math.max(16, position.x), maxX),
          y: Math.min(Math.max(16, position.y), maxY),
        };
      });
    };

    window.addEventListener('resize', handleViewportChange);
    return () => window.removeEventListener('resize', handleViewportChange);
  }, [mode]);

  useEffect(() => {
    if (!isInteractiveStream) {
      mediaElementRef.current = null;
    }
  }, [isInteractiveStream, streamMedia?.kind]);

  useEffect(() => {
    if (streamMedia?.kind !== 'video' && streamMedia?.kind !== 'image') {
      mediaElementRef.current = null;
    }
  }, [streamMedia?.kind]);

