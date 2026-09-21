import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';

export const isTodoToolName = (toolName?: string | null): boolean => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'p1_todo' ||
    normalized.startsWith('p1_todo_') ||
    normalized === 'p1_system_add_todos' ||
    normalized === 'p1_system_view_todos' ||
    normalized === 'p1_system_mark_todo_done'
  );
};

export const isTaskToolName = (toolName?: string | null): boolean => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return false;
  }
  return normalized === 'p1_task' || normalized.startsWith('p1_task_');
};

const resolveToolIdForApproval = (execution: ToolExecutionRecord): string =>
  normalizeToolIdentifier(execution.presentation?.resolvedToolId);

const resolvePendingToolIdForApproval = (pending: SessionPausedAction): string =>
  normalizeToolIdentifier(pending.tool?.presentation?.resolvedToolId);

export const doesExecutionMatchPendingApproval = (
  execution: ToolExecutionRecord,
  pending: SessionPausedAction | null | undefined
): boolean => {
  if (!pending || pending.status !== 'pending') {
    return false;
  }

  const executionId = typeof execution.id === 'string' ? execution.id.trim() : '';
  const pendingId = typeof pending.id === 'string' ? pending.id.trim() : '';
  if (
    executionId &&
    pendingId &&
    (executionId === pendingId ||
      executionId.endsWith(pendingId) ||
      pendingId.endsWith(executionId))
  ) {
    return true;
  }

  const executionResolvedId = resolveToolIdForApproval(execution);
  const pendingResolvedId = resolvePendingToolIdForApproval(pending);
  return Boolean(
    executionResolvedId && pendingResolvedId && executionResolvedId === pendingResolvedId
  );
};
