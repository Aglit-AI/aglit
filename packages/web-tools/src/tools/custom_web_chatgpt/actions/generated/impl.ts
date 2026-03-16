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
      appId: 'chatgpt',
      baseUrl: 'https://chatgpt.com/',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fchatgpt.com%2F',
      composerSelectors: [
        '#prompt-textarea',
        'div#prompt-textarea[contenteditable="true"]',
        'div[contenteditable="true"]',
        'textarea#prompt-textarea',
        'form textarea',
        'form div[contenteditable="true"][role="textbox"]',
        'main form [contenteditable="true"][role="textbox"]',
      ],
      responseSelectors: ['[data-message-author-role="assistant"]', 'article', 'main'],
      uploadSelector: 'input[type="file"]',
      fileInputKeys: ['fileAssetPaths'],
      uploadCandidateSelectors: [
        'main form input[type="file"]',
        'form input[type="file"]',
        '[data-testid*="upload" i] input[type="file"]',
        '[data-testid*="composer" i] input[type="file"]',
      ],
      uploadActivatorSelectors: [
        '[data-testid*="composer-plus" i]',
        'button[aria-label*="attach" i]',
        'button[aria-label*="upload" i]',
        '[data-testid*="upload" i]',
      ],
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );
};
