import React from 'react';
import { GripVertical } from 'lucide-react';

import { useWebChatDockStore } from '../../../stores/webChatDockStore';

const STORAGE_KEY = 'aglit.new-chat-group-position.v1';
const EDGE_GAP = 16;
const CHAT_GAP = 8;
type Point = { x: number; y: number };
type Bounds = { minX: number; maxX: number; minY: number; maxY: number };
/** The group's box at offset 0,0, in viewport pixels. */
type Box = { left: number; top: number; width: number; height: number };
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
/** Windowed chats (expanded windows and collapsed bars) currently on screen. */
const windowedChatRects = (): DOMRect[] =>
  Array.from(document.querySelectorAll('.aglit-web-chat-dock > div > *'))
    .map(element => element.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth);
/** The stream's floating buttons (Ask Oncall, Chat, Collapse chats, full screen). */
const streamButtonRects = (): DOMRect[] =>
  Array.from(document.querySelectorAll(
    '[data-testid="stream-chat-workspace-actions"], [data-testid="webrtc-live-stream-expand-button"]'))
    .map(element => element.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0);

/**
 * The new-chat composer group, draggable by its grip on wide screens. Placement is
 * presentation only and is remembered. The group stays inside the new-chat frame and
 * the window, and never sits on top of a windowed chat (one that opens under it moves
 * it up) or of the stream's floating buttons (it goes below them).
 */
