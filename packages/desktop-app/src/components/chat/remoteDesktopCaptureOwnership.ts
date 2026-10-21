/** A capture belongs to an exact acquisition, independently of viewer identity. */
export type OwnedDesktopCapture = {
  mediaStream: MediaStream;
  cleanup: (() => void) | null;
};

export type SharedDesktopCapture = OwnedDesktopCapture & {
  key: string;
  refCount: number;
  createdAt: number;
  closed: boolean;
};

export type DesktopCaptureLease = {
  mediaStream: MediaStream;
  release(): void;
};

type IdleCapture = (capture: SharedDesktopCapture) => void;

const live = (stream: MediaStream): boolean =>
  stream.getVideoTracks().some(track => track.readyState === 'live');

const stop = (capture: OwnedDesktopCapture): void => {
  try { capture.cleanup?.(); } catch { /* Track closure still runs. */ }
  for (const track of capture.mediaStream.getTracks()) {
    try { track.stop(); } catch { /* Close every owned track. */ }
  }
};

/** Browser capture cannot be cancelled by Promise.race. Dispose a late success. */
export async function withOwnedDesktopCaptureTimeout(
  operation: Promise<MediaStream>, timeoutMs: number, message: string
): Promise<MediaStream> {
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const error = new Error(message);
  const owned = operation.then(mediaStream => {
    if (abandoned) {
      stop({mediaStream, cleanup: null});
      throw error;
    }
    return mediaStream;
  });
  try {
    return await Promise.race([
      owned,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { abandoned = true; reject(error); }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Serializes only identical capture targets; independent targets stay independent. */
export class DesktopCaptureRegistry {
  readonly entries = new Map<string, SharedDesktopCapture>();
  private readonly pending = new Map<string, Promise<SharedDesktopCapture>>();
  private readonly retired = new Set<SharedDesktopCapture>();
  private epoch = 0;

  private destroy(capture: SharedDesktopCapture): void {
    if (capture.closed) return;
    capture.closed = true;
    if (this.entries.get(capture.key) === capture) this.entries.delete(capture.key);
    this.retired.delete(capture);
    stop(capture);
  }

  teardown(capture: SharedDesktopCapture): void {
    if (capture.refCount === 0) this.destroy(capture);
  }

  /** Retry unavailable audio without interrupting viewers of its live video. */
  retire(key: string, mediaStream: MediaStream): void {
    const capture = this.entries.get(key);
    // An old track event must not retire a replacement for the same target.
    if (!capture || capture.mediaStream !== mediaStream) return;
    this.entries.delete(key);
    if (capture.refCount === 0) this.destroy(capture);
    else this.retired.add(capture);
  }

  private lease(capture: SharedDesktopCapture, idle: IdleCapture): DesktopCaptureLease {
    if (capture.closed ||
        (this.entries.get(capture.key) !== capture && !this.retired.has(capture))) {
      throw new Error('Desktop capture acquisition is no longer current');
    }
    capture.refCount += 1;
    let released = false;
    return {
      mediaStream: capture.mediaStream,
      release: () => {
        if (released) return;
        released = true;
        capture.refCount = Math.max(0, capture.refCount - 1);
        if (capture.refCount !== 0 || capture.closed) return;
        if (this.entries.get(capture.key) !== capture) this.destroy(capture);
        else idle(capture);
      },
    };
  }

  async acquire(key: string, create: () => Promise<OwnedDesktopCapture>, idle: IdleCapture): Promise<DesktopCaptureLease> {
    const epoch = this.epoch;
    const existing = this.entries.get(key);
    if (existing && !existing.closed && live(existing.mediaStream)) return this.lease(existing, idle);
    if (existing) this.destroy(existing);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = Promise.resolve().then(create).then(capture => {
        if (epoch !== this.epoch || !live(capture.mediaStream)) {
          stop(capture);
          throw new Error('Desktop capture owner closed before acquisition completed');
        }
        const entry = {...capture, key, refCount: 0, createdAt: Date.now(), closed: false};
        this.entries.set(key, entry);
        return entry;
      });
      this.pending.set(key, pending);
      const ownedPending = pending;
      void pending.then(
        () => { if (this.pending.get(key) === ownedPending) this.pending.delete(key); },
        () => { if (this.pending.get(key) === ownedPending) this.pending.delete(key); }
      );
    }
    const capture = await pending;
    if (epoch !== this.epoch) throw new Error('Desktop capture owner closed');
    return this.lease(capture, idle);
  }

  /** An already-created debug warm capture must not replace another owner. */
  async adopt(key: string, capture: OwnedDesktopCapture, idle: IdleCapture): Promise<DesktopCaptureLease> {
    let transferred = false;
    try {
      const lease = await this.acquire(key, async () => { transferred = true; return capture; }, idle);
      if (!transferred && lease.mediaStream !== capture.mediaStream) stop(capture);
      return lease;
    } catch (error) {
      if (!transferred) stop(capture);
      throw error;
    }
  }

  dispose(): void {
    this.epoch += 1;
    this.pending.clear();
    for (const capture of this.entries.values()) this.destroy(capture);
    for (const capture of this.retired) this.destroy(capture);
  }
}
