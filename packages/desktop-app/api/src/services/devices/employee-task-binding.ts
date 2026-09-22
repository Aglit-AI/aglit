import type { Task } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { EmployeeTaskContinuationScope } from '@aglit-ai/types/employee-task-delegation';
import {
  employeeTaskOwnership,
  isEmployeePeerCoordinationAction,
} from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getTaskDefinitionAgentId } from '../task/task-definition-contract';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function isEmployeeContinuationRecoveryMatch(
  persisted: EmployeeTaskDelegation,
  continuation: EmployeeTaskContinuationScope,
  runs: readonly { id: string; sessionId?: string | null }[]
): boolean {
  const fields = [
    'managerEmployeeId',
    'employeeId',
    'sourceDeviceId',
    'targetDeviceId',
    'workspaceId',
    'agentId',
    'employeeTaskId',
  ] as const;
  return (
    fields.every(key => persisted[key] === continuation[key]) &&
    runs.some(
      run =>
        run.id === continuation.employeeRunId && run.sessionId === continuation.employeeSessionId
    )
  );
}

/** Used by consolidated device authentication before admitting any task operation. */
export function assertEmployeeTaskBinding(
  task: Task | null,
  scope: EmployeeTaskDelegation,
  action: string
): void {
  if (!task) {
    if (action === 'create') return;
    throw new Error('The delegated employee task does not exist');
  }
  const config = record(record(record(task.sequence).tool).config);
  const binding = record(record(config.metadata).employeeTaskDelegation);
  const taskAgentId = getTaskDefinitionAgentId(task) ?? config.agentId;
  const peerFollowUp =
    isEmployeePeerCoordinationAction(action) && scope.sourceDeviceId !== binding.sourceDeviceId;
  if (peerFollowUp) {
    if (
      task.id !== scope.employeeTaskId ||
      task.workspaceId !== scope.workspaceId ||
      taskAgentId !== scope.agentId ||
      (binding.managerEmployeeId && binding.managerEmployeeId !== scope.managerEmployeeId) ||
      (binding.employeeId && binding.employeeId !== scope.employeeId)
    ) {
      throw new Error('Employee task ownership does not match the authenticated teammate');
    }
    return;
  }
  if (
    task.id !== scope.employeeTaskId ||
    task.workspaceId !== scope.workspaceId ||
    config.agentId !== scope.agentId ||
    Object.entries(employeeTaskOwnership(scope)).some(([key, value]) => binding[key] !== value)
  ) {
    throw new Error('Employee task ownership does not match the authenticated manager');
  }
}

/** Reverse reports can reach only the manager's persisted delegation origin. */
export async function assertEmployeeManagerTaskBinding(
  storage: FileStorageManager,
  managerAgentId: string,
  scope: EmployeeTaskDelegation
) {
  const { readEmployeeTaskReference } = await import('./employee-task-dispatch');
  const reference = await readEmployeeTaskReference(storage, managerAgentId, scope.employeeTaskId);
  if (
    Object.entries(employeeTaskOwnership(scope)).some(
      ([key, value]) => (reference.delegation as unknown as Record<string, unknown>)[key] !== value
    )
  ) {
    throw new Error('Employee report does not match the manager task reference');
  }
  return reference;
}
