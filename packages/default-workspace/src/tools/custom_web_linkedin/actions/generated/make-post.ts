import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runMakePostAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linkedin:make_post is not implemented yet.',
  };
};
