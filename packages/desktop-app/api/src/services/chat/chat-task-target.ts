import type { Task } from '@aglit-ai/types';
import { resolveTaskChatTarget } from '../task/task-chat-target';

type ChatTargetInput = {
  task_id?: string;
  session_id?: string;
  agent_id?: string;
  create_session_id?: string;
};

/** Resolve selectors only. The caller retains its existing chat authorization/dispatch boundary. */
export async function resolveChatTaskInput<T extends ChatTargetInput>(
  input: T,
  scope: { workspaceId: string | null; deviceId: string },
  readTask: (identifier: string, workspaceId: string) => Promise<Task | null>
): Promise<T> {
  const explicitTask = input.task_id?.trim();
  if (input.task_id !== undefined && !explicitTask) throw new Error('task_id must not be empty.');
  const identifier = explicitTask || input.session_id?.trim();
  if (!identifier) return input;
  // Never fall back to another workspace when a selector is unknown.
  if (!scope.workspaceId) {
    if (explicitTask) throw new Error('A caller workspace is required to resolve a task chat.');
    return input;
  }
  const task = await readTask(identifier, scope.workspaceId);
  if (!task) {
    if (explicitTask) throw new Error('Task chat unavailable in the current workspace.');
    return input;
  }
  if (task.workspaceId !== scope.workspaceId)
    throw new Error('Task chat unavailable in the current workspace.');
  const target = resolveTaskChatTarget(task, scope.deviceId, task.sequence?.tool?.config?.agentId);
  if (!target || target.workspaceId !== scope.workspaceId || target.deviceId !== scope.deviceId)
    throw new Error('No existing task chat is available on this device.');
  if (input.create_session_id)
    throw new Error('A task chat target cannot be combined with create_session_id.');
  if (
    explicitTask &&
    input.session_id &&
    ![target.sessionId, task.id, task.ticketId, explicitTask].includes(input.session_id.trim())
  )
    throw new Error('task_id and session_id refer to different chats.');
  if (input.agent_id && input.agent_id.trim() !== target.agentId)
    throw new Error('agent_id does not match the task chat owner.');
  return { ...input, session_id: target.sessionId, agent_id: target.agentId };
}
