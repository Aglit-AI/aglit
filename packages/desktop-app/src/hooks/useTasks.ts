import {
  CreateTaskRequest,
  Task,
  TaskRun,
  TaskRunDetail,
  TaskRunListResponse,
  UpdateTaskRequest,
} from '@aglit-ai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import api from './api';

const taskKeys = {
  all: ['tasks'] as const,
  list: () => [...taskKeys.all, 'list'] as const,
  detail: (taskId: string) => [...taskKeys.all, 'detail', taskId] as const,
  runs: (taskId: string) => [...taskKeys.all, 'runs', taskId] as const,
  runDetail: (taskId: string, runId: string) => [...taskKeys.runs(taskId), runId] as const,
};

async function callApi<T = any>(path: string, options?: RequestInit): Promise<T> {
  const method = (options?.method || 'GET').toUpperCase();
  const rawBody = options?.body;

  let body: unknown = undefined;
  if (typeof rawBody === 'string') {
    body = rawBody ? JSON.parse(rawBody) : undefined;
  } else if (rawBody !== undefined) {
    body = rawBody;
  }

  if (body instanceof FormData) {
    throw new Error('callApi does not support FormData bodies');
  }

  return api.call<T>({ method, path, body });
}

export function useTasks() {
  return useQuery({
    queryKey: taskKeys.list(),
    queryFn: async (): Promise<Task[]> => {
      const response = await callApi<{ tasks: Task[] }>('/tasks');
      return response.tasks;
    },
    staleTime: 60 * 1000,
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: Partial<CreateTaskRequest>): Promise<Task> => {
      const response = await callApi<{ task: Task }>('/tasks', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return response.task;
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
      const response = await callApi<{ task: Task }>(`/tasks/${taskId}`, {
        method: 'PUT',
        body: JSON.stringify(updates),
      });
      return response.task;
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
      await callApi(`/tasks/${taskId}`, { method: 'DELETE' });
    },
    onSuccess: (_data, taskId) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
      queryClient.removeQueries({ queryKey: taskKeys.detail(taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(taskId) });
    },
  });
}

export function useTaskRuns(taskId: string | null) {
  return useQuery({
    queryKey: taskId ? taskKeys.runs(taskId) : ['tasks', 'runs', 'disabled'],
    queryFn: async (): Promise<TaskRunListResponse> => {
      if (!taskId) {
        return { taskId: '' as any, runs: [] };
      }
      return await callApi<TaskRunListResponse>(`/tasks/${taskId}/runs`);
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
      const response = await callApi<{ run: TaskRunDetail }>(`/tasks/${taskId}/runs`, {
        method: 'POST',
        body: JSON.stringify(run),
      });
      return response.run;
    },
    onSuccess: (_run, variables) => {
      queryClient.invalidateQueries({ queryKey: taskKeys.runs(variables.taskId) });
      queryClient.invalidateQueries({ queryKey: taskKeys.detail(variables.taskId) });
    },
  });
}
