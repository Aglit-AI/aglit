import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runCheckLoginAction } from './check-login';
import { runGoogleLoginAssistAction } from './google-login-assist';
import { runListPostsAction } from './list-posts';
import { runCreatePostAction } from './create-post';

export const GENERATED_ACTION_IDS = [
  'open',
  'check_login',
  'google_login_assist',
  'list_posts',
  'create_post',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  check_login: runCheckLoginAction,
  google_login_assist: runGoogleLoginAssistAction,
  list_posts: runListPostsAction,
  create_post: runCreatePostAction,
};
