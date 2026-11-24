import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { playHaptic } from '../utils/haptics';

const COMMIT_RATIO = 0.32;
const MIN_COMMIT_PX = 96;
const WHEEL_IDLE_MS = 160;
const INTERACTIVE = 'input, textarea, select, button, a, video, audio, [contenteditable="true"], [data-swipe-ignore]';

/**
 * A card that can be swiped (touch), dragged (mouse) or scrolled sideways
 * (trackpad) right to approve and left to reject. Vertical scrolling inside the
 * card keeps working, and the card's own buttons stay the primary path.
 */
export function SwipeDecision({ children, onApprove, onReject, disabled = false, approveLabel = 'Approve', rejectLabel = 'Reject',
  className = 'rounded-xl', surfaceClassName = 'bg-white', showHint = true }: {
  children: ReactNode;
  /** Shape of the swipe track (the colored underlay is clipped to it). */
  className?: string;
  /** Background of the moving card; pass '' when the child paints its own surface. */
  surfaceClassName?: string;
  showHint?: boolean;
  onApprove: () => void;
  onReject: () => void;
  disabled?: boolean;
  approveLabel?: string;
  rejectLabel?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<{ id: number; x: number; y: number; axis: 'x' | 'y' | null } | null>(null);
  const armed = useRef<-1 | 0 | 1>(0);
  const wheel = useRef<{ total: number; timer: number | null }>({ total: 0, timer: null });
  const offsetRef = useRef(0);
  const callbacks = useRef({ onApprove, onReject, disabled });
  callbacks.current = { onApprove, onReject, disabled };

  const threshold = () => Math.max(MIN_COMMIT_PX, (container.current?.clientWidth ?? 320) * COMMIT_RATIO);
  const move = (value: number) => {
    const limit = (container.current?.clientWidth ?? 320) * 0.9;
    const next = Math.max(-limit, Math.min(limit, value));
    offsetRef.current = next;
    setOffset(next);
    const side = Math.abs(next) >= threshold() ? (next > 0 ? 1 : -1) : 0;
    if (side !== armed.current) {
      armed.current = side;
      if (side) playHaptic('selection');
    }
  };
  const release = () => {
    const side = armed.current;
    armed.current = 0;
    offsetRef.current = 0;
    setOffset(0);
    setDragging(false);
    if (!side || callbacks.current.disabled) return;
    playHaptic(side > 0 ? 'success' : 'warning');
    if (side > 0) callbacks.current.onApprove();
    else callbacks.current.onReject();
  };

  // Horizontal trackpad scrolling; vertical wheel input passes through untouched.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (callbacks.current.disabled || event.ctrlKey) return;
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.2) return;
      const target = event.target as Element | null;
      if (target?.closest(INTERACTIVE)) return;
      let node: Element | null = target;
      while (node && node !== element) {
        if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 1 &&
          /(auto|scroll)/.test(getComputedStyle(node).overflowX)) return;
        node = node.parentElement;
      }
      event.preventDefault();
      wheel.current.total -= event.deltaX;
      setDragging(true);
      move(wheel.current.total);
      if (wheel.current.timer) window.clearTimeout(wheel.current.timer);
      wheel.current.timer = window.setTimeout(() => {
        wheel.current.total = 0;
        wheel.current.timer = null;
        release();
      }, WHEEL_IDLE_MS);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      if (wheel.current.timer) window.clearTimeout(wheel.current.timer);
    };
    // move/release read refs only.
  }, []);

  const progress = Math.min(1, Math.abs(offset) / threshold());
  const side = offset > 0 ? 'approve' : offset < 0 ? 'reject' : null;
  return <div ref={container} className={`relative min-w-0 overflow-hidden ${className} ${dragging ? 'select-none' : ''}`} style={{ touchAction: 'pan-y' }}
    onDragStart={event => { if (gesture.current) event.preventDefault(); }}
    onPointerDown={event => {
      if (disabled || event.button !== 0 || (event.target as Element).closest(INTERACTIVE)) return;
      if (window.getSelection()?.toString()) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, axis: null };
    }}
    onPointerMove={event => {
      const current = gesture.current;
      if (!current || current.id !== event.pointerId) return;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (!current.axis) {
        if (Math.hypot(dx, dy) < 8) return;
        current.axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
        if (current.axis === 'x') {
          window.getSelection()?.removeAllRanges();
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }
      if (current.axis === 'x') move(dx);
    }}
    onPointerUp={event => {
      const current = gesture.current;
      gesture.current = null;
      if (current?.id === event.pointerId && current.axis === 'x') release();
    }}
    onPointerCancel={() => {
      gesture.current = null;
      armed.current = 0;
      move(0);
      setDragging(false);
    }}>
    {side && <div aria-hidden="true" className={`pointer-events-none absolute inset-0 flex items-center px-5 text-sm font-semibold ${side === 'approve'
      ? 'justify-start bg-[var(--aglit-color-success-surface,#dcfce7)] text-[var(--aglit-color-success,#15803d)]'
      : 'justify-end bg-red-50 text-red-700'}`} style={{ opacity: 0.35 + progress * 0.65 }}>
      <span className="inline-flex items-center gap-2" style={{ transform: `scale(${0.85 + progress * 0.25})` }}>
        {side === 'approve' ? <><Check size={18} /> {progress >= 1 ? `Release to ${approveLabel.toLowerCase()}` : approveLabel}</>
          : <>{progress >= 1 ? `Release to ${rejectLabel.toLowerCase()}` : rejectLabel} <X size={18} /></>}
      </span>
    </div>}
    <div className={`relative ${surfaceClassName}`}
      style={{ transform: offset ? `translateX(${offset}px) rotate(${offset / 60}deg)` : undefined,
        transition: dragging ? 'none' : 'transform 180ms ease-out' }}>
      {children}
    </div>
    {!disabled && showHint && <p className="mt-1 hidden text-center text-[11px] text-[var(--aglit-color-secondary)] [@media(pointer:coarse)]:block">
      Swipe right to {approveLabel.toLowerCase()} · left to {rejectLabel.toLowerCase()}
    </p>}
  </div>;
}
