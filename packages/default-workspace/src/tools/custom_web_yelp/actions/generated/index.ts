import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['find_food', 'get_restaurant_details'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
