import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

type Props<T> = {
  items: readonly T[];
  itemKey: (item: T) => string;
  children: (item: T, index: number) => ReactNode;
  estimatedHeight: number;
  gap?: number;
  className?: string;
  minColumnWidth?: number;
  maxColumns?: number;
};

/** Window variable-height rows inside their existing scroll container. */
export function VirtualList<T>({ items, itemKey, children, estimatedHeight, gap = 0, className, minColumnWidth, maxColumns = 3 }: Props<T>) {
  const root = useRef<HTMLDivElement>(null);
  const sizes = useRef(new Map<string, number>());
  const [viewport, setViewport] = useState({ top: 0, height: 800, width: 0 });
  const [measurement, measure] = useState(0);
  const columns = minColumnWidth ? Math.max(1, Math.min(maxColumns, Math.floor(viewport.width / minColumnWidth))) : 1;
  const rows = useMemo(() => Array.from({ length: Math.ceil(items.length / columns) }, (_, index) => items.slice(index * columns, (index + 1) * columns)), [items, columns]);
  const keys = useMemo(() => rows.map(row => JSON.stringify(row.map(itemKey))), [rows, itemKey]);
  const offsets = useMemo(() => {
    const next = [0];
    for (const key of keys) next.push(next[next.length - 1] + (sizes.current.get(key) ?? estimatedHeight) + gap);
    return next;
  }, [keys, estimatedHeight, gap, measurement]);
  const overscan = 600;
  let lower = 0;
  let upper = rows.length;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (offsets[middle + 1] < viewport.top - overscan) lower = middle + 1;
    else upper = middle;
  }
  const start = lower;
  let end = start;
  while (end < rows.length && offsets[end] < viewport.top + viewport.height + overscan) end++;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    let parent = element.parentElement;
    while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
    const scrollElement = parent ?? document.documentElement;
    const target = parent ?? window;
    let frame = 0;
    let width = element.clientWidth;
    const update = () => {
      frame = 0;
      const bounds = element.getBoundingClientRect();
      const parentBounds = parent?.getBoundingClientRect();
      const top = Math.round((parentBounds?.top ?? 0) - bounds.top);
      const height = parent?.clientHeight ?? window.innerHeight;
      const width = element.clientWidth;
      setViewport(previous => previous.top === top && previous.height === height && previous.width === width ? previous : { top, height, width });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(entries => {
      let changed = false;
      if (element.clientWidth !== width) {
        width = element.clientWidth;
        sizes.current.clear();
        changed = true;
      }
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.virtualKey;
        if (!key) continue;
        const height = entry.target.getBoundingClientRect().height - gap;
        if (height > 0 && sizes.current.get(key) !== height) {
          sizes.current.set(key, height);
          changed = true;
        }
      }
      if (changed) measure(value => value + 1);
      schedule();
    });
    observer.observe(element);
    observer.observe(scrollElement);
    for (const row of element.querySelectorAll('[data-virtual-key]')) observer.observe(row);
    target.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      target.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [start, end, items, estimatedHeight, gap, columns]);

  return <div ref={root} className={className} data-virtual-count={items.length}>
    <div aria-hidden="true" style={{ height: offsets[start], overflowAnchor: 'none' }} />
    {rows.slice(start, end).map((row, offset) => <div key={keys[start + offset]}
      data-virtual-key={keys[start + offset]} style={{ paddingBottom: gap }}>
      <div style={columns > 1 ? { display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap } : undefined}>
        {row.map((item, index) => <div key={itemKey(item)}>{children(item, (start + offset) * columns + index)}</div>)}
      </div>
    </div>)}
    <div aria-hidden="true" style={{ height: Math.max(0, offsets[rows.length] - offsets[end]), overflowAnchor: 'none' }} />
  </div>;
}
