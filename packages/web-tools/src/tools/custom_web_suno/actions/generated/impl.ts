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

  const fromAudioPath = toFileList(normalized.audioPath);
  const fromAudioPaths = toFileList(normalized.audioPaths);
  const fromAudioFilePath = toFileList(normalized.audioFilePath);
  const fromAudioFilePaths = toFileList(normalized.audioFilePaths);
  const resolved =
    fromAudioPath.length > 0
      ? fromAudioPath
      : fromAudioPaths.length > 0
        ? fromAudioPaths
        : fromAudioFilePath.length > 0
          ? fromAudioFilePath
          : fromAudioFilePaths;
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
      appId: 'suno',
      baseUrl: 'https://suno.com/create',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fsuno.com%2Fcreate',
      composerSelectors: [
        'textarea[placeholder*="Describe" i]',
        'textarea[placeholder*="lyrics" i]',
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
