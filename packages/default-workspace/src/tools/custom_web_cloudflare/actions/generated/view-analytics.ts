import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewAnalyticsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_analytics is not implemented yet.',
  };
};
