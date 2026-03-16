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
      fileInputKeys: ['fileAssetPaths'],
      uploadCandidateSelectors: [
        'main input[type="file"]',
        'main input[type="file"][accept*="image" i]',
        'main input[type="file"][accept*="audio" i]',
        'form input[type="file"]',
      ],
      uploadActivatorSelectors: [
        'button[aria-label*="upload" i]',
        'button[aria-label*="attach" i]',
        'button[aria-label*="image" i]',
        '[data-testid*="upload" i]',
      ],
      allowUploadFailureForSend: true,
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );
};
