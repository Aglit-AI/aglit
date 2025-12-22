import type { ResponseBody, components } from './generated/api-types';

export type TaskId = components['schemas']['Task']['id'];
export type TaskStatus = components['schemas']['Task']['status'];
export type TimeBasedTaskFrequency = components['schemas']['TimeBasedTrigger']['frequency'];
export type TimeBasedTrigger = components['schemas']['TimeBasedTrigger'];
export type WebhookTrigger = components['schemas']['WebhookTrigger'];
export type TaskTrigger = components['schemas']['TaskTrigger'];

export const DEFAULT_WORKFLOW_CONTEXT_ENV = 'AGLIT_WORKFLOW_CONTEXT';

export type TaskActionType = components['schemas']['TaskActionNode']['type'];
export type TaskActionNodeBase = components['schemas']['TaskActionNodeBase'];
export type TaskScriptConfig = components['schemas']['ConditionActionNode']['config']['script'];
export type AskLLMActionConfig = components['schemas']['AskLLMActionNode']['config'];
export type AskLLMActionNode = components['schemas']['AskLLMActionNode'];
export type ToolActionConfig = components['schemas']['ToolActionNode']['config'];
export type ToolActionNode = components['schemas']['ToolActionNode'];
export type ConditionActionConfig = components['schemas']['ConditionActionNode']['config'];
export type ConditionActionNode = components['schemas']['ConditionActionNode'];
export type MapActionConfig = components['schemas']['MapActionNode']['config'];
export type MapActionNode = components['schemas']['MapActionNode'];
export type TaskActionNode = components['schemas']['TaskActionNode'];
export type TaskSequenceEdge = components['schemas']['TaskSequenceEdge'];
export type TaskSequenceGraph = components['schemas']['TaskSequenceGraph'];
export type Task = components['schemas']['Task'];
export type TaskRun = components['schemas']['TaskRun'];
export type TaskRunLogEntry = components['schemas']['TaskRunLogEntry'];
export type TaskRunDetail = components['schemas']['TaskRunDetail'];
export type CreateTaskRequest = components['schemas']['CreateTaskRequest'];
export type UpdateTaskRequest = components['schemas']['UpdateTaskRequest'];
export type TaskListResponse = ResponseBody<'/tasks', 'get'>;
export type TaskResponse = ResponseBody<'/tasks/{taskId}', 'get'>;
export type TaskRunListResponse = ResponseBody<'/tasks/{taskId}/runs', 'get'>;
export type TaskRunResponse = ResponseBody<'/tasks/{taskId}/runs/{runId}', 'get'>;
