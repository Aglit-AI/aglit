import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runOpenLinkAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_vercel:open_link is not implemented yet.',
  };
};
