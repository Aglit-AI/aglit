import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenSubredditAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_reddit:open_subreddit is not implemented yet.',
  };
};
