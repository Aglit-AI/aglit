import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_facebook_friends:open is not implemented yet.',
  };
};
