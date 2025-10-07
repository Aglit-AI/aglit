import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

interface UseVirtualizationOptions {
  itemHeight: number;
  overscan?: number;
  enabled?: boolean;
  itemGap?: number;
}

interface VirtualItem {
  index: number;
  start: number;
  size: number;
}

export function useVirtualization<T>(items: T[], options: UseVirtualizationOptions) {
  const { itemHeight, overscan = 5, enabled = true, itemGap = 0 } = options;
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<number | null>(null);

  const itemStride = itemHeight + itemGap;

  // Calculate which items should be visible
  const visibleRange = useMemo(() => {
    if (!enabled || containerHeight === 0) {
      return {
        start: 0,
        end: items.length,
        startIndex: 0,
        endIndex: items.length - 1,
      };
    }

    const startIndex = Math.max(0, Math.floor(scrollTop / itemStride) - overscan);
    const endIndex = Math.min(
      items.length - 1,
      Math.ceil((scrollTop + containerHeight) / itemStride) + overscan
    );

    return {
      start: startIndex * itemStride,
      end: endIndex * itemStride + itemHeight,
      startIndex,
      endIndex,
    };
  }, [scrollTop, containerHeight, itemStride, itemHeight, items.length, overscan, enabled]);

  // Create virtual items for rendering
  const virtualItems = useMemo((): VirtualItem[] => {
    if (!enabled) {
      return items.map((_, index) => ({
        index,
        start: index * itemHeight,
        size: itemHeight,
      }));
    }

    const result: VirtualItem[] = [];
    for (let i = visibleRange.startIndex; i <= visibleRange.endIndex; i++) {
      if (i < items.length) {
        result.push({
          index: i,
          start: i * itemStride,
          size: itemHeight,
        });
      }
    }
    return result;
  }, [visibleRange, itemStride, itemHeight, items.length, enabled]);

  // Get visible items data
  const visibleItems = useMemo(() => {
    if (!enabled) return items;
    return virtualItems.map(virtualItem => items[virtualItem.index]);
  }, [virtualItems, items, enabled]);

  // Total height for scrollbar
  const totalHeight =
    items.length === 0 ? 0 : items.length * itemHeight + (items.length - 1) * itemGap;

  // Handle scroll events with throttling for better performance
  const handleScroll = useCallback((e: Event) => {
    const target = e.target as HTMLDivElement;

    // Use requestAnimationFrame for smooth scrolling
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current);
    }
    scrollFrameRef.current = requestAnimationFrame(() => {
      setScrollTop(target.scrollTop);
      scrollFrameRef.current = null;
    });
  }, []);

  // Handle container resize
  const handleResize = useCallback(() => {
    if (containerRef.current) {
      setContainerHeight(containerRef.current.clientHeight);
    }
  }, []);

  // Set up scroll listener
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [handleScroll, enabled]);

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current);
      }
    };
  }, []);

  // Set up resize observer
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    // Initial size calculation
    handleResize();

    return () => resizeObserver.disconnect();
  }, [handleResize, enabled]);

  return {
    containerRef,
    virtualItems,
    visibleItems,
    totalHeight,
    beforeHeight: enabled ? Math.max(0, Math.round(visibleRange.start)) : 0,
    afterHeight:
      enabled && virtualItems.length > 0
        ? Math.max(
            0,
            Math.round(
              totalHeight -
                (virtualItems[virtualItems.length - 1].start +
                  virtualItems[virtualItems.length - 1].size)
            )
          )
        : 0,
    isVirtualized: enabled,
  };
}

// Helper component for virtualized container
export interface VirtualizedContainerProps {
  beforeHeight: number;
  afterHeight: number;
  children: React.ReactNode;
}

export function VirtualizedContainer({
  beforeHeight,
  afterHeight,
  children,
}: VirtualizedContainerProps) {
  return (
    <div
      style={{
        paddingTop: beforeHeight,
        paddingBottom: afterHeight,
        boxSizing: 'border-box',
      }}
    >
      {children}
    </div>
  );
}

