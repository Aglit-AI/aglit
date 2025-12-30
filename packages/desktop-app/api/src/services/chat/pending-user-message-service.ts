import { singleton } from 'tsyringe';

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
   * Map of sessionId -> pending user message
   * Only one message can be pending at a time per session
   */
  private pendingMessages = new Map<string, string>();

  /**
   * Queue a user message to be included in the next tool response
   */
  queue(sessionId: string, message: string): void {
    if (!sessionId || !message?.trim()) {
      return;
    }
    this.pendingMessages.set(sessionId, message.trim());
  }

  /**
   * Get and clear the pending message for a session.
   * Returns null if no message is pending.
   */
  consumePending(sessionId: string): string | null {
    if (!sessionId) {
      return null;
    }
    const message = this.pendingMessages.get(sessionId);
    if (message) {
      this.pendingMessages.delete(sessionId);
      return message;
    }
    return null;
  }

  /**
   * Check if a session has a pending message without consuming it
   */
  hasPending(sessionId: string): boolean {
    return this.pendingMessages.has(sessionId);
  }

  /**
   * Clear the pending message for a session without returning it
   */
  clear(sessionId: string): void {
    this.pendingMessages.delete(sessionId);
  }

  /**
   * Clear all pending messages (for cleanup)
   */
  clearAll(): void {
    this.pendingMessages.clear();
  }
}
