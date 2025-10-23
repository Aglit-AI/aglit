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

import api from '../../../hooks/api';
import { useToast } from '../../../hooks/useToast';
import { usePageStore } from '../../../stores/pageStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import type { StreamInteractionDefinition } from '../../../types/streamInteractionTypes';
import { Dialog } from '../../Dialog';
import type { SessionScreenCard } from '../../ToolActivityPanel';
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

  const [floatingSize, setFloatingSize] = useState<{ width: number; height: number }>(
    () => DEFAULT_FLOATING_SIZE
  );
  const [floatingPosition, setFloatingPosition] = useState(() =>
    computeDefaultFloatingPosition(DEFAULT_FLOATING_SIZE)
  );
  const floatingSizeRef = useRef(floatingSize);

  const setMediaElementRef = useCallback((node: HTMLVideoElement | HTMLImageElement | null) => {
    mediaElementRef.current = node;
  }, []);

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
  const interaction = stream.interaction ?? null;
  const isConsoleStream =
    (stream.streamId ?? '').includes(':browser_console') ||
    (typeof mediaMetadata === 'object' &&
      mediaMetadata !== null &&
      (mediaMetadata as Record<string, unknown>).streamSubtype === 'browser_console');
  const interactionActions =
    interaction && Array.isArray(interaction.actions) && interaction.actions.length > 0
      ? interaction.actions
      : isConsoleStream
        ? []
        : stream.kind === 'browser' || stream.kind === 'desktop'
          ? ['hover', 'click', 'scroll', 'type']
          : stream.kind === 'terminal'
            ? ['type']
            : [];
  const supportsClick =
    interactionActions.includes('click') ||
    interactionActions.includes('doubleClick') ||
    interactionActions.includes('rightClick');
  const supportsScroll = interactionActions.includes('scroll');
  const supportsHover = interactionActions.includes('hover');
  const supportsTyping =
    interactionActions.includes('type') || interactionActions.includes('keyboard');
  const isBrowserStream = stream.kind === 'browser';
  const isBrowserVideoStream = isBrowserStream && !isConsoleStream;
  const isDesktopStream = stream.kind === 'desktop';
  const isAnnotationStream = stream.kind === 'annotation';
  const isInteractiveStream = interactionActions.length > 0;
  const pointerInteractionsEnabled = supportsClick || supportsScroll || supportsHover;
  const pointerHintText = supportsClick
    ? supportsScroll
      ? 'Tap or click to interact. Scroll or drag to move.'
      : 'Tap or click to interact.'
    : supportsScroll
      ? 'Scroll to move.'
      : supportsHover
        ? 'Move the cursor to highlight elements.'
        : '';
  const [interactionDisabledReason, setInteractionDisabledReason] = useState<string | null>(null);
  const updateLiveStreamEntry = useSessionStreamingStore(state => state.updateLiveStream);
  const isTerminalStream =
    stream.kind === 'terminal' ||
    (streamMedia?.kind === 'text' && streamMedia.format === 'ansi') ||
    stream.id.includes(':terminal');

  const extractApiErrorMessage = useCallback((error: unknown): string => {
    if (!error) return '';
    if (error instanceof Error) {
      return error.message;
    }
    if (typeof error === 'object' && 'message' in error) {
      return String((error as { message?: unknown }).message);
    }
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }, []);

  const isSessionClosedError = useCallback(
    (error: unknown): boolean => {
      const message = extractApiErrorMessage(error).toLowerCase();
      if (!message) {
        return false;
      }
      return (
        message.includes('session not found') ||
        message.includes('session has already closed') ||
        message.includes('session has already ended') ||
        message.includes('410') ||
        message.includes('gone')
      );
    },
    [extractApiErrorMessage]
  );

  const isDesktopUnavailableError = useCallback(
    (error: unknown): boolean => {
      const message = extractApiErrorMessage(error).toLowerCase();
      if (!message) {
        return false;
      }
      return (
        message.includes('application not found') ||
        message.includes('not running') ||
        message.includes('terminated')
      );
    },
    [extractApiErrorMessage]
  );

  const handleSessionClosed = useCallback(
    (customMessage?: string) => {
      if (interactionDisabledReason) {
        return;
      }

      setShowInteractionHint(false);
      const reason = customMessage ?? 'This stream is no longer active.';
      setInteractionDisabledReason(reason);

      if (owningSessionId) {
        const entry = liveStreams[owningSessionId]?.[streamKey];
        if (entry) {
          updateLiveStreamEntry(owningSessionId, {
            ...entry,
            status: 'ended',
            updatedAt: Date.now(),
          });
        }
      }

      showError(reason);
    },
    [
      interactionDisabledReason,
      liveStreams,
      owningSessionId,
      showError,
      streamKey,
      updateLiveStreamEntry,
    ]
  );

  const annotationMetadata = useMemo(() => {
    if (!isAnnotationStream || !streamMedia || streamMedia.kind !== 'image') {
      return null;
    }
    const metadata = streamMedia.metadata as Record<string, any> | null | undefined;
    if (metadata?.annotation && typeof metadata.annotation === 'object') {
      return metadata.annotation as Record<string, any>;
    }
    if (metadata && typeof metadata === 'object') {
      const candidate = metadata as Record<string, any>;
      if (
        candidate.normalizedBoundingBox ||
        candidate.boundingBox ||
        typeof candidate.label === 'string' ||
        typeof candidate.text === 'string'
      ) {
        return candidate;
      }
    }
    return null;
  }, [isAnnotationStream, streamMedia]);

  const annotationBox = useMemo(() => {
    if (!annotationMetadata?.normalizedBoundingBox) {
      return null;
    }
    const poly = annotationMetadata.normalizedBoundingBox as Record<
      string,
      { x: number; y: number }
    >;
    const tl = poly.topLeft;
    const tr = poly.topRight;
    const br = poly.bottomRight;
    const bl = poly.bottomLeft;
    if (!tl || !tr || !br || !bl) {
      return null;
    }
    const minX = Math.min(tl.x, bl.x);
    const maxX = Math.max(tr.x, br.x);
    const minY = Math.min(tl.y, tr.y);
    const maxY = Math.max(bl.y, br.y);
    const width = Math.max(maxX - minX, 0);
    const height = Math.max(maxY - minY, 0);
    if (width <= 0 || height <= 0) {
      return null;
    }
    return { minX, maxX, minY, maxY, width, height };
  }, [annotationMetadata]);

  const annotationLabel = useMemo(() => {
    if (annotationMetadata && typeof annotationMetadata.label === 'string') {
      const label = annotationMetadata.label.trim();
      if (label.length > 0) {
        return label;
      }
    }
    const fallbacks = [streamMedia?.label, stream.title, stream.description];
    for (const candidate of fallbacks) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return 'Annotation';
  }, [annotationMetadata, stream.description, stream.title, streamMedia]);

  const annotationText = useMemo(() => {
    if (!annotationMetadata) {
      return '';
    }
    const candidate =
      typeof annotationMetadata.text === 'string' && annotationMetadata.text.trim().length > 0
        ? annotationMetadata.text.trim()
        : typeof annotationMetadata.label === 'string'
          ? annotationMetadata.label.trim()
          : '';
    return candidate;
  }, [annotationMetadata]);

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

  const terminalSessionId = useMemo(() => {
    if (!isTerminalStream) {
      return null;
    }
    const metadata = mediaMetadata as Record<string, unknown> | null;
    const explicit =
      metadata && typeof metadata.terminalSessionId === 'string'
        ? metadata.terminalSessionId.trim()
        : '';
    if (explicit) {
      return explicit;
    }
    const streamId = stream.streamId ?? stream.id;
    if (typeof streamId === 'string') {
      const colonIndex = streamId.indexOf(':');
      if (colonIndex !== -1) {
        const suffix = streamId.slice(colonIndex + 1);
        if (suffix.startsWith('terminal_')) {
          const candidate = suffix.slice('terminal_'.length);
          if (candidate) {
            return candidate;
          }
        }
        if (suffix === 'terminal') {
          return streamId.slice(0, colonIndex);
        }
      }
    }
    return null;
  }, [isTerminalStream, mediaMetadata, stream.id, stream.streamId]);

  const canInteract = isInteractiveStream && mode === 'modal' && !interactionDisabledReason;
  const pointerInteractionsActive = pointerInteractionsEnabled && canInteract;
  const mediaContainerScrollClass = pointerInteractionsActive ? 'overflow-hidden' : 'overflow-auto';

  const disableTextButton = !supportsTyping || !canInteract || isSendingText;
  const textInteractionTitle = interactionDisabledReason
    ? interactionDisabledReason
    : !canInteract
      ? 'Expand the stream to full screen to interact'
      : !supportsTyping
        ? 'This stream does not support text input.'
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
  const hoverSchedulerRef = useRef<{
    pointer: { streamX: number; streamY: number } | null;
    timeoutId: number | null;
    inFlight: boolean;
    lastSentAt: number;
    lastSentPointer: { streamX: number; streamY: number } | null;
  }>({
    pointer: null,
    timeoutId: null,
    inFlight: false,
    lastSentAt: 0,
    lastSentPointer: null,
  });

  useEffect(() => {
    if (!pointerInteractionsActive) {
      lastPointerInfoRef.current = null;
      touchScrollRef.current = null;
      const hoverState = hoverSchedulerRef.current;
      if (hoverState.timeoutId !== null) {
        window.clearTimeout(hoverState.timeoutId);
      }
      hoverState.timeoutId = null;
      hoverState.pointer = null;
    }
  }, [pointerInteractionsActive]);

  useEffect(() => {
    return () => {
      const state = scrollQueueRef.current;
      if (state.timeoutId !== null) {
        window.clearTimeout(state.timeoutId);
      }
      const hoverState = hoverSchedulerRef.current;
      if (hoverState.timeoutId !== null) {
        window.clearTimeout(hoverState.timeoutId);
      }
      hoverState.timeoutId = null;
      hoverState.pointer = null;
      hoverState.inFlight = false;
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
            bounds.width && coordinates.naturalWidth ? bounds.width / coordinates.naturalWidth : 1;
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

  const queueBrowserHover = useCallback(
    (pointer: { streamX: number; streamY: number }) => {
      if (
        !pointerInteractionsActive ||
        !supportsHover ||
        !isBrowserVideoStream ||
        !owningSessionId
      ) {
        return;
      }

      const state = hoverSchedulerRef.current;
      state.pointer = pointer;

      if (state.inFlight) {
        return;
      }

      if (state.timeoutId !== null) {
        return;
      }

      const minInterval = 80;
      const now = Date.now();
      const elapsed = now - state.lastSentAt;
      const delay = elapsed >= minInterval ? 0 : minInterval - elapsed;

      state.timeoutId = window.setTimeout(() => {
        state.timeoutId = null;

        if (
          !pointerInteractionsActive ||
          !supportsHover ||
          !isBrowserVideoStream ||
          !owningSessionId
        ) {
          return;
        }

        const nextPointer = state.pointer;
        if (!nextPointer) {
          return;
        }

        state.pointer = null;

        const lastPointer = state.lastSentPointer;
        const nowTs = Date.now();
        const distance = lastPointer
          ? Math.hypot(
              nextPointer.streamX - lastPointer.streamX,
              nextPointer.streamY - lastPointer.streamY
            )
          : Number.POSITIVE_INFINITY;

        if (distance < 1 && nowTs - state.lastSentAt < 350) {
          state.pointer = nextPointer;
          queueBrowserHover(nextPointer);
          return;
        }

        state.inFlight = true;
        void api
          .call({
            method: 'POST',
            path: '/live-stream-interactions/browser/hover',
            body: {
              sessionId: owningSessionId,
              streamId: streamKey,
              x: Math.round(nextPointer.streamX),
              y: Math.round(nextPointer.streamY),
            },
          })
          .then(() => {
            state.lastSentAt = Date.now();
            state.lastSentPointer = nextPointer;
          })
          .catch(error => {
            console.error('Failed to send browser hover', error);
            if (isSessionClosedError(error)) {
              handleSessionClosed();
            }
          })
          .finally(() => {
            state.inFlight = false;
            if (state.pointer) {
              queueBrowserHover(state.pointer);
            }
          });
      }, delay);
    },
    [
      api,
      handleSessionClosed,
      isBrowserVideoStream,
      isSessionClosedError,
      owningSessionId,
      pointerInteractionsActive,
      streamKey,
      supportsHover,
    ]
  );

  const performScroll = useCallback(
    async (
      deltaX: number,
      deltaY: number,
      pointerInfo?: {
        streamX?: number;
        streamY?: number;
        globalX?: number;
        globalY?: number;
      } | null
    ) => {
      if (!pointerInteractionsActive || !supportsScroll) {
        return;
      }
      const roundedDeltaX = Math.round(deltaX);
      const roundedDeltaY = Math.round(deltaY);

      if (!roundedDeltaX && !roundedDeltaY) {
        return;
      }

      if (isBrowserVideoStream) {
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
          if (isSessionClosedError(error)) {
            handleSessionClosed();
          }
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
            if (isSessionClosedError(error) || isDesktopUnavailableError(error)) {
              handleSessionClosed('The application window is no longer available.');
              break;
            }
          }
        }
      }
    },
    [
      desktopBundleId,
      handleSessionClosed,
      isBrowserVideoStream,
      isDesktopStream,
      isDesktopUnavailableError,
      isSessionClosedError,
      owningSessionId,
      pointerInteractionsActive,
      streamKey,
      supportsScroll,
    ]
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
    if (!pointerInteractionsActive) {
      flushScrollImmediately();
    }
  }, [flushScrollImmediately, pointerInteractionsActive]);

  useEffect(() => {
    return () => {
      flushScrollImmediately();
    };
  }, [flushScrollImmediately]);

  const queueScroll = useCallback(
    (
      deltaX: number,
      deltaY: number,
      pointerInfo?: {
        streamX?: number;
        streamY?: number;
        globalX?: number;
        globalY?: number;
      } | null
    ) => {
      if (!pointerInteractionsActive || !supportsScroll) {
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
        const {
          deltaX: queuedX,
          deltaY: queuedY,
          pointerInfo: queuedPointer,
        } = scrollQueueRef.current;
        scrollQueueRef.current = { deltaX: 0, deltaY: 0, timeoutId: null, pointerInfo: null };
        void performScroll(queuedX, queuedY, queuedPointer);
      }, 60);
    },
    [performScroll, pointerInteractionsActive, supportsScroll]
  );

  const handleInteractionPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive) {
        return;
      }

      setShowInteractionHint(false);

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // ignore capture failures
      }

      if (event.pointerType === 'touch') {
        if (!supportsScroll) {
          return;
        }
        touchScrollRef.current = {
          pointerId: event.pointerId,
          lastX: event.clientX,
          lastY: event.clientY,
          totalDistance: 0,
        };
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      if (pointerInfo && supportsHover && isBrowserVideoStream) {
        queueBrowserHover({ streamX: pointerInfo.streamX, streamY: pointerInfo.streamY });
      }
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      isBrowserVideoStream,
      pointerInteractionsActive,
      queueBrowserHover,
      supportsHover,
      supportsScroll,
    ]
  );

  const handleInteractionPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive) {
        return;
      }

      if (event.pointerType === 'touch') {
        const touchState = touchScrollRef.current;
        if (!touchState || touchState.pointerId !== event.pointerId) {
          return;
        }

        if (!supportsScroll) {
          return;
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

      if (!supportsClick) {
        return;
      }

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      if (pointerInfo && supportsHover && isBrowserVideoStream) {
        queueBrowserHover({ streamX: pointerInfo.streamX, streamY: pointerInfo.streamY });
      }
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      pointerInteractionsActive,
      queueBrowserHover,
      queueScroll,
      supportsClick,
      supportsHover,
      supportsScroll,
      isBrowserVideoStream,
    ]
  );

  const handleInteractionPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive) {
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
      const hoverState = hoverSchedulerRef.current;
      if (hoverState.timeoutId !== null) {
        window.clearTimeout(hoverState.timeoutId);
      }
      hoverState.timeoutId = null;
      hoverState.pointer = null;
    },
    [flushScrollImmediately, pointerInteractionsActive]
  );

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive || !supportsScroll) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const coordinates = computeStreamCoordinates(event.clientX, event.clientY);
      const pointerInfo = convertCoordinatesToPointerInfo(coordinates);
      queueScroll(event.deltaX, event.deltaY, pointerInfo);
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      pointerInteractionsActive,
      queueScroll,
      supportsScroll,
    ]
  );

  const handleInteractionPointerUp = useCallback(
    async (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointerInteractionsActive || isInteracting) {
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

      if (!coordinates || !shouldHandleClick || !supportsClick) {
        return;
      }

      if (isBrowserVideoStream) {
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
          if (isSessionClosedError(error)) {
            handleSessionClosed();
          } else {
            const message = extractApiErrorMessage(error);
            showError(
              message
                ? `Unable to click inside the browser stream: ${message}`
                : 'Unable to click inside the browser stream.'
            );
          }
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
          if (isSessionClosedError(error) || isDesktopUnavailableError(error)) {
            handleSessionClosed('The application window is no longer available.');
          } else {
            const message = extractApiErrorMessage(error);
            showError(
              message
                ? `Unable to click inside the application stream: ${message}`
                : 'Unable to click inside the application stream.'
            );
          }
        } finally {
          setIsInteracting(false);
        }
      }
    },
    [
      computeStreamCoordinates,
      convertCoordinatesToPointerInfo,
      desktopBundleId,
      extractApiErrorMessage,
      flushScrollImmediately,
      handleSessionClosed,
      isBrowserVideoStream,
      isDesktopStream,
      isInteracting,
      isDesktopUnavailableError,
      isSessionClosedError,
      owningSessionId,
      pointerInteractionsActive,
      showError,
      showSuccess,
      streamKey,
      supportsClick,
    ]
  );

  const openTextDialog = useCallback(() => {
    if (!supportsTyping || !canInteract) {
      return;
    }
    setShowInteractionHint(false);
    setTextInputValue('');
    setIsTextDialogOpen(true);
  }, [canInteract, supportsTyping]);

  const closeTextDialog = useCallback(() => {
    setIsTextDialogOpen(false);
  }, []);

  const handleSubmitText = useCallback(async () => {
    if (!canInteract || isSendingText || !supportsTyping) {
      return;
    }

    if (isBrowserVideoStream) {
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
        if (isSessionClosedError(error)) {
          handleSessionClosed();
          setIsTextDialogOpen(false);
        } else {
          const message = extractApiErrorMessage(error);
          showError(
            message
              ? `Unable to type inside the browser stream: ${message}`
              : 'Unable to type inside the browser stream.'
          );
        }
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
        if (isSessionClosedError(error) || isDesktopUnavailableError(error)) {
          handleSessionClosed('The application window is no longer available.');
          setIsTextDialogOpen(false);
        } else {
          const message = extractApiErrorMessage(error);
          showError(
            message
              ? `Unable to type inside the application stream: ${message}`
              : 'Unable to type inside the application stream.'
          );
        }
      } finally {
        setIsSendingText(false);
      }
    }
  }, [
    canInteract,
    desktopBundleId,
    extractApiErrorMessage,
    handleSessionClosed,
    isBrowserVideoStream,
    isDesktopStream,
    isDesktopUnavailableError,
    isSessionClosedError,
    owningSessionId,
    pressEnterAfterSend,
    isSendingText,
    showError,
    showSuccess,
    streamKey,
    supportsTyping,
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

  const handleFocusBrowser = useCallback(() => {
    if (!isBrowserVideoStream || !streamKey) {
      return;
    }

    if (owningSessionId) {
      markActive(owningSessionId, {
        streamId: streamKey,
        lastActivity: Date.now(),
      });
    }

    onDismiss();
    setCurrentView('browser');
  }, [isBrowserVideoStream, markActive, onDismiss, owningSessionId, setCurrentView, streamKey]);

  const handleClose = useCallback(() => {
    if (!streamKey) {
      return;
    }
    onClose(streamKey);
  }, [onClose, streamKey]);

  const handleMinimize = useCallback(() => {
    if (!streamKey) {
      return;
    }
    onMinimize(streamKey);
    setIsMaximized(false);
  }, [onMinimize, streamKey]);

  const toggleMaximize = useCallback(() => {
    if (mode !== 'floating') {
      return;
    }
    setIsMaximized(prev => !prev);
  }, [mode]);

  useEffect(() => {
    if (mode !== 'floating') {
      return;
    }
    if (isMaximized) {
      const viewport = getViewport();
      const maxWidth = Math.min(viewport.width - 48, 960);
      const maxHeight = Math.min(viewport.height - 96, 720);
      setFloatingSize({ width: maxWidth, height: maxHeight });
      setFloatingPosition({
        x: Math.max(24, Math.round((viewport.width - maxWidth) / 2)),
        y: Math.max(24, Math.round((viewport.height - maxHeight) / 2)),
      });
    } else {
      setFloatingSize(prev => {
        if (
          prev.width === DEFAULT_FLOATING_SIZE.width &&
          prev.height === DEFAULT_FLOATING_SIZE.height
        ) {
          return prev;
        }
        return { ...DEFAULT_FLOATING_SIZE };
      });
      setFloatingPosition(position => {
        const next = computeDefaultFloatingPosition(DEFAULT_FLOATING_SIZE);
        return {
          x: Math.max(16, Math.min(position.x, next.x)),
          y: Math.max(16, Math.min(position.y, next.y)),
        };
      });
    }
  }, [isMaximized, mode]);

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (mode !== 'floating' || event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        originX: floatingPosition.x,
        originY: floatingPosition.y,
      };
      setIsMaximized(false);

      const handlePointerMove = (pointerEvent: PointerEvent) => {
        const state = dragStateRef.current;
        if (!state) {
          return;
        }
        const viewport = getViewport();
        const deltaX = pointerEvent.clientX - state.startX;
        const deltaY = pointerEvent.clientY - state.startY;
        const nextX = state.originX + deltaX;
        const nextY = state.originY + deltaY;
        const size = floatingSizeRef.current;
        const maxX = Math.max(16, viewport.width - size.width - 16);
        const maxY = Math.max(16, viewport.height - size.height - 16);
        setFloatingPosition({
          x: Math.min(Math.max(16, nextX), maxX),
          y: Math.min(Math.max(16, nextY), maxY),
        });
      };

      const handlePointerUp = (pointerEvent: PointerEvent) => {
        pointerEvent.preventDefault();
        dragStateRef.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp, { once: true });
    },
    [floatingPosition.x, floatingPosition.y, mode]
  );

  const beginResize = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (mode !== 'floating' || event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      resizeStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        originWidth: floatingSize.width,
        originHeight: floatingSize.height,
      };
      setIsMaximized(false);

      const handlePointerMove = (pointerEvent: PointerEvent) => {
        const state = resizeStateRef.current;
        if (!state) {
          return;
        }
        const viewport = getViewport();
        const deltaX = pointerEvent.clientX - state.startX;
        const deltaY = pointerEvent.clientY - state.startY;
        const nextWidth = Math.min(
          Math.max(MIN_WINDOW_WIDTH, state.originWidth + deltaX),
          viewport.width - 32
        );
        const nextHeight = Math.min(
          Math.max(MIN_WINDOW_HEIGHT, state.originHeight + deltaY),
          viewport.height - 48
        );
        setFloatingSize({ width: nextWidth, height: nextHeight });
      };

      const handlePointerUp = (pointerEvent: PointerEvent) => {
        pointerEvent.preventDefault();
        resizeStateRef.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        setFloatingPosition(position => {
          const viewport = getViewport();
          const size = floatingSizeRef.current;
          const maxX = Math.max(16, viewport.width - size.width - 16);
          const maxY = Math.max(16, viewport.height - size.height - 16);
          return {
            x: Math.min(Math.max(16, position.x), maxX),
            y: Math.min(Math.max(16, position.y), maxY),
          };
        });
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp, { once: true });
    },
    [mode]
  );

  if (typeof document === 'undefined') {
    return null;
  }

  const lastUpdatedKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const streamLabel = stream.title ? `${stream.title} Stream` : 'Live Stream';

  const baseHeaderClasses =
    'flex items-start justify-between border-b border-slate-800/70 px-4 py-3 cursor-default select-none rounded-t-2xl';

  const windowContent = (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-slate-800/70 bg-slate-950/95 shadow-[0_40px_120px_rgba(8,15,28,0.6)] backdrop-blur-2xl">
      <div
        className={`${baseHeaderClasses} ${mode === 'floating' ? 'cursor-move' : ''}`}
        onPointerDown={mode === 'floating' ? beginDrag : undefined}
      >
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Hide stream"
              onClick={handleClose}
              className="h-3 w-3 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
              title="Hide stream"
            />
            <button
              type="button"
              aria-label="Return to mini stream"
              onClick={handleMinimize}
              className="h-3 w-3 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
              title="Return to mini stream"
            />
            <button
              type="button"
              aria-label={
                mode === 'floating'
                  ? isMaximized
                    ? 'Restore size'
                    : 'Expand stream'
                  : 'Stream expanded'
              }
              onClick={mode === 'floating' ? toggleMaximize : undefined}
              className={`h-3 w-3 rounded-full ${
                mode === 'floating'
                  ? 'bg-[#27c93f] transition-transform hover:scale-110 active:scale-95'
                  : 'bg-[#27c93f] opacity-70'
              }`}
              title={
                mode === 'floating'
                  ? isMaximized
                    ? 'Restore size'
                    : 'Expand stream'
                  : 'Stream expanded'
              }
              disabled={mode !== 'floating'}
            />
          </div>
          <div className="ml-3">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-200">
              {streamLabel}
            </p>
            <p className="text-[10px] uppercase tracking-[0.14em] text-slate-400">Live preview</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {isBrowserVideoStream ? (
            <button
              type="button"
              onClick={handleFocusBrowser}
              disabled={!owningSessionId}
              className="inline-flex items-center gap-2 rounded-full border border-slate-600/60 bg-slate-800/70 px-3 py-1.5 text-[11px] font-semibold text-blue-100 shadow-sm transition hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Globe size={14} className="text-blue-200" />
              View Live Browser
            </button>
          ) : null}
          {supportsTyping && canInteract ? (
            <button
              type="button"
              onClick={openTextDialog}
              disabled={disableTextButton}
              className="inline-flex items-center gap-2 rounded-full border border-slate-600/60 bg-slate-800/70 px-3 py-1.5 text-[11px] font-semibold text-violet-100 shadow-sm transition hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-60"
              title={textInteractionTitle}
            >
              <Keyboard size={14} className="text-violet-200" />
              Type Text
            </button>
          ) : null}
        </div>
      </div>

      <div className="relative flex flex-1 flex-col overflow-hidden">
        <div
          ref={mediaContainerRef}
          className={`relative flex-1 ${mediaContainerScrollClass} bg-slate-950/60 ${pointerInteractionsActive ? 'cursor-crosshair' : 'cursor-default'}`}
          onPointerDown={pointerInteractionsActive ? handleInteractionPointerDown : undefined}
          onPointerMove={pointerInteractionsActive ? handleInteractionPointerMove : undefined}
          onPointerUp={pointerInteractionsActive ? handleInteractionPointerUp : undefined}
          onPointerCancel={pointerInteractionsActive ? handleInteractionPointerCancel : undefined}
          onWheel={pointerInteractionsActive && supportsScroll ? handleWheel : undefined}
          role={
            pointerInteractionsActive || (supportsTyping && canInteract) ? 'application' : undefined
          }
          aria-label={streamLabel}
          tabIndex={pointerInteractionsActive || (supportsTyping && canInteract) ? 0 : -1}
        >
          {streamMedia?.kind === 'video' ? (
            <video
              key={lastUpdatedKey}
              ref={setMediaElementRef as any}
              className="h-full w-full select-none object-contain"
              src={streamMedia.src}
              autoPlay
              muted
              loop
              controls={!canInteract}
              playsInline
            >
              <source src={streamMedia.src} type={streamMedia.mimeType} />
              Your browser does not support video playback.
            </video>
          ) : streamMedia?.kind === 'image' ? (
            isAnnotationStream && annotationBox ? (
              <div className="relative flex h-full w-full items-center justify-center">
                <img
                  key={lastUpdatedKey}
                  ref={setMediaElementRef as any}
                  src={streamMedia.src}
                  alt={annotationLabel}
                  className="max-h-full max-w-full select-none object-contain"
                  draggable={false}
                />
                <div
                  className="pointer-events-none absolute border-[4px] border-amber-400/90 bg-amber-200/15 shadow-[0_0_25px_rgba(245,179,66,0.45)]"
                  style={{
                    left: `${annotationBox.minX * 100}%`,
                    top: `${annotationBox.minY * 100}%`,
                    width: `${annotationBox.width * 100}%`,
                    height: `${annotationBox.height * 100}%`,
                  }}
                >
                  <span className="absolute -top-8 left-0 rounded bg-amber-400 px-3 py-1 text-[12px] font-semibold uppercase tracking-wide text-slate-900 shadow-lg">
                    {annotationLabel}
                  </span>
                </div>
              </div>
            ) : (
              <img
                key={lastUpdatedKey}
                ref={setMediaElementRef as any}
                src={streamMedia.src}
                alt={streamMedia.label ?? stream.title ?? 'Live stream preview'}
                className="h-full w-full select-none object-contain"
                draggable={false}
              />
            )
          ) : isTerminalStream ? (
            owningSessionId ? (
              <InteractiveTerminalStream
                sessionId={owningSessionId}
                streamId={stream.streamId ?? stream.id}
                title={stream.title}
                initialContent={streamMedia?.kind === 'text' ? streamMedia.text : ''}
                terminalSessionId={terminalSessionId ?? owningSessionId ?? undefined}
                metadata={
                  typeof mediaMetadata === 'object' && mediaMetadata !== null
                    ? (mediaMetadata as Record<string, unknown>)
                    : undefined
                }
              />
            ) : streamMedia?.kind === 'text' ? (
              <TerminalStreamView
                content={streamMedia.text}
                className="h-full"
                variant="full"
                title={stream.title ?? 'Terminal Stream'}
                showHeader={false}
              />
            ) : (
              <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm text-slate-400">
                Terminal stream unavailable.
              </div>
            )
          ) : streamMedia?.kind === 'text' ? (
            <div className="h-full overflow-auto p-4">
              <pre className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
                <code>{streamMedia.text}</code>
              </pre>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm text-slate-400">
              Stream preview is not available.
            </div>
          )}

          {interactionDisabledReason ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30 backdrop-blur-sm">
              <div className="rounded-full border border-slate-600/60 bg-slate-900/80 px-4 py-2 text-xs font-semibold uppercase tracking-[0.22em] text-slate-200 shadow-lg">
                {interactionDisabledReason}
              </div>
            </div>
          ) : pointerInteractionsActive && showInteractionHint && pointerHintText ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/20 backdrop-blur-sm">
              <div className="rounded-full border border-slate-600/60 bg-slate-900/80 px-4 py-2 text-xs font-semibold uppercase tracking-[0.22em] text-slate-200 shadow-lg">
                {pointerHintText}
              </div>
            </div>
          ) : null}

          {pointerInteractionsActive && isInteracting ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/30">
              <Loader2 className="h-6 w-6 animate-spin text-slate-100" />
            </div>
          ) : null}
        </div>

        {isAnnotationStream && annotationText ? (
          <div className="border-t border-slate-800/70 bg-slate-900/70 px-4 py-3 text-sm text-slate-100">
            {annotationText}
          </div>
        ) : null}

        <div className="flex items-center justify-between border-t border-slate-800/70 px-4 py-2 text-[11px] text-slate-400">
          <span>
            {isAnnotationStream ? annotationLabel : (stream.description ?? 'Live stream preview.')}
          </span>
          {stream.lastUpdatedAt ? (
            <span>Updated {formatRelativeTime(stream.lastUpdatedAt)}</span>
          ) : null}
        </div>
        {mode === 'floating' ? (
          <button
            type="button"
            aria-label="Resize stream"
            onPointerDown={beginResize}
            className="absolute bottom-2 right-2 h-4 w-4 cursor-se-resize rounded-sm border border-slate-500/40 bg-slate-700/60 text-transparent"
            title="Resize"
          >
            •
          </button>
        ) : null}
      </div>
    </div>
  );

  if (mode === 'modal') {
    return ReactDOM.createPortal(
      <div className="fixed inset-0 z-[100000] flex items-center justify-center p-2 sm:p-4">
        <div
          className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
          aria-hidden
          onClick={onDismiss}
        />
        <div className="pointer-events-auto relative w-full h-full max-w-[min(98vw,1400px)] max-h-[96vh]">
          <div className="h-full w-full">{windowContent}</div>
        </div>
      </div>,
      document.body
    );
  }

  const floatingStyle: CSSProperties = {
    width: floatingSize.width,
    height: floatingSize.height,
    transform: `translate(${floatingPosition.x}px, ${floatingPosition.y}px)`,
  };

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[100000] pointer-events-none">
      <div className="pointer-events-auto absolute" style={floatingStyle}>
        {windowContent}
      </div>
    </div>,
    document.body
  );
}
const MAX_TERMINAL_BUFFER = 200000;

