/**
 * Canonical task configuration shape used by the Task Builder.
 * Keep this list concise so the model knows exactly which fields matter.
 */
export type TaskStatus = 'draft' | 'active' | 'paused';

export type TimeBasedTaskFrequency = 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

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

export interface WebhookTrigger {
  /** Trigger type for remote event delivery. */
  type: 'webhook';
  /** Event type to match against webhook deliveries. */
  eventType: string;
}

export type TaskTrigger = TimeBasedTrigger | WebhookTrigger;

export const DEFAULT_WORKFLOW_CONTEXT_ENV = 'AGLIT_WORKFLOW_CONTEXT';

export type TaskActionType = 'call-tool';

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

export interface ToolActionConfig {
  /** Tool identifier to invoke. */
  toolId: string;
  /** Arguments forwarded to the tool. */
  arguments?: Record<string, unknown>;
  /** Key used to store the tool result inside the workflow context. */
  resultKey?: string;
  /** Whether to expose the workflow context as an environment variable when invoking. */
  injectWorkflowContext?: boolean;
  /** Environment variable name for the workflow context (defaults to AGLIT_WORKFLOW_CONTEXT). */
  contextEnvironmentVariable?: string;
  /** When true the workflow should halt on tool errors, otherwise continue. */
  stopOnError?: boolean;
  /** Optional timeout in milliseconds for the tool invocation. */
  timeoutMs?: number;
  /** Extensible metadata blob for runner-specific hints. */
  metadata?: Record<string, unknown>;
}

export interface ToolActionNode extends TaskActionNodeBase {
  type: 'call-tool';
  config: ToolActionConfig;
}

export type TaskActionNode = ToolActionNode;

export interface TaskSequenceGraph {
  /** Tool executed by the task when it triggers. */
  tool: ToolActionNode;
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
  trigger: TaskTrigger[];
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
  trigger: TaskTrigger[];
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
  trigger?: TaskTrigger[];
  /** Updated action graph. */
  sequence?: TaskSequenceGraph;
  /** Optional override for next scheduled run. */
  nextRunAt?: string | null;
}
