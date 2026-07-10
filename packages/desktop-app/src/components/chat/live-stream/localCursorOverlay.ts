import type { LocalCursorOverlayState } from './useWebRtcLiveStreamInteractions';

export const shouldRenderLocalCursorOverlay = (
  cursorOverlay: LocalCursorOverlayState | undefined,
  isInteractive: boolean
): boolean => {
  if (!isInteractive || !cursorOverlay?.visible || cursorOverlay.source === 'host') {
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
