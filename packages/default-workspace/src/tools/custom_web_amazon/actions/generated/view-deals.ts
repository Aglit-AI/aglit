import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewDealsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_amazon:view_deals is not implemented yet.',
  };
};
