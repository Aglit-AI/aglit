export const WEB_CHAT_DOCK_SCROLL_CLASS_NAME =
  'aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-[120] flex max-w-full overflow-x-auto p-2';

export const WEB_CHAT_DOCK_ROW_CLASS_NAME = 'ml-auto flex min-w-max items-end gap-2';

export const restoredDockScrollLeft = (
  savedScrollLeft: number | null,
  scrollWidth: number
): number => (savedScrollLeft && savedScrollLeft > 0 ? savedScrollLeft : scrollWidth);

type ChatCardRange = { visible: boolean; prefetch: boolean };

export function createChatDockViewport(isDocumentVisible: () => boolean) {
  const cards = new Map<Element, {
    canPrefetch: boolean;
    range: ChatCardRange;
    publish: (range: ChatCardRange) => void;
  }>();
  const visibleCards = new Set<Element>();
  const scrollListeners = new Set<() => void>();
  let scrolling = false;
  let observer: IntersectionObserver | null = null;
  let direction: -1 | 1 = -1;

  const publishRanges = () => {
    let nextCard: Element | undefined;
    const row = visibleCards.values().next().value?.parentElement;
    if (row) {
      const ordered = Array.from(row.children);
      const visibleIndices = ordered.flatMap((card, index) => visibleCards.has(card) ? [index] : []);
      const nearest = (step: -1 | 1) => {
        const edge = step === 1 ? visibleIndices.at(-1) : visibleIndices[0];
        if (edge === undefined) return undefined;
        for (let i = edge + step; i >= 0 && i < ordered.length; i += step) {
          if (cards.get(ordered[i])?.canPrefetch) return ordered[i];
        }
      };
      nextCard = nearest(direction) ?? nearest(direction === 1 ? -1 : 1);
    }
    for (const [card, entry] of cards) {
      const visible = visibleCards.has(card);
      const prefetch = card === nextCard;
      if (entry.range.visible === visible && entry.range.prefetch === prefetch) continue;
      entry.range = { visible, prefetch };
      entry.publish(entry.range);
    }
  };

  return {
    subscribeScroll(listener: () => void) {
      scrollListeners.add(listener);
      return () => { scrollListeners.delete(listener); };
    },
    isScrolling: () => scrolling,
    setScrolling(next: boolean) {
      if (scrolling === next) return;
      scrolling = next;
      scrollListeners.forEach(listener => listener());
    },
    observe(root: HTMLElement | null, card: HTMLElement, canPrefetch: boolean, publish: (range: ChatCardRange) => void) {
      if (typeof IntersectionObserver === 'undefined') {
        publish({ visible: true, prefetch: false });
        return () => {};
      }
      if (!observer) {
        observer = new IntersectionObserver(entries => {
          if (!isDocumentVisible()) return;
          for (const entry of entries) {
            if (!cards.has(entry.target)) continue;
            if (entry.intersectionRatio >= 0.01) visibleCards.add(entry.target);
            else visibleCards.delete(entry.target);
          }
          publishRanges();
        }, { root, threshold: 0.01 });
      }
      cards.set(card, { canPrefetch, range: { visible: false, prefetch: false }, publish });
      observer.observe(card);
      return () => {
        observer?.unobserve(card);
        cards.delete(card);
        visibleCards.delete(card);
        if (cards.size === 0) {
          observer?.disconnect();
          observer = null;
        }
      };
    },
    setDirection(next: -1 | 1) {
      if (direction === next) return;
      direction = next;
      publishRanges();
    },
    refresh() {
      // A tab returning from the background may have ignored intersection entries.
      for (const card of cards.keys()) {
        observer?.unobserve(card);
        observer?.observe(card);
      }
    },
  };
}
