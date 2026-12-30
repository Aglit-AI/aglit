export const RELIABLE_INPUT_MAX_AGE_MS = 3_000;
export const KEYBOARD_INPUT_MAX_AGE_MS = 30_000;

export const getRemoteDesktopInputMaxAgeMs = (type: unknown): number => {
  if (type === 'move' || type === 'mouseDrag' || type === 'scroll') {
    return Number.POSITIVE_INFINITY;
  }
  // Burst typing shares the ordered DataChannel with hover. A 3s click-staleness
  // window drops keystrokes that are still in flight, which looks like a dead
  // keyboard even though heartbeats still land.
  // Clipboard text and dropped files are data the user handed over, not a
  // position-dependent click. A large paste or file can take seconds to cross
  // the channel; dropping it as "stale" silently lost pastes and drops.
  if (type === 'type' || type === 'key' || type === 'clipboard' || type === 'fileDrop') {
    return KEYBOARD_INPUT_MAX_AGE_MS;
  }
  return RELIABLE_INPUT_MAX_AGE_MS;
};
