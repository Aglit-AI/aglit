import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { attemptLinkedinApiAction } from './linkedin-api';
import { runLinkedinBrowserAction } from './linkedin-browser';

const API_FIRST_ACTIONS = new Set(['view_feed', 'view_post', 'view_messages', 'send_message']);

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  if (API_FIRST_ACTIONS.has(context.action)) {
    const attempt = await attemptLinkedinApiAction(context);
    if (attempt.handled && attempt.result) {
      return attempt.result;
    }
  }

  return await runLinkedinBrowserAction(context);
};
