import { useCallback, useEffect, useRef, useState } from 'react';

interface UseInfiniteScrollOptions {
  itemsPerPage?: number;
  threshold?: number;
  enabled?: boolean;
}

export function useInfiniteScroll<T>(
  items: T[],
  options: UseInfiniteScrollOptions = {}
) {
  const { itemsPerPage = 50, threshold = 200, enabled = true } = options;
  const [visibleCount, setVisibleCount] = useState(itemsPerPage);
  const containerRef = useRef<HTMLDivElement>(null);

  const visibleItems = enabled ? items.slice(0, visibleCount) : items;
  const hasMoreItems = enabled && visibleCount < items.length;

  const loadMore = useCallback(() => {
    if (hasMoreItems) {
      setVisibleCount(prev => Math.min(prev + itemsPerPage, items.length));
    }
  }, [hasMoreItems, itemsPerPage, items.length]);

  const handleScroll = useCallback(() => {
    if (!enabled || !containerRef.current || !hasMoreItems) return;

    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    const remainingDistance = scrollHeight - scrollTop - clientHeight;

    if (remainingDistance <= threshold) {
      loadMore();
    }
  }, [hasMoreItems, loadMore, threshold]);

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  // Reset visible count when items change (search/filter)
  useEffect(() => {
    setVisibleCount(itemsPerPage);
  }, [items.length, itemsPerPage]);

  return {
    visibleItems,
    hasMoreItems,
    containerRef,
    loadMore,
  };
}