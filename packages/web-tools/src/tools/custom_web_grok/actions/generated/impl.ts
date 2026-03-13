import { runWebSdkAction, runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFileList = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map(entry => toTrimmedString(entry))
      .filter((entry): entry is string => Boolean(entry));
  }
  const single = toTrimmedString(value);
  return single ? [single] : [];
};

export const normalizeUploadInputForSdk = (
  input: Record<string, unknown>
): Record<string, unknown> => {
  const normalized = { ...input };
  const direct = toFileList(normalized.fileAssetPaths);
  if (direct.length > 0) {
    normalized.fileAssetPaths = direct;
    return normalized;
  }

  const fromStartImage = toFileList(normalized.startImageFilePath);
  const fromImagePath = toFileList(normalized.imageFilePath);
  const fromImagePaths = toFileList(normalized.imageFilePaths);
  const resolved =
    fromStartImage.length > 0
      ? fromStartImage
      : fromImagePath.length > 0
        ? fromImagePath
        : fromImagePaths;
  if (resolved.length > 0) {
    normalized.fileAssetPaths = resolved;
  }
  return normalized;
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const normalizedContext: GeneratedActionContext = {
    ...context,
    input: normalizeUploadInputForSdk(context.input),
  };
  return await runWebSdkAction(
    normalizedContext,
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
      sendActions: ['send_message', 'ask', 'submit_prompt'],
      uploadOnlyActions: ['upload_image'],
      mediaActions: ['imagine', 'generate_image', 'generate_video'],
    }
  );
};
