import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

export function HorizontalScrollbar({
  target,
  label,
  onScrollIntent,
}: {
  target: RefObject<HTMLElement | null>;
  label: string;
  onScrollIntent?: () => void;
}) {
  const barRef = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState({ left: 0, max: 0, thumbWidth: 24 });

  useEffect(() => {
    const viewport = target.current;
    const bar = barRef.current;
    if (!viewport || !bar) return;

    const syncPosition = () => {
      const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const left = Math.max(0, Math.min(max, Math.round(viewport.scrollLeft)));
      const thumbWidth = Math.max(24, Math.round(bar.clientWidth * viewport.clientWidth / (viewport.scrollWidth || 1)));
      setPosition(current => current.left === left && current.max === max && current.thumbWidth === thumbWidth
        ? current
        : { left, max, thumbWidth });
    };
    const observer = new ResizeObserver(syncPosition);
    observer.observe(viewport);
    observer.observe(bar);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    viewport.addEventListener('scroll', syncPosition, { passive: true });
    syncPosition();
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', syncPosition);
    };
  }, [target]);

  return (
    <input
      ref={barRef}
      className="aglit-horizontal-scrollbar"
      type="range"
      aria-label={label}
      min={0}
      max={position.max}
      value={position.left}
      disabled={position.max === 0}
      style={{ '--aglit-scroll-thumb-width': `${position.thumbWidth}px` } as CSSProperties}
      onChange={event => {
        if (!target.current) return;
        const left = event.currentTarget.valueAsNumber;
        onScrollIntent?.();
        target.current.scrollLeft = left;
        setPosition(current => ({ ...current, left }));
      }}
    />
  );
}
