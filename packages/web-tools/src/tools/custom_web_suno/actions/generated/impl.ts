import { runWebSdkAction, runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runWebSdkAction(
    context,
    { runTool, sleep, unwrapToolResult },
    {
      appId: 'suno',
      baseUrl: 'https://suno.com/create',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fsuno.com%2Fcreate',
      composerSelectors: [
        'textarea[placeholder*="Describe" i]',
        'textarea[aria-label*="describe" i]',
        'textarea[name*="description" i]',
        'main textarea',
        'textarea',
        'input[type="text"]',
        '[role="textbox"]',
        'div[contenteditable="true"]',
      ],
      responseSelectors: ['main', 'article', 'a[href*="/song/"]'],
      uploadSelector: 'input[type="file"]',
      fileInputKeys: ['fileAssetPaths'],
      uploadCandidateSelectors: [
        'main input[type="file"][accept*="audio" i]',
        'main input[type="file"][accept*="video" i]',
        '[data-testid*="upload" i] input[type="file"]',
        '[data-testid*="audio" i] input[type="file"]',
      ],
      uploadActivatorSelectors: [
        'main button[aria-label*="upload" i]',
        'main button[aria-label*="audio" i]',
        'main button[title*="upload" i]',
        '[data-testid*="audio" i]',
        '[data-testid*="upload" i]',
      ],
      submitControlSelectors: [
        'button[aria-label="Create song"]',
        'main button[aria-label="Create song"]',
        'button[aria-label^="Create"]',
        'main button[aria-label^="Create"]',
        'main form button[type="submit"]',
        'main button[type="submit"]',
        'main button[aria-label*="create" i]',
        'main button[title*="create" i]',
        'main button[data-testid*="create" i]',
      ],
      submitViaEnter: false,
      requireSubmitControlClick: true,
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );
};