export function MovableNewChatGroup({ children }: { children: React.ReactNode }) {
  const root = React.useRef<HTMLDivElement>(null);
  const [initialPosition] = React.useState(readPosition);
  const position = React.useRef<Point | null>(initialPosition);
  const offset = React.useRef<Point>({ x: 0, y: 0 });
  const bounds = React.useRef<Bounds | null>(null);
  const box = React.useRef<Box | null>(null);
  const drag = React.useRef<{ pointerId: number; start: Point; offset: Point; saved: Point | null } | null>(null);
  const [placement, setPlacement] = React.useState({ x: 0, y: 0, movable: false });
  const [dragging, setDragging] = React.useState(false);

  /** Keeps a wanted offset inside the frame and clear of every windowed chat. */
  const settle = (point: Point, limits: Bounds): Point => {
    const base = box.current;
    const next = { x: clamp(point.x, limits.minX, limits.maxX), y: clamp(point.y, limits.minY, limits.maxY) };
    if (!base) return next;
    const covers = (rect: DOMRect) =>
      base.left + next.x < rect.right + CHAT_GAP && base.left + next.x + base.width > rect.left - CHAT_GAP &&
      base.top + next.y < rect.bottom + CHAT_GAP && base.top + next.y + base.height > rect.top - CHAT_GAP;
    const buttons = streamButtonRects();
    const coveredButtons = buttons.filter(covers);
    if (coveredButtons.length) {
      next.y = Math.min(limits.maxY, Math.max(...coveredButtons.map(rect => rect.bottom)) + CHAT_GAP - base.top);
    }
    const chats = windowedChatRects();
    for (let pass = 0; pass <= chats.length; pass += 1) {
      const left = base.left + next.x;
      const top = base.top + next.y;
      const hit = chats.find(chat =>
        left < chat.right + CHAT_GAP && left + base.width > chat.left - CHAT_GAP &&
        top < chat.bottom + CHAT_GAP && top + base.height > chat.top - CHAT_GAP);
      if (!hit) break;
      next.y = hit.top - CHAT_GAP - base.height - base.top;
    }
    next.y = Math.max(next.y, limits.minY);
    // No room below the buttons (a chat pushed the group back up): go beside them instead.
    const stillCovered = buttons.filter(covers);
    if (stillCovered.length) {
      next.x = Math.max(limits.minX, Math.min(...stillCovered.map(rect => rect.left)) - CHAT_GAP - base.width - base.left);
    }
    return next;
  };

  React.useLayoutEffect(() => {
    const element = root.current;
    const frame = element?.closest('.aglit-new-chat-desktop-frame');
    if (!element || !(frame instanceof HTMLElement)) return;
    // The remembered spot is applied once; after that the group stays where it is and
    // moves only to stay on screen or to get out from under a windowed chat.
    let placed = false;
    const measure = () => {
      if (drag.current) return;
      const rect = element.getBoundingClientRect();
      const area = frame.getBoundingClientRect();
      const left = rect.left - offset.current.x;
      const top = rect.top - offset.current.y;
      const next = {
        minX: Math.max(area.left, 0) + EDGE_GAP - left,
        maxX: Math.min(area.right, window.innerWidth) - EDGE_GAP - left - rect.width,
        minY: Math.max(area.top, 0) + EDGE_GAP - top,
        maxY: Math.min(area.bottom, window.innerHeight) - EDGE_GAP - top - rect.height,
      };
      const movable = window.innerWidth >= 900 && next.maxX - next.minX >= 64 && next.maxY - next.minY >= 64;
      bounds.current = movable ? next : null;
      box.current = movable ? { left, top, width: rect.width, height: rect.height } : null;
      const saved = position.current;
      const point = !movable ? { x: 0, y: 0 } : settle(placed ? offset.current : saved ? {
        x: next.minX + saved.x * (next.maxX - next.minX),
        y: next.minY + saved.y * (next.maxY - next.minY),
      } : { x: 0, y: 0 }, next);
      placed = movable;
      offset.current = point;
      setPlacement(current =>
        current.x === point.x && current.y === point.y && current.movable === movable ? current : { ...point, movable });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(element);
    window.addEventListener('resize', measure);
    // The stream's buttons mount and unmount with the stream; measure again when they do.
    let mutationFrame = 0;
    const mutations = new MutationObserver(() => {
      if (!mutationFrame) mutationFrame = window.requestAnimationFrame(() => { mutationFrame = 0; measure(); });
    });
    mutations.observe(frame, { childList: true, subtree: true });
    // The dock mounts, grows and shrinks with its chats; measure again once it has settled.
    let settleTimer = 0;
    const unsubscribe = useWebChatDockStore.subscribe(() => {
      window.requestAnimationFrame(measure);
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(measure, 350);
    });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      window.cancelAnimationFrame(mutationFrame);
      window.removeEventListener('resize', measure);
      unsubscribe();
      window.clearTimeout(settleTimer);
    };
  }, []);

  const move = (point: Point) => {
    const limits = bounds.current;
    if (!limits) return;
    const next = settle(point, limits);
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
    event.stopPropagation();
    drag.current = null;
    setDragging(false);
    if (cancel) { position.current = active.saved; move(active.offset); position.current = active.saved; }
    else remember(position.current);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return <div ref={root}
    className="aglit-new-chat-composer-surface pointer-events-auto relative mx-auto w-full max-w-[720px]"
    style={placement.movable ? { left: placement.x, top: placement.y } : undefined}
    data-testid="new-chat-movable-group">
    {/* While dragging, a shield keeps the pointer off the live stream behind the composer. */}
    {dragging ? <div className="fixed -inset-[200vmax] z-[9] cursor-grabbing" aria-hidden="true" /> : null}
    {placement.movable && <button type="button"
      aria-label="Move chat input group"
      title="Drag to move · Arrow keys to adjust · Home to reset"
      className="absolute left-1 top-1/2 z-10 flex h-10 w-5 -translate-y-1/2 touch-none cursor-grab items-center justify-center rounded-md text-neutral-400 transition hover:bg-black/5 hover:text-neutral-600 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, offset: offset.current, saved: position.current };
        setDragging(true);
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (active?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        move({ x: active.offset.x + event.clientX - active.start.x, y: active.offset.y + event.clientY - active.start.y });
      }}
      onPointerUp={event => finish(event)}
      onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => finish(event)}
      onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key === 'Home') {
          event.preventDefault();
          position.current = null; remember(null);
          const limits = bounds.current;
          const home = limits ? settle({ x: 0, y: 0 }, limits) : { x: 0, y: 0 };
          offset.current = home;
          setPlacement({ ...home, movable: true });
          return;
        }
        const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!direction) return;
        event.preventDefault();
        const step = event.shiftKey ? 40 : 10;
        move({ x: offset.current.x + direction[0] * step, y: offset.current.y + direction[1] * step });
        remember(position.current);
      }}>
      <GripVertical className="h-4 w-4" aria-hidden="true" />
    </button>}
    {children}
  </div>;
}
