import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runRegisterDomainAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:register_domain is not implemented yet.',
  };
};
