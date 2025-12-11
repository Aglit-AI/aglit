type ReleaseFn = () => void;

interface LockState {
  token: symbol;
  requester: string;
  expiresAt: number;
  timeoutHandle: NodeJS.Timeout;
}

type Waiter = () => void;

/**
 * Global lock to serialize desktop focus-sensitive operations (click/type) across providers.
 * Prevents competing tools from stealing focus mid-action while ensuring we recover after 3s.
 */
export class AppFocusLock {
  private static readonly LOCK_TIMEOUT_MS = 3000;
  private static currentLock: LockState | null = null;
  private static waiters: Waiter[] = [];

  static async runWithLock<T>(requester: string, action: () => Promise<T>): Promise<T> {
    const release = await this.acquire(requester);
    try {
      return await action();
    } finally {
      release();
    }
  }

  private static async acquire(requester: string): Promise<ReleaseFn> {
    const token = Symbol(requester);

    while (true) {
      const now = Date.now();

      if (!this.currentLock) {
        break;
      }

      if (now > this.currentLock.expiresAt) {
        console.warn(
          `⚠️  [AppFocusLock] Forcing release of expired lock held by ${this.currentLock.requester}`
        );
        this.forceRelease('expired');
        continue;
      }

      await new Promise<void>(resolve => this.waiters.push(resolve));
    }

    const timeoutHandle = setTimeout(() => {
      this.forceRelease(`timed out after ${this.LOCK_TIMEOUT_MS}ms`, token);
    }, this.LOCK_TIMEOUT_MS);

    this.currentLock = {
      token,
      requester,
      timeoutHandle,
      expiresAt: Date.now() + this.LOCK_TIMEOUT_MS,
    };

    console.log(`[AppFocusLock] ${requester} acquired focus lock`);

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.release(token, requester);
    };
  }

  private static release(token: symbol, requester: string): void {
    if (!this.currentLock || this.currentLock.token !== token) {
      return;
    }

    clearTimeout(this.currentLock.timeoutHandle);
    this.currentLock = null;
    console.log(`[AppFocusLock] ${requester} released focus lock`);
    this.wakeNext();
  }

  private static forceRelease(reason: string, token?: symbol): void {
    if (!this.currentLock) {
      return;
    }

    if (token && this.currentLock.token !== token) {
      return;
    }

    clearTimeout(this.currentLock.timeoutHandle);
    console.warn(
      `⚠️  [AppFocusLock] Force releasing lock held by ${this.currentLock.requester} (${reason})`
    );
    this.currentLock = null;
    this.wakeNext();
  }

  private static wakeNext(): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter();
    }
  }
}
