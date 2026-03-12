import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSwitchAccountAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_calendar:switch_account is not implemented yet.',
  };
};
