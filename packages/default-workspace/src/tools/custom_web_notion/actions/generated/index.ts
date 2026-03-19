import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runOpenPageAction } from './open-page';
import { runNewPageAction } from './new-page';
import { runGoogleLoginAssistAction } from './google-login-assist';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'open_page',
  'new_page',
  'google_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  open_page: runOpenPageAction,
  new_page: runNewPageAction,
  google_login_assist: runGoogleLoginAssistAction,
};
