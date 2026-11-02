/** Coalesce identical reads and cool down failures without caching user data. */
export class RemoteRequestGate {
  private pending = new Map<string, Promise<unknown>>();
  private failures = new Map<string, { count: number; retryAt: number; error: unknown }>();

  run<T>(key: string, request: () => Promise<T>): Promise<T> {
    const pending = this.pending.get(key);
    if (pending) return pending as Promise<T>;
    const failure = this.failures.get(key);
    if (failure && Date.now() < failure.retryAt) return Promise.reject(failure.error);
    let result: Promise<T>;
    try {
      result = request();
    } catch (error) {
      result = Promise.reject(error);
    }
    const promise = Promise.resolve(result)
      .then(
        value => {
          this.failures.delete(key);
          return value;
        },
        error => {
          const count = Math.min((failure?.count ?? 0) + 1, 5);
          this.failures.delete(key);
          this.failures.set(key, {
            count,
            retryAt: Date.now() + Math.min(60_000, 5_000 * 2 ** (count - 1)),
            error,
          });
          // Bound failed-scope bookkeeping; successful responses are never retained.
          if (this.failures.size > 128) this.failures.delete(this.failures.keys().next().value!);
          throw error;
        }
      )
      .finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
}
