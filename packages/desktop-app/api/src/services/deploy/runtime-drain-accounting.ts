export interface ActiveToolExecutionSummary {
  toolExecutionId: string;
  sessionId: string;
  toolName: string | null;
  action: string | null;
  startedAt: number;
}

export interface RuntimeToolDrainSummary {
  activeToolExecutions?: number;
  activeToolExecutionDetails?: readonly ActiveToolExecutionSummary[];
}

const isDurableUserInputHandoff = (execution: ActiveToolExecutionSummary): boolean =>
  execution.toolName === 'p1_system' &&
  (execution.action === 'request_clarification' || execution.action === 'wait_for_message');

/**
 * A clarification request or message wait stops blocking once its durable pause/prompt has been
 * persisted. The user reply resumes the task/session through lifecycle reconciliation, so
 * retaining the provider generation only duplicates ownership and can strand old generations
 * indefinitely. All other in-flight tools remain drain-blocking until they unregister.
 */
export const filterDrainBlockingToolExecutions = <T extends ActiveToolExecutionSummary>(
  executions: readonly T[]
): T[] => executions.filter(execution => !isDurableUserInputHandoff(execution));

/**
 * Prefer detailed execution records when a generation reports them. This lets a promoted
 * supervisor retire older runtimes that predate clarification handoff cleanup while preserving
 * the conservative aggregate count for runtimes that do not expose details.
 */
export const countDrainBlockingToolExecutions = (summary: RuntimeToolDrainSummary): number => {
  const reportedCount = Math.max(0, summary.activeToolExecutions ?? 0);
  const details = summary.activeToolExecutionDetails;
  if (details && (details.length > 0 || reportedCount === 0)) {
    return filterDrainBlockingToolExecutions(details).length;
  }
  return reportedCount;
};
