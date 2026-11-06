import type { Task } from '@aglit-ai/types';
import { resolveTaskChatTarget } from '../task/task-chat-target';

type ChatTargetInput = {
  task_id?: string;
  session_id?: string;
  employee_id?: string;
  create_session_id?: string;
};

/** Resolve selectors only. The caller retains its existing chat authorization/dispatch boundary. */
export async function resolveChatTaskInput<T extends object>(
  input: T,
  scope: { deviceId: string },
  readTask: (identifier: string) => Promise<Task | null>
): Promise<T> {
  const selectors = input as ChatTargetInput;
  for (const key of ['task_id', 'session_id', 'employee_id', 'create_session_id'] as const) {
    if (selectors[key] !== undefined && typeof selectors[key] !== 'string')
      throw new Error(key + ' must be a string.');
  }
  const explicitTask = selectors.task_id?.trim();
  if (selectors.task_id !== undefined && !explicitTask) throw new Error('task_id must not be empty.');
  const identifier = explicitTask || selectors.session_id?.trim();
  if (!identifier) return input;
  // The caller supplies its authenticated device's task reader.
  if (!scope.deviceId.trim()) throw new Error('An authenticated device is required to resolve a task chat.');
  const task = await readTask(identifier);
  if (!task) {
    if (explicitTask) throw new Error('Task chat unavailable in the current workspace.');
    return input;
  }
  const target = resolveTaskChatTarget(task, scope.deviceId, task.sequence?.tool?.config?.employeeId);
  if (!target || target.deviceId !== scope.deviceId)
    throw new Error('No existing task chat is available on this device.');
  if (selectors.create_session_id)
    throw new Error('A task chat target cannot be combined with create_session_id.');
  if (
    explicitTask &&
    selectors.session_id &&
    ![target.sessionId, task.id, task.ticketId, explicitTask].includes(selectors.session_id.trim())
  )
    throw new Error('task_id and session_id refer to different chats.');
  if (selectors.employee_id && selectors.employee_id.trim() !== target.employeeId)
    throw new Error('employee_id does not match the task chat owner.');
  return { ...input, session_id: target.sessionId, employee_id: target.employeeId };
}
