import { runWebSdkAction, runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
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
      fileInputKeys: ['fileAssetPaths'],
      uploadCandidateSelectors: [
        'input[type="file"][name="files"]',
        'main input[type="file"][accept*="image" i]',
        'main input[type="file"][accept*="video" i]',
        'main input[type="file"][name="files"]',
        '[data-testid*="composer" i] input[type="file"]',
        '[data-testid*="upload" i] input[type="file"]',
      ],
      uploadActivatorSelectors: [
        'main button[aria-label*="reference" i]',
        'main button[aria-label*="upload" i]',
        '[data-testid*="composer" i] button[aria-label*="attach" i]',
        '[data-testid*="composer" i] button[aria-label*="image" i]',
        'main button[aria-label*="attach" i]',
        'main button[aria-label*="image" i]',
        '[data-testid*="upload" i]',
      ],
      allowUploadFailureForSend: true,
      sendActions: ['send_message', 'ask', 'submit_prompt'],
      uploadOnlyActions: ['upload_image'],
      mediaActions: ['imagine', 'generate_image', 'generate_video'],
    }
  );
};
