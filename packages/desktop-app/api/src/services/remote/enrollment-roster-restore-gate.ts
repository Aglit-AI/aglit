const ROSTER_RETRY_MS = 15_000;

export class EnrollmentRosterCoolingDown extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Enrollment roster is temporarily unavailable');
  }
}

export class EnrollmentRosterRestoreGate<T> {
  private pending?: Promise<T>;
  private retryAt = 0;

  constructor(private readonly now = Date.now) {}

  get retryAfterSeconds() {
    return Math.max(0, Math.ceil((this.retryAt - this.now()) / 1000));
  }

  async read(readFresh: () => Promise<T>): Promise<T> {
    if (this.retryAfterSeconds) throw new EnrollmentRosterCoolingDown(this.retryAfterSeconds);
    if (this.pending) {
      return this.pending.catch(() => { throw new EnrollmentRosterCoolingDown(this.retryAfterSeconds); });
    }
    const pending = Promise.resolve().then(readFresh).catch(error => {
      this.retryAt = this.now() + ROSTER_RETRY_MS;
      throw error;
    }).finally(() => { this.pending = undefined; });
    this.pending = pending;
    return pending;
  }
}
