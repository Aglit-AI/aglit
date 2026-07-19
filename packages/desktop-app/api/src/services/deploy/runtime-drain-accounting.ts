export interface ActiveToolExecutionSummary {
  toolExecutionId: string;
  sessionId: string;
  toolName: string | null;
  action: string | null;
  startedAt: number;
}

const DURABLE_USER_WAIT_SYSTEM_ACTIONS = new Set([
  'request_clarification',
  'respond_to_user',
  'wait_for_message',
]);

/**
 * User-wait actions persist their prompt/message before waiting. They can be resumed by a
 * promoted generation and therefore must not retain an obsolete Electron generation.
 */
export const filterDrainBlockingToolExecutions = <T extends ActiveToolExecutionSummary>(
  executions: readonly T[]
): T[] =>
  executions.filter(
    execution =>
      execution.toolName !== 'p1_system' ||
      !DURABLE_USER_WAIT_SYSTEM_ACTIONS.has(execution.action ?? '')
  );
