/// <reference types="jest" />
/**
 * follow-up-queue.test.ts
 *
 * Unit tests for follow-up message queueing behavior.
 */

type PendingPayload = {
  message: string;
  voiceMode?: boolean;
};

class FollowUpQueue {
  private isSending = false;
  private queue: PendingPayload[] = [];

  start(payload: PendingPayload): { queued: boolean } {
    if (this.isSending) {
      this.queue.push(payload);
      return { queued: true };
    }
    this.isSending = true;
    return { queued: false };
  }

  complete(): PendingPayload | null {
    this.isSending = false;
    return this.queue.shift() ?? null;
  }

  getPending(): PendingPayload[] {
    return [...this.queue];
  }
}

describe('Follow-up message queueing', () => {
  it('should queue follow-up messages while a send is in progress', () => {
    const queue = new FollowUpQueue();

    expect(queue.start({ message: 'first' }).queued).toBe(false);
    expect(queue.start({ message: 'second' }).queued).toBe(true);
    expect(queue.start({ message: 'third', voiceMode: true }).queued).toBe(true);

    const pending = queue.getPending().map(item => item.message);
    expect(pending).toEqual(['second', 'third']);
  });

  it('should drain queued messages after completion in FIFO order', () => {
    const queue = new FollowUpQueue();

    queue.start({ message: 'first' });
    queue.start({ message: 'second' });
    queue.start({ message: 'third' });

    const next = queue.complete();
    expect(next?.message).toBe('second');

    queue.start(next as PendingPayload);
    const nextAfter = queue.complete();
    expect(nextAfter?.message).toBe('third');
  });
});
