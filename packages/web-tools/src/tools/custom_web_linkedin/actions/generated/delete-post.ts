import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runDeletePostAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linkedin:delete_post is not implemented yet.',
  };
};
