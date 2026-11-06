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

/** Wake metadata only. The existing mailbox and provider acknowledgement still own the input. */
export class FollowUpDispatcher {
  constructor(private readonly deps: FollowUpDispatchDependencies) {}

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
      return await this.deps.launch(intent);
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
