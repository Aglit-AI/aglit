type TransferRun = {
  id: string;
  taskId: string;
  startedAt?: unknown;
  sessionId?: unknown;
  chatSessionId?: unknown;
  actionSnapshot?: unknown;
};

export function resolveExactEmployeeTransferRun<Run extends TransferRun>(
  runs: readonly Run[],
  taskId: string,
  sessionId: string
): Run | null {
  const matches = runs.filter(run => {
    if (run.taskId !== taskId) return false;
    const snapshot = run.actionSnapshot as { workflowContext?: unknown } | undefined;
    const workflow = snapshot?.workflowContext as
      | { taskId?: unknown; runId?: unknown; sessionId?: unknown }
      | undefined;
    if (
      workflow &&
      (workflow.taskId !== taskId || workflow.runId !== run.id || workflow.sessionId !== sessionId)
    )
      return false;
    const persistedSessions = [run.sessionId, run.chatSessionId, workflow?.sessionId].filter(
      (value): value is string => typeof value === 'string'
    );
    return persistedSessions.length > 0 && persistedSessions.every(value => value === sessionId);
  });
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) return null;

  // A durable session can have more than one run. Select its uniquely newest
  // persisted run without relying on caller ordering or an unbound run id.
  const dated = matches.map(run => ({
    run,
    startedAt:
      typeof run.startedAt === 'string' ? Date.parse(run.startedAt) : Number.NaN,
  }));
  if (dated.some(candidate => !Number.isFinite(candidate.startedAt))) return null;
  dated.sort((a, b) => b.startedAt - a.startedAt);
  return dated[0].startedAt > dated[1].startedAt ? dated[0].run : null;
}
