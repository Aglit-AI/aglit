import { useQuery } from '@tanstack/react-query';

import { readPersistedTaskTitle } from '../utils/persistedTaskTitle';
import { executeTool } from './useToolsAPI';

type TaskTitleLookupScope = {
  taskId?: string | null;
  agentId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
};

export const usePersistedTaskTitle = ({
  taskId,
  agentId,
  workspaceId,
  deviceId,
}: TaskTitleLookupScope) => {
  const normalizedTaskId = taskId?.trim() || '';
  const normalizedAgentId = agentId?.trim() || '';
  const normalizedWorkspaceId = workspaceId?.trim() || '';
  const normalizedDeviceId = deviceId?.trim() || '';

  return useQuery({
    queryKey: [
      'tasks',
      'display-title',
      normalizedTaskId,
      normalizedDeviceId,
      normalizedWorkspaceId,
      normalizedAgentId,
    ],
    enabled: Boolean(normalizedTaskId),
    staleTime: 60_000,
    retry: 1,
    queryFn: async (): Promise<string> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'get',
          taskId: normalizedTaskId,
        },
        x_aglit_ai_tool_reason: 'UI: Resolve task chat title',
        x_aglit_ai_risk_score: 10,
        hiddenFromConversation: true,
        ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
        ...(normalizedWorkspaceId ? { workspaceId: normalizedWorkspaceId } : {}),
        ...(normalizedDeviceId ? { deviceId: normalizedDeviceId } : {}),
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to resolve task title');
      }
      return readPersistedTaskTitle(result.data?.task);
    },
  });
};