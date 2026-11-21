import type { P1ChatConversationSummary, Task } from '@aglit-ai/types';
import { sanitizeTaskPresentationText } from './taskPresentation';

export function sessionSubtasks(
  tasks: Task[],
  scope: { taskId?: string; sessionId?: string; employeeId: string; deviceId?: string | null }
): P1ChatConversationSummary[] {
  return tasks
    .filter(task => {
      if (task.kind === 'chat' || task.id === scope.taskId) return false;
      const parentId = task.parentTaskReference?.parentId ?? task.parentTaskId;
      if (scope.taskId && parentId === scope.taskId) return true;
      if (
        scope.sessionId && task.creationOrigin?.sessionId === scope.sessionId &&
        task.creationOrigin.employeeId === scope.employeeId
      ) return true;
      const delegation = task.delegatedExecution;
      return Boolean(
        scope.sessionId && scope.deviceId &&
          delegation?.role === 'manager' &&
          delegation.originSessionId === scope.sessionId &&
          delegation.managerEmployeeId === scope.employeeId &&
          delegation.managerDeviceId === scope.deviceId
      );
    })
    .map(task => ({
      id: task.id,
      employeeId: task.chatTarget?.employeeId || scope.employeeId,
      agentName: '',
      title: sanitizeTaskPresentationText(task.name) || task.id,
      preview: sanitizeTaskPresentationText(task.description),
      lastActivity: task.updatedAt || task.createdAt,
      messageCount: 0,
      toolExecutionCount: 0,
      hasErrors: false,
      hasPendingApproval: false,
      status:
        task.status === 'completed' ? 'completed' : task.status === 'paused' ? 'paused' : 'active',
      sessionContext: {
        taskId: task.id,
        task,
        status: task.status,
        chatSessionId: task.chatTarget?.sessionId || task.chatSessionId,
        deviceId: task.chatTarget?.deviceId,
        recentPreviewLatestKind: task.status === 'draft' ? 'draft_task' : 'task_definition',
      } as P1ChatConversationSummary['sessionContext'],
    }));
}
