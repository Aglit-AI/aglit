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

const DURABLE_USER_INPUT_HANDOFF_ACTIONS = new Set(['request_clarification', 'respond_to_user']);

/**
 * Terminal `type` submits bytes to an already-owned terminal and returns a short snapshot. The
 * terminal session/process is durable state owned outside the HTTP tool invocation, so this
 * one-shot input command never owns a runtime generation after dispatch. Treating an orphaned
 * request promise as generation ownership leaves an entire retired Electron tree (and its macOS
 * input/capture helpers) alive indefinitely after a deploy.
 */
const isDurableTerminalInputDispatch = (execution: ActiveToolExecutionSummary): boolean =>
  execution.toolName === 'p1_terminal' && execution.action === 'type';

const isDurableUserInputHandoff = (execution: ActiveToolExecutionSummary): boolean =>
  execution.toolName === 'p1_system' &&
  execution.action !== null &&
  DURABLE_USER_INPUT_HANDOFF_ACTIONS.has(execution.action);

/**
 * Input handoffs stop blocking once their visible message and waiting state have been persisted.
 * A later user reply resumes the task/session through lifecycle reconciliation, so retaining the
 * provider generation only duplicates ownership and can strand old generations indefinitely.
 * All other in-flight tools remain drain-blocking until they unregister.
 */
export const filterDrainBlockingToolExecutions = <T extends ActiveToolExecutionSummary>(
  executions: readonly T[]
): T[] =>
  executions.filter(
    execution => !isDurableUserInputHandoff(execution) && !isDurableTerminalInputDispatch(execution)
  );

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
