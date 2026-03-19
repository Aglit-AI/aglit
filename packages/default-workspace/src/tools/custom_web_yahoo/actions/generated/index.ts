import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';
import { runLatestNewsAction } from './latest-news';
import { runSearchNewsAction } from './search-news';
import { runFetchStockPriceAction } from './fetch-stock-price';

export const GENERATED_ACTION_IDS = [
  'search',
  'latest_news',
  'search_news',
  'fetch_stock_price',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
  latest_news: runLatestNewsAction,
  search_news: runSearchNewsAction,
  fetch_stock_price: runFetchStockPriceAction,
};
