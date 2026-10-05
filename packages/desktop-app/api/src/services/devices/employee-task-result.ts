import type { CallToolResult, Task } from '@aglit-ai/types';
import type { EmployeeTaskReference } from './employee-task-dispatch';
import { delegatedTaskExecution } from './canonical-employee-task';
import { TASK_APPROVAL_ACTIONS } from '../task/task-approval-oversight';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function assertEmployeeTaskCreationIdentity(result: CallToolResult, taskId: string): void {
  const outcome = record(result._meta?.result);
  if ((record(outcome.task).id ?? outcome.taskId) !== taskId) {
    throw new Error('Employee did not confirm the original delegated task identity');
  }
}

/** Presentation only. Authentication and employee operations remain in consolidated middleware. */
export function scopeEmployeeTaskResult(
  result: CallToolResult,
  reference: EmployeeTaskReference,
  managerTask: Task,
  managerAgentId: string
): CallToolResult {
  const scope = reference.delegation;
  if (
    managerTask.id !== scope.employeeTaskId ||
    managerTask.workspaceId !== scope.workspaceId ||
    !managerTask.delegatedExecution ||
    Object.entries(delegatedTaskExecution(scope, managerAgentId, 'manager')).some(
      ([field, value]) =>
        managerTask.delegatedExecution![field as keyof NonNullable<Task['delegatedExecution']>] !== value
    )
  ) {
    throw new Error('Canonical manager task does not match the persisted delegation');
  }
  const employeeResult = record(result._meta?.result);
  // Only the persisted canonical execution supplies navigation identity. A queued receipt
  // without a session cannot produce a link, and a tool result cannot substitute a session.
  const employeeSessionId = managerTask.delegatedExecution.sessionId;
  const chatPath = employeeSessionId
    ? `/employees/${encodeURIComponent(scope.targetDeviceId)}/chats/${encodeURIComponent(employeeSessionId)}`
    : undefined;
  const manager = {
    taskId: managerTask.id,
    ...(managerTask.ticketId ? { ticketId: managerTask.ticketId } : {}),
    workspaceId: scope.workspaceId,
    deviceId: scope.sourceDeviceId,
    agentId: managerAgentId,
    sessionId: scope.originSessionId,
  };
  const employee = {
    employeeId: scope.employeeId,
    deviceId: scope.targetDeviceId,
    workspaceId: scope.workspaceId,
    agentId: scope.agentId,
    taskId: scope.employeeTaskId,
    ...(employeeSessionId ? { sessionId: employeeSessionId } : {}),
    ...(chatPath ? { chatPath } : {}),
    // Keep run and session evidence inside its employee result. Never infer one from the other.
    result: employeeResult,
    ...(result._meta?.error !== undefined ? { error: result._meta.error } : {}),
  };
  return {
    ...result,
    ...(chatPath
      ? {
          content: [
            ...(Array.isArray(result.content) ? result.content : []),
            { type: 'text' as const, text: `Employee conversation: [Open task](${chatPath})` },
          ],
        }
      : {}),
    // Employee metadata must not become ambient manager task/session/stream identity.
    _meta: {
      toolName: 'p1_employee',
      task: manager,
      employeeTask: { ...reference, manager, employee },
      result:
        TASK_APPROVAL_ACTIONS.has(String(employeeResult.action))
          ? employeeResult
          : employeeResult.action === 'cancel'
          ? {
              success: !result.isError && employeeResult.success !== false,
              action: 'cancel',
              taskId: managerTask.id,
              ...(typeof employeeResult.cancelled === 'boolean'
                ? { cancelled: employeeResult.cancelled }
                : {}),
            }
          : {
              success: !result.isError && employeeResult.success !== false,
              action: employeeResult.action,
              taskId: managerTask.id,
              task: managerTask,
              managerTask: manager,
              employeeTask: employee,
            },
    },
  };
}
