import type { SessionMessageAttachment, ToolExecutionRecord } from '@aglit-ai/types';

const readRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readTrimmedString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
};

export const resolveSpeakProofAttachments = (
  tool: ToolExecutionRecord
): SessionMessageAttachment[] | undefined => {
  const rawArgs = readRecord(tool.arguments);
  const argsProof = readRecord(rawArgs?.proof);
  const rawResult = readRecord(tool.result);
  const resultProof = readRecord(rawResult?.proof);
  const imageAssetUri = readTrimmedString(
    resultProof?.imageAssetUri,
    rawResult?.framePath,
    argsProof?.imageAssetUri
  );
  if (!imageAssetUri) {
    return undefined;
  }
  const caption = readTrimmedString(resultProof?.caption, argsProof?.caption);
  return [
    {
      name: caption || 'Progress proof',
      mimeType: 'image/*',
      renderAs: 'image',
      sessionAssetUri: imageAssetUri,
      previewSessionAssetUri: imageAssetUri,
    },
  ];
};
