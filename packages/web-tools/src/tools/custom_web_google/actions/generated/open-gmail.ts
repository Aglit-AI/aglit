import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenGmailAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_google:open_gmail is not implemented yet.',
  };
};
