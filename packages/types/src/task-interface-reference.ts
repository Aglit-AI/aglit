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

export interface WebhookTrigger {
  /** Trigger type for remote event delivery. */
  type: 'webhook';
  /** Event type to match against webhook deliveries. */
  eventType: string;
  /** Optional agent scope for the event subscription. */
  agentId?: string;
}

export type TaskTrigger = TimeBasedTrigger | WebhookTrigger;

export const DEFAULT_WORKFLOW_CONTEXT_ENV = 'AGLIT_WORKFLOW_CONTEXT';

export type TaskActionType = 'ask-llm' | 'call-tool' | 'condition' | 'map';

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

export interface TaskScriptConfig {
  /** Language runtime the automation runner should execute. */
  language: 'javascript' | 'typescript' | 'python' | 'bash';
  /** Source code to execute. Must evaluate to the expected result for the node. */
  source: string;
  /** Environment variable name containing the serialized workflow context. */
  environmentVariable?: string;
  /** Optional timeout in milliseconds for the script. */
  timeoutMs?: number;
}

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

export interface ConditionActionConfig {
  /** Script definition evaluated to determine branch selection. Must return a boolean. */
  script: TaskScriptConfig;
  /** Expected return type (currently always boolean). */
  expectedResult?: 'boolean';
  /** Environment variable name containing the workflow context JSON. */
  contextEnvironmentVariable?: string;
  /** Extensible metadata blob for runner-specific hints. */
  metadata?: Record<string, unknown>;
}

export interface ConditionActionNode extends TaskActionNodeBase {
  type: 'condition';
  config: ConditionActionConfig;
}

export interface MapActionConfig {
  /** Key within the workflow context results to read array-like data from. */
  sourceKey: string;
  /** Optional JSON path (dot separated) that points to the iterable inside the source result. */
  sourcePath?: string;
  /** Workflow context key that receives the current item for downstream nodes. */
  itemContextKey?: string;
  /** Optional cap on the number of items to iterate through. */
  maxItems?: number;
  /** Additional metadata for scheduler/runtime specific hints. */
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
  /** Source node id. */
  from: string;
  /** Destination node id. */
  to: string;
  /** Optional outcome hint for condition branches. */
  conditionOutcome?: 'true' | 'false' | 'default';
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
