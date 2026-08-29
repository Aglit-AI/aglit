export const MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH = 720;
export const MOBILE_LAYOUT_MAX_VIEWPORT_HEIGHT = 560;

export const MIN_FLOATING_CHAT_VIEWPORT_WIDTH = MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH + 1;
export const MIN_FLOATING_CHAT_VIEWPORT_HEIGHT = MOBILE_LAYOUT_MAX_VIEWPORT_HEIGHT + 1;

type ViewportDimensions = Pick<Window, 'innerWidth' | 'innerHeight'>;

export const isFloatingChatViewport = (viewport: ViewportDimensions): boolean =>
  viewport.innerWidth >= MIN_FLOATING_CHAT_VIEWPORT_WIDTH &&
  viewport.innerHeight >= MIN_FLOATING_CHAT_VIEWPORT_HEIGHT;
