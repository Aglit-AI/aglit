import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGetMessagesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_slack:get_messages is not implemented yet.',
  };
};
