type TimelineViewport = Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>;

// Shared by wheel and touch input; deltaY is the intended movement in pixels.
export function handleTimelineScrollInput(
  viewport: TimelineViewport | null,
  deltaY: number,
  cancelAnimation: () => void,
  pauseFollowing: () => void,
  requestOlderHistory?: () => void
) {
  cancelAnimation();
  // At the top, wheel/touch intent produces no scroll event. This also covers
  // short pages that do not overflow yet but still have older history.
  if (viewport && deltaY < 0 && viewport.scrollTop <= 2) {
    requestOlderHistory?.();
  }
  if (
    viewport &&
    deltaY < 0 &&
    viewport.scrollTop > 0 &&
    viewport.scrollHeight > viewport.clientHeight
  ) {
    // Pause on the first upward movement so streaming updates cannot repeatedly
    // pull small touch gestures back to the end of the conversation.
    pauseFollowing();
  }
}

export function timelineWheelDeltaPixels(deltaY: number, deltaMode: number, clientHeight: number) {
  return deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? clientHeight : 1);
}