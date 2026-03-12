import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenPageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_notion:open_page is not implemented yet.',
  };
};
