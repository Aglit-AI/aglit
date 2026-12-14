import { useEffect } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { subscribeTaskChanges } from './internal/taskChangesSubscription';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';
import { useDocumentVisibility } from './useDocumentVisibility';

import {
  isMissingTaskPresentation,
  readPersistedTaskPresentationMetadata,
  resolveTaskPresentationLookupId,
  type PersistedTaskPresentationMetadata,
} from '../utils/persistedTaskTitle';
import { executeTool } from './useToolsAPI';
import { IdentitySingleFlight } from '../components/chat/multi-chat/identitySingleFlight';
import type { SessionModelUsage } from '@aglit-ai/types';

const remoteTaskMetadataReads = new IdentitySingleFlight();

// `tasks_changed` carries no task IDs and fires on every managed runtime tick.
// Every visible chat row reads its own title, so refreshing each row per event
// turned one running task into a continuous stream of p1_task reads. Titles
// change rarely: one device-level subscription refreshes the visible rows at
// most once per window, still driven by the stream rather than a poller.
const TITLE_REFRESH_MIN_INTERVAL_MS = 30_000;
const titleChangeSubscriptions = new WeakMap<
  QueryClient,
  Map<string, { users: number; release: () => void }>
>();

const isDisplayTitleQueryFor = (queryKey: readonly unknown[], deviceId: string, identity: string) =>
  queryKey[0] === 'tasks' &&
  queryKey[1] === 'display-title' &&
  queryKey[3] === deviceId &&
  queryKey[5] === identity;

function subscribeTitleChanges(identity: string, deviceId: string, queryClient: QueryClient) {
  let entries = titleChangeSubscriptions.get(queryClient);
  if (!entries) {
    entries = new Map();
    titleChangeSubscriptions.set(queryClient, entries);
  }
  const key = JSON.stringify([identity, deviceId]);
  let entry = entries.get(key);
  if (!entry) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRefreshAt = 0;
    const refresh = () => {
      timer = undefined;
      lastRefreshAt = Date.now();
      void queryClient.invalidateQueries(
        {
          predicate: query => isDisplayTitleQueryFor(query.queryKey, deviceId, identity),
          refetchType: 'active',
        },
        { cancelRefetch: false }
      );
    };
    const release = subscribeTaskChanges(identity, deviceId ? { deviceId } : undefined, () => {
      if (timer) return;
      const wait = Math.max(250, lastRefreshAt + TITLE_REFRESH_MIN_INTERVAL_MS - Date.now());
      timer = setTimeout(refresh, wait);
    });
    entry = {
      users: 0,
      release: () => {
        clearTimeout(timer);
        release();
        void queryClient.invalidateQueries({
          predicate: query => isDisplayTitleQueryFor(query.queryKey, deviceId, identity),
          refetchType: 'none',
        });
      },
    };
    entries.set(key, entry);
  }
  const own = entry;
  own.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--own.users) return;
    own.release();
    entries?.delete(key);
  };
}

type TaskTitleLookupScope = {
  taskId?: string | null;
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  enabled?: boolean;
};

const usePersistedTaskPresentationQuery = ({
  taskId,
  sessionId,
  employeeId,
  deviceId,
  enabled = true,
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
    'tasks', 'display-title', lookupId, normalizedDeviceId, normalizedEmployeeId, identity.key, normalizedSessionId,
  ];
  const canRead = enabled && Boolean(lookupId) && identity.ready;
  useEffect(() => {
    if (!canRead || !isVisible) return;
    return subscribeTitleChanges(identity.key, normalizedDeviceId, queryClient);
  }, [canRead, isVisible, identity.key, normalizedDeviceId, queryClient]);

  const query = useQuery({
    queryKey,
    enabled: canRead && isVisible,
    staleTime: 30_000,
    // Consumers read only these fields. The result is spread below, which would otherwise
    // subscribe every chat header to each background refresh starting and finishing.
    notifyOnChangeProps: ['data', 'error', 'isLoading', 'isPending'],
    refetchInterval: false,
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
          x_aglit_ai_tool_reason: 'Resolve task chat title from Console',
          ...(normalizedEmployeeId ? { employeeId: normalizedEmployeeId } : {}),
          ...(normalizedDeviceId ? { deviceId: normalizedDeviceId } : {}),
          ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
        });
        if (!result.success && isMissingTaskPresentation(result.error)) {
          return readPersistedTaskPresentationMetadata(undefined);
        }
        if (!result.success) {
          throw new Error(result.error || 'Failed to resolve task title');
        }
        return readPersistedTaskPresentationMetadata(
          result.data?.task,
          result.data?.usage as SessionModelUsage | undefined
        );
      };
      return identity.remote ? remoteTaskMetadataReads.run(JSON.stringify(queryKey), read) : read();
    },
  });
  const applyTaskState = async (task: PersistedTaskPresentationMetadata) => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<PersistedTaskPresentationMetadata>(queryKey, current => current ? {
      ...current,
      status: task.status,
      resolution: task.resolution,
    } : task);
  };
  return { ...query, applyTaskState };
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
