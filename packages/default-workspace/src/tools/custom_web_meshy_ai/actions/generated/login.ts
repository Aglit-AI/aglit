import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runLoginAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runToolAction(context);
};
