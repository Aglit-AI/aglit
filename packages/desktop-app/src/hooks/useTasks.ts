import { useMemo, useRef } from 'react';
import { useLiveTaskChanges } from './internal/useLiveTaskChanges';
import { taskKeys, toTimestamp, sortTasksByActivity } from './taskQueryHelpers';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import type { P1TaskInput } from '@aglit-ai/types';
import { runtimeAPI } from '../api/runtime-api';
import { getRemoteDeviceId } from '../config/api';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { executeTool } from './useToolsAPI';
import { useDocumentVisibility } from './useDocumentVisibility';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';
import { normalizeCreateTaskPayload, type CreateTaskMutationPayload } from './taskMutationPayload';
import {
  getTaskRunAgentIdFromRunResponse,
  getTaskRunSessionIdFromRunResponse,
} from '../utils/taskRunSession';
import { normalizeTaskChatTarget } from '../utils/taskChatTarget';
import { requireTouchId, shouldRequireTouchId } from '../utils/touchId';

type ApiTask = components['schemas']['Task'];
type ApiTaskRun = components['schemas']['TaskRun'];
type ApiTaskRunDetail = components['schemas']['TaskRunDetail'];
type ApiCreateTaskRequest = components['schemas']['CreateTaskRequest'];
type ApiUpdateTaskRequest = components['schemas']['UpdateTaskRequest'];
type ApiTaskTrigger = components['schemas']['TaskTrigger'];
type ApiTaskSequenceGraph = components['schemas']['TaskSequenceGraph'];

export type Task = ApiTask;
export type TaskEmployeeScope = {
  deviceId: string;
  workspaceId: string;
  agentId?: string | null;
  agentName?: string | null;
};
export type TaskActionScope = {
  deviceId: string;
  workspaceId: string;
  agentId?: string;
};

function useTaskMutationScope(scope: TaskActionScope | undefined, ready: boolean) {
  const current = useRef({ scope, ready });
  current.current = { scope, ready };
  return () => {
    const latest = current.current;
    if (!latest.ready || (latest.scope && (!latest.scope.deviceId || !latest.scope.workspaceId))) {
      throw new Error('Task employees must finish loading before changing tasks.');
    }
    // Reject stale dialogs and actions resumed after an authentication prompt.
    if (
      latest.scope?.deviceId !== scope?.deviceId ||
      latest.scope?.workspaceId !== scope?.workspaceId ||
      latest.scope?.agentId !== scope?.agentId
    ) {
      throw new Error('The task workspace changed. Reopen the task before changing it.');
    }
    return scope;
  };
}
export type TaskRun = ApiTaskRun;
export type TaskRunDetail = ApiTaskRunDetail;
export type TaskStatus = ApiTask['status'];
export type TaskTrigger = ApiTaskTrigger;
export type TaskSequenceGraph = ApiTaskSequenceGraph;
export type TaskRunListResponse = {
  success: boolean;
  taskId: string;
  runs: TaskRun[];
};
export type CancelTaskResponse = {
  success: boolean;
  taskId: string;
  cancelled: boolean;
};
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
export { normalizeCreateTaskPayload };
export type { CreateTaskMutationPayload };