interface InteractiveTerminalStreamProps {
  sessionId: string;
  streamId: string;
  title?: string | null;
  initialContent?: string;
  terminalSessionId?: string;
  metadata?: Record<string, unknown>;
}

function InteractiveTerminalStream({
  sessionId,
  streamId,
  title,
  initialContent,
  terminalSessionId,
  metadata,
}: InteractiveTerminalStreamProps) {
  const [content, setContent] = useState(() => initialContent ?? '');
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const initialContentAppliedRef = useRef(false);
  const contentRef = useRef<string>(initialContent ?? '');

  const updateLiveStream = useSessionStreamingStore(state => state.updateLiveStream);

  const resolvedTerminalSessionId = useMemo(() => {
    if (terminalSessionId && terminalSessionId.trim().length > 0) {
      return terminalSessionId.trim();
    }
    return sessionId;
  }, [sessionId, terminalSessionId]);

  const normalizedMetadata = useMemo(() => {
    const base: Record<string, unknown> =
      metadata && typeof metadata === 'object' ? { ...metadata } : {};
    if (terminalSessionId && typeof base.terminalSessionId !== 'string') {
      base.terminalSessionId = terminalSessionId;
    }
    if (typeof base.isTerminalStream !== 'boolean') {
      base.isTerminalStream = true;
    }
    if (typeof base.streamSubtype !== 'string') {
      base.streamSubtype = 'terminal_log';
    }
    return Object.keys(base).length > 0 ? base : null;
  }, [metadata, terminalSessionId]);

  const metadataRef = useRef<Record<string, unknown> | null>(normalizedMetadata);

  useEffect(() => {
    metadataRef.current = normalizedMetadata;
  }, [normalizedMetadata]);

  useEffect(() => {
    if (!initialContentAppliedRef.current && typeof initialContent === 'string') {
      contentRef.current = initialContent;
      setContent(initialContent);
      initialContentAppliedRef.current = true;
    }
  }, [initialContent]);

  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  const pushLiveStreamUpdate = useCallback(
    (text: string, status: 'running' | 'ended' | 'completed' | 'error') => {
      if (!sessionId) {
        return;
      }
      updateLiveStream(sessionId, {
        streamId,
        title: title ?? 'Terminal',
        streamType: 'terminal',
        status,
        updatedAt: Date.now(),
        toolName: 'terminal',
        media: {
          kind: 'text',
          text,
          label: title ?? 'Terminal',
          format: 'ansi',
          metadata: metadataRef.current ?? null,
        },
        interaction: {
          actions: ['type'],
          target: 'terminal',
          requiresFocus: true,
        },
      });
    },
    [sessionId, streamId, title, updateLiveStream]
  );

  const updateContent = useCallback(
    (transform: (prev: string) => string, status: 'running' | 'ended' | 'completed' | 'error') => {
      const next = transform(contentRef.current);
      if (next === contentRef.current) {
        return;
      }
      contentRef.current = next;
      setContent(next);
      pushLiveStreamUpdate(next, status);
    },
    [pushLiveStreamUpdate]
  );

  useEffect(() => {
    let cancelled = false;

    const connect = () => {
      if (cancelled) {
        return;
      }

      try {
        const metadataRecord = metadataRef.current as Record<string, unknown> | null;
        const agentIdParam =
          metadataRecord && typeof metadataRecord['agentId'] === 'string'
            ? (metadataRecord['agentId'] as string)
            : null;
        const streamUrl = api.resolveUrl(
          `/terminal-stream/${encodeURIComponent(resolvedTerminalSessionId)}/stream?stream=${encodeURIComponent(streamId)}${agentIdParam ? `&agentId=${encodeURIComponent(agentIdParam)}` : ''}`
        );
        const source = new EventSource(streamUrl, { withCredentials: true });
        eventSourceRef.current = source;

        source.onmessage = event => {
          if (!event?.data) {
            return;
          }
          try {
            const payload = JSON.parse(event.data) as {
              type: 'init' | 'data' | 'exit';
              chunk?: string;
            };
            if (payload.type === 'init') {
              const next = (payload.chunk ?? '').slice(-MAX_TERMINAL_BUFFER);
              if (next !== contentRef.current) {
                contentRef.current = next;
                setContent(next);
              }
              pushLiveStreamUpdate(next, 'running');
            } else if (payload.type === 'data') {
              const chunk = payload.chunk ?? '';
              updateContent(prev => (prev + chunk).slice(-MAX_TERMINAL_BUFFER), 'running');
            } else if (payload.type === 'exit') {
              const chunk = payload.chunk ?? '\r\n[process exited]\r\n';
              updateContent(prev => (prev + chunk).slice(-MAX_TERMINAL_BUFFER), 'ended');
            }
          } catch (error) {
            console.warn('[TerminalStream] Failed to parse stream payload:', error);
          }
        };

        source.onerror = () => {
          if (cancelled) {
            return;
          }
          source.close();
          eventSourceRef.current = null;
          if (reconnectTimerRef.current) {
            window.clearTimeout(reconnectTimerRef.current);
          }
          reconnectTimerRef.current = window.setTimeout(connect, 2000);
        };
      } catch (error) {
        console.error('[TerminalStream] Failed to open EventSource:', error);
        reconnectTimerRef.current = window.setTimeout(connect, 3000);
      }
    };

    connect();

    return () => {
      cancelled = true;
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [resolvedTerminalSessionId, streamId, pushLiveStreamUpdate, updateContent]);

  const handleInput = useCallback(
    (data: string) => {
      void api
        .call({
          method: 'POST',
          path: '/terminal-stream/:sessionId/input',
          params: { sessionId: resolvedTerminalSessionId },
          body: { data },
        })
        .catch(error => {
          console.warn('[TerminalStream] Failed to send input:', error);
        });
    },
    [resolvedTerminalSessionId]
  );

  const handleResize = useCallback(
    ({ cols, rows }: { cols: number; rows: number }) => {
      void api
        .call({
          method: 'POST',
          path: '/terminal-stream/:sessionId/resize',
          params: { sessionId: resolvedTerminalSessionId },
          body: { cols, rows },
        })
        .catch(error => {
          console.warn('[TerminalStream] Failed to update terminal size:', error);
        });
    },
    [resolvedTerminalSessionId]
  );

  return (
    <TerminalStreamView
      content={content}
      className="h-full"
      variant="full"
      title={title ?? 'Terminal Stream'}
      showHeader={false}
      interactive
      onInput={handleInput}
      onResize={handleResize}
    />
  );
}
