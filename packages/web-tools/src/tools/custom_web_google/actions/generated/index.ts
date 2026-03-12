import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runSearchImagesAction } from './search-images';
import { runSearchNewsAction } from './search-news';
import { runLatestNewsAction } from './latest-news';
import { runSearchMapsAction } from './search-maps';
import { runOpenGmailAction } from './open-gmail';
import { runOpenCalendarAction } from './open-calendar';
import { runSwitchAccountAction } from './switch-account';
import { runGoogleLoginAssistAction } from './google-login-assist';
import { runClickContinueWithGoogleAction } from './click-continue-with-google';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'search_images',
  'search_news',
  'latest_news',
  'search_maps',
  'open_gmail',
  'open_calendar',
  'switch_account',
  'google_login_assist',
  'click_continue_with_google',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  search_images: runSearchImagesAction,
  search_news: runSearchNewsAction,
  latest_news: runLatestNewsAction,
  search_maps: runSearchMapsAction,
  open_gmail: runOpenGmailAction,
  open_calendar: runOpenCalendarAction,
  switch_account: runSwitchAccountAction,
  google_login_assist: runGoogleLoginAssistAction,
  click_continue_with_google: runClickContinueWithGoogleAction,
};
