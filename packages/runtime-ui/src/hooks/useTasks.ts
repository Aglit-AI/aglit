import { useMemo, useRef, useState } from 'react';
import { subscribeTaskChanges } from './internal/taskChangesSubscription';
import { useLiveTaskChanges } from './internal/useLiveTaskChanges';
import { taskKeys, toTimestamp, sortTasksByActivity, isTransientTaskLoadError, taskLoadError, taskLoadRecovery } from './taskQueryHelpers';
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
import { mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { runtimeAPI } from '../api/runtime-api';
import { requestScopedRemoteJson } from '../api/scoped-remote-request';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getRemoteDeviceId } from '../config/api';
import { CONSOLE_LIST_PAGE_SIZE } from '../constants/listPagination';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { executeTool, toolErrorMessage } from './useToolsAPI';
import { useDocumentVisibility } from './useDocumentVisibility';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';
import { normalizeCreateTaskPayload, type CreateTaskMutationPayload } from './taskMutationPayload';
import {
  getTaskRunEmployeeIdFromRunResponse,
  getTaskRunSessionIdFromRunResponse,
} from '../utils/taskRunSession';
import { announceTaskCompletion } from '../components/tasks/TaskCompletionIndicator';
import { normalizeTaskChatTarget } from '../utils/taskChatTarget';
import { startOperationsTiming } from '../utils/operationsTiming';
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
  employeeId?: string | null;
  agentName?: string | null;
};
export type TaskActionScope = {
  deviceId: string;
  employeeId?: string;
};

const taskDirectoryFailureMessage = (error: unknown): string | null => {
  if (!error) return null;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return message.trim() || 'The task directory request failed.';
};

