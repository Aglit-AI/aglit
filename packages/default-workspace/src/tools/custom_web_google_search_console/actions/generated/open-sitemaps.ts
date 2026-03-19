import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenSitemapsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_search_console:open_sitemaps is not implemented yet.',
  };
};
