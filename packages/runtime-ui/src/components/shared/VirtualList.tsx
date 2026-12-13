import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

type Props<T> = {
  items: readonly T[];
  itemKey: (item: T) => string;
  children: (item: T, index: number) => ReactNode;
  estimatedHeight: number;
  renderFirstWindow?: boolean;
  gap?: number;
  className?: string;
  minColumnWidth?: number;
  maxColumns?: number;
};

const overscan = 600;
const clips = /^(auto|scroll|hidden|clip|overlay)$/;

/** Window variable-height rows within the page and every nested clipping container. */
export function VirtualList<T>({ items, itemKey, children, estimatedHeight, renderFirstWindow = false, gap = 0, className, minColumnWidth, maxColumns = 3 }: Props<T>) {
  const root = useRef<HTMLDivElement>(null);
  const sizes = useRef(new Map<string, number>());
  const rowObserver = useRef<ResizeObserver>(null);
  const [viewport, setViewport] = useState({ top: 0, bottom: 0, width: 0, measured: false });
  const [measurement, measure] = useState(0);
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  const [draggedRow, setDraggedRow] = useState<string | null>(null);
  const columns = minColumnWidth ? Math.max(1, Math.min(maxColumns, Math.floor(viewport.width / minColumnWidth))) : 1;
  const rows = useMemo(() => Array.from({ length: Math.ceil(items.length / columns) }, (_, index) => items.slice(index * columns, (index + 1) * columns)), [items, columns]);
  const keys = useMemo(() => rows.map(row => JSON.stringify(row.map(itemKey))), [rows, itemKey]);
  const offsets = useMemo(() => {
    const next = [0];
    for (const key of keys) next.push(next[next.length - 1] + (sizes.current.get(key) ?? estimatedHeight) + gap);
    return next;
  }, [keys, estimatedHeight, gap, measurement]);

  const visibleRows = new Set<number>();
  // A sliding picker can mount outside its clip before its first intersection.
  // Render one overscan band until we can measure it, then use normal windowing.
  const bottom = renderFirstWindow && !viewport.measured ? overscan : viewport.bottom;
  if (bottom > viewport.top) {
    let lower = 0;
    let upper = rows.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (offsets[middle + 1] <= viewport.top) lower = middle + 1;
      else upper = middle;
    }
    for (let index = lower; index < rows.length && offsets[index] < bottom; index++) visibleRows.add(index);
  }
  // Keep the active control and native drag source mounted as the user scrolls.
  for (const key of [focusedRow, draggedRow]) {
    if (key === null) continue;
    const index = keys.indexOf(key);
    if (index !== -1) visibleRows.add(index);
  }
  const mountedRows = [...visibleRows].sort((a, b) => a - b);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const ancestors: Array<{ element: HTMLElement; style: CSSStyleDeclaration }> = [];
    for (let parent = element.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
      ancestors.push({ element: parent, style: getComputedStyle(parent) });
    }
    const visualViewport = window.visualViewport;
    let frame = 0;
    const update = () => {
      frame = 0;
      const bounds = element.getBoundingClientRect();
      let left = visualViewport?.offsetLeft ?? 0;
      let right = left + (visualViewport?.width ?? document.documentElement.clientWidth);
      let top = visualViewport?.offsetTop ?? 0;
      let bottom = top + (visualViewport?.height ?? document.documentElement.clientHeight);
      for (const { element: parent, style } of ancestors) {
        const clipX = clips.test(style.overflowX);
        const clipY = clips.test(style.overflowY);
        if (!clipX && !clipY) continue;
        const rect = parent.getBoundingClientRect();
        if (clipX) {
          const edge = rect.left + parent.clientLeft;
          left = Math.max(left, edge);
          right = Math.min(right, edge + parent.clientWidth);
        }
        if (clipY) {
          const edge = rect.top + parent.clientTop;
          top = Math.max(top, edge);
          bottom = Math.min(bottom, edge + parent.clientHeight);
        }
      }
      const width = element.clientWidth;
      const visible = width > 0 && right > left && bounds.right > left && bounds.left < right && bottom > top &&
        (element.checkVisibility?.() ?? true);
      const start = visible ? Math.floor(top - bounds.top - overscan) : 0;
      const end = visible ? Math.ceil(bottom - bounds.top + overscan) : 0;
      setViewport(previous => previous.top === start && previous.bottom === end && previous.width === width
        ? previous : { top: start, bottom: end, width, measured: previous.measured || visible });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const onScroll = (event: Event) => {
      if (event.target === document || event.target instanceof Element && event.target.contains(element)) schedule();
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    for (const { element: parent, style } of ancestors) {
      if (clips.test(style.overflowX) || clips.test(style.overflowY)) resize.observe(parent);
    }
    // Observe against the window so the browser also signals moves through nested clips.
    const intersection = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(schedule);
    intersection?.observe(element);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    visualViewport?.addEventListener('resize', schedule);
    visualViewport?.addEventListener('scroll', schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection?.disconnect();
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', schedule);
      visualViewport?.removeEventListener('resize', schedule);
      visualViewport?.removeEventListener('scroll', schedule);
    };
  }, []);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(entries => {
      let changed = false;
      if (width !== element.clientWidth) {
        width = element.clientWidth;
        sizes.current.clear();
        changed = true;
      }
      for (const entry of entries) {
        const row = entry.target as HTMLElement;
        const key = row.dataset.virtualKey;
        const height = (entry.borderBoxSize?.[0]?.blockSize ?? row.offsetHeight) - gap;
        if (key && height > 0 && sizes.current.get(key) !== height) {
          sizes.current.set(key, height);
          changed = true;
        }
      }
      if (changed) measure(value => value + 1);
    });
    rowObserver.current = observer;
    for (const row of element.children) {
      if (row.hasAttribute('data-virtual-key')) observer.observe(row);
    }
    return () => {
      observer.disconnect();
      rowObserver.current = null;
    };
  }, [gap]);

  const observeRow = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    rowObserver.current?.observe(row);
    return () => rowObserver.current?.unobserve(row);
  }, []);

  const spacer = (height: number) => height > 0 && <div aria-hidden="true" style={{ height, overflowAnchor: 'none' }} />;
  return <div ref={root} className={className} data-virtual-count={items.length}>
    {mountedRows.map((index, position) => {
      const key = keys[index];
      const before = offsets[(mountedRows[position - 1] ?? -1) + 1];
      return <Fragment key={key}>
        {spacer(offsets[index] - before)}
        <div ref={observeRow} data-virtual-key={key} style={{ paddingBottom: gap }}
          onFocusCapture={() => setFocusedRow(key)} onBlurCapture={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocusedRow(null);
          }} onDragStartCapture={() => setDraggedRow(key)} onDragEndCapture={() => setDraggedRow(null)}>
          <div style={columns > 1 ? { display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap } : undefined}>
            {rows[index].map((item, column) => <div key={itemKey(item)}>{children(item, index * columns + column)}</div>)}
          </div>
        </div>
      </Fragment>;
    })}
    {spacer(offsets[rows.length] - offsets[(mountedRows.at(-1) ?? -1) + 1])}
  </div>;
}
