import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLiveTaskChanges } from './internal/useLiveTaskChanges';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';
import { useDocumentVisibility } from './useDocumentVisibility';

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
  employeeId?: string | null;
  deviceId?: string | null;
  watchReassignment?: boolean;
};

const usePersistedTaskPresentationQuery = ({
  taskId,
  sessionId,
  employeeId,
  deviceId,
  watchReassignment = false,
}: TaskTitleLookupScope) => {
  const normalizedTaskId = taskId?.trim() || '';
  const normalizedSessionId = sessionId?.trim() || '';
  const lookupId = resolveTaskPresentationLookupId({
    taskId: normalizedTaskId,
    sessionId: normalizedSessionId,
  });
  const normalizedEmployeeId = employeeId?.trim() || '';
  const normalizedDeviceId = deviceId?.trim() || '';
  const identity = useTaskQueryIdentity();
  const isVisible = useDocumentVisibility();
  const queryClient = useQueryClient();
  const queryKey = [
    'tasks', 'display-title', lookupId, normalizedDeviceId, normalizedEmployeeId, identity.key,
  ];
  useLiveTaskChanges(
    Boolean(lookupId) && identity.ready,
    identity.key,
    [{ deviceId: normalizedDeviceId, queryKey }],
    queryClient
  );

  return useQuery({
    queryKey,
    enabled: Boolean(lookupId) && identity.ready && isVisible,
    staleTime: 30_000,
    // A task cutover can settle without a chat event on the original device.
    refetchInterval: watchReassignment ? 5_000 : false,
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
        ...(normalizedEmployeeId ? { employeeId: normalizedEmployeeId } : {}),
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
