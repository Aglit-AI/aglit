import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenSpaceAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_confluence:open_space is not implemented yet.',
  };
};
