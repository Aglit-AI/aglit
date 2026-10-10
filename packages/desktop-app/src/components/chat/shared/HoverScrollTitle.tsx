import { useCallback, useEffect, useRef, useState } from 'react';

/** Reveal only overflowing text; keep the original title available to assistive technology. */
export function HoverScrollTitle({
  children,
  className = '',
}: {
  children: string;
  className?: string;
}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | null>(null);
  const [scrolling, setScrolling] = useState(false);
  const stop = useCallback(() => {
    animation.current?.cancel();
    animation.current = null;
    setScrolling(false);
  }, []);
  useEffect(() => {
    stop();
    return () => animation.current?.cancel();
  }, [children, stop]);
  const start = () => {
    if (!viewport.current || !text.current || animation.current) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const overflow = text.current.scrollWidth - viewport.current.clientWidth;
    if (overflow <= 1 || typeof text.current.animate !== 'function') return;
    setScrolling(true);
    animation.current = text.current.animate(
      [
        { transform: 'translateX(0)', offset: 0 },
        { transform: 'translateX(0)', offset: 0.1 },
        { transform: `translateX(-${overflow}px)`, offset: 0.8 },
        { transform: `translateX(-${overflow}px)`, offset: 1 },
      ],
      { duration: Math.max(3500, (overflow / 30) * 1000), iterations: Infinity },
    );
  };
  return (
    <span
      ref={viewport}
      className={`block min-w-0 overflow-hidden whitespace-nowrap ${className}`}
      style={
        {
          textOverflow: scrolling ? 'clip' : 'ellipsis',
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties
      }
      title={children}
      onMouseEnter={start}
      onMouseLeave={stop}
      onFocus={start}
      onBlur={stop}
    >
      <span ref={text} className="inline-block whitespace-nowrap">
        {children}
      </span>
    </span>
  );
}
