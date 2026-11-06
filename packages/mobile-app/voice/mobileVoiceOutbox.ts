import type { MobileVoiceScope } from './mobileRealtimeVoiceController';

export type MobileVoiceTurn = {
  accountId: string;
  scope: MobileVoiceScope;
  clientMessageId: string;
  text: string;
  createdAt: number;
};
export type MobileVoiceOutboxStorage = {
  /** Resolve only after secure durable persistence. Updates must be serialized by the adapter. */
  save(turn: MobileVoiceTurn): Promise<void>;
  list(accountId: string): Promise<MobileVoiceTurn[]>;
  remove(accountId: string, clientMessageId: string): Promise<void>;
};
type Dependencies = {
  storage: MobileVoiceOutboxStorage;
  getAccountId(): string | null;
  /** Canonical idempotent queue_message receipt, never a fire-and-forget provider ack. */
  deliver(turn: MobileVoiceTurn, signal: AbortSignal): Promise<void>;
  onError?(error: unknown, turn?: MobileVoiceTurn): void;
};

/** Accepted speech survives Stop Voice and process restart, and never crosses accounts. */
export class MobileVoiceOutbox {
  private persistence: Promise<void> = Promise.resolve();
  private flushing: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private abort: AbortController | null = null;
  private epoch = 0;
  private closed = false;
  private rerun = false;
  private rejectedScopes = new Set<string>();
  constructor(private readonly dependencies: Dependencies) {}

  async accept(scope: MobileVoiceScope, text: string, clientMessageId: string): Promise<void> {
    const accountId = this.dependencies.getAccountId();
    if (this.closed || !accountId || !text.trim() || !clientMessageId.trim()) {
      throw new Error('Voice delivery requires an authenticated account and a completed turn.');
    }
    const turn: MobileVoiceTurn = {
      accountId,
      scope: { deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId: scope.sessionId },
      text: text.trim(),
      clientMessageId,
      createdAt: Date.now(),
    };
    const saved = this.persistence
      .catch(() => {})
      .then(async () => {
        if (this.closed || this.dependencies.getAccountId() !== accountId) {
          throw new Error('Voice account changed before the request was saved.');
        }
        const existing = (await this.dependencies.storage.list(accountId)).find(
          item => item.clientMessageId === clientMessageId
        );
        if (existing) {
          if (
            existing.text !== turn.text ||
            this.scopeKey(existing) !== this.scopeKey(turn)
          ) {
            throw new Error('Voice request identity already belongs to a different turn.');
          }
        } else {
          await this.dependencies.storage.save(turn);
        }
      });
    this.persistence = saved;
    await saved;
    // Local acceptance is persistence. A slow network must not hold the next speech turn.
    this.resume();
  }

  private scopeKey(turn: MobileVoiceTurn): string {
    const { deviceId, employeeId, sessionId } = turn.scope;
    return JSON.stringify([turn.accountId, deviceId, employeeId, sessionId]);
  }

  resume(retryRejectedScopes = false): void {
    if (this.closed) return;
    if (retryRejectedScopes) this.rejectedScopes.clear();
    if (this.flushing) {
      this.rerun = true;
      return;
    }
    this.rerun = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const accountId = this.dependencies.getAccountId();
    if (!accountId) return;
    const epoch = this.epoch;
    const abort = new AbortController();
    this.abort = abort;
    const flushing = (async () => {
      let delivering: MobileVoiceTurn | undefined;
      try {
        while (
          !this.closed &&
          epoch === this.epoch &&
          this.dependencies.getAccountId() === accountId
        ) {
          await this.persistence.catch(() => {});
          delivering = undefined;
          const turn: MobileVoiceTurn | undefined = (await this.dependencies.storage.list(accountId))
            .sort((a, b) => a.createdAt - b.createdAt)
            .find(item => !this.rejectedScopes.has(this.scopeKey(item)));
          if (!turn) return;
          if (turn.accountId !== accountId) throw new Error('Voice outbox account mismatch.');
          delivering = turn;
          try {
            await this.dependencies.deliver(turn, abort.signal);
          } catch (error) {
            if (abort.signal.aborted || this.closed || epoch !== this.epoch) throw error;
            const status =
              error && typeof error === 'object' && 'status' in error
                ? Number((error as { status: unknown }).status)
                : null;
            if (status === 401 || status === 403 || status === 404 || status === 409) {
              // Preserve the rejected chat, while allowing independent chats to reach their receipts.
              this.rejectedScopes.add(this.scopeKey(turn));
              this.dependencies.onError?.(error, turn);
              continue;
            }
            throw error;
          }
          // A receipt belongs to this exact account and ID even if the account changed in flight.
          await this.dependencies.storage.remove(accountId, turn.clientMessageId);
        }
      } catch (error) {
        if (abort.signal.aborted || this.closed || epoch !== this.epoch) return;
        this.dependencies.onError?.(error, delivering);
        const status =
          error && typeof error === 'object' && 'status' in error
            ? Number((error as { status: unknown }).status)
            : null;
        // Revoked/changed authorization needs the native account restored before another attempt.
        if (status !== 401 && status !== 403 && status !== 404 && status !== 409) {
          this.retry = setTimeout(() => {
            this.retry = null;
            this.resume();
          }, 5_000);
        }
      }
    })();
    this.flushing = flushing;
    void flushing.finally(() => {
      if (this.flushing === flushing) this.flushing = null;
      if (this.abort === abort) this.abort = null;
      if (this.rerun && !this.retry) this.resume();
    });
  }

  /** Auth changes stop retries, preserving saved turns for the original account. */
  suspend(): void {
    ++this.epoch;
    this.rerun = false;
    this.rejectedScopes.clear();
    this.abort?.abort();
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  close(): void {
    this.closed = true;
    this.suspend();
  }
}
