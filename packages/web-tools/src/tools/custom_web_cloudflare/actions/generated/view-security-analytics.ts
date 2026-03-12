import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewSecurityAnalyticsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_security_analytics is not implemented yet.',
  };
};