const getTaskStableKey = (task: Task): string => {
  const record = task as Record<string, unknown>;
  const deviceId =
    typeof record.__remoteDeviceId === 'string' ? record.__remoteDeviceId.trim() : '';
  const workspaceId =
    typeof record.__remoteWorkspaceId === 'string' ? record.__remoteWorkspaceId.trim() : '';
  // Task.id is canonical; a shared template or ticket must not merge distinct tasks.
  return JSON.stringify([deviceId, workspaceId, task.id]);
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

export const dedupeTasks = (tasks: Task[]): Task[] => {
  const deduped = new Map<string, Task>();

  for (const task of tasks) {
    const stableKey = getTaskStableKey(task);
    const existing = deduped.get(stableKey);
    if (!existing || shouldPreferTask(task, existing)) {
      deduped.set(stableKey, task);
    }
  }

  const scopedTasks = Array.from(deduped.values());
  const managers = new Map<string, Task>();
  for (const task of scopedTasks) {
    const execution = task.delegatedExecution;
    const deviceId = (task as { __remoteDeviceId?: string }).__remoteDeviceId;
    const agentId = (task as { __remoteAgentId?: string }).__remoteAgentId;
    if (
      execution?.role === 'manager' &&
      execution.taskId === task.id &&
      Boolean(task.workspaceId && deviceId) &&
      deviceId === execution.managerDeviceId &&
      task.workspaceId === (task as { __remoteWorkspaceId?: string }).__remoteWorkspaceId &&
      (!agentId || agentId === execution.managerAgentId)
    ) {
      managers.set(`${task.workspaceId}:${task.id}`, task);
    }
  }
  const identityFields = [
    'managerEmployeeId',
    'managerDeviceId',
    'managerAgentId',
    'employeeId',
    'employeeDeviceId',
    'employeeAgentId',
    'taskId',
    'originSessionId',
  ] as const;
  return scopedTasks.filter(task => {
    const execution = task.delegatedExecution;
    if (execution?.role !== 'employee' || execution.taskId !== task.id) return true;
    const manager = managers.get(`${task.workspaceId}:${task.id}`);
    const managerExecution = manager?.delegatedExecution;
    if (!manager || managerExecution?.role !== 'manager') return true;
    const deviceId = (task as { __remoteDeviceId?: string }).__remoteDeviceId;
    const agentId = (task as { __remoteAgentId?: string }).__remoteAgentId;
    return !(
      Boolean(task.workspaceId && deviceId) &&
      deviceId === execution.employeeDeviceId &&
      task.workspaceId === (task as { __remoteWorkspaceId?: string }).__remoteWorkspaceId &&
      (!agentId || agentId === execution.employeeAgentId) &&
      identityFields.every(
        field => Boolean(execution[field]) && execution[field] === managerExecution[field]
      )
    );
  });
};

const syncTaskListCaches = (queryClient: QueryClient, task?: Task): void => {
  queryClient.invalidateQueries({ queryKey: taskKeys.listPrefix() });
  if (!task) {
    return;
  }
  // A mutation result belongs to its authorized scope. Never insert it into every
  // employee cache; let each scoped query refresh its authoritative list.
  queryClient.invalidateQueries({ queryKey: taskKeys.detail(task.id) });
};

const normalizeTask = (
  task: ApiTask,
  scope?: { deviceId?: string; agentId?: string | null }
): Task => normalizeTaskChatTarget(task, scope);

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
  },
  scope?: TaskActionScope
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
      ...scope,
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

// Query observers publish each scope as it arrives and structurally share unchanged
// rows, so unrelated chat renders do not rebuild the entire task board.
function combineTaskQueries(results: UseQueryResult<Task[], Error>[]) {
  return {
    data: sortTasksByActivity(dedupeTasks(results.flatMap(result => result.data ?? []))),
    isLoading:
      results.every(result => result.data === undefined) &&
      results.some(result => result.isLoading),
    isFetching: results.some(result => result.isFetching),
    error: results.find(result => result.error)?.error ?? null,
    errors: results.flatMap((result, scopeIndex) =>
      result.error
        ? [
            {
              scopeIndex,
              error: result.error,
              retry: () => result.refetch({ cancelRefetch: false }),
            },
          ]
        : []
    ),
    refetch: () => Promise.all(results.map(result => result.refetch({ cancelRefetch: false }))),
  };
}

