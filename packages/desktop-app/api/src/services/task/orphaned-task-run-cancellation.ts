import type { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';

/** Call only after the scheduler has proved that the original run has no live provider. */
export async function cancelOrphanedDurableTaskRun(
  runtime: Pick<DurableTaskRuntimeStore, 'get' | 'finish'>,
  taskId: string,
  runId: string,
  schedulerOwnerId?: string
): Promise<boolean> {
  const run = await runtime.get(runId);
  // Legacy task history can predate the durable queue.
  if (!run) return true;
  if (run.taskId !== taskId) return false;
  if (run.state === 'cancelled') return true;
  if (run.state === 'succeeded' || run.state === 'failed') return false;
  // Maintenance can renew this scheduler's lease even without a provider.
  // The caller has checked its active runs and providers; retain foreign leases.
  if (run.ownerId && (run.leaseExpiresAt ?? 0) > Date.now() &&
      run.ownerId !== schedulerOwnerId) return false;

  const result = await runtime.finish({
    runId,
    ...(run.ownerId ? { ownerId: run.ownerId } : {}),
    state: 'cancelled',
    eventType: 'run.orphan-cancelled',
    eventKey: `${runId}:orphan-cancelled`,
    payload: { taskId, sessionId: run.sessionId },
  });
  return result?.run.taskId === taskId && result.run.state === 'cancelled';
}
