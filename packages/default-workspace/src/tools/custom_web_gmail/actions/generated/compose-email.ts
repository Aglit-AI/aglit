import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runComposeEmailAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:compose_email is not implemented yet.',
  };
};
