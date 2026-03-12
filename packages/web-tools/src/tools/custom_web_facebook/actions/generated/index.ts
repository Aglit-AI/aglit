import type { GeneratedActionHandler } from './types';
import { runViewTimelineAction } from './view-timeline';
import { runListFriendsAction } from './list-friends';
import { runSearchPeopleAction } from './search-people';
import { runOpenProfileAction } from './open-profile';
import { runViewMessagesAction } from './view-messages';
import { runSendMessageAction } from './send-message';

export const GENERATED_ACTION_IDS = [
  'view_timeline',
  'list_friends',
  'search_people',
  'open_profile',
  'view_messages',
  'send_message',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  view_timeline: runViewTimelineAction,
  list_friends: runListFriendsAction,
  search_people: runSearchPeopleAction,
  open_profile: runOpenProfileAction,
  view_messages: runViewMessagesAction,
  send_message: runSendMessageAction,
};
