import { Request, Response } from 'express';
import { container } from 'tsyringe';

import {
  CreateTaskRequest,
  TaskRunDetail,
  TaskRunListResponse,
  UpdateTaskRequest
} from '@aglit-ai/types';

import { TaskService } from '../services/task/task-service';
import { TaskSchedulerService } from '../services/task/task-scheduler-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';

export interface TaskRouterDependencies {
  taskService?: TaskService;
  taskSchedulerService?: TaskSchedulerService;
}

function handleError(res: Response, error: unknown, message: string) {
  console.error(`❌ [TasksRouter] ${message}:`, error);
  res.status(500).json({
    success: false,
    error: error instanceof Error ? error.message : message
  });
}

export function createTaskRouter(
  deps: TaskRouterDependencies = {},
  config?: BaseRouterConfig
) {
  const taskService = deps.taskService ?? container.resolve(TaskService);
  const taskSchedulerService =
    deps.taskSchedulerService ?? container.resolve(TaskSchedulerService);

  const baseRouter = new BaseRouter({
    prefix: 'tasks',
    ...config
  });

  const listTasksHandler = createTypedHandler<'/tasks', 'get'>(async (_req, res) => {
    try {
      const tasks = await taskService.listTasks();
      res.json({ success: true, tasks });
    } catch (error) {
      handleError(res, error, 'Failed to list tasks');
    }
  });

  baseRouter.registerRoute({
    method: 'GET',
    path: '/',
    handler: listTasksHandler
  });

  const createTaskHandler = createTypedHandler<'/tasks', 'post'>(async (req, res) => {
    try {
      const payload = (req.body || {}) as CreateTaskRequest;
      const task = await taskService.createTask(payload);
      res.status(201).json({ success: true, task });
    } catch (error) {
      handleError(res, error, 'Failed to create task');
    }
  });

  baseRouter.registerRoute({
    method: 'POST',
    path: '/',
    handler: createTaskHandler
  });

  const getTaskHandler = createTypedHandler<'/tasks/{taskId}', 'get'>(async (req, res) => {
    try {
      const { taskId } = req.params;
      const task = await taskService.getTask(taskId);

      if (!task) {
        res.status(404).json({ success: false, error: 'Task not found' });
        return;
      }

      res.json({ success: true, task });
    } catch (error) {
      handleError(res, error, 'Failed to fetch task');
    }
  });

  baseRouter.registerRoute({
    method: 'GET',
    path: '/:taskId',
    handler: getTaskHandler
  });

  const updateTaskHandler = createTypedHandler<'/tasks/{taskId}', 'put'>(async (req, res) => {
    try {
      const { taskId } = req.params;
      const updates = (req.body || {}) as UpdateTaskRequest;
      const task = await taskService.updateTask(taskId, updates);
      res.json({ success: true, task });
    } catch (error) {
      if (error instanceof Error && error.message.includes('Task not found')) {
        res.status(404).json({ success: false, error: error.message });
        return;
      }
      handleError(res, error, 'Failed to update task');
    }
  });

  baseRouter.registerRoute({
    method: 'PUT',
    path: '/:taskId',
    handler: updateTaskHandler
  });

  const deleteTaskHandler = createTypedHandler<'/tasks/{taskId}', 'delete'>(async (req, res) => {
    try {
      const { taskId } = req.params;
      await taskService.deleteTask(taskId);
      res.json({ success: true });
    } catch (error) {
      handleError(res, error, 'Failed to delete task');
    }
  });

  baseRouter.registerRoute({
    method: 'DELETE',
    path: '/:taskId',
    handler: deleteTaskHandler
  });

  const cancelTaskHandler = createTypedHandler<'/tasks/{taskId}/cancel', 'post'>(async (req, res) => {
    try {
      const { taskId } = req.params;
      const cancelled = taskSchedulerService.requestCancel(taskId);
      res.json({
        success: true,
        taskId,
        cancelled,
        message: cancelled ? 'Cancellation requested.' : 'No running task to cancel.',
      });
    } catch (error) {
      handleError(res, error, 'Failed to cancel task');
    }
  });

  baseRouter.registerRoute({
    method: 'POST',
    path: '/:taskId/cancel',
    handler: cancelTaskHandler
  });

  const listTaskRunsHandler = createTypedHandler<'/tasks/{taskId}/runs', 'get'>(async (req, res) => {
    try {
      const { taskId } = req.params;
      const runs: TaskRunListResponse = await taskService.getTaskRunList(taskId);
      res.json(runs);
    } catch (error) {
      handleError(res, error, 'Failed to list task runs');
    }
  });

  baseRouter.registerRoute({
    method: 'GET',
    path: '/:taskId/runs',
    handler: listTaskRunsHandler
  });

  const recordTaskRunHandler = createTypedHandler<'/tasks/{taskId}/runs', 'post'>(async (req, res) => {
    try {
      const { taskId } = req.params;
      const payload = (req.body || {}) as Partial<TaskRunDetail> & { status: TaskRunDetail['status'] };
      const run = await taskService.recordTaskRun(taskId, payload);
      res.status(201).json({ success: true, run });
    } catch (error) {
      handleError(res, error, 'Failed to record task run');
    }
  });

  baseRouter.registerRoute({
    method: 'POST',
    path: '/:taskId/runs',
    handler: recordTaskRunHandler
  });

  const getTaskRunHandler = createTypedHandler<'/tasks/{taskId}/runs/{runId}', 'get'>(async (req, res) => {
    try {
      const { taskId, runId } = req.params;
      const result = await taskService.getTaskRunDetail(taskId, runId);
      if (!result) {
        res.status(404).json({ success: false, error: 'Task run not found' });
        return;
      }

      res.json(result);
    } catch (error) {
      handleError(res, error, 'Failed to fetch task run');
    }
  });

  baseRouter.registerRoute({
    method: 'GET',
    path: '/:taskId/runs/:runId',
    handler: getTaskRunHandler
  });

  return baseRouter.getRouter();
}
