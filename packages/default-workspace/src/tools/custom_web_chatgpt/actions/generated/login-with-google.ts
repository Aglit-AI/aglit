import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runLoginWithGoogleAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_chatgpt:login_with_google is not implemented yet.',
  };
};
