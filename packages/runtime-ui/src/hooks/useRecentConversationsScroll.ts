import { useCallback, useEffect, useState } from 'react';

// Keep unopened recents and the panel on the same cacheable request size.
export const RECENT_CONVERSATIONS_PAGE_SIZE = 50;

/** Follow the actual list node, including replacement after leaving search. */
export function useRecentConversationsScroll(
  enabled: boolean,
  onLoadMore: (userScrolled?: boolean) => void,
  revision: number
) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const listRef = useCallback((node: HTMLDivElement | null) => setElement(node), []);

  useEffect(() => {
    if (!enabled || !element) return;
    const check = (userScrolled = false) => {
      const { scrollTop, scrollHeight, clientHeight } = element;
      if (clientHeight <= 0) return;
      // Fetch well before the user reaches the end, including offscreen rows.
      if (scrollHeight - scrollTop - clientHeight <= Math.max(800, clientHeight * 2)) {
        onLoadMore(userScrolled);
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => check(true), 80);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    const frame = requestAnimationFrame(() => check());
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => check());
    observer?.observe(element);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer?.disconnect();
      element.removeEventListener('scroll', onScroll);
    };
  }, [element, enabled, onLoadMore, revision]);

  return listRef;
}
