import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchMessagesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:search_messages is not implemented yet.',
  };
};
