import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runCheckLoginAction } from './check-login';
import { runMetaLoginAssistAction } from './meta-login-assist';
import { runListFriendsAction } from './list-friends';
import { runSearchFriendsAction } from './search-friends';

export const GENERATED_ACTION_IDS = [
  'open',
  'check_login',
  'meta_login_assist',
  'list_friends',
  'search_friends',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  check_login: runCheckLoginAction,
  meta_login_assist: runMetaLoginAssistAction,
  list_friends: runListFriendsAction,
  search_friends: runSearchFriendsAction,
};
