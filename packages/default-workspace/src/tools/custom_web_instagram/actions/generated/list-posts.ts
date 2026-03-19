import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runListPostsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_instagram:list_posts is not implemented yet.',
  };
};
