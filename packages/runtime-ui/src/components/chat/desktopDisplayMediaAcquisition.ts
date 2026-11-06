type Waiter = {
  resolve: (stream: MediaStream) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Acquisition = { key: string; waiters: Set<Waiter> };
type DisplayMediaAcquisitionState = {
  pending: Promise<MediaStream> | null;
  acquisition?: Acquisition | null;
};

// The Electron bridge has one pending target per renderer. Retain its owner
// across provider remounts and Vite updates while native capture is unresolved.
const renderer = globalThis as typeof globalThis & {
  __AGLIT_DESKTOP_DISPLAY_MEDIA_ACQUISITION__?: DisplayMediaAcquisitionState;
};
const state = renderer.__AGLIT_DESKTOP_DISPLAY_MEDIA_ACQUISITION__ ??= { pending: null };

export class DesktopDisplayMediaPendingError extends Error {
  constructor() {
    super('Desktop capture is still starting. Waiting for the native capture request to finish.');
    this.name = 'DesktopDisplayMediaPendingError';
  }
}

export function isDesktopDisplayMediaAcquisitionPending(): boolean {
  return state.pending !== null;
}

/** Retry the same authorized target without restarting an unfinished native capture. */
export function acquireDesktopDisplayMedia(
  key: string,
  operation: (assertActive: () => void) => Promise<MediaStream>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<MediaStream> {
  if (state.pending && (!state.acquisition || state.acquisition.key !== key)) {
    return Promise.reject(new DesktopDisplayMediaPendingError());
  }
  const existing = state.acquisition;
  const acquisition = existing ?? { key, waiters: new Set<Waiter>() };
  state.acquisition = acquisition;
  const result = new Promise<MediaStream>((resolve, reject) => {
    const waiter: Waiter = {
      resolve, reject,
      timer: setTimeout(() => {
        acquisition.waiters.delete(waiter);
        reject(new DesktopDisplayMediaPendingError());
      }, timeoutMs),
    };
    acquisition.waiters.add(waiter);
  });
  if (existing) return result;

  const assertActive = () => {
    if (state.acquisition !== acquisition || acquisition.waiters.size === 0) {
      throw new Error(timeoutMessage);
    }
  };
  const pending = Promise.resolve().then(() => operation(assertActive));
  state.pending = pending;
  const release = () => {
    if (state.pending === pending) {
      state.pending = null;
      state.acquisition = null;
    }
  };
  void pending.then(stream => {
    release();
    // Transfer native ownership once to a live waiter. An expired caller must
    // not stop the stream that its same-target reconnect is now awaiting.
    const [owner] = acquisition.waiters;
    if (owner) {
      clearTimeout(owner.timer);
      acquisition.waiters.delete(owner);
      owner.resolve(stream);
    } else {
      for (const track of stream.getTracks()) track.stop();
    }
    for (const waiter of acquisition.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new DesktopDisplayMediaPendingError());
    }
    acquisition.waiters.clear();
  }, error => {
    release();
    for (const waiter of acquisition.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    acquisition.waiters.clear();
  });
  return result;
}
