import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewSslAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_ssl is not implemented yet.',
  };
};
