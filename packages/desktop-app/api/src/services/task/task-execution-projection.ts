import type { Task } from '@aglit-ai/types';
import type { DurableTaskExecutionEvidence } from '../../runtime/desktop-task-runtime';

/** A run can remain historically running while its scheduler has parked it. */
export function pausedRunSummary(
  status: string | undefined, state: string | undefined, reason?: string | null,
  transfer?: NonNullable<Task['reassignment']>['status']
): string | undefined {
  if (state !== 'paused' || (status !== 'pending' && status !== 'running')) return undefined;
  // A parked source run says nothing about whether the receiving agent is running.
  if (transfer === 'completed') return 'This run stopped here after the handoff. Open the task to check the receiving computer.';
  if (transfer === 'committed') return 'Control moved to the receiving computer. Its start is still unconfirmed.';
  if (transfer === 'pending' || transfer === 'staged') return 'This run is paused while the handoff is pending.';
  if (reason === 'reply') return 'The agent replied with the task still open. Check the checklist and the latest message.';
  return reason?.trim() ? `Execution paused. ${reason.trim()}`.slice(0, 1200) : 'Execution paused.';
}

/** Keep lifecycle/history intact. Only exact current durable evidence describes execution. */
export function projectTaskExecution(
  task: Task,
  evidence: DurableTaskExecutionEvidence | undefined,
  now = Date.now()
): NonNullable<Task['latestRunExecution']> {
  const runId = task.latestRunId!;
  const run = evidence?.run;
  if (
    !evidence ||
    !run ||
    run.id !== runId ||
    run.taskId !== task.id ||
    (task.latestRunChatSessionId && run.sessionId !== task.latestRunChatSessionId)
  ) {
    return { runId, state: 'unavailable', isActive: false };
  }
  const reply =
    run.state === 'paused' &&
    run.ownerId === null &&
    run.leaseExpiresAt === null &&
    !run.waitReason &&
    evidence.pauseCreatedAt !== null &&
    // Resume advances availableAt; priority-only updates must not invalidate the handoff.
    evidence.pauseCreatedAt >= Math.max(run.availableAt, run.startedAt ?? 0) &&
    evidence.pausePayload?.taskId === task.id &&
    evidence.pausePayload?.sessionId === run.sessionId &&
    evidence.pausePayload?.terminalReason === 'reply';
  return {
    runId,
    state: run.state,
    isActive:
      (run.state === 'starting' || run.state === 'running') &&
      Boolean(run.ownerId) &&
      run.leaseExpiresAt !== null &&
      run.leaseExpiresAt > now,
    ...(reply ? { reason: 'reply' } : run.waitReason ? { reason: run.waitReason } : {}),
    updatedAt: new Date(run.updatedAt).toISOString(),
  };
}
