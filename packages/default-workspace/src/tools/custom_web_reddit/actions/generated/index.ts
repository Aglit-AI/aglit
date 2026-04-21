import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';
import { runOpenSubredditAction } from './open-subreddit';
import { runViewPopularAction } from './view-popular';
import { runCreatePostAction } from './create-post';

export const GENERATED_ACTION_IDS = [
  'search',
  'open_subreddit',
  'view_popular',
  'create_post',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
  open_subreddit: runOpenSubredditAction,
  view_popular: runViewPopularAction,
  create_post: runCreatePostAction,
};
