import type { Task } from '@aglit-ai/types';
import type { ToolExecutionContext } from './tool-provider-types';

export function assertLocalEmployeeChatTarget(input: {
  task: Task;
  workspaceId: string;
  sourceAgentId: string;
  runtimeDeviceId: string;
  targetAgentId: string;
  targetSessionId?: string;
}): void {
  const { task, workspaceId, sourceAgentId, runtimeDeviceId, targetAgentId, targetSessionId } =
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
    delegation.employeeAgentId !== sourceAgentId ||
    !runtimeDeviceId ||
    delegation.employeeDeviceId !== runtimeDeviceId ||
    !delegation.managerDeviceId ||
    !delegation.managerAgentId ||
    !delegation.originSessionId
  ) {
    throw new Error(
      'Employee chat routing scope is unavailable or inconsistent. No chat action was performed.'
    );
  }
  if (
    delegation.managerDeviceId !== runtimeDeviceId &&
    (targetAgentId === delegation.managerAgentId || targetSessionId === delegation.originSessionId)
  ) {
    throw new Error(
      "p1_chat cannot deliver to this task's remote manager device. Local session IDs do not authorize remote delivery. " +
        'Use speak/respond_to_user in the existing employee task chat for manager review. No local message was queued.'
    );
  }
}

export async function assertEmployeeChatDispatch(
  args: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<void> {
  if (!context.agentId || !context.sessionId) {
    throw new Error('Explicit caller agent and session scope are required for chat dispatch.');
  }
  const { container } = await import('tsyringe');
  const { FileStorageManager } = await import('../core/file-storage-manager');
  const { readSessionConfig } = await import('../chat/chat-history-service');
  const storage = container.resolve(FileStorageManager);
  const config = readSessionConfig(
    storage.getFullFilePath(['agents', context.agentId, 'sessions', context.sessionId])
  );
  if (!config)
    throw new Error('The caller session scope is unavailable. No chat action was performed.');
  if (!config.taskId) return;
  const { TaskService } = await import('../task/task-service');
  const task = await container.resolve(TaskService).getTask(config.taskId);
  if (!task) throw new Error('The caller task scope is unavailable. No chat action was performed.');
  const { getDeviceId } = await import('../remote/remote-access-service');
  const runtimeDeviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  assertLocalEmployeeChatTarget({
    task,
    workspaceId: typeof config.workspaceId === 'string' ? config.workspaceId : '',
    sourceAgentId: context.agentId,
    runtimeDeviceId,
    targetAgentId: typeof args.agent_id === 'string' ? args.agent_id.trim() : context.agentId,
    targetSessionId:
      typeof args.session_id === 'string'
        ? args.session_id.trim()
        : typeof args.create_session_id === 'string'
          ? args.create_session_id.trim()
          : undefined,
  });
}
