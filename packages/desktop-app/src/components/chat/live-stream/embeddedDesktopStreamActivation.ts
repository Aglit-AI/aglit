import type { VisualStreamType } from './useVisualStreamInteraction';

export const EMBEDDED_DESKTOP_FULLSCREEN_MAX_WIDTH = 720;
export const EMBEDDED_DESKTOP_FULLSCREEN_MAX_HEIGHT = 560;

type ViewportSize = { width: number; height: number } | null;

type EmbeddedDesktopFullscreenActivationOptions = {
  hasParentFullscreenToggle: boolean;
  isFullscreenLike: boolean;
  isPreview: boolean;
  streamType: VisualStreamType;
  viewportSize: ViewportSize;
};

export const shouldUseEmbeddedDesktopFullscreenActivation = ({
  hasParentFullscreenToggle,
  isFullscreenLike,
  isPreview,
  streamType,
  viewportSize,
}: EmbeddedDesktopFullscreenActivationOptions): boolean => {
  if (!hasParentFullscreenToggle || isFullscreenLike || isPreview || streamType !== 'desktop') {
    return false;
  }
  if (!viewportSize) {
    return false;
  }
  return (
    viewportSize.width <= EMBEDDED_DESKTOP_FULLSCREEN_MAX_WIDTH ||
    viewportSize.height <= EMBEDDED_DESKTOP_FULLSCREEN_MAX_HEIGHT
  );
};