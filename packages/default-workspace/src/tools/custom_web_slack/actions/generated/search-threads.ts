import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchThreadsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_slack:search_threads is not implemented yet.',
  };
};
