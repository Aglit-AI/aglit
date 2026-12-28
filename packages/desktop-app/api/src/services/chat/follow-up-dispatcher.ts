import { randomUUID } from 'crypto';

export interface FollowUpIntent {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  messageId: string;
  userInitiated: boolean;
  verifiedInput?: true;
  failedTurnRetry?: { failedAt: number; inputSequence: number; attempt: number; dueAt: number };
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
  publishFailedTurnRetry?(intent: FollowUpIntent): Promise<boolean>;
  canLaunchFailedTurnRetry?(intent: FollowUpIntent): Promise<boolean>;
  reconcileVerified?(intent: FollowUpIntent, canPublish: () => boolean): Promise<'missing' | 'delivered' | 'pending' | 'ready'>;
  stopped(intent: FollowUpIntent, acceptedAt: number): boolean;
  launch(intent: FollowUpIntent, isStillAdmitted: () => boolean, acceptedAt: number): Promise<boolean | 'retired'>;
}

const retryState = globalThis as typeof globalThis & {
  __aglitFollowUpRetryTimers?: Map<string, ReturnType<typeof setTimeout>>;
};
const retryTimers = retryState.__aglitFollowUpRetryTimers ??= new Map();
/**
 * One input that keeps asking for a launch means its chat cannot start here (its task
 * moved to another computer, or a launch is already in flight). Unpaced, one such chat
 * relaunched 4,086 times in an hour. Wait before attempt 2, 3 and every later one.
 * Ordinary launch contention waits at most 30 seconds. Provider refusals are separate.
 */
const LAUNCH_SPACING_MS = [5_000, 10_000, 30_000];
const pacingState = globalThis as typeof globalThis & {
  __aglitFollowUpLaunchPacing?: Map<string, { attempts: number; nextAt: number }>;
};
const launchPacing = pacingState.__aglitFollowUpLaunchPacing ??= new Map();

/** Wake metadata only. The existing mailbox and provider acknowledgement still own the input. */
export class FollowUpDispatcher {
  constructor(private readonly deps: FollowUpDispatchDependencies) {}

