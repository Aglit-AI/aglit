import type { VisualFrame } from '@aglit-ai/types';

const getVisualFrameAssetCandidate = (frame: VisualFrame | undefined): string | null => {
  if (!frame) return null;
  const record = frame as VisualFrame & {
    sessionAssetUri?: unknown;
    url?: unknown;
    localUri?: unknown;
    path?: unknown;
  };
  const candidates = [record.sessionAssetUri, record.path, record.url, record.localUri];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return null;
};

export const getLatestVisualFramePath = (visualFrames: VisualFrame[]): string | null => {
  for (let index = visualFrames.length - 1; index >= 0; index -= 1) {
    const candidate = getVisualFrameAssetCandidate(visualFrames[index]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
};
