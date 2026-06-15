import type { VisualFrame } from '@aglit-ai/types';

export const getLatestVisualFramePath = (visualFrames: VisualFrame[]): string | null => {
  for (let index = visualFrames.length - 1; index >= 0; index -= 1) {
    const path = visualFrames[index]?.path;
    if (typeof path === 'string' && path.trim().length > 0) {
      return path;
    }
  }
  return null;
};