  private retry(sessionId: string, delayMs = 5000, timerKey = sessionId): void {
    if (retryTimers.has(timerKey)) return;
    const timer = setTimeout(() => {
      retryTimers.delete(timerKey);
      void this.reconcile(sessionId).catch(error => {
        console.warn('[FollowUpDispatcher] Pending input retry failed', error);
        this.retry(sessionId);
      });
    }, Math.max(1000, delayMs));
    timer.unref?.();
    retryTimers.set(timerKey, timer);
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

  async dispatch(record: FollowUpDispatchRecord, recheckOwner = false): Promise<boolean> {
    const { storage } = this.deps;
    const intent: FollowUpIntent = JSON.parse(record.payload);
    if (intent.failedTurnRetry && !record.ready && intent.failedTurnRetry.dueAt > Date.now()) {
      this.retry(intent.sessionId, intent.failedTurnRetry.dueAt - Date.now(), record.id);
      return false;
    }
    const resourceKey = `chat-follow-up:${intent.sessionId}`;
    // The SQLite worker can reclaim this dispatch after the app exits. Keep
    // a distinct claim per call even when two requests share the same process.
    const ownerId = `follow-up:${process.pid}:${randomUUID()}`;
    if (
      !(await storage.taskRuntime('lease.acquire', {
        resourceKey,
        ownerId,
        expiresAt: Date.now() + 300_000,
      }))
    ) {
      // A wake can overlap the previous owner's last write or app shutdown.
      // Recheck this session promptly. The normal admission and pacing still apply.
      this.retry(intent.sessionId, 1000);
      return false;
    }
    try {
      // Rotate blocked work so a full batch of active sessions cannot starve later input.
      const rotation = await storage.taskRuntime<{ retry_at: number } | null>(
        'follow-up.defer', { id: record.id }
      );
      if (!rotation) return false;
      const stopped = this.deps.stopped(intent, record.created_at);
      if (intent.verifiedInput) {
        if (!this.deps.reconcileVerified) return false;
        try {
          const canPublish = () => !stopped && !this.deps.stopped(intent, record.created_at);
          const state = await this.deps.reconcileVerified(intent, canPublish);
          if (state === 'missing' || state === 'delivered') {
            launchPacing.delete(record.id);
            return false;
          }
          if (!canPublish()) return false;
          this.retry(intent.sessionId);
          if (state !== 'ready') return false;
        } catch (error) {
          if (!stopped) this.retry(intent.sessionId);
          throw error;
        }
      }
      if (!intent.verifiedInput && stopped) {
        await storage.taskRuntime('follow-up.delete', { id: record.id });
        return false;
      }
      if (intent.failedTurnRetry && !record.ready) {
        if (!this.deps.publishFailedTurnRetry || !await this.deps.publishFailedTurnRetry(intent)) {
          await this.forget(record);
          return false;
        }
        await this.ready(record);
      }
      // A targeted wake can carry a snapshot from before the provider refused.
      // Read the durable deadline under the dispatch lease before starting a turn.
      if (rotation.retry_at > Date.now()) {
        this.retry(intent.sessionId, rotation.retry_at - Date.now(), record.id);
        return false;
      }
      if (this.deps.hasOwner(intent.sessionId)) {
        // Only ingress asks for this one extra check. Reconciliation reuses
        // the durable record and never schedules itself behind a live owner.
        if (recheckOwner) this.retry(intent.sessionId, 5000, record.id);
        return false;
      }
      if (!intent.verifiedInput && !this.deps.hasPending(intent.sessionId, intent.messageId)) {
        // A prepare without a mailbox entry can still be an in-flight acceptance. Never
        // delete it here: a crash after publication but before ready must also recover.
        if (record.ready) await storage.taskRuntime('follow-up.delete', { id: record.id });
        launchPacing.delete(record.id);
        return false;
      }
      if (intent.failedTurnRetry && !await this.deps.canLaunchFailedTurnRetry?.(intent)) {
        await this.forget(record);
        return false;
      }
      const now = Date.now();
      const pace = launchPacing.get(record.id);
      if (pace && now < pace.nextAt) {
        this.retry(intent.sessionId, pace.nextAt - now, record.id);
        return false;
      }
      const attempts = (pace?.attempts ?? 0) + 1;
      launchPacing.delete(record.id);
      launchPacing.set(record.id, { attempts,
        nextAt: now + LAUNCH_SPACING_MS[Math.min(attempts, LAUNCH_SPACING_MS.length) - 1] });
      if (launchPacing.size > 2000) launchPacing.delete(launchPacing.keys().next().value!);
      try {
        const started = await this.deps.launch(
          intent,
          () => !this.deps.stopped(intent, record.created_at) &&
            (Boolean(intent.verifiedInput) || this.deps.hasPending(intent.sessionId, intent.messageId)),
          record.created_at
        );
        if (started === 'retired') {
          // Only the wake is obsolete. The conversation and mailbox are retained.
          await this.forget(record);
          launchPacing.delete(record.id);
          return false;
        }
        if (!started) this.retry(intent.sessionId);
        return started;
      } catch (error) {
        // A pre-admission failure has not consumed the mailbox entry. Retry the
        // same durable intent after rotation, including after client disconnect.
        this.retry(intent.sessionId);
        throw error;
      }
    } catch (error) {
      if (intent.failedTurnRetry) this.retry(intent.sessionId);
      throw error;
    } finally {
      await storage.taskRuntime('lease.release', { resourceKey, ownerId });
    }
  }

  async restoreFailedTurnRetries(): Promise<void> {
    const records = await this.deps.storage.taskRuntime<Array<Pick<FollowUpDispatchRecord, 'id' | 'session_id'>>>(
      'follow-up.list-failed-turn-retries'
    );
    for (const record of records) this.retry(record.session_id, 1000, record.id);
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
