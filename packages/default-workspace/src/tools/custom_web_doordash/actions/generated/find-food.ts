import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runFindFoodAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_doordash:find_food is not implemented yet.',
  };
};
