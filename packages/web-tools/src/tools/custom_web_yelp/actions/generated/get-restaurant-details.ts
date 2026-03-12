import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGetRestaurantDetailsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_yelp:get_restaurant_details is not implemented yet.',
  };
};
