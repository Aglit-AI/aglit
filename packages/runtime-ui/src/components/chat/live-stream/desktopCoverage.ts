import { create } from 'zustand';

// Count mounted, visible cards only. Saved dock entries can be offscreen,
// hidden by a filter, or retained while minimized.
export const useDesktopCoverage = create<number>(() => 0);

export function observeDesktopCoverage(card: HTMLElement) {
  let visible = false;
  const update = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    useDesktopCoverage.setState(count => count + (next ? 1 : -1));
  };
  // The dock preloads a card beyond each edge. Only actual overlap should pause video.
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      update(entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0);
    }
  }, { threshold: [0, 0.001] });
  if (observer) observer.observe(card);
  else update(true);
  return () => {
    // Discard queued intersections before releasing this card's share of the count.
    observer?.takeRecords();
    observer?.disconnect();
    update(false);
  };
}
