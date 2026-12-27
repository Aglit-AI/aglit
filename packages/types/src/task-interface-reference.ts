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
  /** When true, run the task the next time the laptop is available after a missed scheduled time. */
  runOnNextAvailability?: boolean;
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
  /** Agent ID that owns and runs this task sequence. */
  employeeId: string;
  /**
   * Arguments forwarded to the tool.
   * Task automations should use one of these entry patterns:
   * 1) create-chat: `toolId: "p1_chat"` + `action: "send_message"` + `employee_id` + `message`
   *    with optional `attachments: [{ path, label? }]` and optional `create_session_id`
   * 2) lambda-inline: `toolId: "p1_system"` + `action: "execute_app_js"` with lambda metadata
   * 3) lambda-entry-path: `toolId: "p1_system"` + `action: "execute_app_js"` with lambda metadata
   *
   * For lambda modes, automation logic should call tools through the Aglit SDK helper
   * (`aglit.executeTool(...)`) and keep the task session id propagated from workflow context.
   * Runtime task parameters can be referenced inside strings with `{{parameters.foo}}`
   * or `{{workflow.runtime.parameters.foo}}`.
   */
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
  /**
   * Single task entry point definition.
   * Keep one action only (create chat, lambda inline, or lambda entry path).
   */
  tool: ToolActionNode;
}

export interface Task {
  teamConcurrencyId?: string;
  teamMaxConcurrency?: number;
  employeeConcurrencyId?: string;
  employeeMaxConcurrency?: number;
  /** Reasoning difficulty, independent of task size or priority; defaults to medium. */
  complexity?: 'low' | 'medium' | 'high';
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
  /** Optional source tag for UI grouping. */
  source?: string;
  /** True when the task is app-managed infrastructure rather than user-facing work. */
  isSystemTask?: boolean;
  /** Stable identity used to dedupe app-managed system tasks. */
  systemTaskKey?: string;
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
  teamConcurrencyId?: string;
  teamMaxConcurrency?: number;
  employeeConcurrencyId?: string;
  employeeMaxConcurrency?: number;
  /** Reasoning difficulty, independent of task size or priority; defaults to medium. */
  complexity?: 'low' | 'medium' | 'high';
  /** Name for the new task. */
  name: string;
  /** Optional descriptive summary. */
  description?: string;
  /** Optional categories for organizing the task. */
  categories?: string[];
  /** Optional source tag for UI grouping. */
  source?: string;
  /** True when the task is app-managed infrastructure rather than user-facing work. */
  isSystemTask?: boolean;
  /** Stable identity used to dedupe app-managed system tasks. */
  systemTaskKey?: string;
  /** Desired schedule / trigger definition. */
  trigger: TaskTrigger[];
  /** Sequence of actions to execute. */
  sequence: TaskSequenceGraph;
  /** Optional initial status (defaults to 'draft'). */
  status?: TaskStatus;
}

export interface UpdateTaskRequest {
  /** Reasoning difficulty, independent of task size or priority; defaults to medium. */
  complexity?: 'low' | 'medium' | 'high';
  /** Updated name. */
  name?: string;
  /** Updated description. */
  description?: string;
  /** Updated categories for the task. */
  categories?: string[];
  /** Updated source tag for UI grouping. */
  source?: string;
  /** Updated system task marker. */
  isSystemTask?: boolean;
  /** Updated stable system task identity. */
  systemTaskKey?: string;
  /** Updated lifecycle status. */
  status?: TaskStatus;
  /** Updated trigger definition. */
  trigger?: TaskTrigger[];
  /** Updated action graph. */
  sequence?: TaskSequenceGraph;
  /** Optional override for next scheduled run. */
  nextRunAt?: string | null;
}
