import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runInspectUrlAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_search_console:inspect_url is not implemented yet.',
  };
};
