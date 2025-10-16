import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import { Globe } from 'lucide-react';

import { usePageStore } from '../../../stores/pageStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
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

  const [isMaximized, setIsMaximized] = useState(false);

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

  const handleFocusBrowser = useCallback(() => {
    if (stream.kind !== 'browser' || !streamKey) {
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
  }, [markActive, onDismiss, owningSessionId, setCurrentView, stream.kind, streamKey]);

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
        if (prev.width === DEFAULT_FLOATING_SIZE.width && prev.height === DEFAULT_FLOATING_SIZE.height) {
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

  const beginDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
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
  }, [floatingPosition.x, floatingPosition.y, mode]);

  const beginResize = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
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
  }, [mode]);

  if (typeof document === 'undefined') {
    return null;
  }

  const media = stream.media;
  const lastUpdatedKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const isBrowserStream = stream.kind === 'browser';
  const isTerminalStream =
    stream.kind === 'terminal' ||
    (media?.kind === 'text' && media.format === 'ansi') ||
    stream.id.includes(':terminal');
  const streamLabel = isBrowserStream
    ? 'Browser Stream'
    : isTerminalStream
      ? 'Terminal Stream'
      : 'Live Stream';

  const baseHeaderClasses =
    'flex items-start justify-between border-b border-slate-800/70 px-4 py-3 cursor-default select-none';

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
                aria-label={mode === 'floating' ? (isMaximized ? 'Restore size' : 'Expand stream') : 'Stream expanded'}
                onClick={mode === 'floating' ? toggleMaximize : undefined}
                className={`h-3 w-3 rounded-full ${
                  mode === 'floating'
                    ? 'bg-[#27c93f] transition-transform hover:scale-110 active:scale-95'
                    : 'bg-[#27c93f] opacity-70'
                }`}
                title={mode === 'floating' ? (isMaximized ? 'Restore size' : 'Expand stream') : 'Stream expanded'}
                disabled={mode !== 'floating'}
              />
            </div>
            <div className="ml-3">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-200">
                {streamLabel}
              </p>
              <p className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
                Live preview
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">
              Live
            </span>
            {isBrowserStream ? (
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
          </div>
        </div>

        <div className="flex-1 w-full overflow-hidden bg-slate-950">
          {media?.kind === 'video' ? (
            <video
              key={lastUpdatedKey}
              className="h-full w-full object-contain"
              src={media.src}
              autoPlay
              muted
              loop
              controls
              playsInline
            >
              <source src={media.src} type={media.mimeType} />
              Your browser does not support video playback.
            </video>
          ) : media?.kind === 'image' ? (
            <img
              key={lastUpdatedKey}
              src={media.src}
              alt={media.label ?? stream.title ?? 'Live stream preview'}
              className="h-full w-full object-contain"
            />
          ) : isTerminalStream && media?.kind === 'text' ? (
            <TerminalStreamView
              content={media.text}
              className="h-full"
              variant="full"
              title={stream.title ?? 'Terminal Stream'}
              showHeader={false}
            />
          ) : media?.kind === 'text' ? (
            <div className="h-full overflow-auto p-4">
              <pre className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
                <code>{media.text}</code>
              </pre>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center border border-dashed border-slate-700 bg-slate-900/70 px-4 text-center text-sm text-slate-400">
              Stream preview is not available.
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800/70 px-4 py-2 text-[11px] text-slate-400">
          <span>{stream.description ?? 'Live stream preview.'}</span>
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
  );

  if (mode === 'modal') {
    return ReactDOM.createPortal(
      <div className="fixed inset-0 z-[100000] flex items-center justify-center px-4 py-6">
        <div
          className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
          aria-hidden
          onClick={onDismiss}
        />
        <div className="pointer-events-auto relative w-full max-w-[min(90vw,1000px)] max-h-[90vh]">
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
