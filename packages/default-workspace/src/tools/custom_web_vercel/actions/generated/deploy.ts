import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runDeployAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_vercel:deploy is not implemented yet.',
  };
};
