import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runOpenSubredditAction } from './open-subreddit';
import { runViewPopularAction } from './view-popular';
import { runCreatePostAction } from './create-post';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'open_subreddit',
  'view_popular',
  'create_post',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  open_subreddit: runOpenSubredditAction,
  view_popular: runViewPopularAction,
  create_post: runCreatePostAction,
};
