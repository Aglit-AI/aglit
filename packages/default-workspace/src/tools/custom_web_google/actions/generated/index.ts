import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'view_home',
  'search',
  'search_images',
  'search_news',
  'latest_news',
  'search_maps',
  'view_gmail',
  'view_calendar',
  'switch_account',
  'google_login_assist',
  'click_continue_with_google',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
