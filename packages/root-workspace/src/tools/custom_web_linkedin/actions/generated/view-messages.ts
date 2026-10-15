import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewMessagesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_linkedin:view_messages is not implemented yet.',
  };
};
