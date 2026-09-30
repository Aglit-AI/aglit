import type { Task } from '@aglit-ai/types';

const nonEmpty = (value: string | null | undefined): string | undefined =>
  value?.trim() || undefined;

/** Adapt responses from runtimes predating Task.chatTarget during a rolling deploy. */
export function normalizeTaskChatTarget(
  task: Task,
  scope?: { deviceId?: string; agentId?: string | null }
): Task {
  if (task.chatTarget) return task;
  const delegation = task.delegatedExecution;
  const sessionId = nonEmpty(delegation?.sessionId) ?? nonEmpty(task.chatSessionId);
  const deviceId = nonEmpty(delegation?.employeeDeviceId) ?? nonEmpty(scope?.deviceId);
  const agentId = nonEmpty(delegation?.employeeAgentId) ?? nonEmpty(scope?.agentId);
  if (!sessionId || !deviceId || !agentId) return task;
  const workspaceId = nonEmpty(task.workspaceId);
  return {
    ...task,
    chatTarget: { sessionId, deviceId, agentId, ...(workspaceId ? { workspaceId } : {}) },
  };
}
