type ToolPillWheelEvent = Pick<
  WheelEvent,
  'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey' | 'ctrlKey'
> & { wheelDeltaY?: number };

/** Only redirect discrete wheel input; ambiguous pixel gestures keep native scrolling. */
export const getToolPillMouseWheelDelta = (
  event: ToolPillWheelEvent,
  viewportWidth: number
): number => {
  if (event.shiftKey || event.ctrlKey || event.deltaX !== 0 || event.deltaY === 0) {
    return 0;
  }
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * viewportWidth;

  // Chromium/WebKit expose 120-unit ticks for discrete mouse wheels. Trackpad
  // wheelDeltaY instead tracks the pixel delta (including large momentum events).
  // WheelEvent has no reliable device identifier, so prefer native behavior when
  // that legacy signal is unavailable or looks like a smooth gesture.
  const wheelDelta = event.wheelDeltaY;
  if (
    !wheelDelta ||
    !Number.isFinite(wheelDelta) ||
    Math.abs(wheelDelta) % 120 !== 0 ||
    Math.abs(wheelDelta + event.deltaY * 3) < 0.01
  ) {
    return 0;
  }
  return event.deltaY;
};