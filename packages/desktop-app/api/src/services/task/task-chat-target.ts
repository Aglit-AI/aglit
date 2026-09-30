import type { Task } from '@aglit-ai/types';

type TaskChatTarget = NonNullable<Task['chatTarget']>;

const nonEmpty = (value: string | undefined): string | undefined => value?.trim() || undefined;

/** Resolve routing from persisted task state without mutating the task or trusting caller IDs. */
export function resolveTaskChatTarget(
  task: Task,
  localDeviceId: string,
  configuredAgentId: string | undefined
): TaskChatTarget | undefined {
  const delegation = task.delegatedExecution;
  const sessionId = nonEmpty(delegation?.sessionId) ?? nonEmpty(task.chatSessionId);
  const deviceId = nonEmpty(delegation?.employeeDeviceId) ?? nonEmpty(localDeviceId);
  const agentId = nonEmpty(delegation?.employeeAgentId) ?? nonEmpty(configuredAgentId);
  if (!sessionId || !deviceId || !agentId) return undefined;
  const workspaceId = nonEmpty(task.workspaceId);
  return {
    sessionId,
    deviceId,
    agentId,
    ...(workspaceId ? { workspaceId } : {}),
  };
}

/** Task API projection: ignore any stored hint and expose only the freshly resolved target. */
export function withResolvedTaskChatTarget(
  task: Task,
  localDeviceId: string,
  configuredAgentId: string | undefined
): Task {
  const { chatTarget: _storedChatTarget, ...persistedTask } = task;
  const chatTarget = resolveTaskChatTarget(task, localDeviceId, configuredAgentId);
  return {
    ...persistedTask,
    ...(chatTarget ? { chatTarget } : {}),
  } as Task;
}
