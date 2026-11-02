import type { ToolAnnotation, VisualFrame } from '@aglit-ai/types';

// Expanded stream dialogs used to mount and securely fetch every historical frame at once.
// Keep the timeline useful while bounding image fetch/decode work for long-running browser streams.
export const MAX_VISUAL_TIMELINE_FRAMES = 12;
const RECENT_VISUAL_TIMELINE_FRAMES = 8;

const selectBoundedTimelineFrames = (
  visualFrames: VisualFrame[],
  preferredFrames: VisualFrame[]
): VisualFrame[] => {
  if (visualFrames.length <= MAX_VISUAL_TIMELINE_FRAMES) {
    return preferredFrames;
  }

  const selected = new Set<VisualFrame>();
  const recentStart = Math.max(0, visualFrames.length - RECENT_VISUAL_TIMELINE_FRAMES);
  for (let index = recentStart; index < visualFrames.length; index += 1) {
    selected.add(visualFrames[index]);
  }

  for (let index = preferredFrames.length - 1; index >= 0; index -= 1) {
    selected.add(preferredFrames[index]);
    if (selected.size >= MAX_VISUAL_TIMELINE_FRAMES) break;
  }

  for (let index = visualFrames.length - 1; index >= 0; index -= 1) {
    selected.add(visualFrames[index]);
    if (selected.size >= MAX_VISUAL_TIMELINE_FRAMES) break;
  }

  return visualFrames.filter(frame => selected.has(frame));
};

export const selectFilteredVisualFrames = (
  visualFrames: VisualFrame[],
  frameToActionMap: Map<number, ToolAnnotation>,
  annotations: ToolAnnotation[] | null | undefined,
  showAllFrames: boolean
): VisualFrame[] => {
  if (showAllFrames) {
    return visualFrames;
  }

  if (!annotations?.length || frameToActionMap.size === 0) {
    return selectBoundedTimelineFrames(visualFrames, visualFrames);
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
    return selectBoundedTimelineFrames(visualFrames, visualFrames);
  }

  if (filtered.length === 1 && visualFrames.length > 1) {
    return selectBoundedTimelineFrames(visualFrames, visualFrames);
  }

  return selectBoundedTimelineFrames(visualFrames, filtered);
};
