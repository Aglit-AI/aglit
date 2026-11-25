import { useEffect, useState } from 'react';

import { useDocumentVisibility } from './useDocumentVisibility';

const cardSelector = (sessionId: string): string =>
  `[data-chat-session-id="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(sessionId) : sessionId.replace(/["\\]/g, '\\$&')}"]`;

/**
 * Whether the person can currently see the chat that owns this session.
 *
 * A dock card marks its element with `data-chat-session-id`. A card scrolled out of the
 * horizontal dock, or any chat in a hidden tab, is not on screen. A chat that is not a
 * dock card (the full-page chat, a dialog) has no such element and counts as on screen
 * while the tab is visible. Minimised dock cards do not mount their chat at all.
 *
 * Callers use this to stop reading from a device for chats nobody is looking at; it
 * never decides what is rendered.
 */
export function useChatCardOnScreen(sessionId: string | null | undefined): boolean {
  const documentVisible = useDocumentVisibility();
  // Unknown until the card has been measured, so an off-screen card never reads first.
  const [cardInView, setCardInView] = useState<boolean | null>(null);
  useEffect(() => {
    if (!sessionId || typeof document === 'undefined' || typeof IntersectionObserver === 'undefined') {
      setCardInView(true);
      return;
    }
    const card = document.querySelector(cardSelector(sessionId));
    if (!card) {
      setCardInView(true);
      return;
    }
    const rect = card.getBoundingClientRect();
    setCardInView(
      rect.width > 0 && rect.height > 0 &&
      rect.right > 0 && rect.left < window.innerWidth &&
      rect.bottom > 0 && rect.top < window.innerHeight
    );
    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[entries.length - 1];
        if (entry) setCardInView(entry.isIntersecting);
      },
      { threshold: 0.01 }
    );
    observer.observe(card);
    return () => observer.disconnect();
  }, [sessionId]);
  return documentVisible && cardInView === true;
}
