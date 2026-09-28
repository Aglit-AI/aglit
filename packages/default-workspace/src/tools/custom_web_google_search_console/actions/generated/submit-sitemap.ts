import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSubmitSitemapAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_search_console:submit_sitemap is not implemented yet.',
  };
};
