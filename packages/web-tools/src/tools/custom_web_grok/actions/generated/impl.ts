import {
  runMinimalWebAction,
  runTool,
  sleep,
  unwrapToolResult,
} from '../../../../shared-runtime/web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runMinimalWebAction(
    context,
    { runTool, sleep, unwrapToolResult },
    {
      appId: 'grok',
      baseUrl: 'https://grok.com/',
      signInUrl: 'https://grok.com/',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fgrok.com%2F',
      composerSelectors: ['textarea', 'div[contenteditable="true"]'],
      responseSelectors: ['article', '[data-testid="message"]', 'main'],
      uploadSelector: 'input[type="file"]',
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: ['send_message', 'imagine'],
    }
  );
};
