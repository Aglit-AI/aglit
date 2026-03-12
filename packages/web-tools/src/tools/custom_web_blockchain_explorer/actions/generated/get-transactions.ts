import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runGetTransactionsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_blockchain_explorer:get_transactions is not implemented yet.',
  };
};
