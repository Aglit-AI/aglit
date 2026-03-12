import type { GeneratedActionHandler } from './types';
import { runFindFoodAction } from './find-food';
import { runGetRestaurantDetailsAction } from './get-restaurant-details';

export const GENERATED_ACTION_IDS = ['find_food', 'get_restaurant_details'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  find_food: runFindFoodAction,
  get_restaurant_details: runGetRestaurantDetailsAction,
};
