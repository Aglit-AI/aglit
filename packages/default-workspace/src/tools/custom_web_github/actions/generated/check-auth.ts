import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runCheckAuthAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_github:check_auth is not implemented yet.',
  };
};
