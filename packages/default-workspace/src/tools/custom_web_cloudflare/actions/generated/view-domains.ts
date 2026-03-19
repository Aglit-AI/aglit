import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewDomainsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_domains is not implemented yet.',
  };
};
