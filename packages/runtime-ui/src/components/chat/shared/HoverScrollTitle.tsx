import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';

import { type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

/** Reveal overflowing titles or device rows without changing their accessible content. */
export function HoverScrollTitle({
  children,
  className = '',
  holdToScroll = false,
  tapToScroll = false,
  pixelsPerSecond = 30,
  label,
  autoScrollAfterMs,
}: {
  children: ReactNode;
  className?: string;
  holdToScroll?: boolean;
  tapToScroll?: boolean;
  pixelsPerSecond?: number;
  label?: string;
  autoScrollAfterMs?: number;
}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const engaged = useRef(false);
  const automatic = useRef(false);
  const animationKey = useRef('');
  const [inViewport, setInViewport] = useState(false);
  const documentVisible = useDocumentVisibility();
  const [scrolling, setScrolling] = useState(false);
  const clearHold = useCallback(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    pointer.current = null;
  }, []);
  const stop = useCallback(() => {
    clearHold();
    engaged.current = false;
    if (automatic.current) return;
    animation.current?.cancel();
    animation.current = null;
    setScrolling(false);
  }, [clearHold]);
  const animate = useCallback(() => {
    if (!viewport.current || !text.current) return;
    const overflow = text.current.scrollWidth - viewport.current.clientWidth;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
        overflow <= 1 || typeof text.current.animate !== 'function') {
      animation.current?.cancel();
      animation.current = null;
      setScrolling(false);
      return;
    }
    const key = JSON.stringify([overflow, pixelsPerSecond, text.current.textContent]);
    if (animation.current && animationKey.current === key) return;
    animation.current?.cancel();
    animationKey.current = key;
    setScrolling(true);
    animation.current = text.current.animate(
      [
        { transform: 'translateX(0)', offset: 0 },
        { transform: 'translateX(0)', offset: automatic.current ? 0 : 0.1 },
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
    if (engaged.current || automatic.current) animate();
    else {
      animation.current?.cancel();
      animation.current = null;
      setScrolling(false);
    }
  }, [children, animate]);
  useEffect(() => {
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (engaged.current || automatic.current) animate();
    }) : null;
    if (viewport.current) observer?.observe(viewport.current);
    if (text.current) observer?.observe(text.current);
    return () => {
      observer?.disconnect();
      clearHold();
      animation.current?.cancel();
    };
  }, [animate, clearHold]);
  useEffect(() => {
    if (autoScrollAfterMs === undefined) return;
    const element = viewport.current;
    if (!element) return;
    if (typeof IntersectionObserver !== 'function') {
      setInViewport(true);
      return;
    }
    const observer = new IntersectionObserver(entries =>
      setInViewport(entries.some(entry => entry.isIntersecting)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [autoScrollAfterMs]);
  useEffect(() => {
    if (autoScrollAfterMs === undefined || !inViewport || !documentVisible) return;
    const timer = setTimeout(() => {
      automatic.current = true;
      animate();
    }, Math.max(0, autoScrollAfterMs));
    return () => {
      clearTimeout(timer);
      automatic.current = false;
      stop();
    };
  }, [autoScrollAfterMs, inViewport, documentVisible, animate, stop]);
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
      onPointerLeave={event => { if (!tapToScroll || event.pointerType === 'mouse' || holdToScroll) stop(); }}
      onClick={event => {
        const pointerType = (event.nativeEvent as MouseEvent & { pointerType?: string }).pointerType;
        if (tapToScroll && event.detail > 0 && pointerType !== 'mouse') start();
      }}
      onClickCapture={event => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={event => { if (holdToScroll && suppressClick.current) event.preventDefault(); }}
    >
      {/* An inline-block is clipped without an ellipsis, so the text is its own clipped block
          until it scrolls. Its scrollWidth is the full text width either way. */}
      <span ref={text} className={`whitespace-nowrap ${scrolling ? 'inline-block' : 'block overflow-hidden text-ellipsis'}`}>
        {children}
      </span>
    </span>
  );
}
