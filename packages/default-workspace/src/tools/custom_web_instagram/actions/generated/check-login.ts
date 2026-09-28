import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runCheckLoginAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction({ ...context, action: 'check_login' });