export function useTasks(options?: {
  enabled?: boolean;
  live?: boolean;
  workspaceId?: string | null;
  agentId?: string | null;
  deviceId?: string | null;
  scopes?: readonly TaskEmployeeScope[];
  rangeStart?: string;
  rangeEnd?: string;
  dateField?: 'activity' | 'created' | 'updated';
  kind?: 'task' | 'project';
}) {
  const identity = useTaskQueryIdentity();
  const queryClient = useQueryClient();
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
  const employeeScopes = useMemo(() => {
    const unique = new Map<string, TaskEmployeeScope>();
    for (const scope of options?.scopes ?? []) {
      const normalized = {
        deviceId: scope.deviceId.trim(),
        workspaceId: scope.workspaceId.trim(),
        agentId: scope.agentId?.trim() || null,
        agentName: scope.agentName?.trim() || null,
      };
      if (!normalized.deviceId || !normalized.workspaceId) continue;
      unique.set(
        `${normalized.deviceId}:${normalized.workspaceId}:${normalized.agentId || ''}`,
        normalized
      );
    }
    return Array.from(unique.values());
  }, [options?.scopes]);
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const remoteRuntime = getRemoteRuntime();
  const remoteWorkspaceContext = hasRemoteWorkspaceContext(remoteRuntime);
  const remoteWorkspaceAuthReady =
    identity.ready && (!remoteWorkspaceContext || remoteScopeAuthReady || remoteRuntime.authReady);
  const isVisible = useDocumentVisibility();

  // Seed last-known remote tasks from the device/workspace-scoped localStorage key immediately.
  // The strict workspace query still refreshes in the background, but scoped pages should not
  // start blank just because the device tunnel is slow.
  const remoteTasksPersisted = useMemo(() => {
    if (!remoteWorkspaceAuthReady || !identity.principal || !agentId) return null;
    if (employeeScopes.length > 0 || options?.rangeStart || options?.rangeEnd || options?.kind)
      return null;
    if (!remoteWorkspaceContext && !deviceId && !workspaceId) return null;
    return loadPersistedRemoteTasks(deviceId, workspaceId, agentId, identity.principal);
  }, [
    deviceId,
    agentId,
    identity.principal,
    remoteWorkspaceAuthReady,
    employeeScopes.length,
    remoteWorkspaceContext,
    workspaceId,
    options?.rangeStart,
    options?.rangeEnd,
    options?.kind,
  ]);

  const scopesToLoad: TaskEmployeeScope[] =
    employeeScopes.length > 0
      ? employeeScopes
      : [
          {
            deviceId: deviceId || '',
            workspaceId: workspaceId || '',
            agentId,
            agentName: null,
          },
        ];
  const scopeQueryKey = (scope: TaskEmployeeScope) => [
    ...taskKeys.list(scope.workspaceId, scope.agentId, scope.deviceId),
    identity.key,
    options?.rangeStart ?? null,
    options?.rangeEnd ?? null,
    options?.dateField ?? 'activity',
    options?.kind ?? null,
  ];
  const result = useQueries({
    queries: scopesToLoad.map(scope => ({
      queryKey: scopeQueryKey(scope),
      queryFn: async ({ signal }): Promise<Task[]> => {
        const requestStartedAt =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        const requestId = Math.random().toString(36).slice(2, 10);
        const shouldLogTaskTiming = process.env.NODE_ENV !== 'production';
        if (shouldLogTaskTiming) {
          console.info('[desktop useTasks] request:start', {
            requestId,
            scope,
            enabled: options?.enabled ?? true,
            live,
            remoteWorkspaceContext,
            remoteWorkspaceAuthReady,
          });
        }
        const loadScopeTasks = async (scope: TaskEmployeeScope): Promise<Task[]> => {
          const queryKey = scopeQueryKey(scope);
          const previousTasks = queryClient.getQueryData<Task[]>(queryKey) ?? [];
          const loadedTasks: Task[] = [];
          const seenCursors = new Set<string>();
          let cursor: string | undefined;

          do {
            const result = await executeTool({
              toolName: 'p1_task',
              args: {
                action: 'list',
                prioritize_actionable: true,
                ...(options?.rangeStart ? { range_start: options.rangeStart } : {}),
                ...(options?.rangeEnd ? { range_end: options.rangeEnd } : {}),
                date_field: options?.dateField ?? 'activity',
                ...(options?.kind ? { kind: options.kind } : {}),
                limit: 100,
                ...(cursor ? { cursor } : {}),
                ...(scope.workspaceId ? { strict_workspace_scope: true } : {}),
              },
              // Reading the board must not write a tool-execution record on every poll.
              persistExecution: false,
              x_aglit_ai_tool_reason: 'UI: List tasks',
              x_aglit_ai_risk_score: 10,
              ...(scope.agentId ? { agentId: scope.agentId } : {}),
              ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
              ...(scope.deviceId ? { deviceId: scope.deviceId } : {}),
            });
            if (!result.success || !result.data) {
              const toolCompletedAt =
                typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (shouldLogTaskTiming) {
                console.info('[desktop useTasks] request:error', {
                  requestId,
                  workspaceId: scope.workspaceId,
                  agentId: scope.agentId,
                  deviceId: scope.deviceId,
                  elapsedMs: Math.round(toolCompletedAt - requestStartedAt),
                  error: result.error || 'Failed to list tasks',
                });
              }
              throw new Error(result.error || 'Failed to list tasks');
            }

            const page = result.data as {
              tasks?: ApiTask[];
              hasMore?: boolean;
              nextCursor?: string;
            };
            if (signal.aborted) throw new DOMException('Task scope changed', 'AbortError');
            loadedTasks.push(
              ...(page.tasks ?? []).map(task => ({
                ...normalizeTask(task, scope),
                ...(scope.deviceId ? { __remoteDeviceId: scope.deviceId } : {}),
                ...(scope.workspaceId ? { __remoteWorkspaceId: scope.workspaceId } : {}),
                ...(scope.agentId ? { __remoteAgentId: scope.agentId } : {}),
                ...(scope.agentName ? { __remoteAgentName: scope.agentName } : {}),
              }))
            );
            // Publish each authorized page immediately. Keep existing rows during a
            // refresh until the complete response can authoritatively remove them.
            queryClient.setQueryData(
              queryKey,
              sortTasksByActivity(dedupeTasks([...previousTasks, ...loadedTasks]))
            );
            const nextCursor = page.nextCursor?.trim();
            if (!page.hasMore || !nextCursor || seenCursors.has(nextCursor)) {
              cursor = undefined;
            } else {
              seenCursors.add(nextCursor);
              cursor = nextCursor;
            }
          } while (cursor);

          const toolCompletedAt =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          const tasks = loadedTasks;
          const normalizedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (shouldLogTaskTiming) {
            console.info('[desktop useTasks] request:result', {
              requestId,
              workspaceId: scope.workspaceId,
              agentId: scope.agentId,
              deviceId: scope.deviceId,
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
          const wsId = scope.workspaceId || null;
          const devId = scope.deviceId || getRemoteDeviceId() || null;
          if (
            !options?.rangeStart &&
            !options?.rangeEnd &&
            !options?.kind &&
            employeeScopes.length === 0 &&
            (remoteWorkspaceContext || devId || wsId)
          ) {
            if (devId || wsId) {
              if (identity.principal && scope.agentId) {
                persistRemoteTasks(devId, wsId, tasks, scope.agentId, identity.principal);
              }
            }
          }

          return tasks;
        };

        return sortTasksByActivity(dedupeTasks(await loadScopeTasks(scope)));
      },
      enabled: isVisible && remoteWorkspaceAuthReady && (options?.enabled ?? true),
      retry: remoteWorkspaceContext ? false : undefined,
      staleTime: live || remoteTasksPersisted ? 0 : 60 * 1000,
      refetchInterval: false,
      // Provide persisted data (if any) so remote workspace UIs render previous tasks list
      // right away on mount/refresh instead of starting empty/loading. Query will still
      // fetch fresh in background per staleTime/lifecycle.
      ...(remoteTasksPersisted
        ? {
            initialData: remoteTasksPersisted.tasks,
            initialDataUpdatedAt: remoteTasksPersisted.savedAt,
          }
        : {}),
    })),
    combine: combineTaskQueries,
  });
  useLiveTaskChanges(
    live && isVisible && remoteWorkspaceAuthReady && options?.enabled !== false,
    identity.key,
    scopesToLoad.map(scope => ({
      deviceId: scope.deviceId,
      workspaceId: scope.workspaceId,
      queryKey: scopeQueryKey(scope),
    })),
    queryClient
  );
  const scopedResult = {
    ...result,
    errors: result.errors.map(error => ({
      ...error,
      scope: scopesToLoad[error.scopeIndex],
    })),
  };
  return remoteWorkspaceAuthReady
    ? scopedResult
    : { ...scopedResult, data: [], errors: [], error: null };
}

export function useCreateTask(scope?: TaskActionScope, ready = true) {
  const queryClient = useQueryClient();
  const requireMutationScope = useTaskMutationScope(scope, ready);

  return useMutation({
    mutationFn: async (payload: CreateTaskMutationPayload): Promise<Task> => {
      requireMutationScope();
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Create task');
        if (!auth.success) {
          throw new Error('Touch ID is required to create a task.');
        }
      }
      const normalizedPayload = normalizeCreateTaskPayload(payload);
      const { projectColor, ...toolPayload } = normalizedPayload;
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'create',
          ...toolPayload,
          ...(projectColor ? { project_color: projectColor } : {}),
        },
        ...requireMutationScope(),
        x_aglit_ai_tool_reason: 'UI: Create task',
        x_aglit_ai_risk_score: 35,
        ...(normalizedPayload.workspaceId ? { workspaceId: normalizedPayload.workspaceId } : {}),
      });
      if (!result.success || !result.data?.task) {
        throw new Error(result.error || 'Failed to create task');
      }
      // Cast to ApiTask since P1SystemTaskOutput.task has compatible but structurally different types
      return normalizeTask(result.data.task as ApiTask, scope);
    },
    onSuccess: task => {
      syncTaskListCaches(queryClient, task);
    },
  });
}

