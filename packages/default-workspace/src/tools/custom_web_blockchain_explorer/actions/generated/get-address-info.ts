import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGetAddressInfoAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_blockchain_explorer:get_address_info is not implemented yet.',
  };
};
