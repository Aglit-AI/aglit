import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSendMessageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_instagram:send_message is not implemented yet.',
  };
};