export function useOpenProjectChat(scope?: TaskActionScope, ready = true) {
  const queryClient = useQueryClient();
  const requireMutationScope = useTaskMutationScope(scope, ready);
  return useMutation({
    mutationFn: async (taskId: string): Promise<Task> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'open_project_chat', task_id: taskId },
        ...requireMutationScope(),
        x_aglit_ai_tool_reason: 'UI: Open Project chat',
        x_aglit_ai_risk_score: 40,
      });
      const task = (result.data as { task?: Task } | undefined)?.task;
      if (!result.success || !task?.chatSessionId || task.id !== taskId) {
        throw new Error(result.error || 'Project chat could not be opened');
      }
      return task;
    },
    onSuccess: task => syncTaskListCaches(queryClient, task),
  });
}

export function useUpdateTask(scope?: TaskActionScope, ready = true) {
  const queryClient = useQueryClient();
  const requireMutationScope = useTaskMutationScope(scope, ready);

  return useMutation({
    mutationFn: async ({
      taskId,
      updates,
      skipTouchId,
      deviceId,
      agentId,
    }: {
      taskId: string;
      updates: UpdateTaskRequest;
      skipTouchId?: boolean;
      deviceId?: string;
      agentId?: string;
    }): Promise<Task> => {
      requireMutationScope();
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
      const { nextRunAt, priority, resolution, resolutionNote, projectColor, ...toolUpdates } =
        updates;
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'update' as const,
          taskId,
          ...toolUpdates,
          ...(projectColor !== undefined ? { project_color: projectColor } : {}),
          ...(priority !== undefined && priority !== null ? { priority } : {}),
          ...(resolution !== undefined && resolution !== null ? { resolution } : {}),
          ...(resolutionNote !== undefined && resolutionNote !== null ? { resolutionNote } : {}),
          ...(nextRunAt !== undefined
            ? {
                nextRunAt: nextRunAt === null ? (null as unknown as string) : nextRunAt,
              }
            : {}),
        } as P1TaskInput,
        ...requireMutationScope(),
        x_aglit_ai_tool_reason: 'UI: Update task',
        x_aglit_ai_risk_score: 40,
        ...(workspaceId ? { workspaceId } : {}),
        ...(deviceId ? { deviceId } : {}),
        ...(agentId ? { agentId } : {}),
      });
      const updateData = result.data as { task?: ApiTask } | undefined;
      if (!result.success || !updateData?.task) {
        throw new Error(result.error || 'Failed to update task');
      }
      // Cast to ApiTask since P1SystemTaskOutput.task has compatible but structurally different types
      return normalizeTask(updateData.task, scope);
    },
    onSuccess: task => {
      syncTaskListCaches(queryClient, task);
      if (task.kind === 'project') {
        // Project color and identity are also shown in authorized descendant chat headers.
        // Refresh each scoped lookup instead of copying metadata between scopes.
        queryClient.invalidateQueries({ queryKey: ['tasks', 'display-title'] });
      }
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
      syncTaskListCaches(queryClient);
      queryClient.removeQueries({ queryKey: taskKeys.detail(taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
    },
  });
}

