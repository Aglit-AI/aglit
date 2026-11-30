import { randomUUID } from 'node:crypto';
import type { TaskRunDetail, P1TaskListRunsOutput } from '@aglit-ai/types';

export interface TaskRuntimeStorage {
  taskRuntime<T>(action: string, payload?: Record<string, unknown>): Promise<T>;
}

export type TaskRunSummaryPage = Pick<
  P1TaskListRunsOutput, 'runs' | 'has_more' | 'next_cursor' | 'detail_read_required'
> & { legacyImportMissing: boolean };

export type DurableTaskPriority = 'p0' | 'p1' | 'p2';
export type DurableTaskRunState =
  | 'waiting'
  | 'starting'
  | 'running'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type DurableTaskPrerequisiteState = {
  state: DurableTaskRunState;
  updatedAt: number;
  lastActivityAt: number;
  hasUnfinished: boolean;
};

export type DurableTaskRun = {
  id: string;
  taskId: string;
  sessionId: string | null;
  triggerKind: string;
  triggerKey: string;
  priority: DurableTaskPriority;
  state: DurableTaskRunState;
  payload: Record<string, unknown> | null;
  ownerId: string | null;
  leaseExpiresAt: number | null;
  providerPid: number | null;
  resourceKey: string | null;
  waitReason: string | null;
  waitCondition: Record<string, unknown> | null;
  availableAt: number;
  enqueuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  attempt: number;
  updatedAt: number;
};

export type DurableTaskExecutionEvidence = {
  run: DurableTaskRun;
  pausePayload: Record<string, unknown> | null;
  pauseCreatedAt: number | null;
};

export type DurableTaskFinishResult = {
  changed: boolean;
  row: RuntimeRunRow;
};

export type DurableTaskRuntimeEvent = {
  sequence: number;
  runId: string;
  type: string;
  idempotencyKey: string;
  payload: Record<string, unknown> | null;
  createdAt: number;
};

type RuntimeRunRow = {
  id: string;
  task_id: string;
  session_id: string | null;
  trigger_kind: string;
  trigger_key: string;
  priority: number;
  state: DurableTaskRunState;
  payload: string | null;
  owner_id: string | null;
  lease_expires_at: number | null;
  provider_pid: number | null;
  resource_key: string | null;
  wait_reason: string | null;
  wait_condition: string | null;
  available_at: number;
  enqueued_at: number;
  started_at: number | null;
  finished_at: number | null;
  attempt: number;
  updated_at: number;
};

const priorityRank: Record<DurableTaskPriority, number> = { p0: 0, p1: 1, p2: 2 };
const priorities: DurableTaskPriority[] = ['p0', 'p1', 'p2'];

function mapRun(row: RuntimeRunRow | null): DurableTaskRun | null {
  if (!row) return null;
  return {
    id: row.id,
    taskId: row.task_id,
    sessionId: row.session_id,
    triggerKind: row.trigger_kind,
    triggerKey: row.trigger_key,
    priority: priorities[row.priority] ?? 'p2',
    state: row.state,
    payload: row.payload ? (JSON.parse(row.payload) as Record<string, unknown>) : null,
    ownerId: row.owner_id,
    leaseExpiresAt: row.lease_expires_at,
    providerPid: row.provider_pid,
    resourceKey: row.resource_key,
    waitReason: row.wait_reason,
    waitCondition: row.wait_condition
      ? (JSON.parse(row.wait_condition) as Record<string, unknown>)
      : null,
    availableAt: row.available_at,
    enqueuedAt: row.enqueued_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    attempt: row.attempt,
    updatedAt: row.updated_at,
  };
}

