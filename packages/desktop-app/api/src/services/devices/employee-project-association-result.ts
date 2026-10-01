import type { CallToolResult } from '@aglit-ai/types';

export function confirmsEmployeeProjectAssociation(
  result: CallToolResult,
  expected: { taskId: string; workspaceId: string; parentTaskId: string | null; action: 'get' | 'update' | 'run' }
): boolean {
  if (result.isError) return false;
  const outcome = result._meta?.result;
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return false;
  const response = outcome as Record<string, unknown>;
  const task = response.task;
  if (!task || typeof task !== 'object' || Array.isArray(task)) return false;
  const record = task as Record<string, unknown>;
  return response.success === true && response.action === expected.action &&
    record.id === expected.taskId && record.workspaceId === expected.workspaceId &&
    (record.parentTaskId ?? null) === expected.parentTaskId;
}