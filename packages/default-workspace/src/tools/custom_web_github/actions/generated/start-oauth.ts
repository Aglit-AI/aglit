import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runStartOauthAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_github:start_oauth is not implemented yet.',
  };
};
