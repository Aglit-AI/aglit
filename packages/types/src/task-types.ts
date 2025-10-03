import type { AgentId } from './message-types';

export type TaskId = string & { readonly __brand: unique symbol };

export type TaskStatus = 'draft' | 'active' | 'paused';

export type TimeBasedTaskFrequency = 'once' | 'daily' | 'weekly' | 'monthly' | 'custom';

export interface TimeBasedTrigger {
  type: 'time';
  frequency: TimeBasedTaskFrequency;
  startDate: string; // ISO8601 date string (yyyy-mm-dd)
  timeOfDay: string; // HH:mm in 24-hour format
  timezone: string;
  daysOfWeek?: number[]; // 0 (Sunday) - 6 (Saturday), required for weekly frequency
  cronExpression?: string; // Optional cron expression for custom scheduling
}

export type TaskTrigger = TimeBasedTrigger;

export type TaskActionType = 'ask-llm';

export interface TaskActionNodeBase {
  id: string;
  type: TaskActionType;
  label?: string;
  description?: string;
}

export interface AskLLMActionConfig {
  agentId: AgentId | string;
  promptTemplate: string;
  inputVariables?: string[];
  handoffStrategy?: 'create-chat' | 'append-to-chat';
}

export interface AskLLMActionNode extends TaskActionNodeBase {
  type: 'ask-llm';
  config: AskLLMActionConfig;
}

export type TaskActionNode = AskLLMActionNode;

export interface TaskSequenceEdge {
  from: string;
  to: string;
}

export interface TaskSequenceGraph {
  nodes: TaskActionNode[];
  edges: TaskSequenceEdge[];
}

export interface Task {
  id: TaskId;
  name: string;
  description?: string;
  categories?: string[];
  status: TaskStatus;
  trigger: TaskTrigger;
  sequence: TaskSequenceGraph;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  nextRunAt?: string;
}

export interface TaskRun {
  id: string;
  taskId: TaskId;
  startedAt: string;
  finishedAt?: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  summary?: string;
  errorDetails?: string;
  triggerSnapshot?: Record<string, unknown>;
  actionSnapshot?: Record<string, unknown>;
}

export interface TaskRunLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  metadata?: Record<string, unknown>;
}

export interface TaskRunDetail extends TaskRun {
  logs?: TaskRunLogEntry[];
}

export interface CreateTaskRequest {
  name: string;
  description?: string;
  categories?: string[];
  trigger: TaskTrigger;
  sequence: TaskSequenceGraph;
  status?: TaskStatus;
}

export interface UpdateTaskRequest {
  name?: string;
  description?: string;
  categories?: string[];
  status?: TaskStatus;
  trigger?: TaskTrigger;
  sequence?: TaskSequenceGraph;
  nextRunAt?: string | null;
}

export interface TaskListResponse {
  tasks: Task[];
}

export interface TaskResponse {
  task: Task;
}

export interface TaskRunListResponse {
  taskId: TaskId;
  runs: TaskRun[];
}

export interface TaskRunResponse {
  taskId: TaskId;
  run: TaskRunDetail;
}
