export const WEB_CHAT_DOCK_SCROLL_CLASS_NAME =
  'aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-[120] flex max-w-full overflow-x-auto p-2 pb-4';

export const WEB_CHAT_DOCK_ROW_CLASS_NAME = 'ml-auto flex min-w-max items-end gap-2';

export const restoredDockScrollLeft = (
  savedScrollLeft: number | null,
  scrollWidth: number
): number => (savedScrollLeft !== null && savedScrollLeft >= 0 ? savedScrollLeft : scrollWidth);

export function readPersistedDockScrollLeft(accountScopeKey: string | null): number | null {
  if (!accountScopeKey || typeof window === 'undefined') return null;
  try {
    const stored = window.sessionStorage.getItem('aglit:web-chat-dock-scroll-left:v2:' + accountScopeKey);
    if (stored === null) return null;
    const left = Number(stored);
    return Number.isFinite(left) && left >= 0 ? left : null;
  } catch {
    return null;
  }
}

/** Match saved card slots before their authenticated content has mounted. */
export function initialDockChatIndexes(chats: readonly { minimized?: boolean }[], accountScopeKey: string | null): number[] {
  const width = typeof window === 'undefined' ? 1024 : window.innerWidth;
  const viewportWidth = Math.max(0, width - 16);
  let end = 0;
  const slots = chats.map((chat, index) => {
    const left = end;
    end += (chat.minimized ? 280 : 360) * 0.9 + 8;
    return { index, left, right: end - 8 };
  });
  const maxLeft = Math.max(0, end - 8 - viewportWidth);
  const left = Math.min(restoredDockScrollLeft(readPersistedDockScrollLeft(accountScopeKey), maxLeft), maxLeft);
  // Visible slots first, then one card of overscan on either side.
  const visible = slots.filter(slot => slot.right > left && slot.left < left + viewportWidth);
  const nearby = slots.filter(slot => !visible.includes(slot) && slot.right > left - 330 && slot.left < left + viewportWidth + 330);
  return [...visible, ...nearby].map(slot => slot.index);
}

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
