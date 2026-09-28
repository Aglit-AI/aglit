import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runMetaLoginAssistAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction({ ...context, action: 'meta_login_assist' });
