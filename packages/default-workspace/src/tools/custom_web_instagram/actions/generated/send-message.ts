import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { runToolAction } from './impl';

export const runSendMessageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => runToolAction({ ...context, action: 'send_message' });
