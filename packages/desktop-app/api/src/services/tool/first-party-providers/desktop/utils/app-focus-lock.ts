type ReleaseFn = () => void;

interface LockState {
  token: symbol;
  requester: string;
  expiresAt: number;
  timeoutHandle: NodeJS.Timeout;
}

type Waiter = () => void;

/**
 * Global lock to serialize tool executions across concurrent agents.
 * Prevents concurrent agents from interfering with each other during tool execution.
 * Lock auto-releases after 5 seconds to prevent deadlocks.
 */
export class GlobalToolLock {
  private static readonly LOCK_TIMEOUT_MS = 5000;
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
          `⚠️  [GlobalToolLock] Forcing release of expired lock held by ${this.currentLock.requester}`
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

    console.log(`[GlobalToolLock] ${requester} acquired tool lock`);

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
    console.log(`[GlobalToolLock] ${requester} released tool lock`);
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
      `⚠️  [GlobalToolLock] Force releasing lock held by ${this.currentLock.requester} (${reason})`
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

// Backward-compatible alias
export const AppFocusLock = GlobalToolLock;
