import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runImagineAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_grok:imagine is not implemented yet.',
  };
};
