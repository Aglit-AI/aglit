import {
  runWebSdkAction,
  runTool,
  sleep,
  unwrapToolResult,
} from '../../../../web-sdk';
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

  const fromImagePath = toFileList(normalized.imageFilePath);
  const fromImagePaths = toFileList(normalized.imageFilePaths);
  const resolved = fromImagePath.length > 0 ? fromImagePath : fromImagePaths;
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