// Horizontal virtualization hook for horizontal scrolling lists
interface UseHorizontalVirtualizationOptions {
  itemWidth: number;
  overscan?: number;
  enabled?: boolean;
  itemGap?: number;
}

export function useHorizontalVirtualization<T>(
  items: T[],
  options: UseHorizontalVirtualizationOptions
) {
  const { itemWidth, overscan = 3, enabled = true, itemGap = 0 } = options;
  const [scrollLeft, setScrollLeft] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<number | null>(null);

  const itemStride = itemWidth + itemGap;

  // Calculate which items should be visible
  const visibleRange = useMemo(() => {
    if (!enabled || containerWidth === 0) {
      return {
        start: 0,
        end: items.length,
        startIndex: 0,
        endIndex: items.length - 1,
      };
    }

    const startIndex = Math.max(0, Math.floor(scrollLeft / itemStride) - overscan);
    const endIndex = Math.min(
      items.length - 1,
      Math.ceil((scrollLeft + containerWidth) / itemStride) + overscan
    );

    return {
      start: startIndex * itemStride,
      end: endIndex * itemStride + itemWidth,
      startIndex,
      endIndex,
    };
  }, [scrollLeft, containerWidth, itemStride, itemWidth, items.length, overscan, enabled]);

  // Create virtual items for rendering
  const virtualItems = useMemo((): VirtualItem[] => {
    if (!enabled) {
      return items.map((_, index) => ({
        index,
        start: index * itemWidth,
        size: itemWidth,
      }));
    }

    const result: VirtualItem[] = [];
    for (let i = visibleRange.startIndex; i <= visibleRange.endIndex; i++) {
      if (i < items.length) {
        result.push({
          index: i,
          start: i * itemStride,
          size: itemWidth,
        });
      }
    }
    return result;
  }, [visibleRange, itemStride, itemWidth, items.length, enabled]);

  // Total width for scrollbar
  const totalWidth =
    items.length === 0 ? 0 : items.length * itemWidth + (items.length - 1) * itemGap;

  // Handle scroll events with throttling for better performance
  const handleScroll = useCallback((e: Event) => {
    const target = e.target as HTMLDivElement;

    // Use requestAnimationFrame for smooth scrolling
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current);
    }
    scrollFrameRef.current = requestAnimationFrame(() => {
      setScrollLeft(target.scrollLeft);
      scrollFrameRef.current = null;
    });
  }, []);

  // Handle container resize
  const handleResize = useCallback(() => {
    if (containerRef.current) {
      setContainerWidth(containerRef.current.clientWidth);
    }
  }, []);

  // Set up scroll listener
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [handleScroll, enabled]);

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current);
      }
    };
  }, []);

  // Set up resize observer
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    // Initial size calculation
    handleResize();

    return () => resizeObserver.disconnect();
  }, [handleResize, enabled]);

  return {
    containerRef,
    virtualItems,
    totalWidth,
    beforeWidth: enabled ? Math.max(0, Math.round(visibleRange.start)) : 0,
    afterWidth:
      enabled && virtualItems.length > 0
        ? Math.max(
            0,
            Math.round(
              totalWidth -
                (virtualItems[virtualItems.length - 1].start +
                  virtualItems[virtualItems.length - 1].size)
            )
          )
        : 0,
    isVirtualized: enabled,
  };
}

// Helper component for horizontal virtualized container
export interface HorizontalVirtualizedContainerProps {
  beforeWidth: number;
  afterWidth: number;
  children: React.ReactNode;
}

export function HorizontalVirtualizedContainer({
  beforeWidth,
  afterWidth,
  children,
}: HorizontalVirtualizedContainerProps) {
  return (
    <div
      style={{
        paddingLeft: beforeWidth,
        paddingRight: afterWidth,
        boxSizing: 'border-box',
        display: 'flex',
        height: '100%',
      }}
    >
      {children}
    </div>
  );
}
