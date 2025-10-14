import type { AgentId } from './message-types';
import type { ToolId } from './generated/tool-ids';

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

export const DEFAULT_WORKFLOW_CONTEXT_ENV = 'AGLIT_WORKFLOW_CONTEXT';

export type TaskActionType = 'ask-llm' | 'call-tool' | 'condition' | 'map';

export interface TaskActionNodeBase {
  id: string;
  type: TaskActionType;
  label?: string;
  description?: string;
}

export interface TaskScriptConfig {
  language: 'javascript' | 'typescript' | 'python' | 'bash';
  source: string;
  environmentVariable?: string;
  timeoutMs?: number;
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

export interface ToolActionConfig {
  toolId: ToolId | string;
  arguments?: Record<string, unknown>;
  resultKey?: string;
  injectWorkflowContext?: boolean;
  contextEnvironmentVariable?: string;
  stopOnError?: boolean;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
}

export interface ToolActionNode extends TaskActionNodeBase {
  type: 'call-tool';
  config: ToolActionConfig;
}

export interface ConditionActionConfig {
  script: TaskScriptConfig;
  expectedResult?: 'boolean';
  contextEnvironmentVariable?: string;
  metadata?: Record<string, unknown>;
}

export interface ConditionActionNode extends TaskActionNodeBase {
  type: 'condition';
  config: ConditionActionConfig;
}

export interface MapActionConfig {
  sourceKey: string;
  sourcePath?: string;
  itemContextKey?: string;
  maxItems?: number;
  metadata?: Record<string, unknown>;
}

export interface MapActionNode extends TaskActionNodeBase {
  type: 'map';
  config: MapActionConfig;
}

export type TaskActionNode =
  | AskLLMActionNode
  | ToolActionNode
  | ConditionActionNode
  | MapActionNode;

export interface TaskSequenceEdge {
  from: string;
  to: string;
  conditionOutcome?: 'true' | 'false' | 'default';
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
