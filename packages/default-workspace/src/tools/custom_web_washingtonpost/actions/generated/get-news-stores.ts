import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGetNewsStoresAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_washingtonpost:get_news_stores is not implemented yet.',
  };
};
