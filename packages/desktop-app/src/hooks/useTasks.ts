import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { typedApi } from '../api/typed-api';
import type { components, ResponseBody } from '@aglit-ai/types/generated/api-types';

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
export type TaskRunListResponse = ResponseBody<'/tasks/{taskId}/runs', 'get'>;
export type CancelTaskResponse = ResponseBody<'/tasks/{taskId}/cancel', 'post'>;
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
      const response = await typedApi.get('/tasks');
      return response.tasks.map(normalizeTask);
    },
    staleTime: 60 * 1000,
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: Partial<CreateTaskRequest>): Promise<Task> => {
      const response = await typedApi.post(
        '/tasks',
        normalizeCreateTaskPayload(payload) as unknown as ApiCreateTaskRequest
      );
      return normalizeTask(response.task);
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
      const response = await typedApi.put(
        '/tasks/{taskId}',
        updates as unknown as ApiUpdateTaskRequest,
        { params: { taskId } }
      );
      return normalizeTask(response.task);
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
      await typedApi.delete('/tasks/{taskId}', { params: { taskId } });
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
      const response = await typedApi.post('/tasks/{taskId}/cancel', undefined as never, {
        params: { taskId },
      });
      return response;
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
      const response = await typedApi.get('/tasks/{taskId}/runs', { params: { taskId } });
      return {
        success: response.success,
        taskId: response.taskId,
        runs: response.runs.map(normalizeTaskRun),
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
      const response = await typedApi.post(
        '/tasks/{taskId}/runs',
        run as components['schemas']['RecordTaskRunRequest'],
        { params: { taskId } }
      );
      return normalizeTaskRunDetail(response.run);
    },
    onSuccess: (_run, variables) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(variables.taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(variables.taskId) });
    },
  });
}
