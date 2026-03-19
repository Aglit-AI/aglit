import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runViewCartAction } from './view-cart';
import { runTrackOrdersAction } from './track-orders';
import { runViewDealsAction } from './view-deals';
import { runViewListsAction } from './view-lists';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'view_cart',
  'track_orders',
  'view_deals',
  'view_lists',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  view_cart: runViewCartAction,
  track_orders: runTrackOrdersAction,
  view_deals: runViewDealsAction,
  view_lists: runViewListsAction,
};
