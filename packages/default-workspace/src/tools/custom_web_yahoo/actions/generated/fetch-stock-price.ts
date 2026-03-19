import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runFetchStockPriceAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: 'custom_web_yahoo:fetch_stock_price is not implemented yet.',
  };
};
