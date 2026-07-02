import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import { getRuntimeAPI, runtimeAPI } from '../api/runtime-api';
import { getRemoteDeviceId } from '../config/api';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { executeTool } from './useToolsAPI';
import { buildManagedSourceStableKey, resolveManagedTaskSource } from '../utils/aglitWorkspace';
import {
  getTaskRunAgentIdFromRunResponse,
  getTaskRunSessionIdFromRunResponse,
} from '../utils/taskRunSession';
import { requireTouchId, shouldRequireTouchId } from '../utils/touchId';

const taskKeys = {
  all: ['tasks'] as const,
  list: (workspaceId?: string | null, agentId?: string | null, deviceId?: string | null) =>
    workspaceId && workspaceId.trim().length > 0
      ? ([
          ...taskKeys.all,
          'list',
          workspaceId.trim(),
          agentId?.trim() || 'any-agent',
          deviceId?.trim() || 'any-device',
        ] as const)
      : ([
          ...taskKeys.all,
          'list',
          agentId?.trim() || 'any-agent',
          deviceId?.trim() || 'any-device',
        ] as const),
  detail: (taskId: string) => [...taskKeys.all, 'detail', taskId] as const,
  runs: (taskId: string) => [...taskKeys.all, 'runs', taskId] as const,
  runDetail: (taskId: string, runId: string) => [...taskKeys.runs(taskId), runId] as const,
};

type CreateTaskMutationPayload = Partial<CreateTaskRequest> & {
  workspaceId?: string | null;
  defaultWorkspaceId?: string | null;
  source?: string | null;
  parentTaskId?: string | null;
  blockedByTaskIds?: string[] | null;
};

