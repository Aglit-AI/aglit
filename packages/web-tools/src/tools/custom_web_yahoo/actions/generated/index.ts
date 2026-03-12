import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runLatestNewsAction } from './latest-news';
import { runSearchNewsAction } from './search-news';

export const GENERATED_ACTION_IDS = ['open', 'search', 'latest_news', 'search_news'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  latest_news: runLatestNewsAction,
  search_news: runSearchNewsAction,
};
