import type { VisualStreamType } from './useVisualStreamInteraction';

export const shouldUseTinyLandscapeVisualStreamLayout = ({
  suppressInternalLandscapeRotation,
  isPreview,
  streamType,
  viewportSize,
}: {
  suppressInternalLandscapeRotation: boolean;
  isPreview: boolean;
  streamType: VisualStreamType;
  viewportSize: { width: number; height: number } | null;
}): boolean =>
  !suppressInternalLandscapeRotation &&
  !isPreview &&
  (streamType === 'desktop' || streamType === 'app' || streamType === 'browser') &&
  Boolean(viewportSize) &&
  viewportSize!.width < 640 &&
  viewportSize!.height > viewportSize!.width;
