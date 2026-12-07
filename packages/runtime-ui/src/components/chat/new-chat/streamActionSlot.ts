import { useSyncExternalStore } from 'react';

/** Dark action button over the desktop stream, shared by every button in that group. */
export const STREAM_ACTION_CLASS =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-black/60 px-2.5 text-xs font-medium text-white transition hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:opacity-60';

// The stream's chat-action group exposes one slot so stream controls (Annotate) join the
// same group instead of drawing their own buttons over the picture.
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();
export const setStreamActionSlot = (element: HTMLElement | null): void => {
  if (slot === element) return;
  slot = element;
  listeners.forEach(listener => listener());
};
export const useStreamActionSlot = (): HTMLElement | null => useSyncExternalStore(
  listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  () => slot,
  () => null,
);
