import type { GeneratedActionHandler } from './types';
import { runCheckLoginAction } from './check-login';
import { runMetaLoginAssistAction } from './meta-login-assist';
import { runListPostsAction } from './list-posts';
import { runCreatePostAction } from './create-post';
import { runSendMessageAction } from './send-message';

export const GENERATED_ACTION_IDS = [
  'check_login',
  'meta_login_assist',
  'list_posts',
  'create_post',
  'send_message',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  check_login: runCheckLoginAction,
  meta_login_assist: runMetaLoginAssistAction,
  list_posts: runListPostsAction,
  create_post: runCreatePostAction,
  send_message: runSendMessageAction,
};
