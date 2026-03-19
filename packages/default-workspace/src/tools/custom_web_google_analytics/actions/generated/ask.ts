import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runAskAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google_analytics:ask is not implemented yet.',
  };
};
