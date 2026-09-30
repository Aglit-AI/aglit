import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewDnsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_dns is not implemented yet.',
  };
};
