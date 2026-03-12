import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenSentAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:open_sent is not implemented yet.',
  };
};
