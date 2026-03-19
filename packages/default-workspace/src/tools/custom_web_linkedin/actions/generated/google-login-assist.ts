import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGoogleLoginAssistAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linkedin:google_login_assist is not implemented yet.',
  };
};
