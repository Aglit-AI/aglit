import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCreatePrWithMediaAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_github:create_pr_with_media is not implemented yet.',
  };
};
