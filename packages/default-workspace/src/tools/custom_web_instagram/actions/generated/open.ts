import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runOpenAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction({ ...context, action: 'open' });
