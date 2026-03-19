import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runCheckLoginAction } from './check-login';
import { runMetaLoginAssistAction } from './meta-login-assist';
import { runViewTimelineAction } from './view-timeline';
import { runListFriendsAction } from './list-friends';
import { runListPostsAction } from './list-posts';
import { runCreatePostAction } from './create-post';
import { runSearchPeopleAction } from './search-people';
import { runOpenProfileAction } from './open-profile';
import { runViewMessagesAction } from './view-messages';
import { runSendMessageAction } from './send-message';

export const GENERATED_ACTION_IDS = [
  'open',
  'check_login',
  'meta_login_assist',
  'view_timeline',
  'list_friends',
  'list_posts',
  'create_post',
  'search_people',
  'open_profile',
  'view_messages',
  'send_message',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  check_login: runCheckLoginAction,
  meta_login_assist: runMetaLoginAssistAction,
  view_timeline: runViewTimelineAction,
  list_friends: runListFriendsAction,
  list_posts: runListPostsAction,
  create_post: runCreatePostAction,
  search_people: runSearchPeopleAction,
  open_profile: runOpenProfileAction,
  view_messages: runViewMessagesAction,
  send_message: runSendMessageAction,
};
