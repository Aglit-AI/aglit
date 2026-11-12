import React from 'react';
import { GripHorizontal } from 'lucide-react';

const STORAGE_KEY = 'aglit.new-chat-group-position.v1';
type Point = { x: number; y: number };
type Bounds = { minX: number; maxX: number; minY: number; maxY: number };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
function readPosition(): Point | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return value && Number.isFinite(value.x) && Number.isFinite(value.y)
      ? { x: clamp(value.x, 0, 1), y: clamp(value.y, 0, 1) } : null;
  } catch { return null; }
}
function remember(position: Point | null) {
  try {
    if (position) localStorage.setItem(STORAGE_KEY, JSON.stringify(position));
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* The group remains movable when browser storage is unavailable. */ }
}

/** Presentation-only placement, relative to the available space in the new-chat frame. */
export function MovableNewChatGroup({ children }: { children: React.ReactNode }) {
  const root = React.useRef<HTMLDivElement>(null);
  const [initialPosition] = React.useState(readPosition);
  const position = React.useRef<Point | null>(initialPosition);
  const offset = React.useRef<Point>({ x: 0, y: 0 });
  const bounds = React.useRef<Bounds | null>(null);
  const drag = React.useRef<{ pointerId: number; start: Point; offset: Point; saved: Point | null } | null>(null);
  const [placement, setPlacement] = React.useState({ x: 0, y: 0, movable: false });

  React.useLayoutEffect(() => {
    const element = root.current;
    const frame = element?.closest('.aglit-new-chat-desktop-frame');
    if (!element || !(frame instanceof HTMLElement)) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const area = frame.getBoundingClientRect();
      const left = rect.left - offset.current.x;
      const top = rect.top - offset.current.y;
      const next = {
        minX: Math.max(area.left, 0) + 16 - left,
        maxX: Math.min(area.right, window.innerWidth) - 16 - left - rect.width,
        minY: Math.max(area.top, 0) + 16 - top,
        maxY: Math.min(area.bottom, window.innerHeight) - 16 - top - rect.height,
      };
      const movable = window.innerWidth >= 1024 && next.maxX - next.minX >= 64 && next.maxY - next.minY >= 64;
      bounds.current = movable ? next : null;
      if (!movable) drag.current = null;
      const saved = position.current;
      const point = movable && saved ? {
        x: next.minX + saved.x * (next.maxX - next.minX),
        y: next.minY + saved.y * (next.maxY - next.minY),
      } : { x: 0, y: 0 };
      offset.current = point;
      setPlacement({ ...point, movable });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  const move = (point: Point) => {
    const limits = bounds.current;
    if (!limits) return;
    const next = {
      x: clamp(point.x, limits.minX, limits.maxX),
      y: clamp(point.y, limits.minY, limits.maxY),
    };
    offset.current = next;
    position.current = {
      x: (next.x - limits.minX) / (limits.maxX - limits.minX),
      y: (next.y - limits.minY) / (limits.maxY - limits.minY),
    };
    setPlacement({ ...next, movable: true });
  };
  const finish = (event: React.PointerEvent<HTMLButtonElement>, cancel = false) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    if (cancel) { position.current = active.saved; move(active.offset); position.current = active.saved; }
    else remember(position.current);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return <div ref={root}
    className={`aglit-new-chat-composer-surface pointer-events-auto relative mx-auto w-full max-w-[960px] ${placement.movable ? '[&_[data-testid=chat-context-controls]]:pr-10' : ''}`}
    style={placement.movable ? { left: placement.x, top: placement.y } : undefined}
    data-testid="new-chat-movable-group">
    {placement.movable && <button type="button"
      aria-label="Move chat input group"
      title="Drag to move · Arrow keys to adjust · Home to reset"
      className="absolute right-0 top-1 z-10 flex h-8 w-8 touch-none cursor-grab items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 shadow-sm hover:bg-neutral-100 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, offset: offset.current, saved: position.current };
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (active?.pointerId !== event.pointerId) return;
        move({ x: active.offset.x + event.clientX - active.start.x, y: active.offset.y + event.clientY - active.start.y });
      }}
      onPointerUp={event => finish(event)}
      onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => finish(event)}
      onKeyDown={event => {
        if (event.key === 'Home') {
          event.preventDefault();
          position.current = null; remember(null);
          offset.current = { x: 0, y: 0 };
          setPlacement({ x: 0, y: 0, movable: true });
          return;
        }
        const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!direction) return;
        event.preventDefault();
        const step = event.shiftKey ? 40 : 10;
        move({ x: offset.current.x + direction[0] * step, y: offset.current.y + direction[1] * step });
        remember(position.current);
      }}>
      <GripHorizontal className="h-4 w-4" aria-hidden="true" />
    </button>}
    {children}
  </div>;
}
