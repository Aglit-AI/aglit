type QueueEntry<T> = {
  prefetch: boolean;
  operation: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

export class IdentityBoundedQueue {
  private readonly queued: QueueEntry<unknown>[] = [];
  private readonly pendingByIdentity = new Map<string, { entry: QueueEntry<unknown>; promise: Promise<unknown> }>();
  private activePrefetch = false;
  private activeCount = 0;

  constructor(private readonly maxConcurrent: number) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('maxConcurrent must be a positive integer');
    }
  }

  run<T>(identity: string, operation: () => Promise<T>, { prefetch = false } = {}): Promise<T> {
    const existing = this.pendingByIdentity.get(identity);
    if (existing) {
      if (!prefetch) this.prioritize(identity);
      return existing.promise as Promise<T>;
    }

    let entry!: QueueEntry<T>;
    const promise = new Promise<T>((resolve, reject) => {
      entry = { prefetch, operation, resolve, reject };
    }).finally(() => {
      this.pendingByIdentity.delete(identity);
    });
    const queued = entry as QueueEntry<unknown>;
    this.queued.push(queued);
    this.pendingByIdentity.set(identity, { entry: queued, promise });
    this.drain();
    return promise;
  }

  prioritize(identity: string): void {
    const pending = this.pendingByIdentity.get(identity);
    if (!pending?.entry.prefetch) return;
    pending.entry.prefetch = false;
    this.drain();
  }

  private drain(): void {
    while (this.activeCount < this.maxConcurrent) {
      const foregroundIndex = this.queued.findIndex(entry => !entry.prefetch);
      // Only one speculative read can run. A visible chat can use the other lane.
      if (foregroundIndex < 0 && this.activePrefetch) return;
      const [entry] = this.queued.splice(Math.max(0, foregroundIndex), 1);
      if (!entry) return;
      const prefetch = entry.prefetch;
      if (prefetch) this.activePrefetch = true;
      this.activeCount += 1;
      let operation: Promise<unknown>;
      try {
        operation = entry.operation();
      } catch (error) {
        operation = Promise.reject(error);
      }
      void operation.then(entry.resolve, entry.reject).finally(() => {
        this.activeCount -= 1;
        if (prefetch) this.activePrefetch = false;
        this.drain();
      });
    }
  }
}
