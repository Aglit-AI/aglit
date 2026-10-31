import type { VisualFrame } from '@aglit-ai/types';

import { getVisualFrameAssetPath } from '../../../utils/visualFrameAsset';

export {
  getRenderableVisualFrames,
  getVisualFrameAssetPath,
} from '../../../utils/visualFrameAsset';

export const getLatestVisualFramePath = (visualFrames: VisualFrame[]): string | null => {
  for (let index = visualFrames.length - 1; index >= 0; index -= 1) {
    const candidate = getVisualFrameAssetPath(visualFrames[index]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
};
