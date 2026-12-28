export type ScheduledPassSource = 'Initial' | 'Scheduled' | 'Backfill';

/** Owns the clock and single-flight scan. The task runtime owns leases and launches. */
export class TaskSchedulerService {
  private timer: NodeJS.Timeout | undefined;
  private backfillTimer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private backfillRequested = false;
  private stopped = false;
  private refillTimer: NodeJS.Timeout | undefined;

  // An idle pass (nothing running, waiting or due soon) backs the full pass off up to this long.
  // A local task write is seen within one interval through `changeRevision`, which costs nothing.
  static readonly MAX_IDLE_PASS_INTERVAL_MS = 5 * 60_000;
  private idleDelayMs = 0;
  private nextFullPassAt = 0;
  private lastSeenRevision: number | undefined;
  private lastPassStartedAt = 0;

  constructor(
    private readonly intervalMs: number,
    private readonly runPass: (source: ScheduledPassSource) => Promise<boolean | void>,
    private readonly reportError: (source: ScheduledPassSource, error: unknown) => void,
    private readonly changeRevision: () => number = () => 0
  ) {}

  get busy(): boolean {
    return this.inFlight !== undefined;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.runIfIdle('Initial');
    this.timer = setInterval(() => {
      const revision = this.changeRevision();
      const changed = revision !== this.lastSeenRevision;
      if (!changed && Date.now() < this.nextFullPassAt) return;
      this.runIfIdle('Scheduled');
    }, this.intervalMs);
  }

  requestPass(): void {
    if (this.stopped) return;
    this.idleDelayMs = 0;
    this.nextFullPassAt = 0;
    this.backfillRequested = true;
    this.scheduleBackfill();
  }

  // Only confirmed progress with queued successors earns an early pass.
  // Re-enter through the normal lease, generation and single-flight checks.
  requestRefill(): void {
    if (this.stopped || this.refillTimer) return;
    this.refillTimer = setTimeout(() => {
      this.refillTimer = undefined;
      this.requestPass();
    }, 5_000);
    this.refillTimer.unref();
  }

  stop(): void {
    clearTimeout(this.refillTimer);
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.backfillTimer);
    this.timer = undefined;
    this.backfillTimer = undefined;
    this.backfillRequested = false;
  }

  private scheduleBackfill(): void {
    if (this.stopped || !this.backfillRequested || this.inFlight || this.backfillTimer) return;
    // Never let pass-requests chain faster than once a second: a task that re-requests a pass
    // on every pass would otherwise spin the scheduler (seen at ~20 passes per second).
    const sinceLastPass = Date.now() - this.lastPassStartedAt;
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = undefined;
      this.runIfIdle('Backfill');
    }, Math.max(25, 1_000 - sinceLastPass));
    this.backfillTimer.unref();
  }

  private runIfIdle(source: ScheduledPassSource): void {
    if (this.stopped || this.inFlight) return;
    this.backfillRequested = false;
    clearTimeout(this.backfillTimer);
    this.backfillTimer = undefined;
    this.lastPassStartedAt = Date.now();
    // Claim the entire pass before invoking task code, including lease acquisition.
    this.inFlight = Promise.resolve()
      .then(() => { if (!this.stopped) return this.runPass(source); })
      .then(idle => {
        // The pass writes task records itself; only later writes should wake the next one.
        this.lastSeenRevision = this.changeRevision();
        this.idleDelayMs = idle === true
          ? Math.min(Math.max(this.intervalMs, this.idleDelayMs * 2), TaskSchedulerService.MAX_IDLE_PASS_INTERVAL_MS)
          : 0;
        this.nextFullPassAt = Date.now() + this.idleDelayMs;
      })
      .catch(error => {
        this.idleDelayMs = 0;
        this.nextFullPassAt = 0;
        this.reportError(source, error);
      })
      .finally(() => {
        this.inFlight = undefined;
        this.scheduleBackfill();
      });
  }
}
