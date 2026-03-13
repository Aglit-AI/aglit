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
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );
};
