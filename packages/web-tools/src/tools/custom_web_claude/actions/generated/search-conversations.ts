import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchConversationsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_claude:search_conversations is not implemented yet.',
  };
};
