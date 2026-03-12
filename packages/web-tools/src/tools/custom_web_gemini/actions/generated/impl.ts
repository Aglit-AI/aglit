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
      appId: 'gemini',
      baseUrl: 'https://gemini.google.com/app',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fgemini.google.com%2Fapp',
      composerSelectors: [
        'textarea',
        'div[contenteditable="true"]',
        'rich-textarea div[contenteditable="true"]',
      ],
      responseSelectors: ['message-content', '[data-response-id]', 'article', 'main'],
      uploadSelector: 'input[type="file"]',
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );
};
