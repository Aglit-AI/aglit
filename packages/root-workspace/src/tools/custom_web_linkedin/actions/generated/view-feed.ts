import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewFeedAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linkedin:view_feed is not implemented yet.',
  };
};
