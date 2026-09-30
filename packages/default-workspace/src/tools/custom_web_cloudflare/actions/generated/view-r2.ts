import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewR2Action = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_r2 is not implemented yet.',
  };
};
