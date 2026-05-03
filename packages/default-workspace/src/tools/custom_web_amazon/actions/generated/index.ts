import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'search',
  'view_cart',
  'track_orders',
  'view_deals',
  'view_lists',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