function normalizeCreateTaskPayload(payload: CreateTaskMutationPayload): CreateTaskRequest & {
  workspaceId?: string;
  defaultWorkspaceId?: string;
  source?: string;
} {
  const workspaceId =
    typeof payload.workspaceId === 'string' && payload.workspaceId.trim().length > 0
      ? payload.workspaceId.trim()
      : undefined;
  const defaultWorkspaceId =
    typeof payload.defaultWorkspaceId === 'string' && payload.defaultWorkspaceId.trim().length > 0
      ? payload.defaultWorkspaceId.trim()
      : undefined;
  const source =
    typeof payload.source === 'string' && payload.source.trim().length > 0
      ? payload.source.trim()
      : undefined;
  const parentTaskId =
    typeof payload.parentTaskId === 'string' && payload.parentTaskId.trim().length > 0
      ? payload.parentTaskId.trim()
      : undefined;
  const blockedByTaskIds = Array.isArray(payload.blockedByTaskIds)
    ? Array.from(
        new Set(
          payload.blockedByTaskIds
            .map(taskId => (typeof taskId === 'string' ? taskId.trim() : ''))
            .filter(Boolean)
        )
      )
    : undefined;
  return {
    name: payload.name ?? 'Untitled Task',
    ...(payload.description !== undefined ? { description: payload.description } : {}),
    ...(payload.categories !== undefined ? { categories: payload.categories } : {}),
    ...(payload.status !== undefined ? { status: payload.status } : {}),
    ...(payload.trigger !== undefined ? { trigger: payload.trigger } : {}),
    ...(payload.sequence !== undefined ? { sequence: payload.sequence } : {}),
    ...(parentTaskId ? { parentTaskId } : {}),
    ...(blockedByTaskIds && blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
    ...(source ? { source } : {}),
  } as CreateTaskRequest & {
    workspaceId?: string;
    defaultWorkspaceId?: string;
    source?: string;
  };
}

type ApiTask = components['schemas']['Task'];
type ApiTaskRun = components['schemas']['TaskRun'];
type ApiTaskRunDetail = components['schemas']['TaskRunDetail'];
type ApiCreateTaskRequest = components['schemas']['CreateTaskRequest'];
type ApiUpdateTaskRequest = components['schemas']['UpdateTaskRequest'];
type ApiTaskTrigger = components['schemas']['TaskTrigger'];
type ApiTaskSequenceGraph = components['schemas']['TaskSequenceGraph'];

export type Task = ApiTask;
export type TaskRun = ApiTaskRun;
export type TaskRunDetail = ApiTaskRunDetail;
export type TaskStatus = ApiTask['status'];
export type TaskTrigger = ApiTaskTrigger;
export type TaskSequenceGraph = ApiTaskSequenceGraph;
export type TaskRunListResponse = { success: boolean; taskId: string; runs: TaskRun[] };
export type CancelTaskResponse = { success: boolean; taskId: string; cancelled: boolean };
export type RunTaskResponse = {
  success: boolean;
  taskId: string;
  runId: string;
  sessionId?: string;
  agentId?: string;
  run?: TaskRunDetail;
};
export type CreateTaskRequest = ApiCreateTaskRequest;
export type UpdateTaskRequest = ApiUpdateTaskRequest;
export type { CreateTaskMutationPayload };

const toTimestamp = (value: unknown): number => {
  if (typeof value !== 'string') {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const shouldPreferTask = (candidate: Task, current: Task): boolean => {
  const candidateUpdatedAt = toTimestamp((candidate as { updatedAt?: unknown }).updatedAt);
  const currentUpdatedAt = toTimestamp((current as { updatedAt?: unknown }).updatedAt);
  if (candidateUpdatedAt !== currentUpdatedAt) {
    return candidateUpdatedAt > currentUpdatedAt;
  }

  const candidateCreatedAt = toTimestamp((candidate as { createdAt?: unknown }).createdAt);
  const currentCreatedAt = toTimestamp((current as { createdAt?: unknown }).createdAt);
  if (candidateCreatedAt !== currentCreatedAt) {
    return candidateCreatedAt > currentCreatedAt;
  }

  return candidate.id.localeCompare(current.id) > 0;
};

const dedupeTasks = (tasks: Task[]): Task[] => {
  const deduped = new Map<string, Task>();

  for (const task of tasks) {
    const stableKey =
      buildManagedSourceStableKey(resolveManagedTaskSource(task), task.id) || task.id;
    const existing = deduped.get(stableKey);
    if (!existing || shouldPreferTask(task, existing)) {
      deduped.set(stableKey, task);
    }
  }

  return Array.from(deduped.values());
};

const getTaskActivityTime = (task: Task): number => {
  const lastRunAt = toTimestamp((task as { lastRunAt?: unknown }).lastRunAt);
  if (lastRunAt > 0) {
    return lastRunAt;
  }
  return Math.max(
    toTimestamp((task as { updatedAt?: unknown }).updatedAt),
    toTimestamp((task as { createdAt?: unknown }).createdAt)
  );
};

const sortTasksByActivity = (tasks: Task[]): Task[] =>
  [...tasks].sort((a, b) => {
    const activityDelta = getTaskActivityTime(b) - getTaskActivityTime(a);
    if (activityDelta !== 0) {
      return activityDelta;
    }
    return a.id.localeCompare(b.id);
  });

const mergeTaskIntoTaskList = (tasks: readonly Task[] | undefined, nextTask: Task): Task[] => {
  const currentTasks = tasks ? [...tasks] : [];
  const nextStableKey =
    buildManagedSourceStableKey(resolveManagedTaskSource(nextTask), nextTask.id) || nextTask.id;
  let replaced = false;

  const merged = currentTasks.map(task => {
    const stableKey =
      buildManagedSourceStableKey(resolveManagedTaskSource(task), task.id) || task.id;
    if (task.id === nextTask.id || stableKey === nextStableKey) {
      replaced = true;
      return nextTask;
    }
    return task;
  });

  if (!replaced) {
    merged.push(nextTask);
  }

  return sortTasksByActivity(dedupeTasks(merged));
};

const normalizeTask = (task: ApiTask): Task => task;

const isPublicWorkspaceLaunchContext = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return hasRemoteWorkspaceContext();
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const normalizeTaskRun = (run: any): TaskRun => ({
  ...run,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt ?? run.completedAt ?? undefined,
});

const normalizeTaskRunDetail = (run: ApiTaskRunDetail): TaskRunDetail => ({
  ...(normalizeTaskRun(run) as TaskRunDetail),
  logs: (run as any).logs ?? [],
});

const readOptionalSessionId = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const candidate = (value as { sessionId?: unknown }).sessionId;
  if (typeof candidate !== 'string') {
    return undefined;
  }
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const resolveTaskRunLaunchContext = async (
  taskId: string,
  runId: string,
  initialResult: {
    data?: unknown;
    raw?: unknown;
  }
): Promise<{
  sessionId?: string;
  agentId?: string;
  run?: TaskRunDetail;
}> => {
  const initialSessionId =
    readOptionalSessionId(initialResult.data) ??
    getTaskRunSessionIdFromRunResponse(initialResult.data) ??
    getTaskRunSessionIdFromRunResponse(initialResult.raw);
  const initialAgentId =
    getTaskRunAgentIdFromRunResponse(initialResult.data) ??
    getTaskRunAgentIdFromRunResponse(initialResult.raw);

  const initialRunRecord =
    initialResult.data &&
    typeof initialResult.data === 'object' &&
    !Array.isArray(initialResult.data) &&
    'run' in initialResult.data
      ? (initialResult.data as { run?: ApiTaskRunDetail }).run
      : undefined;

  if (initialSessionId || initialAgentId || initialRunRecord) {
    return {
      ...(initialSessionId ? { sessionId: initialSessionId } : {}),
      ...(initialAgentId ? { agentId: initialAgentId } : {}),
      ...(initialRunRecord ? { run: normalizeTaskRunDetail(initialRunRecord) } : {}),
    };
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (attempt > 0) {
      await new Promise(resolve => {
        globalThis.setTimeout(resolve, 500);
      });
    }

    const runResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'get_run',
        taskId,
        runId,
      },
      x_aglit_ai_tool_reason: 'UI: Resolve launched task chat session',
      x_aglit_ai_risk_score: 10,
      hiddenFromConversation: true,
    });

    if (!runResult.success || !runResult.data?.run) {
      continue;
    }

    const run = normalizeTaskRunDetail(runResult.data.run as ApiTaskRunDetail);
    const sessionId =
      getTaskRunSessionIdFromRunResponse(runResult.data) ??
      getTaskRunSessionIdFromRunResponse(runResult.raw) ??
      getTaskRunSessionIdFromRunResponse(run);
    const agentId =
      getTaskRunAgentIdFromRunResponse(runResult.data) ??
      getTaskRunAgentIdFromRunResponse(runResult.raw) ??
      getTaskRunAgentIdFromRunResponse(run);

    if (sessionId || agentId || run) {
      return {
        ...(sessionId ? { sessionId } : {}),
        ...(agentId ? { agentId } : {}),
        run,
      };
    }
  }

  return {};
};

