import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenProfileAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_facebook_message:open_profile is not implemented yet.',
  };
};
