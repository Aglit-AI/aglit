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
  // A task banner can remount as an approval card leaves the timeline. Do
  // not synchronously publish visibility back into that same React commit.
  const [visibleSession, setVisibleSession] = useState<string | null>(null);
  const canObserve = typeof document !== 'undefined' && typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!sessionId || !canObserve) return;
    const card = document.querySelector(cardSelector(sessionId));
    if (!card) {
      // Full-page chats have no dock card. Cancel this measurement if the
      // banner is replaced before the browser paints it.
      const frame = window.requestAnimationFrame(() => setVisibleSession(sessionId));
      return () => window.cancelAnimationFrame(frame);
    }
    // IntersectionObserver supplies an initial measurement as well as changes.
    // Ignore queued callbacks for a previous session after a handoff.
    let active = true;
    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[entries.length - 1];
        if (active && entry) setVisibleSession(entry.isIntersecting ? sessionId : null);
      },
      { threshold: 0.01 }
    );
    observer.observe(card);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [sessionId, canObserve]);
  return documentVisible && (!sessionId || !canObserve || visibleSession === sessionId);
}