const remoteTaskRefreshInFlight = new Set<string>();

export function useTasks(options?: {
  enabled?: boolean;
  live?: boolean;
  workspaceId?: string | null;
  agentId?: string | null;
  deviceId?: string | null;
}) {
  const live = options?.live === true;
  const workspaceId =
    typeof options?.workspaceId === 'string' && options.workspaceId.trim().length > 0
      ? options.workspaceId.trim()
      : null;
  const agentId =
    typeof options?.agentId === 'string' && options.agentId.trim().length > 0
      ? options.agentId.trim()
      : null;
  const deviceId =
    typeof options?.deviceId === 'string' && options.deviceId.trim().length > 0
      ? options.deviceId.trim()
      : null;
  const LIVE_TASKS_POLL_INTERVAL_MS = 10_000;
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const remoteRuntime = getRemoteRuntime();
  const remoteWorkspaceContext = hasRemoteWorkspaceContext(remoteRuntime);
  const remoteWorkspaceAuthReady =
    !remoteWorkspaceContext || remoteScopeAuthReady || remoteRuntime.authReady;
  const queryClient = useQueryClient();
  const taskListQueryKey = useMemo(
    () => taskKeys.list(workspaceId, agentId, deviceId),
    [agentId, deviceId, workspaceId]
  );
  const [isVisible, setIsVisible] = useState(() => {
    if (typeof document === 'undefined') {
      return true;
    }
    return document.visibilityState !== 'hidden';
  });

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const handleVisibilityChange = (): void => {
      setIsVisible(document.visibilityState !== 'hidden');
    };
    setIsVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Seed last-known remote tasks from the device/workspace-scoped localStorage key immediately.
  // The strict workspace query still refreshes in the background, but scoped pages should not
  // start blank just because the device tunnel is slow.
  const remoteTasksPersisted = useMemo(() => {
    if (!remoteWorkspaceContext && !deviceId && !workspaceId) return null;
    return loadPersistedRemoteTasks(deviceId, workspaceId);
  }, [deviceId, remoteWorkspaceContext, workspaceId]);

  useEffect(() => {
    if (!remoteTasksPersisted || remoteTasksPersisted.tasks.length === 0) {
      return;
    }
    queryClient.setQueryData<Task[]>(taskListQueryKey, current => {
      return current && current.length > 0 ? current : remoteTasksPersisted.tasks;
    });
  }, [queryClient, remoteTasksPersisted, taskListQueryKey]);

  return useQuery({
    queryKey: taskListQueryKey,
    queryFn: async (): Promise<Task[]> => {
      const requestDeviceId = deviceId;
      const requestStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const requestId = Math.random().toString(36).slice(2, 10);
      const shouldLogTaskTiming = process.env.NODE_ENV !== 'production';
      if (shouldLogTaskTiming) {
        console.info('[desktop useTasks] request:start', {
          requestId,
          workspaceId,
          agentId,
          deviceId: requestDeviceId,
          enabled: options?.enabled ?? true,
          live,
          remoteWorkspaceContext,
          remoteWorkspaceAuthReady,
        });
      }
      const loadFreshTasks = async (): Promise<Task[]> => {
        const result = await executeTool({
          toolName: 'p1_task',
          args: {
            action: 'list',
            _fastList: true,
            ...(workspaceId ? { workspaceId } : {}),
            ...(workspaceId ? { _strictWorkspaceScope: true } : {}),
          },
          x_aglit_ai_tool_reason: 'UI: List tasks',
          x_aglit_ai_risk_score: 10,
          ...(agentId ? { agentId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
        });
        if (requestDeviceId && getRemoteDeviceId() !== requestDeviceId) {
          throw new Error('Ignored stale task response for previous remote device.');
        }
        const toolCompletedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!result.success || !result.data) {
          if (shouldLogTaskTiming) {
            console.info('[desktop useTasks] request:error', {
              requestId,
              workspaceId,
              agentId,
              deviceId: requestDeviceId,
              elapsedMs: Math.round(toolCompletedAt - requestStartedAt),
              error: result.error || 'Failed to list tasks',
            });
          }
          throw new Error(result.error || 'Failed to list tasks');
        }
        // Cast to ApiTask[] since P1SystemTaskOutput.tasks has compatible but structurally different types
        const tasks = sortTasksByActivity(
          dedupeTasks(((result.data.tasks ?? []) as ApiTask[]).map(normalizeTask))
        );
        const normalizedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (shouldLogTaskTiming) {
          console.info('[desktop useTasks] request:result', {
            requestId,
            workspaceId,
            agentId,
            deviceId: requestDeviceId,
            count: tasks.length,
            elapsedMs: Math.round(normalizedAt - requestStartedAt),
            toolMs: Math.round(toolCompletedAt - requestStartedAt),
            normalizeMs: Math.round(normalizedAt - toolCompletedAt),
            tasks: tasks.slice(0, 20).map(task => ({
              id: task.id,
              name: task.name ?? null,
              agentId: (task as { agentId?: string | null }).agentId ?? null,
              managedSource: (task as { managedSource?: unknown }).managedSource ?? null,
            })),
          });
        }

        // Persist for remote so tasks UI shows last known list immediately on next load/refresh.
        const wsId = workspaceId;
        const devId = requestDeviceId || getRemoteDeviceId() || null;
        if (remoteWorkspaceContext || devId || wsId) {
          if (devId || wsId) {
            persistRemoteTasks(devId, wsId, tasks);
            void persistRemoteTaskboardSnapshot(devId, wsId, tasks);
          }
        }

        return tasks;
      };

      const canReturnRemoteSnapshot =
        (remoteWorkspaceContext || requestDeviceId || workspaceId) &&
        remoteTasksPersisted !== null &&
        remoteTasksPersisted.tasks.length > 0;
      if (canReturnRemoteSnapshot) {
        const refreshKey = [workspaceId || '', agentId || '', requestDeviceId || ''].join(':');
        if (!remoteTaskRefreshInFlight.has(refreshKey)) {
          remoteTaskRefreshInFlight.add(refreshKey);
          void loadFreshTasks()
            .then(tasks => {
              queryClient.setQueryData<Task[]>(taskListQueryKey, tasks);
            })
            .catch(error => {
              if (shouldLogTaskTiming) {
                console.info('[desktop useTasks] background refresh failed', {
                  requestId,
                  workspaceId,
                  agentId,
                  deviceId: requestDeviceId,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            })
            .finally(() => {
              remoteTaskRefreshInFlight.delete(refreshKey);
            });
        }
        return remoteTasksPersisted.tasks;
      }

      const cloudSnapshot = await loadRemoteTaskboardSnapshot(
        requestDeviceId || getRemoteDeviceId() || null,
        workspaceId || null
      );
      if (cloudSnapshot && cloudSnapshot.tasks.length > 0) {
        const refreshKey = [workspaceId || '', agentId || '', requestDeviceId || ''].join(':');
        if (!remoteTaskRefreshInFlight.has(refreshKey)) {
          remoteTaskRefreshInFlight.add(refreshKey);
          void loadFreshTasks()
            .then(tasks => {
              queryClient.setQueryData<Task[]>(taskListQueryKey, tasks);
            })
            .catch(error => {
              if (shouldLogTaskTiming) {
                console.info('[desktop useTasks] background refresh after cloud snapshot failed', {
                  requestId,
                  workspaceId,
                  agentId,
                  deviceId: requestDeviceId,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            })
            .finally(() => {
              remoteTaskRefreshInFlight.delete(refreshKey);
            });
        }
        persistRemoteTasks(requestDeviceId || getRemoteDeviceId() || null, workspaceId || null, cloudSnapshot.tasks);
        return cloudSnapshot.tasks;
      }

      return await loadFreshTasks();
    },
    enabled: isVisible && remoteWorkspaceAuthReady && (options?.enabled ?? true),
    retry: remoteWorkspaceContext ? false : undefined,
    staleTime: live ? 0 : 60 * 1000,
    refetchInterval: live && isVisible ? LIVE_TASKS_POLL_INTERVAL_MS : false,
    // Provide persisted data (if any) so remote workspace UIs render previous tasks list
    // right away on mount/refresh instead of starting empty/loading. Query will still
    // fetch fresh in background per staleTime/lifecycle.
    ...(remoteTasksPersisted
      ? {
          initialData: remoteTasksPersisted.tasks,
          initialDataUpdatedAt: remoteTasksPersisted.savedAt,
        }
      : {}),
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: CreateTaskMutationPayload): Promise<Task> => {
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Create task');
        if (!auth.success) {
          throw new Error('Touch ID is required to create a task.');
        }
      }
      const normalizedPayload = normalizeCreateTaskPayload(payload);
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'create', ...normalizedPayload },
        x_aglit_ai_tool_reason: 'UI: Create task',
        x_aglit_ai_risk_score: 35,
        ...(normalizedPayload.workspaceId ? { workspaceId: normalizedPayload.workspaceId } : {}),
      });
      if (!result.success || !result.data?.task) {
        throw new Error(result.error || 'Failed to create task');
      }
      // Cast to ApiTask since P1SystemTaskOutput.task has compatible but structurally different types
      return normalizeTask(result.data.task as ApiTask);
    },
    onSuccess: task => {
      queryClient.invalidateQueries({ queryKey: taskKeys.all });
      queryClient.setQueryData<Task[]>(taskKeys.list(), current =>
        mergeTaskIntoTaskList(current, task)
      );
      const workspaceId =
        typeof (task as { workspaceId?: unknown }).workspaceId === 'string'
          ? (task as { workspaceId: string }).workspaceId.trim()
          : '';
      if (workspaceId) {
        queryClient.setQueriesData<Task[]>(
          { queryKey: [...taskKeys.all, 'list', workspaceId] },
          current => mergeTaskIntoTaskList(current, task)
        );
      }
      queryClient.setQueryData(taskKeys.detail(task.id), task);
    },
  });
}

export function useUpdateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      taskId,
      updates,
      skipTouchId,
    }: {
      taskId: string;
      updates: UpdateTaskRequest;
      skipTouchId?: boolean;
    }): Promise<Task> => {
      if (!skipTouchId && shouldRequireTouchId()) {
        const auth = await requireTouchId('Save task');
        if (!auth.success) {
          throw new Error('Touch ID is required to save task changes.');
        }
      }
      const updateScope = updates as Record<string, unknown>;
      const workspaceId =
        typeof updateScope.workspaceId === 'string' && updateScope.workspaceId.trim().length > 0
          ? updateScope.workspaceId.trim()
          : undefined;
      const { nextRunAt, priority, resolution, resolutionNote, ...toolUpdates } = updates;
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'update' as const,
          taskId,
          ...toolUpdates,
          ...(priority !== undefined && priority !== null ? { priority } : {}),
          ...(resolution !== undefined && resolution !== null ? { resolution } : {}),
          ...(resolutionNote !== undefined && resolutionNote !== null ? { resolutionNote } : {}),
          ...(nextRunAt !== undefined
            ? { nextRunAt: nextRunAt === null ? (null as unknown as string) : nextRunAt }
            : {}),
        },
        x_aglit_ai_tool_reason: 'UI: Update task',
        x_aglit_ai_risk_score: 40,
        ...(workspaceId ? { workspaceId } : {}),
      });
      const updateData = result.data as { task?: ApiTask } | undefined;
      if (!result.success || !updateData?.task) {
        throw new Error(result.error || 'Failed to update task');
      }
      // Cast to ApiTask since P1SystemTaskOutput.task has compatible but structurally different types
      return normalizeTask(updateData.task);
    },
    onSuccess: task => {
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
      queryClient.setQueryData<Task[]>(taskKeys.list(), current =>
        mergeTaskIntoTaskList(current, task)
      );
      queryClient.setQueryData(taskKeys.detail(task.id), task);
    },
  });
}

