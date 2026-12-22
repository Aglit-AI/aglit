/**
 * How late a viewer's input is, without trusting the viewer's clock.
 *
 * `now - sentAt` is transit time plus the difference between two devices'
 * clocks. A phone and a computer a few seconds apart made every tap look
 * stale, so clicks were dropped while the picture kept working. The smallest
 * recent value for a viewer is its clock difference plus its best transit time;
 * only the time beyond that is real delay.
 */
const BASELINE_WINDOW_MS = 15_000;
const MAX_TRACKED_VIEWERS = 256;

// Two rolling windows: a baseline lasts 15-30 seconds, so a clock correction on
// either device cannot keep rejecting input afterwards.
type ViewerClock = { windowStartedAt: number; current: number; previous: number };
const viewerClocks = new Map<string, ViewerClock>();

/** Records this message as a sample and returns its delay in milliseconds. */
export const measureRemoteInputDelayMs = (
  viewerKey: string,
  sentAt: number,
  now = Date.now()
): number => {
  const elapsed = now - sentAt;
  let clock = viewerClocks.get(viewerKey);
  const windowAge = clock ? now - clock.windowStartedAt : Number.POSITIVE_INFINITY;
  if (!clock || windowAge < 0 || windowAge >= 2 * BASELINE_WINDOW_MS) {
    clock = { windowStartedAt: now, current: elapsed, previous: Number.POSITIVE_INFINITY };
  } else if (windowAge >= BASELINE_WINDOW_MS) {
    clock = { windowStartedAt: now, current: elapsed, previous: clock.current };
  } else {
    clock.current = Math.min(clock.current, elapsed);
  }
  // Re-insert so the least recently used viewer is the one evicted.
  viewerClocks.delete(viewerKey);
  viewerClocks.set(viewerKey, clock);
  if (viewerClocks.size > MAX_TRACKED_VIEWERS) {
    const oldest = viewerClocks.keys().next().value;
    if (oldest !== undefined) viewerClocks.delete(oldest);
  }
  return elapsed - Math.min(clock.current, clock.previous);
};
