import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runLatestNewsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_foxnews:latest_news is not implemented yet.',
  };
};