export function useDeleteTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (taskId: string): Promise<void> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'delete', taskId },
        x_aglit_ai_tool_reason: 'UI: Delete task',
        x_aglit_ai_risk_score: 80,
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete task');
      }
    },
    onSuccess: (_data, taskId) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
      queryClient.removeQueries({ queryKey: taskKeys.detail(taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
    },
  });
}

export function useCancelTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (taskId: string): Promise<CancelTaskResponse> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'cancel', taskId },
        x_aglit_ai_tool_reason: 'UI: Cancel task',
        x_aglit_ai_risk_score: 45,
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to cancel task');
      }
      const data = result.data as { action: 'cancel'; cancelled?: boolean };
      return {
        success: true,
        taskId,
        cancelled: data.cancelled === true,
      };
    },
    onSuccess: (_response, taskId) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
    },
  });
}

export function useRunTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      taskId,
      triggerSource,
      parameters,
      arguments: toolArguments,
      executionContext,
      workspaceId,
      defaultWorkspaceId,
    }: {
      taskId: string;
      triggerSource?: 'manual' | 'scenario';
      parameters?: Record<string, unknown>;
      arguments?: Record<string, unknown>;
      executionContext?: Record<string, unknown>;
      workspaceId?: string;
      defaultWorkspaceId?: string;
    }): Promise<RunTaskResponse> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'run',
          taskId,
          ...(triggerSource ? { triggerSource } : {}),
          ...(parameters ? { parameters } : {}),
          ...(toolArguments ? { arguments: toolArguments } : {}),
          ...(executionContext ? { executionContext } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
          ...(workspaceId ? { _strictWorkspaceScope: true } : {}),
        },
        x_aglit_ai_tool_reason: 'UI: Run task now',
        x_aglit_ai_risk_score: 45,
        hiddenFromConversation: false,
      });
      if (!result.success || !result.data?.runId) {
        throw new Error(result.error || 'Failed to run task');
      }

      const runId = String(result.data.runId);
      const launchContext = await resolveTaskRunLaunchContext(taskId, runId, {
        data: result.data,
        raw: result.raw,
      });

      if (launchContext.sessionId && isPublicWorkspaceLaunchContext()) {
        try {
          await runtimeAPI.checkAuth(launchContext.sessionId);
        } catch (error) {
          console.warn('[useRunTask] Non-fatal auth preflight failed for launched task session:', {
            taskId,
            runId,
            sessionId: launchContext.sessionId,
            error,
          });
        }
      }

      return {
        success: true,
        taskId,
        runId,
        sessionId: launchContext.sessionId,
        agentId: launchContext.agentId,
        run: launchContext.run,
      };
    },
    onSuccess: (_response, variables) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(variables.taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(variables.taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
    },
  });
}