function useTaskMutationScope(
  scope: TaskActionScope | undefined,
  ready: boolean,
  directoryError?: unknown
) {
  const current = useRef({ scope, ready, directoryError });
  current.current = { scope, ready, directoryError };
  return () => {
    const latest = current.current;
    if (!latest.ready || (latest.scope && !latest.scope.deviceId)) {
      // A failed directory load is not "still loading": report the actual failure.
      const failure = taskDirectoryFailureMessage(latest.directoryError);
      if (failure) {
        throw new Error(`Could not load this computer's task employees: ${failure}`);
      }
      throw new Error('Task employees must finish loading before changing tasks.');
    }
    // Reject stale dialogs and actions resumed after an authentication prompt.
    if (
      latest.scope?.deviceId !== scope?.deviceId ||
      latest.scope?.employeeId !== scope?.employeeId
    ) {
      throw new Error('The task workspace changed. Reopen the task before changing it.');
    }
    return scope ? { deviceId: scope.deviceId, employeeId: scope.employeeId } : undefined;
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
  employeeId?: string;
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
  // Task.id is canonical; a shared template or ticket must not merge distinct tasks.
  return JSON.stringify([deviceId, task.id]);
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
    const employeeId = (task as { __remoteEmployeeId?: string }).__remoteEmployeeId;
    if (
      execution?.role === 'manager' &&
      execution.taskId === task.id &&
      Boolean(deviceId) &&
      deviceId === execution.managerDeviceId &&
      (!employeeId || employeeId === execution.managerEmployeeId)
    ) {
      managers.set(task.id, task);
    }
  }
  const identityFields = [
    'managerEmployeeId',
    'managerDeviceId',

    'employeeId',
    'employeeDeviceId',

    'taskId',
    'originSessionId',
  ] as const;
  const visibleTasks = scopedTasks.filter(task => {
    const execution = task.delegatedExecution;
    if (execution?.role !== 'employee' || execution.taskId !== task.id) return true;
    const manager = managers.get(task.id);
    const managerExecution = manager?.delegatedExecution;
    if (!manager || managerExecution?.role !== 'manager') return true;
    const deviceId = (task as { __remoteDeviceId?: string }).__remoteDeviceId;
    const employeeId = (task as { __remoteEmployeeId?: string }).__remoteEmployeeId;
    return !(
      Boolean(deviceId) &&
      deviceId === execution.employeeDeviceId &&
      (!employeeId || employeeId === execution.employeeId) &&
      identityFields.every(
        field => Boolean(execution[field]) && execution[field] === managerExecution[field]
      )
    );
  });
  // A reassigned task keeps its id on every device it passed through. The copy a
  // later owner names as its reassignmentOrigin is superseded, so the card opens
  // the latest agent's chat even when the old copy was touched more recently.
  const remoteDevice = (task: Task) => (task as { __remoteDeviceId?: string }).__remoteDeviceId ?? '';
  const remoteEmployee = (task: Task) => (task as { __remoteEmployeeId?: string }).__remoteEmployeeId ?? '';
  const superseded = new Set<string>();
  for (const task of visibleTasks) {
    const origin = (task as { reassignmentOrigin?: { deviceId?: string; employeeId?: string; taskId?: string } })
      .reassignmentOrigin;
    if (origin?.deviceId && (!origin.taskId || origin.taskId === task.id)) {
      superseded.add(JSON.stringify([task.id, origin.deviceId, origin.employeeId ?? '']));
    }
  }
  const isSuperseded = (task: Task) =>
    superseded.has(JSON.stringify([task.id, remoteDevice(task), remoteEmployee(task)])) ||
    superseded.has(JSON.stringify([task.id, remoteDevice(task), '']));
  // A shared team task has one canonical id even when several teammates' devices
  // list it. Show it once (latest owner, then newest copy); delegated
  // manager/employee pairs are resolved above and keep their own records.
  const sharedById = new Map<string, Task>();
  for (const task of visibleTasks) {
    if (task.delegatedExecution) continue;
    const existing = sharedById.get(task.id);
    if (!existing) { sharedById.set(task.id, task); continue; }
    const taskOld = isSuperseded(task);
    const existingOld = isSuperseded(existing);
    if (taskOld !== existingOld ? existingOld : shouldPreferTask(task, existing)) sharedById.set(task.id, task);
  }
  return visibleTasks.filter(task => task.delegatedExecution || sharedById.get(task.id) === task);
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

// A receipt can update an already visible row in the invocation's exact account and
// device scope. The regular query refresh still reconciles filters and peer copies.
const applyTaskLifecycleReceipt = (
  queryClient: QueryClient,
  identity: string,
  scope: { deviceId?: string; employeeId?: string | null },
  taskId: string,
  apply: (task: Task) => Task
) => {
  if (!scope.deviceId || !scope.employeeId) return;
  queryClient.setQueriesData<Task[]>({
    queryKey: [...taskKeys.list(scope.employeeId, scope.deviceId), identity],
    type: 'active',
  }, rows => {
    const index = rows?.findIndex(task => task.id === taskId) ?? -1;
    if (!rows || index < 0) return rows;
    const next = apply(rows[index]);
    if (next === rows[index]) return rows;
    const copy = rows.slice();
    copy[index] = next;
    return copy;
  });
};

const normalizeTask = (
  task: ApiTask,
  scope?: { deviceId?: string; employeeId?: string | null }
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
  identity: string,
  scope?: TaskActionScope
): Promise<{
  sessionId?: string;
  employeeId?: string;
  run?: TaskRunDetail;
}> => {
  const initialSessionId =
    readOptionalSessionId(initialResult.data) ??
    getTaskRunSessionIdFromRunResponse(initialResult.data) ??
    getTaskRunSessionIdFromRunResponse(initialResult.raw);
  const initialEmployeeId =
    getTaskRunEmployeeIdFromRunResponse(initialResult.data) ??
    getTaskRunEmployeeIdFromRunResponse(initialResult.raw);

  const initialRunRecord =
    initialResult.data &&
    typeof initialResult.data === 'object' &&
    !Array.isArray(initialResult.data) &&
    'run' in initialResult.data
      ? (initialResult.data as { run?: ApiTaskRunDetail }).run
      : undefined;

  let latest = {
    sessionId: initialSessionId ?? undefined,
    employeeId: initialEmployeeId ?? undefined,
    run: initialRunRecord ? normalizeTaskRunDetail(initialRunRecord) : undefined,
  };
  if (latest.sessionId || latest.run?.finishedAt) return latest;

  const controller = new AbortController();
  const { signal } = controller;
  let changed = true;
  let wake: (() => void) | undefined;
  const onChange = () => {
    changed = true;
    wake?.();
  };
  const release = subscribeTaskChanges(identity, scope, onChange, onChange);
  signal.addEventListener('abort', onChange, { once: true });
  const deadline = globalThis.setTimeout(() => controller.abort(), 10_000);
  try {
    while (!signal.aborted) {
      if (!changed) await new Promise<void>(resolve => { wake = resolve; });
      wake = undefined;
      if (signal.aborted) break;
      changed = false;

      const runResult = await executeTool({
        toolName: 'p1_task',
        args: { action: 'get_run', taskId, runId },
        ...scope,
        signal,
        persistExecution: false,
        x_aglit_ai_tool_reason: 'Resolve launched task chat session from Console',
      });
      if (signal.aborted || !runResult.success || !runResult.data?.run) continue;

      const run = normalizeTaskRunDetail(runResult.data.run as ApiTaskRunDetail);
      const sessionId =
        getTaskRunSessionIdFromRunResponse(runResult.data) ??
        getTaskRunSessionIdFromRunResponse(runResult.raw) ??
        getTaskRunSessionIdFromRunResponse(run);
      const employeeId =
        getTaskRunEmployeeIdFromRunResponse(runResult.data) ??
        getTaskRunEmployeeIdFromRunResponse(runResult.raw) ??
        getTaskRunEmployeeIdFromRunResponse(run);
      latest = { sessionId: sessionId ?? undefined, employeeId: employeeId ?? latest.employeeId, run };
      if (sessionId || run.finishedAt) return latest;
    }
  } catch (error) {
    if (!signal.aborted) console.warn('[useRunTask] Could not resolve the launched task session:', error);
  } finally {
    globalThis.clearTimeout(deadline);
    signal.removeEventListener('abort', onChange);
    release();
  }

  return latest;
};

// Query observers publish each scope as it arrives and structurally share unchanged
// rows, so unrelated chat renders do not rebuild the entire task board.
function combineTaskQueries(
  results: UseQueryResult<Task[], Error>[],
  authorizedSnapshotForScope: (index: number) => Task[] | undefined
) {
  const rows = results.map((result, index) => {
    const error = result.error as (Error & {
      code?: string;
      httpStatus?: number;
      status?: number;
    }) | null;
    if (
      error && (
        [error.httpStatus, error.status].some(value => value === 401 || value === 403) ||
        /auth|forbidden|permission|access[ _-]+denied|revoked|pairing/i.test(`${error.code ?? ''} ${error.message}`)
      )
    ) return undefined;
    return result.data ?? (error && isTransientTaskLoadError(error)
      ? authorizedSnapshotForScope(index)
      : undefined);
  });
  return {
    data: sortTasksByActivity(dedupeTasks(rows.flatMap(tasks => tasks ?? []))),
    hasData: rows.some(tasks => tasks !== undefined),
    dataUpdatedAt: results.reduce((latest, result) => Math.max(latest, result.dataUpdatedAt), 0),
    isLoading:
      rows.every(tasks => tasks === undefined) &&
      results.some(result => result.isLoading),
    isFetching: results.some(result => result.isFetching),
    allScopesLoaded: results.length > 0 && results.every(result => result.isSuccess && !result.isPlaceholderData),
    error: results.find(result => result.error)?.error ?? null,
    errors: results.flatMap((result, scopeIndex) =>
      result.error
        ? [
            {
              scopeIndex,
              error: result.error,
              hasData: rows[scopeIndex] !== undefined,
              retry: () => result.refetch({ cancelRefetch: false }),
            },
          ]
        : []
    ),
    refetch: () => Promise.all(results.map(result => result.refetch({ cancelRefetch: false }))),
  };
}

type TaskListFilterSupport = { category: boolean; model: boolean; assignee: boolean; sort: boolean };
type TaskListContinuation = { cursor: string; filters?: TaskListFilterSupport };

export function useTasks(options?: {
  enabled?: boolean;
  live?: boolean;
  employeeId?: string | null;
  deviceId?: string | null;
  scopes?: readonly TaskEmployeeScope[];
  scopeDeviceIds?: readonly string[];
  category?: string;
  model?: string;
  assignee?: string;
  sort?: Extract<P1TaskInput, { action: 'list' }>['sort'];
  subtasksOf?: { taskId?: string; sessionId?: string };
  search?: string;
  rangeStart?: string;
  rangeEnd?: string;
  dateField?: 'activity' | 'created' | 'updated';
  kind?: 'task';
  paginate?: boolean;
  fillBoard?: boolean;
}) {
  const identity = useTaskQueryIdentity(options?.deviceId);
  const queryClient = useQueryClient();
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState<Error | null>(null);
  const currentIdentity = useRef(identity.key);
  currentIdentity.current = identity.key;
  const loadingMoreRef = useRef(false);
  const search = options?.search?.trim().toLowerCase() || undefined;
  const category = options?.category?.trim() || undefined;
  const model = options?.model?.trim() || undefined;
  const assignee = options?.assignee?.trim() || undefined;
  const sort = options?.sort;
  const parentTaskId = options?.subtasksOf?.taskId?.trim() || undefined;
  const originSessionId = options?.subtasksOf?.sessionId?.trim() || undefined;
  const live = options?.live === true;
  const employeeId =
    typeof options?.employeeId === 'string' && options.employeeId.trim().length > 0
      ? options.employeeId.trim()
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
        employeeId: scope.employeeId?.trim() || null,
        agentName: scope.agentName?.trim() || null,
      };
      if (!normalized.deviceId) continue;
      unique.set(
        `${normalized.deviceId}:${normalized.employeeId || ''}`,
        normalized
      );
    }
    return Array.from(unique.values());
  }, [options?.scopes]);
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const remoteRuntime = getRemoteRuntime();
  const remoteWorkspaceContext = hasRemoteWorkspaceContext(remoteRuntime);
  const remoteWorkspaceAuthReady =
    identity.ready && (Boolean(deviceId) || !remoteWorkspaceContext || remoteScopeAuthReady || remoteRuntime.authReady);
  const isVisible = useDocumentVisibility();

  // Seed last-known remote tasks from the device/workspace-scoped localStorage key immediately.
  // The strict workspace query still refreshes in the background, but scoped pages should not
  // start blank just because the device tunnel is slow.
  const remoteTasksPersisted = useMemo(() => {
    if (!remoteWorkspaceAuthReady || !identity.principal || !employeeId) return null;
    if (employeeScopes.length > 0 || options?.scopeDeviceIds || category || model || assignee || sort || parentTaskId || originSessionId || search || options?.rangeStart || options?.rangeEnd || options?.kind)
      return null;
    if (!remoteWorkspaceContext && !deviceId) return null;
    return loadPersistedRemoteTasks(deviceId, employeeId, identity.principal);
  }, [
    deviceId,
    employeeId,
    identity.principal,
    remoteWorkspaceAuthReady,
    employeeScopes.length,
    options?.scopeDeviceIds,
    category,
    model,
    assignee,
    sort,
    parentTaskId,
    originSessionId,
    search,
    remoteWorkspaceContext,
    options?.rangeStart,
    options?.rangeEnd,
    options?.kind,
  ]);

  // The board requests a paginated, task-only feed across several devices.
  // A task snapshot is a hint. The aggregate route may use explicit device
  // connections without ever marking the page-wide runtime ready.
  const boardScope = useRemoteScopeStore(state => matchingTaskBoardScope(state, identity.principal));
  const boardDeviceId = boardScope?.deviceId;
  const boardEmployeeId = boardScope?.resolvedEmployeeId;
  const boardPrincipal = remoteWorkspaceAuthReady && options?.paginate && options.kind === 'task' &&
    (options.dateField ?? 'activity') === 'activity' &&
    !category && !model && !assignee && !sort && !parentTaskId && !originSessionId && !search
      ? identity.principal : null;
  const boardSnapshotKey = boardDeviceId && boardEmployeeId && boardPrincipal
    ? getRemoteTasksStorageKey(boardDeviceId, boardEmployeeId, boardPrincipal, 'board') : null;
  const [invalidatedBoardSnapshot, setInvalidatedBoardSnapshot] = useState<string | null>(null);
  const boardSnapshot = useMemo(() => boardSnapshotKey && boardSnapshotKey !== invalidatedBoardSnapshot &&
    boardDeviceId && boardEmployeeId && boardPrincipal
    ? loadPersistedRemoteTasks(boardDeviceId, boardEmployeeId, boardPrincipal, 'board')
    : null, [boardDeviceId, boardEmployeeId, boardPrincipal, boardSnapshotKey, invalidatedBoardSnapshot]);

  const boardAccess = useQuery({
    queryKey: ['task-board-snapshot-access', identity.key, boardDeviceId, boardEmployeeId],
    enabled: Boolean(boardSnapshot && !remoteScopeAuthReady && boardDeviceId && boardEmployeeId &&
      isVisible && options?.enabled !== false),
    queryFn: async ({ signal }) => {
      if (!boardDeviceId || !boardEmployeeId) return false;
      const path = `/agents/${encodeURIComponent(boardEmployeeId)}`;
      const result = await requestScopedRemoteJson<{ agent?: { id?: string } }>(
        { deviceId: boardDeviceId }, path, 'GET', undefined, { cache: 'no-store', signal }
      );
      return result.agent?.id === boardEmployeeId;
    },
    retry: false,
    staleTime: 30_000,
  });
  const authorizedBoardSnapshot = remoteScopeAuthReady || boardAccess.data === true ? boardSnapshot : null;
  const boardTasksForScope = (scope: TaskEmployeeScope) =>
    scope.deviceId === boardDeviceId && scope.employeeId === boardEmployeeId
      ? authorizedBoardSnapshot?.tasks
      : undefined;

  const availableScopes: TaskEmployeeScope[] =
    employeeScopes.length > 0
      ? employeeScopes
      : [
          {
            deviceId: deviceId || '',
            employeeId,
            agentName: null,
          },
        ];
  const allowedDevices = options?.scopeDeviceIds;
  const scopesToLoad = allowedDevices
    ? availableScopes.filter(scope => allowedDevices.includes(scope.deviceId))
    : availableScopes;
  const scopeQueryKey = (scope: TaskEmployeeScope) => [
    ...taskKeys.list(scope.employeeId, scope.deviceId),
    identity.key,
    options?.rangeStart ?? null,
    options?.rangeEnd ?? null,
    options?.dateField ?? 'activity',
    options?.kind ?? null,
    options?.paginate === true,
    options?.fillBoard === true,
    category ?? null,
    model ?? null,
    assignee ?? null,
    sort ?? null,
    parentTaskId ?? null,
    originSessionId ?? null,
    search ?? null,
  ];
  const executionScope = (scope: TaskEmployeeScope) => ({
    ...(scope.employeeId ? { employeeId: scope.employeeId } : {}),
    ...(scope.deviceId ? { deviceId: scope.deviceId } : {}),
  });
  const readFilterSupport = async (scope: TaskEmployeeScope) => {
    if (!category && !model && !assignee && !sort) return undefined;
    // The phone handles task lists locally but only exposes the file browser
    // schema. The board already filters and sorts the returned rows.
    const phone = mobileNativeRuntimeDeviceId();
    if (phone && scope.deviceId === phone) return undefined;
    // On the phone, other computers' task lists go through the native-held session,
    // which serves only the bounded list call: no schema read and no sort, model or
    // assignee arguments. Asking would fall through to the WebView transport, which
    // refuses on native and failed every computer except the selected one.
    if (isNativeRemoteSessionContext() && scope.deviceId !== getRemoteDeviceId()) return undefined;
    const key = ['task-list-filters', identity.key, scope.deviceId, scope.employeeId, 'board-v2'];
    const lastAttempt = queryClient.getQueryState(key);
    if (lastAttempt?.error instanceof Error && /\bagent unavailable\b/i.test(lastAttempt.error.message) &&
        Date.now() - lastAttempt.errorUpdatedAt < 30_000) throw lastAttempt.error;
    return queryClient.getQueryData<TaskListFilterSupport>(key) ??
      queryClient.fetchQuery({
        queryKey: key,
        retry: false,
        queryFn: async () => {
          const schema = await executeTool({
            toolName: 'p1_system',
            args: { action: 'view_action_input_schema', tool_name: 'p1_task', tool_action: 'list' },
            ...executionScope(scope),
            persistExecution: false,
            x_aglit_ai_tool_reason: 'Read the original device task-list filter schema',
          });
          if (!schema.success) throw taskLoadError(schema, 'Task filter schema unavailable');
          const input = schema.data?.toolName === 'p1_task' ? schema.data.inputSchema : undefined;
          const properties = input && 'properties' in input ? input.properties : undefined;
          const supports = (field: string) =>
            !!properties && typeof properties === 'object' && Object.prototype.hasOwnProperty.call(properties, field);
          return {
            category: supports('category'),
            model: supports('model'),
            assignee: supports('assignee'),
            sort: supports('sort'),
          };
        },
      });
  };
  const readScopePage = (
    scope: TaskEmployeeScope,
    capabilities?: TaskListFilterSupport,
    cursor?: string,
    signal?: AbortSignal
  ) =>
    executeTool({
      toolName: 'p1_task',
      args: {
        action: 'list', prioritize_actionable: true, limit: CONSOLE_LIST_PAGE_SIZE,
        ...(options?.rangeStart ? { range_start: options.rangeStart } : {}),
        ...(options?.rangeEnd ? { range_end: options.rangeEnd } : {}),
        date_field: options?.dateField ?? 'activity',
        ...(options?.kind ? { kind: options.kind } : {}),
        ...(capabilities?.category && category ? { category } : {}),
        ...(capabilities?.model && model ? { model } : {}),
        ...(capabilities?.assignee && assignee ? { assignee } : {}),
        ...(capabilities?.sort && sort ? { sort } : {}),
        ...(parentTaskId ? { parent_task_id: parentTaskId } : {}),
        ...(originSessionId ? { origin_session_id: originSessionId } : {}),
        ...(search ? { search } : {}),
        ...(cursor ? { cursor } : {}),
      },
      persistExecution: false,
      x_aglit_ai_tool_reason: 'List tasks from Console',
      ...executionScope(scope),
      ...(originSessionId ? { sessionId: originSessionId } : {}),
      signal,
    });
  // Keep the combiner stable across chat renders. Its only external inputs
  // are the fallback rows and the one scope authorized to display them.
  const snapshotIndex = scopesToLoad.findIndex(scope =>
    scope.deviceId === boardDeviceId && scope.employeeId === boardEmployeeId);
  const combine = useMemo(() => (results: UseQueryResult<Task[], Error>[]) =>
    combineTaskQueries(results, index => index === snapshotIndex ? authorizedBoardSnapshot?.tasks : undefined),
    [snapshotIndex, authorizedBoardSnapshot]);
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
          const persistBoardPage = (tasks: Task[]) => {
            const verified = matchingTaskBoardScope(useRemoteScopeStore.getState(), boardPrincipal);
            if (signal.aborted || !boardPrincipal || !scope.employeeId || !verified ||
                verified.deviceId !== scope.deviceId || verified.resolvedEmployeeId !== scope.employeeId) return;
            persistRemoteTasks(scope.deviceId, tasks.slice(0, CONSOLE_LIST_PAGE_SIZE), scope.employeeId, boardPrincipal, 'board');
            if (!tasks.length) {
              setInvalidatedBoardSnapshot(getRemoteTasksStorageKey(scope.deviceId, scope.employeeId, boardPrincipal, 'board'));
            }
          };
          const previousTasks = queryClient.getQueryData<Task[]>(queryKey) ?? boardTasksForScope(scope) ?? [];
          // Revalidate only the range the user has loaded. Keep the current rows
          // visible until that range is authoritative, including removals.
          const refreshCount = Math.max(CONSOLE_LIST_PAGE_SIZE, previousTasks.length);
          // Only the board needs every column populated. Lists advance on scroll.
          const targetCount = options?.fillBoard ? Math.max(1000, refreshCount) : refreshCount;
          const loadedTasks: Task[] = [];
          const seenCursors = new Set<string>();
          let cursor: string | undefined;
          const filters = await readFilterSupport(scope);
          signal.throwIfAborted();

          do {
            const result = await readScopePage(scope, filters, cursor, signal);
            if (!result.success || !result.data) {
              if (!signal.aborted && (result.httpStatus === 401 || result.httpStatus === 403)) {
                persistBoardPage([]);
                queryClient.setQueryData(queryKey, []);
              }
              const toolCompletedAt =
                typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (shouldLogTaskTiming) {
                console.info('[desktop useTasks] request:error', {
                  requestId,
                  employeeId: scope.employeeId,
                  deviceId: scope.deviceId,
                  elapsedMs: Math.round(toolCompletedAt - requestStartedAt),
                  error: result.error || 'Failed to list tasks',
                });
              }
              throw taskLoadError(result, 'Failed to list tasks');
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
                ...(scope.employeeId ? { __remoteEmployeeId: scope.employeeId } : {}),
                ...(scope.agentName ? { __remoteAgentName: scope.agentName } : {}),
              }))
            );
            const nextCursor = page.nextCursor?.trim();
            if (!page.hasMore || !nextCursor || seenCursors.has(nextCursor)) {
              cursor = undefined;
            } else {
              seenCursors.add(nextCursor);
              cursor = nextCursor;
            }
            if (!cursor || (options?.paginate && loadedTasks.length >= targetCount)) break;
            // Give a cold board its first page immediately. On refresh the cached
            // rows stay visible until the query returns its authoritative result.
            if (!previousTasks.length && seenCursors.size === 1) {
              queryClient.setQueryData(queryKey, sortTasksByActivity(dedupeTasks([...loadedTasks])));
            }
          } while (cursor);
          if (options?.paginate) {
            const cursorKey = [...queryKey, 'next-page'];
            if (!search) queryClient.setQueryDefaults(cursorKey, { gcTime: Infinity });
            // A continuation always uses the schema that produced its cursor,
            // even if the device upgrades in between pages.
            queryClient.setQueryData<TaskListContinuation | null>(
              cursorKey, cursor ? { cursor, filters } : null
            );
          }

          const toolCompletedAt =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          const tasks = loadedTasks;
          const normalizedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (shouldLogTaskTiming) {
            console.info('[desktop useTasks] request:result', {
              requestId,
              employeeId: scope.employeeId,
              deviceId: scope.deviceId,
              count: tasks.length,
              elapsedMs: Math.round(normalizedAt - requestStartedAt),
              toolMs: Math.round(toolCompletedAt - requestStartedAt),
              normalizeMs: Math.round(normalizedAt - toolCompletedAt),
              tasks: tasks.slice(0, 20).map(task => ({
                id: task.id,
                name: task.name ?? null,
                employeeId: (task as { employeeId?: string | null }).employeeId ?? null,
                managedSource: (task as { managedSource?: unknown }).managedSource ?? null,
              })),
            });
          }

          persistBoardPage(tasks);

          // Persist for remote so tasks UI shows last known list immediately on next load/refresh.
          const devId = scope.deviceId || getRemoteDeviceId() || null;
          if (
            !options?.rangeStart &&
            !options?.rangeEnd &&
            !options?.kind &&
            !options?.scopeDeviceIds &&
            !category &&
            !model &&
            !assignee &&
            !sort &&
            !parentTaskId &&
            !originSessionId &&
            !search &&
            employeeScopes.length === 0 &&
            (remoteWorkspaceContext || devId)
          ) {
            if (devId) {
              if (identity.principal && scope.employeeId) {
                persistRemoteTasks(devId, tasks, scope.employeeId, identity.principal);
              }
            }
          }

          return tasks;
        };

        return sortTasksByActivity(dedupeTasks(await loadScopeTasks(scope)));
      },
      enabled: isVisible && remoteWorkspaceAuthReady && (options?.enabled ?? true),
      // Task lists are read-only. Recover brief tunnel failures instead of leaving
      // every employee in an error state until the user presses Retry.
      // Keep taskLoadRecovery's recheck: it polls only a failed scope. Overriding it left a
      // computer whose session answered 401/503 at load empty (its connection error is not
      // shown as a banner) until a manual reload, so the board read 0 in every column.
      ...taskLoadRecovery,
      staleTime: Infinity,
      ...(!search ? { gcTime: Infinity } : {}),
      refetchOnMount: 'always' as const,
      // Provide persisted data (if any) so remote workspace UIs render previous tasks list
      // right away on mount/refresh instead of starting empty/loading. Query will still
      // fetch fresh in background per staleTime/lifecycle.
      placeholderData: boardTasksForScope(scope),
      ...(remoteTasksPersisted
        ? {
            initialData: remoteTasksPersisted.tasks,
            initialDataUpdatedAt: remoteTasksPersisted.savedAt,
          }
        : {}),
    })),
    combine,
  });
  const failedScopes = new Set(result.errors.map(error => error.scopeIndex));
  useLiveTaskChanges(
    isVisible && remoteWorkspaceAuthReady && options?.enabled !== false,
    identity.key,
    scopesToLoad.flatMap((scope, index) => live || failedScopes.has(index)
      ? [{ deviceId: scope.deviceId, queryKey: scopeQueryKey(scope) }]
      : []),
    queryClient
  );
  const hasNextPage = Boolean(options?.paginate && scopesToLoad.some(scope =>
    queryClient.getQueryData<TaskListContinuation | null>([...scopeQueryKey(scope), 'next-page'])));
  const fetchNextPage = async () => {
    if (!remoteWorkspaceAuthReady || loadingMoreRef.current || result.isFetching) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setPageError(null);
    const requestIdentity = identity.key;
    try {
      const outcomes = await Promise.allSettled(scopesToLoad.map(async scope => {
        const queryKey = scopeQueryKey(scope);
        const cursorKey = [...queryKey, 'next-page'];
        const continuation = queryClient.getQueryData<TaskListContinuation | null>(cursorKey);
        if (!continuation) return;
        const { cursor, filters } = continuation;
        const response = await readScopePage(scope, filters, cursor);
        if (currentIdentity.current !== requestIdentity) return;
        if (!response.success || !response.data) throw new Error(response.error || 'Failed to load more tasks');
        const page = response.data as { tasks?: ApiTask[]; hasMore?: boolean; nextCursor?: string };
        const next = page.hasMore && page.nextCursor !== cursor ? page.nextCursor?.trim() : null;
        queryClient.setQueryData<TaskListContinuation | null>(cursorKey, next ? { cursor: next, filters } : null);
        const tasks = (page.tasks ?? []).map(task => ({
          ...normalizeTask(task, scope),
          ...(scope.deviceId ? { __remoteDeviceId: scope.deviceId } : {}),
          ...(scope.employeeId ? { __remoteEmployeeId: scope.employeeId } : {}),
          ...(scope.agentName ? { __remoteAgentName: scope.agentName } : {}),
        }));
        queryClient.setQueryData<Task[]>(queryKey, previous =>
          sortTasksByActivity(dedupeTasks([...tasks, ...(previous ?? [])])));
      }));
      const failure = outcomes.find(outcome => outcome.status === 'rejected');
      if (failure?.status === 'rejected' && currentIdentity.current === requestIdentity) {
        const error: unknown = failure.reason;
        setPageError(error instanceof Error ? error : new Error('Failed to load more tasks'));
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };
  const scopedResult = {
    ...result,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage: loadingMore,
    nextPageError: pageError,
    errors: result.errors
      .filter(({ hasData, error }) => !hasData || !isTransientTaskLoadError(error))
      .map(error => ({
        ...error,
        scope: scopesToLoad[error.scopeIndex],
      })),
  };
  return remoteWorkspaceAuthReady
    ? scopedResult
    : { ...scopedResult, data: [], errors: [], error: null };
}

export function useCreateTask(scope?: TaskActionScope, ready = true, directoryError?: unknown) {
  const queryClient = useQueryClient();
  const requireMutationScope = useTaskMutationScope(scope, ready, directoryError);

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
      const { projectColor: _legacyProjectColor, status, ...toolPayload } = normalizedPayload;
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'create',
          ...toolPayload,
          // p1_task create accepts every status except cancelled.
          ...(status && status !== 'cancelled' ? { status } : {}),
        },
        ...requireMutationScope(),
        x_aglit_ai_tool_reason: 'Create task from Console',
      });
      if (!result.success || !result.data || !('task' in result.data) || !result.data.task) {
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

type TaskCompletionScope = { deviceId?: string; employeeId?: string; sessionId?: string };
type TaskCompletionRecord = Pick<ApiTask, 'id'> & {
  reassignment?: { status?: string; destination?: TaskCompletionScope };
};

async function resolveTaskCompletionScope(taskId: string, initial: TaskCompletionScope): Promise<TaskCompletionScope> {
  let scope = initial;
  const visited = new Set<string>();
  for (let hop = 0; hop < 8; hop++) {
    const key = JSON.stringify([scope.deviceId, scope.employeeId, scope.sessionId]);
    if (visited.has(key)) break;
    visited.add(key);
    const result = await executeTool({
      toolName: 'p1_task', args: { action: 'get', taskId }, ...scope, persistExecution: false,
      x_aglit_ai_tool_reason: 'Verify the current task owner before completing it from Console',
    });
    const task = (result.data as { task?: TaskCompletionRecord } | undefined)?.task;
    if (!result.success || task?.id !== taskId) {
      throw new Error(result.error || 'The current task owner could not be verified.');
    }
    const transfer = task.reassignment;
    if (transfer?.status !== 'committed' && transfer?.status !== 'completed') return scope;
    const destination = transfer.destination;
    if (!destination || ![destination.deviceId, destination.employeeId, destination.sessionId].every(
      value => typeof value === 'string' && value.trim()
    )) break;
    // Reauthorize each receiving task on its own computer before submitting the human action there.
    scope = { deviceId: destination.deviceId, employeeId: destination.employeeId, sessionId: destination.sessionId };
  }
  throw new Error('The reassigned task’s current owner could not be verified.');
}

export function useUpdateTask(scope?: TaskActionScope, ready = true, directoryError?: unknown) {
  const queryClient = useQueryClient();
  const identity = useTaskQueryIdentity(scope?.deviceId);
  const requireMutationScope = useTaskMutationScope(scope, ready, directoryError);

  return useMutation({
    mutationFn: async ({
      taskId,
      updates,
      skipTouchId,
      deviceId,
      employeeId,
      sessionId,
    }: {
      taskId: string;
      updates: UpdateTaskRequest;
      skipTouchId?: boolean;
      deviceId?: string;
      employeeId?: string;
      sessionId?: string;
    }): Promise<Task> => {
      requireMutationScope();
      if (!skipTouchId && shouldRequireTouchId()) {
        const auth = await requireTouchId('Save task');
        if (!auth.success) {
          throw new Error('Touch ID is required to save task changes.');
        }
      }
      const mutationScope = requireMutationScope();
      const target = { deviceId: deviceId ?? mutationScope?.deviceId, employeeId: employeeId ?? mutationScope?.employeeId, sessionId };
      const updateScope = { ...updates } as Record<string, unknown>;
      delete updateScope.workspaceId;
      delete updateScope.defaultWorkspaceId;
      const { nextRunAt, priority, resolution, resolutionNote, projectColor, completionArtifacts, ...toolUpdates } =
        updateScope as UpdateTaskRequest;
      // Send human completion directly as a Console action. A peer-forwarded update
      // lacks the authenticated viewer context that carries the person's decision.
      const completionScope = updates.status === 'completed' && resolution === 'completed'
        ? await resolveTaskCompletionScope(taskId, target) : target;
      requireMutationScope();
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'update' as const,
          taskId,
          ...toolUpdates,
          ...(completionArtifacts !== undefined ? { completion_artifacts: completionArtifacts } : {}),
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
        ...completionScope,
        x_aglit_ai_tool_reason: 'Update task from Console',
      });
      const updateData = result.data as { task?: ApiTask } | undefined;
      if (!result.success || !updateData?.task) {
        throw new Error(result.error || 'Failed to update task');
      }
      const task = normalizeTask(updateData.task, completionScope);
      if (task.id === taskId && updates.status !== undefined &&
          (task.status === 'completed' || task.status === 'cancelled')) {
        applyTaskLifecycleReceipt(queryClient, identity.key, completionScope, taskId, current =>
          toTimestamp(task.updatedAt) < toTimestamp(current.updatedAt) ? current : {
            ...current, status: task.status, resolution: task.resolution, resolutionNote: task.resolutionNote,
            updatedAt: task.updatedAt, nextRunAt: task.nextRunAt,
          });
      }
      return task;
    },
    onMutate: ({ updates, deviceId }) => {
      const cancelled = updates.status === 'cancelled' || updates.resolution === 'cancelled' ||
        updates.resolution === 'duplicate' || updates.resolution === 'wont_do';
      if (cancelled || updates.status === 'completed') {
        return startOperationsTiming(cancelled ? 'task_cancel' : 'task_complete', 90_000, deviceId ?? scope?.deviceId);
      }
    },
    onError: (_error, _request, timing) => { timing?.finish('unhealthy'); },
    onSuccess: (task, { updates }, timing) => {
      timing?.finish(task.status === 'completed' || task.status === 'cancelled' ? 'healthy' : 'unhealthy');
      if (task.kind !== 'chat' && (updates.status !== undefined || updates.resolution !== undefined)) {
        announceTaskCompletion({ taskId: task.id, status: task.status, resolution: task.resolution });
      }
      syncTaskListCaches(queryClient, task);
      void queryClient.invalidateQueries({ queryKey: ['tasks', 'display-title', task.id] }, { cancelRefetch: false });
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
        x_aglit_ai_tool_reason: 'Delete task from Console',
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
      target: string | { taskId: string; deviceId?: string; employeeId?: string }
    ): Promise<CancelTaskResponse> => {
      const taskId = typeof target === 'string' ? target : target.taskId;
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'cancel', taskId },
        ...requireMutationScope(),
        ...(typeof target !== 'string' && target.deviceId ? { deviceId: target.deviceId } : {}),
        ...(typeof target !== 'string' && target.employeeId ? { employeeId: target.employeeId } : {}),
        x_aglit_ai_tool_reason: 'Cancel task from Console',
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

export function useCancelTaskChat(scope?: TaskActionScope, ready = true, directoryError?: unknown) {
  const queryClient = useQueryClient();
  const identity = useTaskQueryIdentity(scope?.deviceId);
  const requireMutationScope = useTaskMutationScope(scope, ready, directoryError);

  return useMutation({
    mutationFn: async ({ taskId, deviceId, employeeId, sessionId, resolution, authenticate }: {
      taskId: string;
      deviceId?: string;
      employeeId: string;
      sessionId?: string;
      resolution: 'cancelled' | 'duplicate' | 'wont_do';
      authenticate: boolean;
    }) => {
      requireMutationScope();
      if (authenticate && shouldRequireTouchId()) {
        const auth = await requireTouchId('Save task');
        if (!auth.success) throw new Error('Touch ID is required to save task changes.');
      }
      const mutationScope = requireMutationScope();
      const abort = new AbortController();
      let timer: number | undefined;
      const noAnswer = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => {
          abort.abort();
          reject(Object.assign(new Error('The computer did not answer in time, so the task may not be cancelled. Try again.'), { code: 'no_answer' }));
        }, 90_000);
      });
      try {
        const result = await Promise.race([executeTool({
          toolName: 'p1_task',
          args: { action: 'cancel', taskId, ...(sessionId ? { complete_session_id: sessionId } : {}), resolution },
          ...mutationScope,
          ...(deviceId ? { deviceId } : {}),
          employeeId,
          sessionId,
          // The verified viewer must be identifiable for an explicit cancellation.
          userHidden: false,
          signal: abort.signal,
          x_aglit_ai_tool_reason: 'Cancel the task the person chose to cancel',
        }), noAnswer]);
        if (!result.success || result.data?.taskId !== taskId) {
          throw Object.assign(new Error(result.error || 'Check the task status before trying to cancel again.'), {
            code: result.code ?? (result.success ? 'unconfirmed' : undefined),
          });
        }
        const closed = result.data.cancelled === true || result.data.alreadyClosed === true ||
          typeof result.data.alreadyResolved === 'string' || result.data.closedOnThisComputerOnly === true;
        if (!closed) {
          throw Object.assign(new Error(toolErrorMessage(result.data.advisory) ?? 'Task cancellation could not be confirmed.'), { code: 'unconfirmed' });
        }
        if (result.data.cancelled === true) {
          const confirmedResolution = result.data.alreadyResolved;
          const finalResolution = confirmedResolution === 'cancelled' || confirmedResolution === 'duplicate' ||
            confirmedResolution === 'wont_do' ? confirmedResolution : resolution;
          applyTaskLifecycleReceipt(queryClient, identity.key, { deviceId: deviceId ?? mutationScope?.deviceId, employeeId },
            taskId, current => current.status === 'completed' || current.status === 'cancelled' ? current :
              { ...current, status: 'cancelled', resolution: finalResolution, nextRunAt: undefined });
        }
        if (result.data.closedOnThisComputerOnly === true) {
          throw new Error(toolErrorMessage(result.data.advisory) ??
            'Only the original record was closed. The current owner did not confirm cancellation.');
        }
        return true;
      } finally {
        window.clearTimeout(timer);
      }
    },
    onMutate: ({ deviceId }) => startOperationsTiming('task_cancel', 90_000, deviceId ?? scope?.deviceId),
    onSettled: (_result, error, { taskId }, timing) => {
      timing?.finish(error ? 'unhealthy' : 'healthy');
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
      syncTaskListCaches(queryClient);
    },
  });
}

