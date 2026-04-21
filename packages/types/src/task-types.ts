import type { components } from './generated/desktop-api-types';

export type TaskId = components['schemas']['Task']['id'];
export type TaskStatus = components['schemas']['Task']['status'];
export type TimeBasedTaskFrequency = components['schemas']['TimeBasedTrigger']['frequency'];
export type TimeBasedTrigger = components['schemas']['TimeBasedTrigger'];
export type WebhookTrigger = components['schemas']['WebhookTrigger'];
export type EmailTrigger = components['schemas']['EmailTrigger'];
export type TaskTrigger = components['schemas']['TaskTrigger'];

export const DEFAULT_WORKFLOW_CONTEXT_ENV = 'AGLIT_WORKFLOW_CONTEXT';

export type TaskActionType = components['schemas']['TaskActionNode']['type'];
export type TaskActionNodeBase = components['schemas']['TaskActionNodeBase'];
export type ToolActionConfig = components['schemas']['ToolActionNode']['config'];
export type ToolActionNode = components['schemas']['ToolActionNode'];
export type TaskActionNode = components['schemas']['TaskActionNode'];
export type TaskSequenceGraph = components['schemas']['TaskSequenceGraph'];
export type Task = components['schemas']['Task'];
export type TaskRun = components['schemas']['TaskRun'];
export type TaskRunLogEntry = components['schemas']['TaskRunLogEntry'];
export type TaskRunDetail = components['schemas']['TaskRunDetail'];
export type CreateTaskRequest = components['schemas']['CreateTaskRequest'];
export type UpdateTaskRequest = components['schemas']['UpdateTaskRequest'];

// API path types removed - task operations now use p1_system_task tool
export type TaskListResponse = { success: boolean; tasks: Task[]; total: number };
export type TaskResponse = { success: boolean; task: Task };
export type TaskRunListResponse = { success: boolean; taskId: TaskId; runs: TaskRun[] };
export type TaskRunResponse = { success: boolean; taskId: TaskId; run: TaskRunDetail };
