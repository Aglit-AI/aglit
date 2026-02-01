import type { ToolAnnotation, VisualFrame } from '@aglit-ai/types';

export const selectFilteredVisualFrames = (
  visualFrames: VisualFrame[],
  frameToActionMap: Map<number, ToolAnnotation>,
  annotations: ToolAnnotation[] | null | undefined,
  showAllFrames: boolean
): VisualFrame[] => {
  if (showAllFrames || !annotations?.length) {
    return visualFrames;
  }

  if (frameToActionMap.size === 0) {
    return visualFrames;
  }

  const actionFrameIndices = new Set<number>();

  frameToActionMap.forEach((_, closestFrameIndex) => {
    if (closestFrameIndex > 0) actionFrameIndices.add(closestFrameIndex - 1);
    actionFrameIndices.add(closestFrameIndex);
    if (closestFrameIndex < visualFrames.length - 1) {
      actionFrameIndices.add(closestFrameIndex + 1);
    }
  });

  if (visualFrames.length > 0) {
    actionFrameIndices.add(visualFrames.length - 1);
  }

  const filtered = visualFrames.filter((_, index) => actionFrameIndices.has(index));
  if (filtered.length === 0) {
    return visualFrames;
  }

  if (filtered.length === 1 && visualFrames.length > 1) {
    return visualFrames;
  }

  return filtered;
};
