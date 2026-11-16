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
import { IdentityBoundedQueue } from '../components/chat/multi-chat/identityBoundedQueue';

const remoteTaskMetadataReads = new IdentityBoundedQueue(3);

type TaskTitleLookupScope = {
  taskId?: string | null;
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  enabled?: boolean;
  watchReassignment?: boolean;
};

const usePersistedTaskPresentationQuery = ({
  taskId,
  sessionId,
  employeeId,
  deviceId,
  enabled = true,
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
  const identity = useTaskQueryIdentity(normalizedDeviceId);
  const isVisible = useDocumentVisibility();
  const queryClient = useQueryClient();
  const queryKey = [
    'tasks', 'display-title', lookupId, normalizedDeviceId, normalizedEmployeeId, identity.key,
  ];
  const canRead = enabled && Boolean(lookupId) && identity.ready;
  useLiveTaskChanges(
    canRead,
    identity.key,
    [{ deviceId: normalizedDeviceId, queryKey }],
    queryClient
  );

  return useQuery({
    queryKey,
    enabled: canRead && isVisible,
    staleTime: 30_000,
    // A task cutover can settle without a chat event on the original device.
    refetchInterval: watchReassignment ? 5_000 : false,
    refetchIntervalInBackground: false,
    retry: identity.remote ? false : 1,
    queryFn: ({ signal }) => {
      const read = async (): Promise<PersistedTaskPresentationMetadata> => {
        signal.throwIfAborted();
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
      };
      return identity.remote ? remoteTaskMetadataReads.run(JSON.stringify(queryKey), read) : read();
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
