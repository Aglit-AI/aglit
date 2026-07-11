import type { VisualStreamType } from './useVisualStreamInteraction';

export const shouldUseTinyLandscapeVisualStreamLayout = ({
  suppressInternalLandscapeRotation,
  mobileClient,
  isFullscreenLike,
  isPreview,
  streamType,
  viewportSize,
}: {
  suppressInternalLandscapeRotation: boolean;
  mobileClient: boolean;
  isFullscreenLike: boolean;
  isPreview: boolean;
  streamType: VisualStreamType;
  viewportSize: { width: number; height: number } | null;
}): boolean =>
  !suppressInternalLandscapeRotation &&
  !mobileClient &&
  isFullscreenLike &&
  !isPreview &&
  (streamType === 'app' || streamType === 'browser') &&
  Boolean(viewportSize) &&
  viewportSize!.width < 640 &&
  viewportSize!.height > viewportSize!.width;
