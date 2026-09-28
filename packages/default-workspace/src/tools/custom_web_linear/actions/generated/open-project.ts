import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenProjectAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linear:open_project is not implemented yet.',
  };
};
