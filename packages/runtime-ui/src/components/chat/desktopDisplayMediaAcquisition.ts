import { withOwnedDesktopCaptureTimeout } from './remoteDesktopCaptureOwnership';

type DisplayMediaAcquisitionState = { pending: Promise<MediaStream> | null };

// The Electron bridge has one pending target per renderer. Retain its owner
// across provider remounts and Vite updates while native capture is unresolved.
const renderer = globalThis as typeof globalThis & {
  __AGLIT_DESKTOP_DISPLAY_MEDIA_ACQUISITION__?: DisplayMediaAcquisitionState;
};
const state = renderer.__AGLIT_DESKTOP_DISPLAY_MEDIA_ACQUISITION__ ??= { pending: null };

export function isDesktopDisplayMediaAcquisitionPending(): boolean {
  return state.pending !== null;
}

/** Register the target and acquire its stream under one renderer-local owner. */
export function acquireDesktopDisplayMedia(
  operation: (assertActive: () => void) => Promise<MediaStream>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<MediaStream> {
  if (state.pending) {
    // A timed-out native request cannot be cancelled. Do not overwrite its
    // target or start source-id capture while native startup is still pending.
    return Promise.reject(new Error('Another desktop capture is still starting. Complete any recording permission prompt on the remote computer, then retry.'));
  }
  let active = true;
  const deadline = performance.now() + timeoutMs;
  const assertActive = () => {
    if (!active || performance.now() >= deadline) throw new Error(timeoutMessage);
  };
  const pending = Promise.resolve().then(() => operation(assertActive));
  state.pending = pending;
  const release = () => {
    if (state.pending === pending) state.pending = null;
  };
  // Release only on actual native settlement, independently of the caller's
  // deadline. The timeout helper stops every late stream owned by this attempt.
  void pending.then(release, release);
  return withOwnedDesktopCaptureTimeout(pending, timeoutMs, timeoutMessage)
    .finally(() => { active = false; });
}
