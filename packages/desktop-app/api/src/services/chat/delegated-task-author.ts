import type { Task } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import { parseEmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { assertEmployeeTaskBinding } from '../devices/employee-task-binding';
import { delegatedTaskExecution } from '../devices/canonical-employee-task';
import type { TaskContinuationAuthor } from './task-continuation-author';

/** Resolve presentation identity from a persisted delegation and the current workspace roster. */
export async function getDelegatedTaskAuthor(
  task: Task,
  storage: FileStorageManager
): Promise<TaskContinuationAuthor | undefined> {
  if (task.delegatedExecution?.role !== 'employee') return undefined;
  const config = task.sequence.tool.config as { metadata?: { employeeTaskDelegation?: unknown } };
  const scope = parseEmployeeTaskDelegation(config.metadata?.employeeTaskDelegation);
  assertEmployeeTaskBinding(task, scope, 'run');
  const { author, managerAgentId } = await resolveEmployeeCoordinationAuthor(scope, storage);
  if (
    Object.entries(delegatedTaskExecution(scope, managerAgentId, 'employee')).some(
      ([key, value]) =>
        task.delegatedExecution![key as keyof NonNullable<Task['delegatedExecution']>] !== value
    )
  ) {
    throw new Error('Delegated chat author does not match the current workspace assignment');
  }
  return author;
}

/** The scope must come from the authenticated delegation boundary, never tool metadata. */
export async function getEmployeeCoordinationAuthor(
  scope: EmployeeTaskDelegation,
  storage: FileStorageManager
): Promise<TaskContinuationAuthor> {
  return (await resolveEmployeeCoordinationAuthor(scope, storage)).author;
}

async function resolveEmployeeCoordinationAuthor(
  scope: EmployeeTaskDelegation,
  storage: FileStorageManager
): Promise<{ author: TaskContinuationAuthor; managerAgentId: string }> {
  const { getManagedWorkspaceDeviceAssignments, getManagedWorkspaceAgent } =
    await import('../workspace/workspace-service');
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
  const manager = assignments.find(entry => entry.employeeId === scope.managerEmployeeId);
  const source = assignments.find(entry => entry.primaryLaptopDeviceId === scope.sourceDeviceId);
  const author =
    source &&
    manager &&
    (source.employeeId === manager.employeeId || source.managerEmployeeId === manager.employeeId)
      ? source
      : undefined;
  const employee = assignments.find(entry => entry.employeeId === scope.employeeId);
  if (
    !manager ||
    !author ||
    author.employeeId === employee?.employeeId ||
    !employee ||
    employee.managerEmployeeId !== manager.employeeId ||
    employee.agentId !== scope.agentId ||
    employee.primaryLaptopDeviceId !== scope.targetDeviceId
  ) {
    throw new Error('Delegated chat author does not match the current workspace assignment');
  }
  const profile = await getManagedWorkspaceAgent(storage, scope.workspaceId, author.agentId);
  if (!profile?.name?.trim()) throw new Error('Delegated chat sender profile is unavailable');
  const origin = scope.senderOrigin;
  if (
    origin &&
    (origin.agentId !== author.agentId ||
      origin.deviceId !== scope.sourceDeviceId ||
      origin.workspaceId !== scope.workspaceId)
  ) {
    throw new Error('Sending conversation does not match the authenticated employee');
  }
  return {
    managerAgentId: manager.agentId,
    author: {
      kind: 'agent',
      id: author.agentId,
      displayName: profile.name,
      role: author.employeeId === manager.employeeId ? 'manager' : 'teammate',
      ...(origin ? { origin } : {}),
    },
  };
}
