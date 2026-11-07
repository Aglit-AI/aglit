import { container } from 'tsyringe';
import type { Task } from '@aglit-ai/types';
import { parseEmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { assertEmployeeTaskBinding } from '../devices/employee-task-binding';
import { delegatedTaskExecution } from '../devices/canonical-employee-task';
import type { TaskContinuationAuthor } from './task-continuation-author';

/** Historical presentation only. Stored delegation metadata grants no current access. */
export async function getDelegatedTaskAuthor(
  task: Task,
  storage: FileStorageManager
): Promise<TaskContinuationAuthor | undefined> {
  if (task.delegatedExecution?.role !== 'employee') return undefined;
  const config = task.sequence.tool.config as { metadata?: { employeeTaskDelegation?: unknown } };
  const scope = parseEmployeeTaskDelegation(config.metadata?.employeeTaskDelegation);
  assertEmployeeTaskBinding(task, scope, 'run');
  if (Object.entries(delegatedTaskExecution(scope, scope.managerEmployeeId, 'employee')).some(
    ([key, value]) => task.delegatedExecution![key as keyof NonNullable<Task['delegatedExecution']>] !== value
  )) throw Error('Stored delegation presentation binding changed');
  const origin = scope.senderOrigin;
  if (!origin || origin.deviceId !== scope.sourceDeviceId || origin.sessionId !== scope.originSessionId)
    return undefined;
  const profile = await container.resolve(EmployeeManagementService).getAgent(origin.employeeId, { skipProviderHydration: true });
  return {kind:'agent',id:origin.employeeId,displayName:profile?.name || origin.employeeId,
    role:'teammate',origin};
}
