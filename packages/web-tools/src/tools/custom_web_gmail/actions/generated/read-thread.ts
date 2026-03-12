import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runReadThreadAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:read_thread is not implemented yet.',
  };
};
