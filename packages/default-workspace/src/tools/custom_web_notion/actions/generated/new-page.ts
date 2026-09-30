import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runNewPageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_notion:new_page is not implemented yet.',
  };
};
