import { singleton } from 'tsyringe';

// ============================================================================
// HMR-SAFE STATE STORAGE
// ============================================================================
// These Maps must survive Vite HMR reloads. When HMR occurs, this module
// re-executes and tsyringe creates a new singleton instance, losing all
// registered waiters and pending messages. By storing on globalThis, we
// preserve state across reloads so prewarm sessions keep their waiters.
// ============================================================================
interface PendingUserMessageHMRState {
  pendingMessages: Map<string, string[]>;
  lastQueuedAt: Map<string, number>;
  pendingWaiters: Map<string, Set<(message: string) => void>>;
  lastDeliveredAt: Map<string, number>;
  lastDeliveredMessageChars: Map<string, number>;
}

const HMR_STATE_KEY = '__aglit_pending_user_message_hmr_state__';
const globalAny = globalThis as unknown as { [HMR_STATE_KEY]?: PendingUserMessageHMRState };

if (!globalAny[HMR_STATE_KEY]) {
  globalAny[HMR_STATE_KEY] = {
    pendingMessages: new Map<string, string[]>(),
    lastQueuedAt: new Map<string, number>(),
    pendingWaiters: new Map<string, Set<(message: string) => void>>(),
    lastDeliveredAt: new Map<string, number>(),
    lastDeliveredMessageChars: new Map<string, number>(),
  };
}

const hmrState = globalAny[HMR_STATE_KEY];

/**
 * Service for storing pending user messages per session.
 *
 * These messages are injected into the next tool call response as `x_aglit_user_msg`
 * and then cleared. This allows users to send messages that the AI will see
 * in the context of the next tool response.
 */
@singleton()
export class PendingUserMessageService {
  /**
   * Map of sessionId -> pending user messages (FIFO queue)
   * Multiple messages can be pending per session.
   *
   * All Maps are stored on globalThis to survive HMR reloads.
   */
  private pendingMessages = hmrState.pendingMessages;
  private lastQueuedAt = hmrState.lastQueuedAt;
  private pendingWaiters = hmrState.pendingWaiters;
  private lastDeliveredAt = hmrState.lastDeliveredAt;
  private lastDeliveredMessageChars = hmrState.lastDeliveredMessageChars;

  /**
   * Queue a user message to be included in the next tool response
   */
  queue(sessionId: string, message: string): void {
    if (!sessionId || !message?.trim()) {
      return;
    }
    const trimmed = message.trim();
    const queuedAt = Date.now();
    this.lastQueuedAt.set(sessionId, queuedAt);
    const waiters = this.pendingWaiters.get(sessionId);
    if (waiters && waiters.size > 0) {
      this.pendingWaiters.delete(sessionId);
      waiters.forEach(resolve => resolve(trimmed));
      console.log(
        `⏱️ [WaitForMessage] Delivered immediately session=${sessionId} messageChars=${trimmed.length}`
      );
      return;
    }
    const queued = this.pendingMessages.get(sessionId) ?? [];
    queued.push(trimmed);
    this.pendingMessages.set(sessionId, queued);
    console.log(`⏱️ [WaitForMessage] Queued session=${sessionId} messageChars=${trimmed.length}`);
  }

  /**
   * Atomically deliver a message to an active waiter if one exists.
   * Returns true only when a waiter was present and the message was delivered.
   * Does NOT store the message for later delivery.
   */
  tryDeliverToWaiter(sessionId: string, message: string): boolean {
    if (!sessionId || !message?.trim()) {
      return false;
    }
    const waiters = this.pendingWaiters.get(sessionId);
    if (waiters && waiters.size > 0) {
      const trimmed = message.trim();
      this.pendingWaiters.delete(sessionId);
      this.lastQueuedAt.set(sessionId, Date.now());
      waiters.forEach(resolve => resolve(trimmed));
      return true;
    }
    return false;
  }

  /**
   * Get and clear the pending message for a session.
   * Returns null if no message is pending.
   */
  consumePending(sessionId: string): string | null {
    if (!sessionId) {
      return null;
    }
    const queued = this.pendingMessages.get(sessionId);
    if (queued && queued.length > 0) {
      const message = queued.shift() ?? null;
      if (queued.length > 0) {
        this.pendingMessages.set(sessionId, queued);
      } else {
        this.pendingMessages.delete(sessionId);
      }
      return message;
    }
    return null;
  }

