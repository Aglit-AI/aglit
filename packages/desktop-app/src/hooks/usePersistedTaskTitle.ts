import { useQuery } from '@tanstack/react-query';

import {
  isMissingTaskPresentation,
  readPersistedTaskPresentationMetadata,
  resolveTaskPresentationLookupId,
  type PersistedTaskPresentationMetadata,
} from '../utils/persistedTaskTitle';
import { executeTool } from './useToolsAPI';

type TaskTitleLookupScope = {
  taskId?: string | null;
  sessionId?: string | null;
  agentId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
};

const usePersistedTaskPresentationQuery = ({
  taskId,
  sessionId,
  agentId,
  workspaceId,
  deviceId,
}: TaskTitleLookupScope) => {
  const normalizedTaskId = taskId?.trim() || '';
  const normalizedSessionId = sessionId?.trim() || '';
  const lookupId = resolveTaskPresentationLookupId({
    taskId: normalizedTaskId,
    sessionId: normalizedSessionId,
  });
  const normalizedAgentId = agentId?.trim() || '';
  const normalizedWorkspaceId = workspaceId?.trim() || '';
  const normalizedDeviceId = deviceId?.trim() || '';

  return useQuery({
    queryKey: [
      'tasks',
      'display-title',
      lookupId,
      normalizedDeviceId,
      normalizedWorkspaceId,
      normalizedAgentId,
    ],
    enabled: Boolean(lookupId),
    staleTime: 30_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    retry: 1,
    queryFn: async (): Promise<PersistedTaskPresentationMetadata> => {
      const result = await executeTool({
        toolName: 'p1_task',
        persistExecution: false,
        args: {
          action: 'get',
          taskId: lookupId,
        },
        x_aglit_ai_tool_reason: 'UI: Resolve task chat title',
        x_aglit_ai_risk_score: 10,
        hiddenFromConversation: true,
        ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
        ...(normalizedWorkspaceId ? { workspaceId: normalizedWorkspaceId } : {}),
        ...(normalizedDeviceId ? { deviceId: normalizedDeviceId } : {}),
      });
      if (!result.success && isMissingTaskPresentation(result.error)) {
        return readPersistedTaskPresentationMetadata(undefined);
      }
      if (!result.success) {
        throw new Error(result.error || 'Failed to resolve task title');
      }
      return readPersistedTaskPresentationMetadata(result.data?.task);
    },
  });
};

export const usePersistedTaskMetadata = (scope: TaskTitleLookupScope) =>
  usePersistedTaskPresentationQuery(scope);

export const usePersistedTaskTitle = (scope: TaskTitleLookupScope) => {
  const query = usePersistedTaskPresentationQuery(scope);
  return {
    ...query,
    data: query.data?.title ?? '',
  };
};
