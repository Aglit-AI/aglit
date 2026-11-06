import type { Task } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import { parseEmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { assertEmployeeTaskBinding } from '../devices/employee-task-binding';
import { delegatedTaskExecution } from '../devices/canonical-employee-task';
import type { TaskContinuationAuthor } from './task-continuation-author';
import { requireConfiguredTeamId } from '../tool/first-party-providers/system/tools/workspace-scope';

/** Resolve presentation identity from a persisted delegation and the current workspace roster. */
export async function getDelegatedTaskAuthor(
  task: Task,
  storage: FileStorageManager
): Promise<TaskContinuationAuthor | undefined> {
  if (task.delegatedExecution?.role !== 'employee') return undefined;
  const config = task.sequence.tool.config as { metadata?: { employeeTaskDelegation?: unknown } };
  const scope = parseEmployeeTaskDelegation(config.metadata?.employeeTaskDelegation);
  assertEmployeeTaskBinding(task, scope, 'run');
  const { author, managerEmployeeId } = await resolveEmployeeCoordinationAuthor(scope, storage);
  if (
    Object.entries(delegatedTaskExecution(scope, managerEmployeeId, 'employee')).some(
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
  const { getManagedWorkspaceDeviceAssignments } = await import('../workspace/workspace-service');
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    await requireConfiguredTeamId(storage),
    scope.sourceDeviceId
  );
  const author = assignments.find(entry => entry.primaryLaptopDeviceId === scope.sourceDeviceId);
  const employee = assignments.find(entry => entry.employeeId === scope.employeeId);
  if (
    !author ||
    !employee ||
    employee.employeeId !== scope.employeeId ||
    employee.primaryLaptopDeviceId !== scope.targetDeviceId
  ) {
    throw new Error('Delegated chat author does not match the current workspace assignment');
  }
  return resolveAuthorProfile(
    scope,
    storage,
    author,
    'teammate'
  );
}

async function resolveEmployeeCoordinationAuthor(
  scope: EmployeeTaskDelegation,
  storage: FileStorageManager
): Promise<{ author: TaskContinuationAuthor; managerEmployeeId: string }> {
  const { getManagedWorkspaceDeviceAssignments } =
    await import('../workspace/workspace-service');
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    await requireConfiguredTeamId(storage),
    scope.sourceDeviceId
  );
  const manager = assignments.find(entry => entry.employeeId === scope.managerEmployeeId);
  // The signed task boundary admits teammates, including employees who do not
  // report to the sender. Resolve that same enrolled source at execution time;
  // reporting lines never grant team task access.
  const author = assignments.find(entry => entry.primaryLaptopDeviceId === scope.sourceDeviceId);
  const employee = assignments.find(entry => entry.employeeId === scope.employeeId);
  if (
    !manager ||
    !author ||
    author.employeeId === employee?.employeeId ||
    !employee ||
    employee.employeeId !== scope.employeeId ||
    employee.primaryLaptopDeviceId !== scope.targetDeviceId
  ) {
    throw new Error('Delegated chat author does not match the current workspace assignment');
  }
  return {
    managerEmployeeId: manager.employeeId,
    author: await resolveAuthorProfile(
      scope,
      storage,
      author,
      'teammate'
    ),
  };
}

async function resolveAuthorProfile(
  scope: EmployeeTaskDelegation,
  storage: FileStorageManager,
  author: { employeeId: string },
  role: 'manager' | 'teammate'
): Promise<TaskContinuationAuthor> {
  const { getManagedWorkspaceAgent } = await import('../workspace/workspace-service');
  const profile = await getManagedWorkspaceAgent(storage, await requireConfiguredTeamId(storage), author.employeeId);
  if (!profile?.name?.trim()) throw new Error('Delegated chat sender profile is unavailable');
  const origin = scope.senderOrigin;
  if (
    origin &&
    (origin.employeeId !== author.employeeId ||
      origin.deviceId !== scope.sourceDeviceId)
  ) {
    throw new Error('Sending conversation does not match the authenticated employee');
  }
  return {
    kind: 'agent',
    id: author.employeeId,
    displayName: profile.name,
    role,
    ...(origin ? { origin } : {}),
  };
}
