import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

interface UseVirtualizationOptions {
  itemHeight: number;
  overscan?: number;
  enabled?: boolean;
}

interface VirtualItem {
  index: number;
  start: number;
  size: number;
}

export function useVirtualization<T>(
  items: T[],
  options: UseVirtualizationOptions
) {
  const { itemHeight, overscan = 5, enabled = true } = options;
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  // Calculate which items should be visible
  const visibleRange = useMemo(() => {
    if (!enabled || containerHeight === 0) {
      return {
        start: 0,
        end: items.length,
        startIndex: 0,
        endIndex: items.length - 1
      };
    }

    const startIndex = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan);
    const endIndex = Math.min(
      items.length - 1,
      Math.ceil((scrollTop + containerHeight) / itemHeight) + overscan
    );

    return {
      start: startIndex * itemHeight,
      end: endIndex * itemHeight + itemHeight,
      startIndex,
      endIndex
    };
  }, [scrollTop, containerHeight, itemHeight, items.length, overscan, enabled]);

  // Create virtual items for rendering
  const virtualItems = useMemo((): VirtualItem[] => {
    if (!enabled) {
      return items.map((_, index) => ({
        index,
        start: index * itemHeight,
        size: itemHeight
      }));
    }

    const result: VirtualItem[] = [];
    for (let i = visibleRange.startIndex; i <= visibleRange.endIndex; i++) {
      if (i < items.length) {
        result.push({
          index: i,
          start: i * itemHeight,
          size: itemHeight
        });
      }
    }
    return result;
  }, [visibleRange, itemHeight, items.length, enabled]);

  // Get visible items data
  const visibleItems = useMemo(() => {
    if (!enabled) return items;
    return virtualItems.map(virtualItem => items[virtualItem.index]);
  }, [virtualItems, items, enabled]);

  // Total height for scrollbar
  const totalHeight = items.length * itemHeight;

  // Handle scroll events with throttling for better performance
  const handleScroll = useCallback((e: Event) => {
    const target = e.target as HTMLDivElement;

    // Use requestAnimationFrame for smooth scrolling
    requestAnimationFrame(() => {
      setScrollTop(target.scrollTop);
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
    offsetY: enabled ? visibleRange.start : 0,
    isVirtualized: enabled
  };
}

// Helper component for virtualized container
export interface VirtualizedContainerProps {
  totalHeight: number;
  offsetY: number;
  children: React.ReactNode;
}

export function VirtualizedContainer({ totalHeight, offsetY, children }: VirtualizedContainerProps) {
  return (
    <div style={{ height: totalHeight, position: 'relative' }}>
      <div
        style={{
          transform: `translateY(${offsetY}px)`,
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          willChange: 'transform' // Optimize for GPU acceleration
        }}
      >
        {children}
      </div>
    </div>
  );
}