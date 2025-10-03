/**
 * Canonical task configuration shape used by the Task Builder.
 * Keep this list concise so the model knows exactly which fields matter.
 */
export type TaskStatus = 'draft' | 'active' | 'paused';

export type TimeBasedTaskFrequency = 'once' | 'daily' | 'weekly' | 'monthly' | 'custom';

export interface TimeBasedTrigger {
  /** The type of trigger. Only 'time' is currently supported. */
  type: 'time';
  /** Scheduled frequency for running the task. */
  frequency: TimeBasedTaskFrequency;
  /** ISO8601 date string (yyyy-mm-dd) for the first execution. */
  startDate: string;
  /** HH:mm in 24-hour format for the run time. */
  timeOfDay: string;
  /** IANA timezone identifier (e.g. 'America/Los_Angeles'). */
  timezone: string;
  /** Optional days of week (0-6) required for weekly cadence. */
  daysOfWeek?: number[];
  /** Optional cron expression for advanced custom schedules. */
  cronExpression?: string;
}

export type TaskTrigger = TimeBasedTrigger;

export type TaskActionType = 'ask-llm';

export interface TaskActionNodeBase {
  /** Stable identifier for the node inside the sequence graph. */
  id: string;
  /** Action node type. */
  type: TaskActionType;
  /** Optional friendly label shown in the UI. */
  label?: string;
  /** Optional long-form description of what the node does. */
  description?: string;
}

export type TaskHandoffStrategy = 'create-chat' | 'append-to-chat';

export interface AskLLMActionConfig {
  /** Agent that will receive the prompt when the task executes. */
  agentId: string;
  /** Prompt template sent to the agent with any variable substitution. */
  promptTemplate: string;
  /** Optional ordered list of template variables that must be provided. */
  inputVariables?: string[];
  /** Controls whether to append to an existing chat or create a new one. */
  handoffStrategy?: TaskHandoffStrategy;
}

export interface AskLLMActionNode extends TaskActionNodeBase {
  type: 'ask-llm';
  config: AskLLMActionConfig;
}

export type TaskActionNode = AskLLMActionNode;

export interface TaskSequenceEdge {
  /** Source node id. */
  from: string;
  /** Destination node id. */
  to: string;
}

export interface TaskSequenceGraph {
  /** Ordered set of action nodes executed by the task. */
  nodes: TaskActionNode[];
  /** Directed edges linking nodes for execution order. */
  edges: TaskSequenceEdge[];
}

export interface Task {
  /** Stable identifier for the task. */
  id: string;
  /** Human-friendly name shown in the catalog. */
  name: string;
  /** Optional longer description of the automation. */
  description?: string;
  /** Optional categories used to group the task in the catalog. */
  categories?: string[];
  /** Current lifecycle state for scheduling. */
  status: TaskStatus;
  /** Scheduling trigger metadata. */
  trigger: TaskTrigger;
  /** Action graph executed when the trigger fires. */
  sequence: TaskSequenceGraph;
  /** ISO timestamp when the task was created. */
  createdAt: string;
  /** ISO timestamp when the task was last modified. */
  updatedAt: string;
  /** ISO timestamp of the most recent run. */
  lastRunAt?: string;
  /** ISO timestamp of the next scheduled run. */
  nextRunAt?: string;
}

export interface CreateTaskRequest {
  /** Name for the new task. */
  name: string;
  /** Optional descriptive summary. */
  description?: string;
  /** Optional categories for organizing the task. */
  categories?: string[];
  /** Desired schedule / trigger definition. */
  trigger: TaskTrigger;
  /** Sequence of actions to execute. */
  sequence: TaskSequenceGraph;
  /** Optional initial status (defaults to 'draft'). */
  status?: TaskStatus;
}

export interface UpdateTaskRequest {
  /** Updated name. */
  name?: string;
  /** Updated description. */
  description?: string;
  /** Updated categories for the task. */
  categories?: string[];
  /** Updated lifecycle status. */
  status?: TaskStatus;
  /** Updated trigger definition. */
  trigger?: TaskTrigger;
  /** Updated action graph. */
  sequence?: TaskSequenceGraph;
  /** Optional override for next scheduled run. */
  nextRunAt?: string | null;
}
