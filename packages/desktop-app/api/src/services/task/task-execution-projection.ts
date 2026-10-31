import type { Task } from '@aglit-ai/types';
import type { DurableTaskExecutionEvidence } from '../../runtime/desktop-task-runtime';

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
