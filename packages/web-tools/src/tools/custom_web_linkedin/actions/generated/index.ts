import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runViewFeedAction } from './view-feed';
import { runViewPostAction } from './view-post';
import { runMakePostAction } from './make-post';
import { runDeletePostAction } from './delete-post';
import { runViewMessagesAction } from './view-messages';
import { runSendMessageAction } from './send-message';
import { runGoogleLoginAssistAction } from './google-login-assist';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'view_feed',
  'view_post',
  'make_post',
  'delete_post',
  'view_messages',
  'send_message',
  'google_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  view_feed: runViewFeedAction,
  view_post: runViewPostAction,
  make_post: runMakePostAction,
  delete_post: runDeletePostAction,
  view_messages: runViewMessagesAction,
  send_message: runSendMessageAction,
  google_login_assist: runGoogleLoginAssistAction,
};
