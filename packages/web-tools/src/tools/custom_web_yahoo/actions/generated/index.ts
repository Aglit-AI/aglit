import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';
import { runLatestNewsAction } from './latest-news';
import { runSearchNewsAction } from './search-news';

export const GENERATED_ACTION_IDS = ['search', 'latest_news', 'search_news'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
  latest_news: runLatestNewsAction,
  search_news: runSearchNewsAction,
};
