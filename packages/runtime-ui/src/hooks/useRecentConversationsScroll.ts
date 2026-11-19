import { useCallback, useEffect, useState } from 'react';

export { RECENT_CONVERSATIONS_PAGE_SIZE } from '../constants/sessionHistoryPagination';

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
      // Fill a list that fits inside its viewport, or load the next page at
      // the end. scrollTop may be fractional even when the list is at the end.
      if (scrollHeight - clientHeight <= Math.ceil(scrollTop)) {
        onLoadMore(userScrolled);
      }
    };
    const onScroll = () => check(true);
    element.addEventListener('scroll', onScroll, { passive: true });
    const frame = requestAnimationFrame(() => check());
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => check());
    observer?.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      element.removeEventListener('scroll', onScroll);
    };
  }, [element, enabled, onLoadMore, revision]);

  return listRef;
}
