import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runCreatePostAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction({ ...context, action: 'create_post' });
