/** Full state snapshots supersede queued snapshots; the in-flight write is never replaced. */
export class CoalescedStateWriter<T> {
  private pending: { value: T } | undefined;
  private running: Promise<void> | undefined;

  constructor(private readonly write: (value: T) => Promise<void>) {}

  enqueue(value: T): Promise<void> {
    this.pending = { value };
    if (!this.running) {
      this.running = Promise.resolve().then(() => this.drain());
    }
    return this.running;
  }

  private async drain(): Promise<void> {
    let failure: unknown;
    let failed = false;
    while (this.pending) {
      const next = this.pending;
      this.pending = undefined;
      try {
        await this.write(next.value);
      } catch (error) {
        failure = error;
        failed = true;
      }
    }
    // Clear synchronously with the last pending check, so a new enqueue cannot be stranded.
    this.running = undefined;
    if (failed) throw failure;
  }
}
