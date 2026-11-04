import type { VisualStreamType } from './useVisualStreamInteraction';

export const EMBEDDED_DESKTOP_FULLSCREEN_MAX_WIDTH = 720;
export const EMBEDDED_DESKTOP_FULLSCREEN_MAX_HEIGHT = 560;

type ViewportSize = { width: number; height: number } | null;

type EmbeddedDesktopFullBleedLayoutOptions = {
  hasParentFullscreenToggle: boolean;
  isFullscreenLike: boolean;
  isPreview: boolean;
  streamType: VisualStreamType;
  viewportSize: ViewportSize;
};

/**
 * Keeps compact embedded desktop video readable without changing pointer behavior.
 * Fullscreen is entered only through the player's explicit expand controls.
 */
export const shouldUseEmbeddedDesktopFullBleedLayout = ({
  hasParentFullscreenToggle,
  isFullscreenLike,
  isPreview,
  streamType,
  viewportSize,
}: EmbeddedDesktopFullBleedLayoutOptions): boolean => {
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
