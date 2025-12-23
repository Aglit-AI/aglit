import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@aglit-ai/types/generated/api-types';
import { executeTool } from './useToolsAPI';

const taskKeys = {
  all: ['tasks'] as const,
  list: () => [...taskKeys.all, 'list'] as const,
  detail: (taskId: string) => [...taskKeys.all, 'detail', taskId] as const,
  runs: (taskId: string) => [...taskKeys.all, 'runs', taskId] as const,
  runDetail: (taskId: string, runId: string) => [...taskKeys.runs(taskId), runId] as const,
};

function normalizeCreateTaskPayload(payload: Partial<CreateTaskRequest>): CreateTaskRequest {
  return {
    name: payload.name ?? 'Untitled Task',
    ...(payload.description !== undefined ? { description: payload.description } : {}),
    ...(payload.categories !== undefined ? { categories: payload.categories } : {}),
    ...(payload.status !== undefined ? { status: payload.status } : {}),
    ...(payload.trigger !== undefined ? { trigger: payload.trigger } : {}),
    ...(payload.sequence !== undefined ? { sequence: payload.sequence } : {}),
  } as CreateTaskRequest;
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
export type CreateTaskRequest = ApiCreateTaskRequest;
export type UpdateTaskRequest = ApiUpdateTaskRequest;

const normalizeTask = (task: ApiTask): Task => task;

const normalizeTaskRun = (run: ApiTaskRun): TaskRun => ({
  ...run,
  startedAt: run.startedAt,
  finishedAt: (run as any).finishedAt ?? (run as any).completedAt ?? undefined,
});

const normalizeTaskRunDetail = (run: ApiTaskRunDetail): TaskRunDetail => ({
  ...(normalizeTaskRun(run) as TaskRunDetail),
  logs: (run as any).logs ?? [],
});

export function useTasks() {
  return useQuery({
    queryKey: taskKeys.list(),
    queryFn: async (): Promise<Task[]> => {
      const result = await executeTool({
        toolName: 'p1_system_task',
        args: { action: 'list' },
        reason: 'UI: List tasks',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to list tasks');
      }
      return (result.data.tasks ?? []).map(normalizeTask);
    },
    staleTime: 60 * 1000,
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: Partial<CreateTaskRequest>): Promise<Task> => {
      const result = await executeTool({
        toolName: 'p1_system_task',
        args: { action: 'create', ...normalizeCreateTaskPayload(payload) },
        reason: 'UI: Create task',
      });
      if (!result.success || !result.data?.task) {
        throw new Error(result.error || 'Failed to create task');
      }
      return normalizeTask(result.data.task);
    },
    onSuccess: task => {
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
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
    }: {
      taskId: string;
      updates: UpdateTaskRequest;
    }): Promise<Task> => {
      const result = await executeTool({
        toolName: 'p1_system_task',
        args: { action: 'update', taskId, ...(updates as ApiUpdateTaskRequest) },
        reason: 'UI: Update task',
      });
      if (!result.success || !result.data?.task) {
        throw new Error(result.error || 'Failed to update task');
      }
      return normalizeTask(result.data.task);
    },
    onSuccess: task => {
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
      queryClient.setQueryData(taskKeys.detail(task.id), task);
    },
  });
}

export function useDeleteTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (taskId: string): Promise<void> => {
      const result = await executeTool({
        toolName: 'p1_system_task',
        args: { action: 'delete', taskId },
        reason: 'UI: Delete task',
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
        toolName: 'p1_system_task',
        args: { action: 'cancel', taskId },
        reason: 'UI: Cancel task',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to cancel task');
      }
      return {
        success: true,
        taskId,
        cancelled: result.data.cancelled === true,
      };
    },
    onSuccess: (_response, taskId) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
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
        toolName: 'p1_system_task',
        args: { action: 'list_runs', taskId },
        reason: 'UI: List task runs',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load task runs');
      }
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
        toolName: 'p1_system_task',
        args: { action: 'record_run', taskId, run },
        reason: 'UI: Record task run',
      });
      if (!result.success || !result.data?.run) {
        throw new Error(result.error || 'Failed to record task run');
      }
      return normalizeTaskRunDetail(result.data.run);
    },
    onSuccess: (_run, variables) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(variables.taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(variables.taskId) });
    },
  });
}
