import type { LiveStream, VisualFrame } from '@aglit-ai/types';

type VisualFrameAssetAliases = VisualFrame & {
  sessionAssetUri?: unknown;
  url?: unknown;
  localUri?: unknown;
  path?: unknown;
};

export const getVisualFrameAssetPath = (frame: VisualFrame | undefined | null): string | null => {
  if (!frame) {
    return null;
  }

  const record = frame as VisualFrameAssetAliases;
  const candidates = [record.sessionAssetUri, record.path, record.url, record.localUri];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return null;
};

export const getRenderableVisualFrames = (frames: LiveStream['frames']): VisualFrame[] => {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }

  return frames.filter(
    (frame): frame is VisualFrame =>
      frame.type === 'visual' && getVisualFrameAssetPath(frame) !== null
  );
};