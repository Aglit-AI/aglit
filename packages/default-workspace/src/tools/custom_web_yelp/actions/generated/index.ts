import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runFindFoodAction } from './find-food';
import { runGetRestaurantDetailsAction } from './get-restaurant-details';

export const GENERATED_ACTION_IDS = ['open', 'find_food', 'get_restaurant_details'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  find_food: runFindFoodAction,
  get_restaurant_details: runGetRestaurantDetailsAction,
};
