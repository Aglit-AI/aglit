import type { LocalCursorOverlayState } from './useWebRtcLiveStreamInteractions';

export const shouldRenderLocalCursorOverlay = (
  cursorOverlay: LocalCursorOverlayState | undefined,
  isInteractive: boolean
): boolean => {
  if (
    !isInteractive || !cursorOverlay?.visible ||
    cursorOverlay.source === 'host' || cursorOverlay.nativeCursor
  ) {
    return false;
  }
  const hasSyntheticCursorPosition =
    cursorOverlay.pressed ||
    (typeof cursorOverlay.x === 'number' && cursorOverlay.x !== 0) ||
    (typeof cursorOverlay.y === 'number' && cursorOverlay.y !== 0);
  if (!hasSyntheticCursorPosition) {
    return false;
  }
  return cursorOverlay.cursorShape !== 'text' || cursorOverlay.pressed;
};

export const resolveLocalCursorCss = (
  cursorOverlay: LocalCursorOverlayState | undefined,
  isInteractive: boolean
): string => {
  if (shouldRenderLocalCursorOverlay(cursorOverlay, isInteractive)) {
    return 'none';
  }
  if (!isInteractive || !cursorOverlay?.visible || cursorOverlay.source === 'host') {
    return 'default';
  }
  if (!cursorOverlay.nativeCursor && cursorOverlay.cursorShape === 'text' && !cursorOverlay.pressed) {
    return 'default';
  }
  return cursorOverlay.cursorShape ?? 'default';
};