export function useCancelTask(scope?: TaskActionScope, ready = true) {
  const queryClient = useQueryClient();
  const requireMutationScope = useTaskMutationScope(scope, ready);

  return useMutation({
    mutationFn: async (
      target: string | { taskId: string; deviceId?: string; agentId?: string }
    ): Promise<CancelTaskResponse> => {
      const taskId = typeof target === 'string' ? target : target.taskId;
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'cancel', taskId },
        ...requireMutationScope(),
        ...(typeof target !== 'string' && target.deviceId ? { deviceId: target.deviceId } : {}),
        ...(typeof target !== 'string' && target.agentId ? { agentId: target.agentId } : {}),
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
    onSuccess: (_response, target) => {
      const taskId = typeof target === 'string' ? target : target.taskId;
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
      syncTaskListCaches(queryClient);
    },
  });
}

export function useRunTask(scope?: TaskActionScope, ready = true) {
  const queryClient = useQueryClient();
  const requireMutationScope = useTaskMutationScope(scope, ready);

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
      const mutationScope = requireMutationScope();
      const targetWorkspaceId = mutationScope?.workspaceId ?? workspaceId;
      if (
        (workspaceId && targetWorkspaceId && workspaceId !== targetWorkspaceId) ||
        (defaultWorkspaceId && targetWorkspaceId && defaultWorkspaceId !== targetWorkspaceId)
      ) {
        throw new Error('The task workspace changed. Reopen the task before changing it.');
      }
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'run',
          taskId,
          ...(triggerSource ? { triggerSource } : {}),
          ...(parameters ? { parameters } : {}),
          ...(toolArguments ? { arguments: toolArguments } : {}),
          ...(executionContext ? { executionContext } : {}),
          ...(targetWorkspaceId
            ? { workspaceId: targetWorkspaceId, strict_workspace_scope: true }
            : {}),
        },
        ...mutationScope,
        x_aglit_ai_tool_reason: 'UI: Run task now',
        x_aglit_ai_risk_score: 45,
        hiddenFromConversation: false,
      });
      if (!result.success || !result.data?.runId) {
        throw new Error(result.error || 'Failed to run task');
      }

      const runId = String(result.data.runId);
      const launchContext = await resolveTaskRunLaunchContext(
        taskId,
        runId,
        {
          data: result.data,
          raw: result.raw,
        },
        scope
      );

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
      queryClient.invalidateQueries({
        queryKey: taskKeys.runs(variables.taskId),
      });
      queryClient.invalidateQueries({
        queryKey: taskKeys.detail(variables.taskId),
      });
      syncTaskListCaches(queryClient);
    },
  });
}

