import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runDeleteRowsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runToolAction(context);
};
