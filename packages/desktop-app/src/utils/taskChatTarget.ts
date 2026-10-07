import type { Task } from '@aglit-ai/types';

const nonEmpty = (value: string | null | undefined): string | undefined =>
  value?.trim() || undefined;

/** Adapt responses from runtimes predating Task.chatTarget during a rolling deploy. */
export function normalizeTaskChatTarget(
  task: Task,
  scope?: { deviceId?: string; agentId?: string | null }
): Task {
  const { workspaceId: _legacyWorkspaceId, ...normalized } = task;
  if (normalized.chatTarget) {
    const { sessionId, deviceId, agentId } = normalized.chatTarget;
    const chatTarget = { sessionId, deviceId, agentId };
    return { ...normalized, chatTarget };
  }
  const delegation = normalized.delegatedExecution;
  const sessionId = nonEmpty(delegation?.sessionId) ?? nonEmpty(normalized.chatSessionId);
  const deviceId = nonEmpty(delegation?.employeeDeviceId) ?? nonEmpty(scope?.deviceId);
  const agentId = nonEmpty(delegation?.employeeAgentId) ?? nonEmpty(scope?.agentId);
  if (!sessionId || !deviceId || !agentId) return normalized;
  return {
    ...normalized,
    chatTarget: { sessionId, deviceId, agentId },
  };
}
