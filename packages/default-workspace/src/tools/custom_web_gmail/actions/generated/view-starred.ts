import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewStarredAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:view_starred is not implemented yet.',
  };
};
