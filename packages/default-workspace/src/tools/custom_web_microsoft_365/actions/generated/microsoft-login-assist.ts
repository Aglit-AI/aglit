import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runMicrosoftLoginAssistAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_microsoft_365:microsoft_login_assist is not implemented yet.',
  };
};
