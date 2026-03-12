import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewPopularAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_reddit:view_popular is not implemented yet.',
  };
};
