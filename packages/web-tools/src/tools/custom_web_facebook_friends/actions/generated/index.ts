import type { GeneratedActionHandler } from './types';
import { runListFriendsAction } from './list-friends';
import { runSearchFriendsAction } from './search-friends';

export const GENERATED_ACTION_IDS = ['list_friends', 'search_friends'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  list_friends: runListFriendsAction,
  search_friends: runSearchFriendsAction,
};