export function useRunTask(scope?: TaskActionScope, ready = true, directoryError?: unknown) {
  const queryClient = useQueryClient();
  const identity = useTaskQueryIdentity(scope?.deviceId);
  const requireMutationScope = useTaskMutationScope(scope, ready, directoryError);

  return useMutation({
    mutationFn: async (input: {
      taskId: string;
      triggerSource?: 'manual' | 'scenario';
      parameters?: Record<string, unknown>;
      arguments?: Record<string, unknown>;
      executionContext?: Record<string, unknown>;
    }): Promise<RunTaskResponse> => {
      const { taskId, triggerSource, parameters, arguments: toolArguments, executionContext } = input;
      const mutationScope = requireMutationScope();
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'run',
          taskId,
          ...(triggerSource ? { triggerSource } : {}),
          ...(parameters ? { parameters } : {}),
          ...(toolArguments ? { arguments: toolArguments } : {}),
          ...(executionContext ? { executionContext } : {}),
        },
        ...mutationScope,
        x_aglit_ai_tool_reason: 'Run task now from Console',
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
        identity.key,
        mutationScope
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
        employeeId: launchContext.employeeId,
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
      context?.resolvedEmployeeId,
    ],
    queryFn: async (): Promise<TaskRunListResponse> => {
      if (!taskId) {
        return { success: true, taskId: '', runs: [] };
      }
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'list_runs', taskId },
        x_aglit_ai_tool_reason: 'List task runs from Console',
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

function matchingTaskBoardScope(state: ReturnType<typeof useRemoteScopeStore.getState>, principal: string | null) {
  const context = state.activeContext;
  return principal && context && context.authenticatedEmail === principal &&
    context.deviceId === state.deviceId ? context : null;
}

const REMOTE_TASKS_STORAGE_KEY_PREFIX = 'aglit-remote-tasks-v4-';

function getRemoteTasksStorageKey(
  deviceId: string | null,
  employeeId: string,
  principal: string,
  feed?: 'board'
): string {
  const d = deviceId ? deviceId.trim() : '';
  const scope = feed ? [principal, d, employeeId, feed] : [principal, d, employeeId];
  return `${REMOTE_TASKS_STORAGE_KEY_PREFIX}${JSON.stringify(scope)}`;
}

function persistRemoteTasks(
  deviceId: string | null,
  tasks: Task[],
  employeeId: string,
  principal: string,
  feed?: 'board'
) {
  if (!deviceId) return;
  const key = getRemoteTasksStorageKey(deviceId, employeeId, principal, feed);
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
  employeeId: string,
  principal: string,
  feed?: 'board'
): { tasks: Task[]; savedAt: number } | null {
  if (!deviceId) return null;
  const key = getRemoteTasksStorageKey(deviceId, employeeId, principal, feed);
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
    return {
      tasks: parsed.tasks as Task[],
      savedAt: Number(parsed.savedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}
