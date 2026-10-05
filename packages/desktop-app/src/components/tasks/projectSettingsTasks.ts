import type { P1ChatConversationSummary, Task } from '@aglit-ai/types';
import { groupTasksByProject } from './taskProjectGrouping';
import { sanitizeTaskPresentationText } from './taskPresentation';

export function projectSettingsTasks(
  tasks: Task[],
  projectId: string,
  agentId: string
): P1ChatConversationSummary[] {
  const summaries: P1ChatConversationSummary[] = tasks
    .filter(task => task.kind !== 'project')
    .map(task => ({
      id: task.id,
      agentId: task.chatTarget?.agentId || agentId,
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
        workspaceId: task.workspaceId,
        deviceId: task.chatTarget?.deviceId,
        recentPreviewLatestKind: task.status === 'draft' ? 'draft_task' : 'task_definition',
      } as P1ChatConversationSummary['sessionContext'],
    }));
  return (
    groupTasksByProject(summaries, [{ id: projectId, name: 'Project' }], true).find(
      group => group.id === projectId
    )?.summaries || []
  );
}
