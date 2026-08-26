type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

export class RemoteAccessResourceLoadCoordinator<T> {
  private readonly cache = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 64,
    private readonly now: () => number = Date.now
  ) {}

  load(key: string, loader: () => Promise<T>): Promise<T> {
    const cached = this.cache.get(key);
    const now = this.now();
    if (cached && cached.expiresAt > now) {
      return Promise.resolve(cached.value);
    }
    if (cached) {
      this.cache.delete(key);
    }

    const active = this.inFlight.get(key);
    if (active) {
      return active;
    }

    const pending = loader()
      .then(value => {
        this.cache.set(key, { value, expiresAt: this.now() + this.ttlMs });
        this.prune();
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === pending) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, pending);
    return pending;
  }

  clear(): void {
    this.cache.clear();
    this.inFlight.clear();
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) {
        this.cache.delete(key);
      }
    }
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }
}
