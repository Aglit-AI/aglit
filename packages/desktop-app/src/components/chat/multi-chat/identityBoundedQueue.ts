type QueueEntry<T> = {
  identity: string;
  operation: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

export class IdentityBoundedQueue {
  private readonly queued: QueueEntry<unknown>[] = [];
  private readonly pendingByIdentity = new Map<string, Promise<unknown>>();
  private activeCount = 0;

  constructor(private readonly maxConcurrent: number) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('maxConcurrent must be a positive integer');
    }
  }

  run<T>(identity: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.pendingByIdentity.get(identity);
    if (existing) return existing as Promise<T>;

    const promise = new Promise<T>((resolve, reject) => {
      this.queued.push({ identity, operation, resolve, reject } as QueueEntry<unknown>);
      this.drain();
    }).finally(() => {
      this.pendingByIdentity.delete(identity);
    });
    this.pendingByIdentity.set(identity, promise);
    return promise;
  }

  private drain(): void {
    while (this.activeCount < this.maxConcurrent) {
      const entry = this.queued.shift();
      if (!entry) return;
      this.activeCount += 1;
      let operation: Promise<unknown>;
      try {
        operation = entry.operation();
      } catch (error) {
        operation = Promise.reject(error);
      }
      void operation.then(entry.resolve, entry.reject).finally(() => {
        this.activeCount -= 1;
        this.drain();
      });
    }
  }
}
