import type { CallToolResult } from '@aglit-ai/types';

export function confirmsEmployeeProjectAssociation(
  result: CallToolResult,
  expected: { taskId: string; workspaceId: string; parentTaskId: string | null; action: 'get' | 'update' | 'run' }
): boolean {
  return employeeProjectAssociationFailure(result, expected) === null;
}

export function employeeProjectAssociationFailure(
  result: CallToolResult,
  expected: { taskId: string; workspaceId: string; parentTaskId: string | null; action: 'get' | 'update' | 'run' }
): string | null {
  if (result.isError) return 'employee_tool_error';
  const outcome = result._meta?.result;
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) {
    return result.structuredContent ? 'missing_meta_result_with_structured_content' : 'missing_meta_result';
  }
  const response = outcome as Record<string, unknown>;
  const task = response.task;
  if (response.success !== true) return 'employee_result_unsuccessful';
  if (response.action !== expected.action) return 'action_mismatch';
  if (!task || typeof task !== 'object' || Array.isArray(task)) return 'missing_task';
  const record = task as Record<string, unknown>;
  if (record.id !== expected.taskId) return 'task_mismatch';
  if (record.workspaceId !== expected.workspaceId) return 'workspace_mismatch';
  if ((record.parentTaskId ?? null) !== expected.parentTaskId) return 'parent_mismatch';
  return null;
}