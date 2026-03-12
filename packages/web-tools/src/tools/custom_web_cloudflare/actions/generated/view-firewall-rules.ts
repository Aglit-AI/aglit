import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runViewFirewallRulesAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_cloudflare:view_firewall_rules is not implemented yet.',
  };
};
