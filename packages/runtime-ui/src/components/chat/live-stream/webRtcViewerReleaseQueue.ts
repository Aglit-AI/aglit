/** Retain exact session cleanup operations until the backend acknowledges them. */
export class WebRtcViewerReleaseQueue {
  private readonly pending = new Set<() => Promise<unknown>>();
  private active: Promise<void> | null = null;

  add(release: () => Promise<unknown>): void {
    this.pending.add(release);
  }

  flush(): Promise<void> {
    if (this.active) return this.active;
    const attempt = async () => {
      while (this.pending.size > 0) {
        const results = await Promise.allSettled(
          [...this.pending].map(async release => {
            await release();
            this.pending.delete(release);
          })
        );
        const failure = results.find(result => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      }
    };
    this.active = attempt().finally(() => {
      this.active = null;
    });
    return this.active;
  }
}
