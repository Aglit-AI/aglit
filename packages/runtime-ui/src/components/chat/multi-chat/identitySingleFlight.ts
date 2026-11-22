/**
 * Shares one in-flight operation per identity. Device reads share one multiplexed channel,
 * so there is no connection budget to ration: concurrent callers for the same identity get
 * the same promise, and different identities run at once.
 */
export class IdentitySingleFlight {
  private readonly pending = new Map<string, Promise<unknown>>();

  run<T>(identity: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(identity);
    if (existing) return existing as Promise<T>;
    let promise: Promise<T>;
    try {
      promise = operation();
    } catch (error) {
      promise = Promise.reject(error);
    }
    const shared = promise.finally(() => {
      if (this.pending.get(identity) === shared) this.pending.delete(identity);
    });
    this.pending.set(identity, shared);
    return shared;
  }
}
