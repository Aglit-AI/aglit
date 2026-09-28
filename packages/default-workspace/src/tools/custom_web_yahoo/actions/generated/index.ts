import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'search',
  'latest_news',
  'search_news',
  'fetch_stock_price',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
