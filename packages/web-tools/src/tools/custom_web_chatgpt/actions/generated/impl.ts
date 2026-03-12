import { runMinimalWebAction } from '../../../shared/minimal-ai-web';
import { runTool, sleep, unwrapToolResult } from '../../shared/runtime';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runMinimalWebAction(
    context,
    { runTool, sleep, unwrapToolResult },
    {
      appId: 'chatgpt',
      baseUrl: 'https://chatgpt.com/',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fchatgpt.com%2F',
      composerSelectors: [
        'textarea#prompt-textarea',
        'textarea[placeholder*="Message"]',
        'div[contenteditable="true"]',
      ],
      responseSelectors: ['[data-message-author-role="assistant"]', 'article', 'main'],
      uploadSelector: 'input[type="file"]',
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );
};