  /**
   * Get and clear all pending messages for a session (FIFO order).
   */
  consumeAll(sessionId: string): string[] {
    if (!sessionId) {
      return [];
    }
    const queued = this.pendingMessages.get(sessionId);
    if (!queued || queued.length === 0) {
      return [];
    }
    this.pendingMessages.delete(sessionId);
    return [...queued];
  }

  /**
   * Check if a session has a pending message without consuming it
   */
  hasPending(sessionId: string): boolean {
    const queued = this.pendingMessages.get(sessionId);
    return Boolean(queued && queued.length > 0);
  }

  /**
   * Check if a session currently has an active waiter.
   */
  hasWaiter(sessionId: string): boolean {
    const waiters = this.pendingWaiters.get(sessionId);
    return Boolean(waiters && waiters.size > 0);
  }

  /**
   * Clear the pending message for a session without returning it
   */
  clear(sessionId: string): void {
    this.pendingMessages.delete(sessionId);
    this.lastQueuedAt.delete(sessionId);
    this.lastDeliveredAt.delete(sessionId);
    this.lastDeliveredMessageChars.delete(sessionId);
  }

  /**
   * Clear all pending messages (for cleanup)
   */
  clearAll(): void {
    this.pendingMessages.clear();
    this.pendingWaiters.clear();
    this.lastQueuedAt.clear();
    this.lastDeliveredAt.clear();
    this.lastDeliveredMessageChars.clear();
  }

  /**
   * Cancel all pending waiters for a session.
   * Called when a session is stopped/closed.
   */
  cancelWaiters(sessionId: string): void {
    const waiters = this.pendingWaiters.get(sessionId);
    if (waiters && waiters.size > 0) {
      this.pendingWaiters.delete(sessionId);
      // Resolve all waiters with empty string to signal cancellation
      waiters.forEach(resolve => resolve(''));
    }
    this.pendingMessages.delete(sessionId);
    this.lastQueuedAt.delete(sessionId);
    this.lastDeliveredAt.delete(sessionId);
    this.lastDeliveredMessageChars.delete(sessionId);
  }

  /**
   * Return and clear the last queued timestamp for a session.
   */
  takeLastQueuedAt(sessionId: string): number | null {
    if (!sessionId) {
      return null;
    }
    const queuedAt = this.lastQueuedAt.get(sessionId);
    if (queuedAt !== undefined) {
      this.lastQueuedAt.delete(sessionId);
      return queuedAt;
    }
    return null;
  }

  /**
   * Track when a pending message was delivered to the model (used for latency logs).
   */
  markDelivered(sessionId: string, deliveredAt: number, messageChars?: number | null): void {
    if (!sessionId) {
      return;
    }
    this.lastDeliveredAt.set(sessionId, deliveredAt);
    if (typeof messageChars === 'number') {
      this.lastDeliveredMessageChars.set(sessionId, messageChars);
    }
  }

  /**
   * Return and clear the last delivered timestamp (and size) for a session.
   */
  takeLastDeliveredAt(
    sessionId: string
  ): { deliveredAt: number; messageChars?: number } | null {
    if (!sessionId) {
      return null;
    }
    const deliveredAt = this.lastDeliveredAt.get(sessionId);
    if (deliveredAt === undefined) {
      return null;
    }
    this.lastDeliveredAt.delete(sessionId);
    const messageChars = this.lastDeliveredMessageChars.get(sessionId);
    if (messageChars !== undefined) {
      this.lastDeliveredMessageChars.delete(sessionId);
    }
    return { deliveredAt, messageChars };
  }

  /**
   * Wait for the next pending message (or return immediately if already queued).
   */
  async waitForMessage(sessionId: string, timeoutMs: number): Promise<string | null> {
    if (!sessionId) {
      return null;
    }
    const existing = this.consumePending(sessionId);
    if (existing) {
      return existing;
    }

    return await new Promise<string | null>(resolve => {
      let timeoutHandle: NodeJS.Timeout | null = null;

      const finalize = (value: string | null) => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        resolve(value);
      };

      const waiters = this.pendingWaiters.get(sessionId) ?? new Set<(message: string) => void>();
      const resolver = (message: string) => finalize(message);
      waiters.add(resolver);
      this.pendingWaiters.set(sessionId, waiters);

      timeoutHandle = setTimeout(
        () => {
          const activeWaiters = this.pendingWaiters.get(sessionId);
          if (activeWaiters) {
            activeWaiters.delete(resolver);
            if (activeWaiters.size === 0) {
              this.pendingWaiters.delete(sessionId);
            }
          }
          finalize(null);
        },
        Math.max(0, timeoutMs)
      );
    });
  }
}
