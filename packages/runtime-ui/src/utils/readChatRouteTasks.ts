import { executeTool } from '../hooks/useToolsAPI';
import type { ChatRouteScope, ChatRouteTask } from './chatRouteTarget';

/** Exact authorized lookup, shared by direct routes and Markdown navigation. */
export async function readChatRouteTasks(
  identifier: string,
  scope: ChatRouteScope
): Promise<ChatRouteTask[]> {
  const result = await executeTool({
    toolName: 'p1_task',
    args: { action: 'get', taskId: identifier },
    deviceId: scope.deviceId,
    ...(scope.employeeId ? { employeeId: scope.employeeId } : {}),
    persistExecution: false,
    x_aglit_ai_tool_reason: 'Resolve task chat from Console',
    x_aglit_ai_risk_score: 10,
  });
  if (!result.success) {
    if (/^Task not found:/i.test(result.error ?? '')) return [];
    throw new Error('Task chat unavailable with the current account.');
  }
  return result.data?.task ? [result.data.task as ChatRouteTask] : [];
}
