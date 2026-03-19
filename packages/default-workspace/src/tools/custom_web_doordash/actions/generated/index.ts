import type { GeneratedActionHandler } from './types';
import { runFindFoodAction } from './find-food';
import { runMakeCartAction } from './make-cart';

export const GENERATED_ACTION_IDS = ['find_food', 'make_cart'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  find_food: runFindFoodAction,
  make_cart: runMakeCartAction,
};
