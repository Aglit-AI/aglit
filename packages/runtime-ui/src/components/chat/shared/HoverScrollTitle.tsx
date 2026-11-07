import { type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

/** Reveal overflowing titles or device rows without changing their accessible content. */
export function HoverScrollTitle({
  children,
  className = '',
  holdToScroll = false,
  pixelsPerSecond = 30,
  label,
}: {
  children: ReactNode;
  className?: string;
  holdToScroll?: boolean;
  pixelsPerSecond?: number;
  label?: string;
}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const engaged = useRef(false);
  const [scrolling, setScrolling] = useState(false);
  const clearHold = useCallback(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    pointer.current = null;
  }, []);
  const stop = useCallback(() => {
    clearHold();
    engaged.current = false;
    animation.current?.cancel();
    animation.current = null;
    setScrolling(false);
  }, [clearHold]);
  const animate = useCallback(() => {
    animation.current?.cancel();
    animation.current = null;
    if (!viewport.current || !text.current) return;
    const overflow = text.current.scrollWidth - viewport.current.clientWidth;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
        overflow <= 1 || typeof text.current.animate !== 'function') {
      setScrolling(false);
      return;
    }
    setScrolling(true);
    animation.current = text.current.animate(
      [
        { transform: 'translateX(0)', offset: 0 },
        { transform: 'translateX(0)', offset: 0.1 },
        { transform: `translateX(-${overflow}px)`, offset: 0.8 },
        { transform: `translateX(-${overflow}px)`, offset: 1 },
      ],
      { duration: Math.max(3500, (overflow / pixelsPerSecond) * 1000), iterations: Infinity },
    );
  }, [pixelsPerSecond]);
  const start = useCallback(() => {
    engaged.current = true;
    animate();
  }, [animate]);
  useEffect(() => {
    // Inventory can arrive after hover begins; measure the actual rendered row.
    if (engaged.current) animate();
    else {
      animation.current?.cancel();
      animation.current = null;
      setScrolling(false);
    }
  }, [children, animate]);
  useEffect(() => {
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (engaged.current) animate();
    }) : null;
    if (viewport.current) observer?.observe(viewport.current);
    if (text.current) observer?.observe(text.current);
    return () => {
      observer?.disconnect();
      clearHold();
      animation.current?.cancel();
    };
  }, [animate, clearHold]);
  const beginHold = (event: PointerEvent<HTMLSpanElement>) => {
    suppressClick.current = false;
    if (!holdToScroll || event.pointerType === 'mouse' || !event.isPrimary) return;
    stop();
    suppressClick.current = false;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      suppressClick.current = true;
      start();
    }, 450);
  };
  return (
    <span
      ref={viewport}
      role={label ? 'group' : undefined}
      aria-label={label}
      tabIndex={label ? 0 : undefined}
      className={`block min-w-0 overflow-hidden whitespace-nowrap ${className}`}
      style={
        {
          textOverflow: scrolling ? 'clip' : 'ellipsis',
          WebkitAppRegion: 'no-drag',
          ...(holdToScroll ? { userSelect: 'none', WebkitTouchCallout: 'none' } : {}),
        } as React.CSSProperties
      }
      title={typeof children === 'string' ? children : undefined}
      onPointerEnter={event => { if (event.pointerType === 'mouse') start(); }}
      onFocus={start}
      onBlur={stop}
      onPointerDown={beginHold}
      onPointerMove={event => {
        const initial = pointer.current;
        if (initial?.id === event.pointerId &&
            Math.hypot(event.clientX - initial.x, event.clientY - initial.y) > 8) stop();
      }}
      onPointerUp={event => { if (pointer.current?.id === event.pointerId) stop(); }}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onClickCapture={event => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={event => { if (holdToScroll && suppressClick.current) event.preventDefault(); }}
    >
      <span ref={text} className="inline-block whitespace-nowrap">
        {children}
      </span>
    </span>
  );
}
