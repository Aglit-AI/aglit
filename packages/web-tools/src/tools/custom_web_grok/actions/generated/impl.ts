import {
  runWebSdkAction,
  runTool,
  sleep,
  unwrapToolResult,
} from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runWebSdkAction(
    context,
    { runTool, sleep, unwrapToolResult },
    {
      appId: 'grok',
      baseUrl: 'https://grok.com/',
      signInUrl: 'https://grok.com/',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fgrok.com%2F',
      composerSelectors: [
        'textarea',
        'form textarea',
        'div[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'form div[contenteditable="true"][role="textbox"]',
      ],
      responseSelectors: ['article', '[data-testid="message"]', 'main'],
      uploadSelector: 'input[type="file"]',
      sendActions: ['send_message', 'ask', 'submit_prompt'],
      uploadOnlyActions: ['upload_image'],
      mediaActions: ['imagine', 'generate_image', 'generate_video'],
    }
  );
};
