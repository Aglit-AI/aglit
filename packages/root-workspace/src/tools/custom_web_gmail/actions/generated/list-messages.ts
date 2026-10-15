import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runListMessagesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:list_messages is not implemented yet.',
  };
};
