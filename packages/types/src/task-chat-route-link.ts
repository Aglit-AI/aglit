import { buildEmployeeChatPath } from './employee-chat-path';
import type { Task } from './task-types';

/** Use the backend's original chat binding; never infer an employee or device from a ticket. */
export function buildTaskChatRouteLink(
  task: Pick<Task, 'id' | 'chatTarget'>
): string | null {
  const target = task.chatTarget;
  if (
    !task.id ||
    !target?.sessionId ||
    !target.deviceId ||
    !target.employeeId
  )
    return null;
  return buildEmployeeChatPath(target.employeeId, { deviceId: target.deviceId, sessionId: task.id });
}
