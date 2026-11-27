import { type RefObject, useLayoutEffect } from 'react';

/** Root CSS variable the floating mini-chat dock uses as its right edge. */
export const EXPANDED_CHAT_DOCK_INSET_VARIABLE = '--aglit-chat-dock-right-inset';

/**
 * While a chat is expanded in the side panel, end the mini-chat dock at the
 * panel's left edge so the windowed chats never cover the focused conversation.
 */
export function useExpandedChatDockInset(
  panelRef: RefObject<HTMLElement | null>,
  active: boolean
): void {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const clear = () => root.style.removeProperty(EXPANDED_CHAT_DOCK_INSET_VARIABLE);
    const panel = panelRef.current;
    if (!active || !panel) {
      clear();
      return;
    }

    let frame: number | null = null;
    const measure = () => {
      frame = null;
      const { left, width } = panel.getBoundingClientRect();
      const inset = Math.min(window.innerWidth, Math.ceil(window.innerWidth - left));
      if (width <= 0 || inset <= 0) {
        clear();
        return;
      }
      root.style.setProperty(EXPANDED_CHAT_DOCK_INSET_VARIABLE, `${inset}px`);
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(measure);
    };

    measure();
    // Width drags resize the panel; the slide-in moves it by transform only.
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resizeObserver?.observe(panel);
    window.addEventListener('resize', schedule);
    panel.addEventListener('transitionend', schedule);

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', schedule);
      panel.removeEventListener('transitionend', schedule);
      clear();
    };
  }, [active, panelRef]);
}
