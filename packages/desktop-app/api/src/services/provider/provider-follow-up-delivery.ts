import type { FileStorageManager } from '../core/file-storage-manager';
import type { PendingUserMessageEntry } from '../chat/pending-user-message-service';

interface FollowUpMailbox {
  consumeAllEntries(sessionId: string): PendingUserMessageEntry[];
  restoreEntries(sessionId: string, entries: PendingUserMessageEntry[]): void;
}

/** Deliver queued input even when a recovered provider produces no tool calls. */
export const takeProviderFollowUps = (mailbox: FollowUpMailbox, sessionId: string) => {
  const entries = mailbox.consumeAllEntries(sessionId);
  let accepted = false;
  let restored = false;
  return {
    appendTo(prompt: string): string {
      if (entries.length === 0) return prompt;
      // Each message already carries its authenticated attribution. Preserve it verbatim;
      // never promote employee coordination into human or system authority.
      return [
        prompt,
        'Queued follow-ups received after the preceding request, in arrival order:',
        ...entries.map(entry => entry.message),
      ].join('\n\n');
    },
    async deferRefused(storage: FileStorageManager, retryAfterMs: number): Promise<boolean> {
      if (accepted || restored) return false;
      let deferred = false;
      for (const entry of entries) {
        if (entry.idempotencyKey && await storage.taskRuntime<boolean>('follow-up.refused', {
          id: JSON.stringify([sessionId, entry.idempotencyKey]), retryAfterMs,
        })) {
          deferred = true;
        }
      }
      return deferred;
    },
    accept(): void {
      accepted = true;
    },
    restoreIfUnaccepted(): void {
      if (accepted || restored || entries.length === 0) return;
      mailbox.restoreEntries(sessionId, entries);
      restored = true;
    },
  };
};
