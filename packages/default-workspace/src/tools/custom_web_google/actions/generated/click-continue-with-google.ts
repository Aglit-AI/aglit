import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runClickContinueWithGoogleAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google:click_continue_with_google is not implemented yet.',
  };
};
