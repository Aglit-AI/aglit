export const WEB_CHAT_DOCK_SCROLL_CLASS_NAME =
  'aglit-web-chat-dock pointer-events-none fixed inset-x-0 bottom-0 z-[120] flex max-w-full overflow-x-auto p-2';

export const WEB_CHAT_DOCK_ROW_CLASS_NAME = 'ml-auto flex min-w-max items-end gap-2';

export const restoredDockScrollLeft = (
  savedScrollLeft: number | null,
  scrollWidth: number
): number => (savedScrollLeft && savedScrollLeft > 0 ? savedScrollLeft : scrollWidth);