export function useTaskRuns(taskId: string | null) {
  return useQuery({
    queryKey: taskId ? taskKeys.runs(taskId) : ['tasks', 'runs', 'disabled'],
    queryFn: async (): Promise<TaskRunListResponse> => {
      if (!taskId) {
        return { success: true, taskId: '', runs: [] };
      }
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'list_runs', taskId },
        x_aglit_ai_tool_reason: 'UI: List task runs',
        x_aglit_ai_risk_score: 10,
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load task runs');
      }
      // result.data is narrowed to list_runs output via InferToolOutput
      return {
        success: true,
        taskId,
        runs: (result.data.runs ?? []).map(normalizeTaskRun),
      };
    },
    enabled: !!taskId,
    staleTime: 30 * 1000,
  });
}

export function useRecordTaskRun() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      taskId,
      run,
    }: {
      taskId: string;
      run: Partial<TaskRunDetail> & { status: TaskRun['status'] };
    }): Promise<TaskRunDetail> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'record_run', taskId, run },
        x_aglit_ai_tool_reason: 'UI: Record task run',
        x_aglit_ai_risk_score: 35,
      });
      const data = result.data as { action: 'record_run'; run?: ApiTaskRunDetail } | undefined;
      if (!result.success || !data?.run) {
        throw new Error(result.error || 'Failed to record task run');
      }
      return normalizeTaskRunDetail(data.run);
    },
    onSuccess: (_run, variables) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(variables.taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(variables.taskId) });
    },
  });
}


