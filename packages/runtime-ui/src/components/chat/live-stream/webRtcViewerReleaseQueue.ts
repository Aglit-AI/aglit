type Release = {
  run: () => Promise<unknown>;
  failures: number;
  retryAt: number;
};

/** Retain exact session cleanup operations until the backend acknowledges them. */
export class WebRtcViewerReleaseQueue {
  private readonly pending = new Map<string | symbol, Release>();
  private active: Promise<void> | null = null;

  add(run: () => Promise<unknown>, key: string | symbol = Symbol()): void {
    if (!this.pending.has(key)) this.pending.set(key, { run, failures: 0, retryAt: 0 });
  }

  flush(): Promise<void> {
    if (this.active) return this.active;
    if (!this.pending.size) return Promise.resolve();
    const attempt = async () => {
      let failure: { reason: unknown } | undefined;
      // A stop can arrive during an earlier release. Always drain new work,
      // even if an older lease failed. Avoid replaying every failed DELETE
      // concurrently on each rerender.
      const attempted = new Set<Release>();
      for (;;) {
        const batch = [...this.pending].filter(([, entry]) =>
          !attempted.has(entry) && entry.retryAt <= Date.now()
        ).slice(0, 2);
        if (!batch.length) break;
        await Promise.all(batch.map(async ([key, entry]) => {
          attempted.add(entry);
          try {
            await entry.run();
            this.pending.delete(key);
          } catch (reason) {
            failure ??= { reason };
            entry.failures = Math.min(entry.failures + 1, 6);
            entry.retryAt = Date.now() + 1_000 * 2 ** (entry.failures - 1);
          }
        }));
      }
      if (failure) throw failure.reason;
    };
    // Install the shared promise before invoking a release callback, which
    // can synchronously stop another viewer.
    this.active = Promise.resolve().then(attempt).finally(() => {
      this.active = null;
    });
    return this.active;
  }
}
