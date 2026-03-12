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
      appId: 'suno',
      baseUrl: 'https://suno.com/create',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fsuno.com%2Fcreate',
      composerSelectors: ['textarea', 'input[type="text"]', 'div[contenteditable="true"]'],
      responseSelectors: ['main', 'article', 'a[href*="/song/"]'],
      uploadSelector: 'input[type="file"]',
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: ['send_message'],
    }
  );
};
