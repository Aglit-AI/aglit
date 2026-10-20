import { detectMobileEmbed } from '../utils/mobileEmbed';

export const MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH = 720;
export const MOBILE_LAYOUT_MAX_VIEWPORT_HEIGHT = 560;

export const MIN_FLOATING_CHAT_VIEWPORT_WIDTH = MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH + 1;
// A short desktop window still has room for the dock's viewport-relative cards.
// Treating every height below the mobile breakpoint as mobile hid all open chats
// after an employee switch in a 1024x464 browser window.
export const MIN_FLOATING_CHAT_VIEWPORT_HEIGHT = 320;

type ViewportDimensions = Pick<Window, 'innerWidth' | 'innerHeight'>;

// Native phones and tablets keep a single full-page composer in either orientation.
export const isFloatingChatViewport = (viewport: ViewportDimensions): boolean =>
  !detectMobileEmbed() &&
  viewport.innerWidth >= MIN_FLOATING_CHAT_VIEWPORT_WIDTH &&
  viewport.innerHeight >= MIN_FLOATING_CHAT_VIEWPORT_HEIGHT;
