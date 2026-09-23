type TransferRun = {
  id: string;
  taskId: string;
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
  return matches.length === 1 ? matches[0] : null;
}
