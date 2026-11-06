import type { Task } from '@aglit-ai/types';
import type { ToolExecutionContext } from './tool-provider-types';

export function assertLocalEmployeeChatTarget(input: {
  task: Task;
  workspaceId: string;
  sourceEmployeeId: string;
  runtimeDeviceId: string;
  targetEmployeeId: string;
  targetSessionId?: string;
}): void {
  const { task, workspaceId, sourceEmployeeId, runtimeDeviceId, targetEmployeeId, targetSessionId } =
    input;
  const delegation = task.delegatedExecution;
  const metadata = (
    task.sequence?.tool?.config as
      | {
          metadata?: { employeeTaskDelegation?: unknown };
        }
      | undefined
  )?.metadata;
  if (!delegation && metadata?.employeeTaskDelegation) {
    throw new Error(
      'Employee chat routing scope is unavailable or inconsistent. No chat action was performed.'
    );
  }
  if (delegation?.role !== 'employee') return;
  if (
    !workspaceId ||
    task.workspaceId !== workspaceId ||
    delegation.taskId !== task.id ||
    delegation.employeeId !== sourceEmployeeId ||
    !runtimeDeviceId ||
    delegation.employeeDeviceId !== runtimeDeviceId ||
    !delegation.managerDeviceId ||
    !delegation.managerEmployeeId ||
    !delegation.originSessionId
  ) {
    throw new Error(
      'Employee chat routing scope is unavailable or inconsistent. No chat action was performed.'
    );
  }
  if (
    delegation.managerDeviceId !== runtimeDeviceId &&
    (targetEmployeeId === delegation.managerEmployeeId || targetSessionId === delegation.originSessionId)
  ) {
    throw new Error(
      "p1_chat cannot deliver to this task's remote manager device. Local session IDs do not authorize remote delivery. " +
        'Use native assistant messages in the existing employee task chat for manager review. No local message was queued.'
    );
  }
}

export async function assertEmployeeChatDispatch(
  args: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<void> {
  if (!context.employeeId || !context.sessionId) {
    throw new Error('Explicit caller agent and session scope are required for chat dispatch.');
  }
  const { container } = await import('tsyringe');
  const { FileStorageManager } = await import('../core/file-storage-manager');
  const { readSessionConfig } = await import('../chat/chat-history-service');
  const storage = container.resolve(FileStorageManager);
  const config = readSessionConfig(
    storage.getFullFilePath(['agents', context.employeeId, 'sessions', context.sessionId])
  );
  if (!config)
    throw new Error('The caller session scope is unavailable. No chat action was performed.');
  if (!config.taskId) return;
  const { TaskService } = await import('../task/task-service');
  const task = await container.resolve(TaskService).getTask(config.taskId);
  if (!task) throw new Error('The caller task scope is unavailable. No chat action was performed.');
  const { RemoteAccessService } = await import('../remote/remote-access-service');
  const runtimeDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  assertLocalEmployeeChatTarget({
    task,
    workspaceId: typeof config.workspaceId === 'string' ? config.workspaceId : '',
    sourceEmployeeId: context.employeeId,
    runtimeDeviceId,
    targetEmployeeId: typeof args.employee_id === 'string' ? args.employee_id.trim() : context.employeeId,
    targetSessionId:
      typeof args.session_id === 'string'
        ? args.session_id.trim()
        : typeof args.create_session_id === 'string'
          ? args.create_session_id.trim()
          : undefined,
  });
}
