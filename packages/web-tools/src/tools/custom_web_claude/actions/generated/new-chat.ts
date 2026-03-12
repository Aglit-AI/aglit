import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runNewChatAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_claude:new_chat is not implemented yet.',
  };
};
