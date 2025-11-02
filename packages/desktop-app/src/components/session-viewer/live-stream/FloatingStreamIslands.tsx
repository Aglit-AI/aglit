import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import type { SessionScreenCard } from '../../ToolActivityPanel';
import { SessionLiveStreamPreview } from './SessionLiveStreamPreview';

interface FloatingStreamIslandsProps {
  streams: SessionScreenCard[];
  onOpenStream: (card: SessionScreenCard) => void;
  onMinimizeStream?: (streamId: string) => void;
  onCloseStream?: (streamId: string) => void;
}

interface IslandPosition {
  x: number;
  y: number;
}

const DEFAULT_ISLAND_SIZE = { width: 280, height: 180 } as const;
const ISLAND_MARGIN = 16;

/**
 * FloatingStreamIslands - Draggable Picture-in-Picture style stream previews
 * Like Apple's PiP, these float above the page content and can be dragged around
 */
export function FloatingStreamIslands({
  streams,
  onOpenStream,
  onMinimizeStream,
  onCloseStream,
}: FloatingStreamIslandsProps) {
  const [positions, setPositions] = useState<Map<string, IslandPosition>>(new Map());
  const dragStateRef = useRef<{
    streamId: string;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const getViewport = () => {
    if (typeof window === 'undefined') {
      return { width: 1280, height: 720 };
    }
    return { width: window.innerWidth, height: window.innerHeight };
  };

  const computeDefaultPosition = (index: number): IslandPosition => {
    const viewport = getViewport();
    // Stack islands in bottom-right corner by default
    const rightEdge = viewport.width - DEFAULT_ISLAND_SIZE.width - ISLAND_MARGIN;
    const bottomEdge = viewport.height - DEFAULT_ISLAND_SIZE.height - ISLAND_MARGIN;

    // Stack with slight offset
    const offset = index * 12;
    return {
      x: Math.max(ISLAND_MARGIN, rightEdge - offset),
      y: Math.max(ISLAND_MARGIN, bottomEdge - offset),
    };
  };

  // Initialize positions for new streams
  useEffect(() => {
    setPositions(prev => {
      const next = new Map(prev);
      let changed = false;

      streams.forEach((stream, index) => {
        const streamId = stream.streamId || stream.id;
        if (!next.has(streamId)) {
          next.set(streamId, computeDefaultPosition(index));
          changed = true;
        }
      });

      // Remove positions for streams that no longer exist
      Array.from(next.keys()).forEach(streamId => {
        if (!streams.find(s => (s.streamId || s.id) === streamId)) {
          next.delete(streamId);
          changed = true;
        }
      });

      return changed ? next : prev;
    });
  }, [streams]);

  // Handle viewport resize - keep islands within bounds
  useEffect(() => {
    const handleResize = () => {
      setPositions(prev => {
        const next = new Map(prev);
        const viewport = getViewport();
        let changed = false;

        next.forEach((pos, streamId) => {
          const maxX = Math.max(ISLAND_MARGIN, viewport.width - DEFAULT_ISLAND_SIZE.width - ISLAND_MARGIN);
          const maxY = Math.max(ISLAND_MARGIN, viewport.height - DEFAULT_ISLAND_SIZE.height - ISLAND_MARGIN);

          const newX = Math.min(Math.max(ISLAND_MARGIN, pos.x), maxX);
          const newY = Math.min(Math.max(ISLAND_MARGIN, pos.y), maxY);

          if (newX !== pos.x || newY !== pos.y) {
            next.set(streamId, { x: newX, y: newY });
            changed = true;
          }
        });

        return changed ? next : prev;
      });
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const beginDrag = useCallback((streamId: string, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);

    const currentPos = positions.get(streamId);
    if (!currentPos) {
      return;
    }

    dragStateRef.current = {
      streamId,
      startX: event.clientX,
      startY: event.clientY,
      originX: currentPos.x,
      originY: currentPos.y,
    };

    const handlePointerMove = (pointerEvent: PointerEvent) => {
      const state = dragStateRef.current;
      if (!state || state.streamId !== streamId) {
        return;
      }

      const viewport = getViewport();
      const deltaX = pointerEvent.clientX - state.startX;
      const deltaY = pointerEvent.clientY - state.startY;
      const nextX = state.originX + deltaX;
      const nextY = state.originY + deltaY;

      const maxX = Math.max(ISLAND_MARGIN, viewport.width - DEFAULT_ISLAND_SIZE.width - ISLAND_MARGIN);
      const maxY = Math.max(ISLAND_MARGIN, viewport.height - DEFAULT_ISLAND_SIZE.height - ISLAND_MARGIN);

      setPositions(prev => {
        const next = new Map(prev);
        next.set(streamId, {
          x: Math.min(Math.max(ISLAND_MARGIN, nextX), maxX),
          y: Math.min(Math.max(ISLAND_MARGIN, nextY), maxY),
        });
        return next;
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
  }, [positions]);

  if (typeof document === 'undefined' || streams.length === 0) {
    return null;
  }

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[99998] pointer-events-none">
      {streams.map((stream) => {
        const streamId = stream.streamId || stream.id;
        const position = positions.get(streamId);

        if (!position) {
          return null;
        }

        const style: CSSProperties = {
          width: DEFAULT_ISLAND_SIZE.width,
          height: DEFAULT_ISLAND_SIZE.height,
          transform: `translate(${position.x}px, ${position.y}px)`,
          transition: dragStateRef.current?.streamId === streamId ? 'none' : 'transform 0.2s ease-out',
        };

      const sessionId = stream.sessionId ?? '';
      if (!sessionId) {
        return null;
      }

      return (
        <div
          key={`${sessionId}:${streamId}`}
          className="pointer-events-auto absolute cursor-move"
          style={style}
          onPointerDown={(e) => beginDrag(streamId, e)}
        >
            <div
              className="h-full w-full rounded-2xl shadow-[0_8px_32px_rgba(0,0,0,0.4)] hover:shadow-[0_12px_48px_rgba(0,0,0,0.6)] transition-shadow"
              onClick={(e) => {
                // Prevent opening on drag
                if (dragStateRef.current) {
                  e.stopPropagation();
                }
              }}
            >
              <SessionLiveStreamPreview
                sessionId={sessionId}
                streamId={streamId}
                initialCard={stream}
                appearance="compact"
                onOpen={() => onOpenStream(stream)}
                onMinimize={(id) => onMinimizeStream?.(id || streamId)}
                onClose={(id) => onCloseStream?.(id || streamId)}
              />
            </div>
          </div>
        );
      })}
    </div>,
    document.body
  );
}
