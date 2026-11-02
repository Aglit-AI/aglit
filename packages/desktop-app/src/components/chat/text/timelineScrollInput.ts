import { isTimelineNearBottom } from './timelineScrollPosition';

type TimelineViewport = Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>;

// Shared by wheel and touch input; deltaY is the intended movement in pixels.
export function handleTimelineScrollInput(
  viewport: TimelineViewport | null,
  deltaY: number,
  cancelAnimation: () => void,
  pauseFollowing: () => void
) {
  cancelAnimation();
  if (
    viewport &&
    deltaY < 0 &&
    !isTimelineNearBottom(
      viewport.scrollHeight,
      Math.max(0, viewport.scrollTop + deltaY),
      viewport.clientHeight
    )
  ) {
    // Pause before the browser applies a large gesture so queued follows cannot
    // fight the reader. A tiny gesture (or overscroll on a short chat) keeps the
    // same following margin as the subsequent scroll-position listener.
    pauseFollowing();
  }
}

export function timelineWheelDeltaPixels(deltaY: number, deltaMode: number, clientHeight: number) {
  return deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? clientHeight : 1);
}