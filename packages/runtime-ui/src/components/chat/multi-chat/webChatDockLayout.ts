export const WEB_CHAT_DOCK_SCROLL_CLASS_NAME =
  'aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-[120] flex max-w-full overflow-x-auto p-2 pb-4';

export const WEB_CHAT_DOCK_ROW_CLASS_NAME = 'ml-auto flex min-w-max items-end gap-2';

export const restoredDockScrollLeft = (
  savedScrollLeft: number | null,
  scrollWidth: number
): number => (savedScrollLeft && savedScrollLeft > 0 ? savedScrollLeft : scrollWidth);

// Include roughly one expanded card on either side so its body mounts before it comes into view.
export function createChatDockViewport(isDocumentVisible: () => boolean) {
  const cards = new Map<Element, (visible: boolean) => void>();
  let observer: IntersectionObserver | null = null;

  return {
    observe(root: HTMLElement | null, card: HTMLElement, publish: (visible: boolean) => void) {
      if (typeof IntersectionObserver === 'undefined') {
        publish(true);
        return () => {};
      }
      if (!observer) {
        observer = new IntersectionObserver(entries => {
          if (!isDocumentVisible()) return;
          for (const entry of entries) {
            cards.get(entry.target)?.(entry.intersectionRatio >= 0.01);
          }
        }, { root, rootMargin: '0px 330px', threshold: 0.01 });
      }
      cards.set(card, publish);
      observer.observe(card);
      return () => {
        observer?.unobserve(card);
        cards.delete(card);
        if (cards.size === 0) {
          observer?.disconnect();
          observer = null;
        }
      };
    },
    refresh() {
      for (const card of cards.keys()) {
        observer?.unobserve(card);
        observer?.observe(card);
      }
    },
  };
}
