import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runNewProjectAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_vercel:new_project is not implemented yet.',
  };
};
