import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runVerifyDeploymentAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_vercel:verify_deployment is not implemented yet.',
  };
};
