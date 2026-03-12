import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runListWatchHistoryAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_youtube:list_watch_history is not implemented yet.',
  };
};
