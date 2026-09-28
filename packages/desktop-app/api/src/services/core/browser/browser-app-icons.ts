import type { SupportedBrowserType } from './browser-scripting-backend';

export const BROWSER_APP_ICONS: Record<SupportedBrowserType, string> = {
  chrome: 'https://www.google.com/chrome/static/images/chrome-logo-m100.svg',
  safari: 'https://cdn.simpleicons.org/safari',
  firefox: 'https://cdn.simpleicons.org/firefoxbrowser',
  edge: 'https://cdn.simpleicons.org/microsoftedge',
};

export const getBrowserAppIcon = (browserType: SupportedBrowserType): string =>
  BROWSER_APP_ICONS[browserType];
export const isBrowserAppIcon = (icon: unknown): boolean =>
  typeof icon === 'string' && Object.values(BROWSER_APP_ICONS).includes(icon.trim());
