import { buildRemoteBrowserRoutePath } from './generated/runtime-api-types';
import type { Task } from './task-types';

/** Use the backend's original chat binding; never infer an employee or device from a ticket. */
export function buildTaskChatRouteLink(
  task: Pick<Task, 'id' | 'workspaceId' | 'chatTarget'>
): string | null {
  const target = task.chatTarget;
  if (
    !task.id ||
    !target?.sessionId ||
    !target.deviceId ||
    !target.agentId ||
    !target.workspaceId ||
    target.workspaceId !== task.workspaceId
  )
    return null;
  const path = buildRemoteBrowserRoutePath('deviceChatSession', {
    employeeId: target.deviceId,
    sessionId: task.id,
  });
  return `${path}?${new URLSearchParams({ workspaceId: target.workspaceId })}`;
}
