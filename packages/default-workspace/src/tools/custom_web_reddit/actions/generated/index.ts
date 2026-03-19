import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';
import { runOpenSubredditAction } from './open-subreddit';
import { runViewPopularAction } from './view-popular';

export const GENERATED_ACTION_IDS = ['search', 'open_subreddit', 'view_popular'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
  open_subreddit: runOpenSubredditAction,
  view_popular: runViewPopularAction,
};
