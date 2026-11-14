import { randomUUID } from 'crypto';

export interface FollowUpIntent {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  messageId: string;
  userInitiated: boolean;
}

export interface FollowUpDispatchRecord {
  id: string;
  session_id: string;
  payload: string;
  ready: number;
  created_at: number;
}

interface FollowUpDispatchDependencies {
  storage: {
    taskRuntime<T>(action: string, payload?: Record<string, unknown>): Promise<T>;
  };
  hasOwner(sessionId: string): boolean;
  hasPending(sessionId: string, messageId: string): boolean;
  stopped(intent: FollowUpIntent, acceptedAt: number): boolean;
  launch(intent: FollowUpIntent): Promise<boolean>;
}

const retryState = globalThis as typeof globalThis & {
  __aglitFollowUpRetryTimers?: Map<string, ReturnType<typeof setTimeout>>;
};
const retryTimers = retryState.__aglitFollowUpRetryTimers ??= new Map();

/** Wake metadata only. The existing mailbox and provider acknowledgement still own the input. */
export class FollowUpDispatcher {
  constructor(private readonly deps: FollowUpDispatchDependencies) {}

  private retry(sessionId: string): void {
    if (retryTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      retryTimers.delete(sessionId);
      void this.reconcile(sessionId).catch(error => {
        console.warn('[FollowUpDispatcher] Pending input retry failed', error);
        this.retry(sessionId);
      });
    }, 5000);
    timer.unref?.();
    retryTimers.set(sessionId, timer);
  }

  prepare(intent: FollowUpIntent): Promise<FollowUpDispatchRecord> {
    return this.deps.storage.taskRuntime('follow-up.prepare', {
      id: JSON.stringify([intent.sessionId, intent.messageId]),
      sessionId: intent.sessionId,
      intent,
    });
  }

  async ready(record: FollowUpDispatchRecord): Promise<void> {
    await this.deps.storage.taskRuntime('follow-up.ready', { id: record.id });
    record.ready = 1;
  }

  async forget(record: FollowUpDispatchRecord): Promise<void> {
    await this.deps.storage.taskRuntime('follow-up.delete', { id: record.id });
  }

  async dispatch(record: FollowUpDispatchRecord): Promise<boolean> {
    const { storage } = this.deps;
    const intent: FollowUpIntent = JSON.parse(record.payload);
    const resourceKey = `chat-follow-up:${intent.sessionId}`;
    const ownerId = randomUUID();
    if (
      !(await storage.taskRuntime('lease.acquire', {
        resourceKey,
        ownerId,
        expiresAt: Date.now() + 300_000,
      }))
    )
      return false;
    try {
      // Rotate blocked work so a full batch of active sessions cannot starve later input.
      await storage.taskRuntime('follow-up.defer', { id: record.id });
      if (this.deps.stopped(intent, record.created_at)) {
        await storage.taskRuntime('follow-up.delete', { id: record.id });
        return false;
      }
      if (this.deps.hasOwner(intent.sessionId)) return false;
      if (!this.deps.hasPending(intent.sessionId, intent.messageId)) {
        // A prepare without a mailbox entry can still be an in-flight acceptance. Never
        // delete it here: a crash after publication but before ready must also recover.
        if (record.ready) await storage.taskRuntime('follow-up.delete', { id: record.id });
        return false;
      }
      try {
        const started = await this.deps.launch(intent);
        if (!started) this.retry(intent.sessionId);
        return started;
      } catch (error) {
        // A pre-admission failure has not consumed the mailbox entry. Retry the
        // same durable intent after rotation, including after client disconnect.
        this.retry(intent.sessionId);
        throw error;
      }
    } finally {
      await storage.taskRuntime('lease.release', { resourceKey, ownerId });
    }
  }

  async reconcile(sessionId?: string): Promise<void> {
    const records = await this.deps.storage.taskRuntime<FollowUpDispatchRecord[]>(
      'follow-up.list',
      { sessionId }
    );
    for (const record of records) {
      try {
        await this.dispatch(record);
      } catch (error) {
        console.warn('[FollowUpDispatcher] Pending input retained after dispatch failure', error);
      }
    }
  }
}
