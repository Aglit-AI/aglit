type ReadUser<User> = () => Promise<User | null>;
type Events = { complete(): void; failed(): void; changed(): void; refresh(): void };
type Clock = { now(): number; schedule(callback: () => void, milliseconds: number): () => void };

/** Own renderer observation only. Stopping it never cancels a native login transaction. */
export function createAuthObserver<User>(options: {
  setUser(user: User | null): void;
  setResolved(): void;
  setSigningIn(value: boolean): void;
  attachEvents(events: Events): () => void;
  clock?: Clock;
  pollIntervalMs?: number;
  pollDurationMs?: number;
}) {
  const clock: Clock = options.clock ?? { now: () => Date.now(), schedule(callback, milliseconds) {
    const timer = setTimeout(callback, milliseconds);
    return () => clearTimeout(timer);
  } };
  const subscribers = new Map<symbol, ReadUser<User>>();
  let generation = 0, pauses = 0;
  let pending: { generation: number; promise: Promise<void> } | undefined;
  let detachEvents: (() => void) | undefined;
  let cancelStartup: (() => void) | undefined;
  let cancelPoll: (() => void) | undefined;
  let cancelWindow: (() => void) | undefined;
  let pollDeadline: number | undefined;
  const stopPolling = () => {
    cancelPoll?.(); cancelPoll = undefined;
    cancelWindow?.(); cancelWindow = undefined;
    pollDeadline = undefined;
  };
  const invalidate = () => { generation++; pending = undefined; stopPolling(); };
  const check = (): Promise<void> => {
    cancelStartup?.(); cancelStartup = undefined;
    if (pauses || !subscribers.size) return Promise.resolve();
    if (pending?.generation === generation) return pending.promise;
    const read = subscribers.values().next().value!;
    const current = { generation, promise: Promise.resolve() };
    pending = current;
    const valid = () => generation === current.generation && !pauses && subscribers.size > 0;
    current.promise = Promise.resolve().then(read).then(user => {
      if (!valid()) return;
      options.setUser(user);
      options.setResolved();
      if (user) { stopPolling(); options.setSigningIn(false); }
    }, error => {
      if (!valid()) return;
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      // A failed transport read cannot tell us whether the account signed out.
      // Explicit null, authentication denials, and account changes still clear it.
      if (!(error instanceof TypeError) && !(typeof status === 'number' && status >= 500 && status < 600)) {
        options.setUser(null);
      }
      options.setResolved();
    }).finally(() => { if (pending === current) pending = undefined; });
    return current.promise;
  };
  const complete = () => { invalidate(); options.setSigningIn(false); void check(); };
  const events: Events = {
    complete,
    failed() { invalidate(); options.setSigningIn(false); },
    changed() { invalidate(); options.setUser(null); options.setSigningIn(false); void check(); },
    refresh() { void check(); },
  };
  return {
    check,
    invalidate,
    subscribe(read: ReadUser<User>) {
      const id = Symbol('auth subscriber');
      subscribers.set(id, read);
      if (subscribers.size === 1) {
        detachEvents = options.attachEvents(events);
        cancelStartup = clock.schedule(() => { cancelStartup = undefined; void check(); }, 0);
      }
      let removed = false;
      return () => {
        if (removed) return;
        removed = true; subscribers.delete(id);
        if (!subscribers.size) {
          invalidate(); cancelStartup?.(); cancelStartup = undefined;
          // Unmounting releases renderer busy state, not the native login transaction.
          options.setSigningIn(false);
          detachEvents?.(); detachEvents = undefined;
        }
      };
    },
    poll() {
      // Retrying sign-in reuses this observer rather than adding another timer chain.
      if (pauses || !subscribers.size || pollDeadline !== undefined) return;
      const observedGeneration = generation;
      const duration = options.pollDurationMs ?? 5 * 60_000;
      pollDeadline = clock.now() + duration;
      // Expiry releases only this observation, even if its status request never settles.
      cancelWindow = clock.schedule(() => {
        invalidate(); options.setSigningIn(false);
      }, duration);
      const tick = async () => {
        await check();
        if (observedGeneration !== generation || pollDeadline === undefined) return;
        // The native callback and focus listeners remain attached after this observation window.
        if (clock.now() >= pollDeadline) { stopPolling(); return; }
        cancelPoll = clock.schedule(() => { cancelPoll = undefined; void tick(); }, options.pollIntervalMs ?? 2000);
      };
      void tick();
    },
    pause() {
      pauses++; invalidate();
      let resumed = false;
      return () => { if (!resumed) { resumed = true; pauses--; invalidate(); } };
    },
  };
}
