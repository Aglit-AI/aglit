import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runDraftReplyAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_gmail:draft_reply is not implemented yet.',
  };
};
