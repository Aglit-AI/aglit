import { runToolAction } from './impl';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runFetchStockPriceAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction(context);
