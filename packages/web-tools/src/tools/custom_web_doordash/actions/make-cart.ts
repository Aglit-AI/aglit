import { buildCartState, resolveRestaurantContext } from './make-cart-core';

type DoordashInputLike = {
  query?: string;
  restaurantName?: string;
  restaurantUrl?: string;
  items: string[];
  maxItems: number;
};

type MakeCartDeps = {
  collectRestaurants: (windowId: string) => Promise<any[]>;
  selectRestaurant: (restaurants: any[], input: any) => any;
  navigateTo: (url: string, input: any, reason: string, allowTimeout?: boolean) => Promise<any>;
  sleep: (ms: number) => Promise<void>;
  detectLoginState: (windowId: string) => Promise<'signed_in' | 'signed_out' | 'unknown'>;
  collectRestaurantMenu: (windowId: string) => Promise<any>;
  restaurantTitlesLikelyMatch: (
    expectedTitle?: string | null,
    actualTitle?: string | null
  ) => boolean;
  buildDesiredItems: (
    requestedItems: string[],
    topDishes: string[],
    menuItems: any[],
    maxItems: number
  ) => string[];
  buildChecklist: (
    requestedItems: string[],
    topDishes: string[],
    menuItems: any[],
    maxItems: number
  ) => Array<{ name: string; selected: boolean; source: string }>;
  addItemsToCart: (
    windowId: string,
    itemNames: string[]
  ) => Promise<{
    itemsAdded: any[];
    itemsSkipped: any[];
  }>;
};

export const runMakeCartAction = async (nav: any, input: DoordashInputLike, deps: MakeCartDeps) => {
  const context = await resolveRestaurantContext(nav, input, deps as any);
  const data = await buildCartState(
    context.nav.windowId,
    input,
    context.selectedRestaurant,
    deps as any
  );
  return {
    nav: context.nav,
    data,
  };
};
