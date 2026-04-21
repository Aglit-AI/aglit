import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runGoogleLoginAssistAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction(context);
