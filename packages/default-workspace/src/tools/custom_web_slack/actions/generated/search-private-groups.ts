import { runToolAction } from './impl';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runSearchPrivateGroupsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runToolAction(context);
};
