import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenStarredAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:open_starred is not implemented yet.',
  };
};
