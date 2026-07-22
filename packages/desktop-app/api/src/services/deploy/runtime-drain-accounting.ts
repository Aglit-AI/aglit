export interface ActiveToolExecutionSummary {
  toolExecutionId: string;
  sessionId: string;
  toolName: string | null;
  action: string | null;
  startedAt: number;
}

/**
 * Every in-flight tool blocks generation retirement. Even nominally durable system actions can
 * still be persisting their handoff, approval, or input state while they are registered. The
 * supervisor may reconsider the generation after the execution unregisters.
 */
export const filterDrainBlockingToolExecutions = <T extends ActiveToolExecutionSummary>(
  executions: readonly T[]
): T[] => [...executions];