function mapEvent(
  row: {
    sequence: number;
    run_id: string;
    type: string;
    idempotency_key: string;
    payload: string | null;
    created_at: number;
  } | null
): DurableTaskRuntimeEvent | null {
  if (!row) return null;
  return {
    sequence: row.sequence,
    runId: row.run_id,
    type: row.type,
    idempotencyKey: row.idempotency_key,
    payload: row.payload ? (JSON.parse(row.payload) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  };
}

/**
 * Durable task/run/event ownership. Trigger adapters may only call enqueue;
 * provider execution and completion are owned by the worker that claims a run.
 */
export class DurableTaskRuntimeStore {
  constructor(private readonly storage: TaskRuntimeStorage) {}

  async acquireLease(
    resourceKey: string,
    ownerId: string,
    leaseMs: number,
    runId?: string
  ): Promise<boolean> {
    const now = Date.now();
    const lease = await this.storage.taskRuntime<unknown>('lease.acquire', {
      resourceKey,
      ownerId,
      runId,
      now,
      expiresAt: now + leaseMs,
    });
    return lease !== null;
  }

  releaseLease(resourceKey: string, ownerId: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('lease.release', { resourceKey, ownerId });
  }

  isLeaseAvailable(resourceKey: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('lease.available', {
      resourceKey,
      now: Date.now(),
    });
  }

  /** Cancel only an absent admission; an existing run retains its original owner. */
  fenceUnstartedAdmission(input: { runId: string; binding: string }): Promise<{
    runId: string; binding: string; createdAt: number;
  } | null> {
    return this.storage.taskRuntime('run.fence-unstarted-admission', input);
  }

  /** Verify a previous cancellation without creating a fence or changing a run. */
  readUnstartedAdmissionFence(input: { runId: string; binding: string }): Promise<{
    runId: string; binding: string; createdAt: number;
  } | null> {
    return this.storage.taskRuntime('run.read-admission-fence', input);
  }

  async enqueue(input: {
    taskId: string;
    sessionId?: string;
    triggerKind: string;
    triggerKey: string;
    priority?: DurableTaskPriority;
    availableAt?: number;
    payload?: Record<string, unknown>;
    runId?: string;
    resourceKey?: string;
  }): Promise<DurableTaskRun> {
    const row = await this.storage.taskRuntime<RuntimeRunRow>('run.enqueue', {
      id: input.runId ?? randomUUID(),
      taskId: input.taskId,
      sessionId: input.sessionId,
      triggerKind: input.triggerKind,
      triggerKey: input.triggerKey,
      priority: priorityRank[input.priority ?? 'p2'],
      availableAt: input.availableAt,
      payload: input.payload,
      resourceKey: input.resourceKey,
    });
    return mapRun(row)!;
  }

  async claimNext(ownerId: string, leaseMs: number): Promise<DurableTaskRun | null> {
    const now = Date.now();
    const row = await this.storage.taskRuntime<RuntimeRunRow | null>('run.claim', {
      ownerId,
      now,
      expiresAt: now + leaseMs,
    });
    return mapRun(row);
  }

  async claim(runId: string, ownerId: string, leaseMs: number): Promise<DurableTaskRun | null> {
    const now = Date.now();
    const row = await this.storage.taskRuntime<RuntimeRunRow | null>('run.claim-id', {
      runId,
      ownerId,
      now,
      expiresAt: now + leaseMs,
    });
    return mapRun(row);
  }

  heartbeat(runId: string, ownerId: string, leaseMs: number): Promise<boolean> {
    const now = Date.now();
    return this.storage.taskRuntime<boolean>('run.heartbeat', {
      runId,
      ownerId,
      now,
      expiresAt: now + leaseMs,
    });
  }

  attachProvider(
    runId: string,
    ownerId: string,
    providerPid: number,
    sessionId?: string
  ): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.attach-provider', {
      runId,
      ownerId,
      providerPid,
      sessionId,
    });
  }

  rebindProviderlessSession(input: {
    runId: string;
    taskId: string;
    priorSessionId: string;
    sessionId: string;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.rebind-providerless-session', input);
  }

  attachProviderForRun(input: {
    runId: string;
    taskId: string;
    sessionId: string;
    ownerId: string;
    providerPid: number;
    expectedProviderPid: number | null;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.attach-provider-for-run', input);
  }

  adoptProviderOwner(input: {
    runId: string;
    taskId: string;
    sessionId: string;
    providerPid: number;
    priorOwnerId: string;
    ownerId: string;
    leaseMs: number;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.adopt-provider-owner', input);
  }

  takeoverStaleProviderOwner(input: {
    runId: string;
    taskId: string;
    sessionId: string;
    priorOwnerId: string;
    priorProviderPid: number | null;
    ownerId: string;
    leaseMs: number;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.takeover-stale-provider-owner', input);
  }

  requeueOwnedProviderRun(input: {
    runId: string;
    ownerId: string;
    providerPid: number;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.requeue-owned-provider', input);
  }

  requeueDeadProviderRun(input: {
    runId: string;
    taskId: string;
    sessionId: string;
    providerPid: number;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.requeue-dead-provider', input);
  }

  requeueOwnedStartup(runId: string, ownerId: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.requeue-owned-startup', {
      runId,
      ownerId,
    });
  }

  requeueProviderlessActiveRun(input: {
    runId: string;
    taskId: string;
    sessionId: string;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.requeue-providerless-active', input);
  }

  markRunning(runId: string, ownerId: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.mark-running', { runId, ownerId });
  }

  pause(runId: string, ownerId: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.pause', { runId, ownerId });
  }

  /** Explicit task pause applies across runtime owners, including queued runs. */
  pauseTask(taskId: string): Promise<number> {
    return this.storage.taskRuntime<number>('run.pause-task', { taskId });
  }

  pauseUntil(input: {
    runId: string;
    ownerId: string | null;
    reason: string;
    condition: Record<string, unknown>;
    resourceKey?: string;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.pause-until', input);
  }

  waitForResource(runId: string, reason: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.wait-for-resource', {
      runId,
      reason,
      now: Date.now(),
    });
  }

  resume(runId: string, availableAt = Date.now()): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.resume', { runId, availableAt });
  }

  reopenSucceededContinuation(runId: string, availableAt = Date.now()): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.reopen-succeeded-continuation', {
      runId,
      availableAt,
    });
  }

  async finish(input: {
    runId: string;
    ownerId?: string;
    state: Extract<DurableTaskRunState, 'succeeded' | 'failed' | 'cancelled'>;
    eventType?: string;
    eventKey?: string;
    notificationKey?: string;
    payload?: Record<string, unknown>;
    expectedPausedReply?: { updatedAt: number; pauseCreatedAt: number; employeeId: string; turnId: string };
  }): Promise<{ changed: boolean; run: DurableTaskRun } | null> {
    const result = await this.storage.taskRuntime<DurableTaskFinishResult | null>(
      'run.finish',
      input
    );
    return result ? { changed: result.changed, run: mapRun(result.row)! } : null;
  }

  setState(runId: string, state: DurableTaskRunState, ownerId?: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.set-state', { runId, state, ownerId });
  }

  activateStartupTask(input: {
    runId: string; taskId: string; sessionId: string; ownerId: string;
    definitionStatus: string;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.activate-startup-task', input);
  }

  failInitialPersistence(input: {
    runId: string; taskId: string; sessionId: string; ownerId: string;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.fail-initial-persistence', input);
  }

  setPriority(runId: string, priority: DurableTaskPriority): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('run.set-priority', {
      runId,
      priority: priorityRank[priority],
    });
  }

  recoverExpired(): Promise<number> {
    return this.storage.taskRuntime<number>('run.recover-expired');
  }

  appendEvent(input: {
    runId: string;
    type: string;
    idempotencyKey: string;
    payload?: Record<string, unknown>;
  }): Promise<unknown> {
    return this.storage.taskRuntime('event.append', input);
  }

  claimEvent(input: {
    runId: string;
    type: string;
    idempotencyKey: string;
    payload?: Record<string, unknown>;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('event.claim', input);
  }

  claimNotification(eventKey: string): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('notification.claim', { eventKey });
  }

  claimProgressUpdate(input: {
    runId: string;
    eventKey: string;
    payload: Record<string, unknown>;
  }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('progress.claim', input);
  }

  releaseProgressUpdate(input: { eventKey: string; nudgeEventKey: string }): Promise<boolean> {
    return this.storage.taskRuntime<boolean>('progress.release', input);
  }

  async list(limit = 100): Promise<DurableTaskRun[]> {
    const rows = await this.storage.taskRuntime<RuntimeRunRow[]>('run.list', { limit });
    return rows.map(row => mapRun(row)!);
  }

  async listPausedWaits(): Promise<DurableTaskRun[]> {
    const rows = await this.storage.taskRuntime<RuntimeRunRow[]>('run.list-paused-waits');
    return rows.map(row => mapRun(row)!);
  }

  /** Bounded live workload read; includes waiting work omitted by listActive. */
  async listCapacityRuns(limit = 500): Promise<DurableTaskRun[]> {
    const rows = await this.storage.taskRuntime<RuntimeRunRow[]>('run.list-capacity', { limit });
    return rows.map(row => mapRun(row)!);
  }

  async listActive(limit = 100): Promise<DurableTaskRun[]> {
    const rows = await this.storage.taskRuntime<RuntimeRunRow[]>('run.list-active', { limit });
    return rows.map(row => mapRun(row)!);
  }

  async listRecoveryCandidates(
    limit = 500,
    options: { includeFailed?: boolean } = {}
  ): Promise<DurableTaskRun[]> {
    const rows = await this.storage.taskRuntime<RuntimeRunRow[]>('run.list-recovery', {
      limit,
      includeFailed: options.includeFailed === true,
    });
    return rows.map(row => mapRun(row)!);
  }
  /** Scalar latest-run identities for an authorized page; no run payloads or history writes. */
  async getLatestRunSummaries(taskIds: string[]): Promise<TaskRunDetail[]> {
    return this.storage.taskRuntime<TaskRunDetail[]>('run.get-latest-summaries', { taskIds });
  }

  async listRunSummaries(input: { taskId: string; limit?: number; cursor?: string }): Promise<TaskRunSummaryPage> {
    return this.storage.taskRuntime<TaskRunSummaryPage>('run.list-summaries', input);
  }

  /** One indexed, read-only batch of exact latest-run identities; never scans native runs. */
  async getExecutionRuns(runIds: string[]): Promise<DurableTaskExecutionEvidence[]> {
    const rows = await this.storage.taskRuntime<
      Array<
        RuntimeRunRow & {
          pause_payload: string | null;
          pause_created_at: number | null;
        }
      >
    >('run.get-execution', { runIds });
    return rows.map(row => ({
      run: mapRun(row)!,
      pausePayload: row.pause_payload ? JSON.parse(row.pause_payload) : null,
      pauseCreatedAt: row.pause_created_at,
    }));
  }

  async get(runId: string): Promise<DurableTaskRun | null> {
    const row = await this.storage.taskRuntime<RuntimeRunRow | null>('run.get', { runId });
    return mapRun(row);
  }

  async getActiveBySessionId(sessionId: string): Promise<DurableTaskRun | null> {
    const row = await this.storage.taskRuntime<RuntimeRunRow | null>('run.get-active-session', {
      sessionId,
    });
    return mapRun(row);
  }

  async getResumableBySessionId(sessionId: string): Promise<DurableTaskRun | null> {
    const row = await this.storage.taskRuntime<RuntimeRunRow | null>('run.get-resumable-session', {
      sessionId,
    });
    return mapRun(row);
  }

  /** One consistent scalar read across all durable runs of this exact task. */
  async getPrerequisiteState(taskId: string): Promise<DurableTaskPrerequisiteState | null> {
    return this.storage.taskRuntime<DurableTaskPrerequisiteState | null>(
      'run.get-prerequisite-state', { taskId });
  }

  async getActiveByTaskId(taskId: string): Promise<DurableTaskRun | null> {
    const row = await this.storage.taskRuntime<RuntimeRunRow | null>('run.get-active-task', {
      taskId,
    });
    return mapRun(row);
  }

  async listRecentEvents(input: {
    type: string;
    since: number;
    afterSequence?: number;
  }): Promise<DurableTaskRuntimeEvent[]> {
    const rows = await this.storage.taskRuntime<Array<Parameters<typeof mapEvent>[0]>>(
      'event.list-recent',
      input
    );
    return rows.flatMap(row => {
      const event = mapEvent(row);
      return event ? [event] : [];
    });
  }

  async getEvent(idempotencyKey: string): Promise<DurableTaskRuntimeEvent | null> {
    const row = await this.storage.taskRuntime<{
      sequence: number;
      run_id: string;
      type: string;
      idempotency_key: string;
      payload: string | null;
      created_at: number;
    } | null>('event.get', { idempotencyKey });
    return mapEvent(row);
  }

  async listOwnedProviderRuns(ownerId: string): Promise<DurableTaskRun[]> {
    const rows = await this.storage.taskRuntime<RuntimeRunRow[]>('run.list-owned-providers', {
      ownerId,
    });
    return rows.map(row => mapRun(row)!);
  }
}
