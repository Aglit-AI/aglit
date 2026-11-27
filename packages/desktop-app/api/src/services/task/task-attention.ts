import type { Task } from '@aglit-ai/types';

export type AttentionSessionState = {
  awaitingUserMessage?: boolean;
  hasPendingApproval?: boolean;
  hasError?: boolean;
  executionStatus?: string;
  pendingExecution?: boolean;
  blockedDependencyIds?: string[];
};

/** Project persisted facts; pending work and old tool errors are never failed runs. */
export function projectTaskAttention(task: Task, state: AttentionSessionState = {}) {
  if (task.status === 'completed' || task.status === 'cancelled') return undefined;
  const record = task as Task & { latestRunStatus?: string; latestRunSummary?: string };
  const reasons: Array<'needs_input' | 'blocked' | 'errored' | 'pending_approval'> = [];
  const pendingApproval = state.hasPendingApproval === true;
  const pendingExecution =
    state.pendingExecution === true ||
    ['running', 'queued', 'resuming'].includes(state.executionStatus ?? '') ||
    ['pending', 'running'].includes(record.latestRunStatus ?? '');
  const failed = record.latestRunStatus === 'failed' && !pendingExecution && !pendingApproval;
  if (pendingApproval) reasons.push('pending_approval');
  if (state.awaitingUserMessage === true) reasons.push('needs_input');
  const dependencies = state.blockedDependencyIds ?? [];
  if (
    state.executionStatus === 'blocked' ||
    Boolean(task.waitingResourceKey) ||
    Boolean(task.waitingCondition) ||
    Boolean(dependencies.length) ||
    (task.status === 'paused' && Boolean(task.waitingReason))
  )
    reasons.push('blocked');
  if (failed) reasons.push('errored');
  if (!reasons.length) return undefined;
  const ownerEmployeeId =
    task.delegatedExecution?.employeeId ?? task.sequence?.tool?.config?.employeeId;
  return {
    taskId: task.id,
    ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    name: task.name,
    ...(ownerEmployeeId ? { ownerEmployeeId } : {}),
    reasons,
    reason:
      task.waitingReason ||
      record.latestRunSummary ||
      (pendingApproval
        ? 'Native approval is pending.'
        : state.awaitingUserMessage
          ? 'User input is required.'
          : failed
            ? 'The latest run failed.'
            : 'Task is blocked.'),
    pendingApproval,
    pendingExecution,
    failed,
    ...(task.chatTarget ? { chatTarget: task.chatTarget } : {}),
    dependencies,
  };
}

export function attentionCursor(scope: string, after: string): string {
  return Buffer.from(JSON.stringify({ version: 1, scope, after })).toString('base64url');
}
export function readAttentionCursor(cursor: unknown, scope: string): string | undefined {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== 'string' || cursor.length > 2048)
    throw new Error('Invalid attention cursor');
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid attention cursor');
  }
  const record = value as Record<string, unknown> | null;
  if (
    !record ||
    record.version !== 1 ||
    record.scope !== scope ||
    typeof record.after !== 'string' ||
    !record.after ||
    Object.keys(record).some(key => !['version', 'scope', 'after'].includes(key))
  )
    throw new Error('Attention cursor does not match the authenticated scope');
  return record.after;
}
