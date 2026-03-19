import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewProjectAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_vercel:view_project is not implemented yet.',
  };
};
