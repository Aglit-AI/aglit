import { detectMobileEmbed } from '../utils/mobileEmbed';

export const MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH = 720;

export const MIN_FLOATING_CHAT_VIEWPORT_WIDTH = MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH + 1;
// A short desktop window still has room for the dock's viewport-relative cards.
// Treating every height below the mobile breakpoint as mobile hid all open chats
// after an employee switch in a 1024x464 browser window.
export const MIN_FLOATING_CHAT_VIEWPORT_HEIGHT = 320;

type ViewportDimensions = Pick<Window, 'innerWidth' | 'innerHeight'>;

// Native phones and tablets keep a single full-page composer in either orientation.
export const isMobileLayoutViewport = (viewport: ViewportDimensions): boolean =>
  detectMobileEmbed() ||
  viewport.innerWidth < MIN_FLOATING_CHAT_VIEWPORT_WIDTH ||
  viewport.innerHeight < MIN_FLOATING_CHAT_VIEWPORT_HEIGHT;

export const isFloatingChatViewport = (viewport: ViewportDimensions): boolean =>
  !isMobileLayoutViewport(viewport);

/** Publish the same layout decision to CSS; media queries cannot import TS constants. */
export function observeResponsiveLayout(): () => void {
  const update = () => {
    document.documentElement.dataset.aglitMobileLayout = String(isMobileLayoutViewport(window));
  };
  update();
  window.addEventListener('resize', update);
  window.addEventListener('aglitMobileBridgeReady', update);
  return () => {
    window.removeEventListener('resize', update);
    window.removeEventListener('aglitMobileBridgeReady', update);
    delete document.documentElement.dataset.aglitMobileLayout;
  };
}
