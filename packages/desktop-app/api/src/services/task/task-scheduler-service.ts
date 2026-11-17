export type ScheduledPassSource = 'Initial' | 'Scheduled' | 'Backfill';

/** Owns the clock and single-flight scan. The task runtime owns leases and launches. */
export class TaskSchedulerService {
  private timer: NodeJS.Timeout | undefined;
  private backfillTimer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private backfillRequested = false;
  private stopped = false;

  constructor(
    private readonly intervalMs: number,
    private readonly runPass: (source: ScheduledPassSource) => Promise<void>,
    private readonly reportError: (source: ScheduledPassSource, error: unknown) => void
  ) {}

  get busy(): boolean {
    return this.inFlight !== undefined;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.runIfIdle('Initial');
    this.timer = setInterval(() => this.runIfIdle('Scheduled'), this.intervalMs);
  }

  requestPass(): void {
    if (this.stopped) return;
    this.backfillRequested = true;
    this.scheduleBackfill();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.backfillTimer);
    this.timer = undefined;
    this.backfillTimer = undefined;
    this.backfillRequested = false;
  }

  private scheduleBackfill(): void {
    if (this.stopped || !this.backfillRequested || this.inFlight || this.backfillTimer) return;
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = undefined;
      this.runIfIdle('Backfill');
    }, 25);
    this.backfillTimer.unref();
  }

  private runIfIdle(source: ScheduledPassSource): void {
    if (this.stopped || this.inFlight) return;
    this.backfillRequested = false;
    clearTimeout(this.backfillTimer);
    this.backfillTimer = undefined;
    // Claim the entire pass before invoking task code, including lease acquisition.
    this.inFlight = Promise.resolve()
      .then(() => { if (!this.stopped) return this.runPass(source); })
      .catch(error => this.reportError(source, error))
      .finally(() => {
        this.inFlight = undefined;
        this.scheduleBackfill();
      });
  }
}