export function useTaskRuns(taskId: string | null) {
  const identity = useTaskQueryIdentity();
  const context = useRemoteScopeStore(state => state.activeContext);
  return useQuery({
    queryKey: [
      ...(taskId ? taskKeys.runs(taskId) : ['tasks', 'runs', 'disabled']),
      identity.key,
      context?.deviceId,
      context?.workspaceId,
      context?.resolvedAgentId,
    ],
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
    enabled: !!taskId && identity.ready,
    staleTime: 30 * 1000,
  });
}

// --- Remote workspace tasks caching (localStorage) ---
// Mirrors the recents pattern: persist successful task lists per (device,workspace) so that
// on remote web/mobile refresh the last known tasks are shown immediately (via initialData),
// while the query still runs to fetch fresh data per its lifecycle (staleTime etc).
// Survives full page reloads; 24h expiry. Only for remote workspace contexts.

const REMOTE_TASKS_STORAGE_KEY_PREFIX = 'aglit-remote-tasks-v3-';

function getRemoteTasksStorageKey(
  deviceId: string | null,
  workspaceId: string | null,
  agentId: string,
  principal: string
): string {
  const d = deviceId ? deviceId.trim() : '';
  const w = workspaceId ? workspaceId.trim() : '';
  return `${REMOTE_TASKS_STORAGE_KEY_PREFIX}${JSON.stringify([principal, d, w, agentId])}`;
}

function persistRemoteTasks(
  deviceId: string | null,
  workspaceId: string | null,
  tasks: Task[],
  agentId: string,
  principal: string
) {
  if (!deviceId && !workspaceId) return;
  const key = getRemoteTasksStorageKey(deviceId, workspaceId, agentId, principal);
  try {
    if (tasks.length === 0) {
      localStorage.removeItem(key);
      return;
    }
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
  workspaceId: string | null,
  agentId: string,
  principal: string
): { tasks: Task[]; savedAt: number } | null {
  if (!deviceId && !workspaceId) return null;
  const key = getRemoteTasksStorageKey(deviceId, workspaceId, agentId, principal);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.tasks)) return null;
    if (parsed.tasks.length === 0) {
      localStorage.removeItem(key);
      return null;
    }
    if (parsed.savedAt && Date.now() - parsed.savedAt > 24 * 60 * 60 * 1000) return null; // 1 day expiry
    // tasks are already normalized Task shape from prior successful query
    return {
      tasks: parsed.tasks as Task[],
      savedAt: Number(parsed.savedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}