type RemoteTaskboardSnapshotPayload = {
  tasks?: unknown;
  savedAt?: number;
};

type RemoteSnapshotResponse<T> = {
  success?: boolean;
  snapshot?: T | null;
  savedAt?: number | null;
};

const REMOTE_TASKBOARD_SNAPSHOT_TIMEOUT_MS = 1500;

const encodeSnapshotSegment = (value: string | null, fallback: string): string =>
  encodeURIComponent((value && value.trim()) || fallback);

const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('Remote taskboard snapshot timed out.'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

const buildRemoteSnapshotPath = (
  deviceId: string | null,
  workspaceId: string | null,
  kind: 'taskboard' | 'chat'
): string =>
  `/snapshots/${encodeSnapshotSegment(deviceId, 'device')}/${encodeSnapshotSegment(
    workspaceId,
    'workspace'
  )}/${kind}`;

async function loadRemoteTaskboardSnapshot(
  deviceId: string | null,
  workspaceId: string | null
): Promise<{ tasks: Task[]; savedAt: number } | null> {
  if (typeof window === 'undefined' || (!deviceId && !workspaceId)) {
    return null;
  }
  try {
    const response = await withTimeout(
      getRuntimeAPI().fetchJson<RemoteSnapshotResponse<RemoteTaskboardSnapshotPayload>>(
        'GET',
        buildRemoteSnapshotPath(deviceId, workspaceId, 'taskboard')
      ),
      REMOTE_TASKBOARD_SNAPSHOT_TIMEOUT_MS
    );
    const rawTasks = response?.snapshot?.tasks;
    if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
      return null;
    }
    return {
      tasks: sortTasksByActivity(dedupeTasks((rawTasks as ApiTask[]).map(normalizeTask))),
      savedAt: Number(response.snapshot?.savedAt ?? response.savedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

async function persistRemoteTaskboardSnapshot(
  deviceId: string | null,
  workspaceId: string | null,
  tasks: Task[]
): Promise<void> {
  if (typeof window === 'undefined' || (!deviceId && !workspaceId) || tasks.length === 0) {
    return;
  }
  try {
    await getRuntimeAPI().fetchJson(
      'PUT',
      buildRemoteSnapshotPath(deviceId, workspaceId, 'taskboard'),
      {
        snapshot: {
          tasks,
          savedAt: Date.now(),
        },
      },
      { skipRemoteEncryption: true }
    );
  } catch {
    // Cloud snapshot is an acceleration layer; never fail task loading because it missed.
  }
}

// --- Remote workspace tasks caching (localStorage) ---
// Mirrors the recents pattern: persist successful task lists per (device,workspace) so that
// on remote web/mobile refresh the last known tasks are shown immediately (via initialData),
// while the query still runs to fetch fresh data per its lifecycle (staleTime etc).
// Survives full page reloads; 24h expiry. Only for remote workspace contexts.

const REMOTE_TASKS_STORAGE_KEY_PREFIX = 'aglit-remote-tasks-';

function getRemoteTasksStorageKey(deviceId: string | null, workspaceId: string | null): string {
  const d = deviceId ? deviceId.trim() : '';
  const w = workspaceId ? workspaceId.trim() : '';
  return `${REMOTE_TASKS_STORAGE_KEY_PREFIX}${d}:${w}`;
}

function persistRemoteTasks(deviceId: string | null, workspaceId: string | null, tasks: Task[]) {
  if (!deviceId && !workspaceId) return;
  const key = getRemoteTasksStorageKey(deviceId, workspaceId);
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        tasks,
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignore storage errors
  }
}

function loadPersistedRemoteTasks(
  deviceId: string | null,
  workspaceId: string | null
): { tasks: Task[]; savedAt: number } | null {
  if (!deviceId && !workspaceId) return null;
  const key = getRemoteTasksStorageKey(deviceId, workspaceId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.tasks)) return null;
    if (parsed.savedAt && Date.now() - parsed.savedAt > 24 * 60 * 60 * 1000) return null; // 1 day expiry
    // tasks are already normalized Task shape from prior successful query
    return { tasks: parsed.tasks as Task[], savedAt: Number(parsed.savedAt) || Date.now() };
  } catch {
    return null;
  }
}
