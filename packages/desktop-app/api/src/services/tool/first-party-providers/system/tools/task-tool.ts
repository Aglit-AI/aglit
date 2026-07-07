/**
 * Unified Task Tool - Consolidated automation task management
 * Combines: create_or_update_task, delete_task, list_tasks, view_task
 *
 * Actions:
 * - create: Create a new automation task
 * - create_ephemeral_browser_link_task: Create a one-click browser link task with optional preview
 * - create_ephemeral_native_link_task: Create a one-click native-browser URL task with optional preview
 * - update: Update an existing automation task
 * - delete: Delete an automation task
 * - clone: Clone an automation task
 * - continue: Search unfinished tasks and queue a follow-up into matching task chats
 * - list: List all automation tasks
 * - get: Get a single automation task
 */

import {
  CallToolResult,
  CreateTaskRequest,
  P1TaskInput,
  Task,
  TaskRunDetail,
  TaskStatus,
  UpdateTaskRequest,
} from '@aglit-ai/types';

import { FileStorageManager } from '../../../../core/file-storage-manager';
import { TaskService } from '../../../../task/task-service';
import {
  getConfiguredTaskAgentId,
  TaskSchedulerService,
} from '../../../../task/task-scheduler-service';
import { TaskSlackSocketModeService } from '../../../../task/task-slack-socket-mode-service';
import { TaskWebhookService } from '../../../../task/task-webhook-service';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { enrichTasksWithRecentPreviews } from '../../../../task/task-preview-enrichment';
import { container } from 'tsyringe';
import { ToolsProviderService } from '../../../tools-provider-service';
import {
  buildTaskWorkspaceSource,
  getAgentWorkspaceId,
  isTaskAccessibleForWorkspaceScope,
  resolveWorkspaceScope,
} from './workspace-scope';

type FlattenGeneratedInput<T> = {
  [K in T extends unknown ? keyof T : never]?: T extends { [P in K]?: infer V } ? V : never;
};

type TaskAction = P1TaskInput['action'];

type TaskToolRuntimeArgs = {
  // Aliases supported by runtime for weather-style ephemeral links.
  weatherLocation?: string;
  location?: string;
  weatherQuery?: string;
  query?: string;
  weatherCondition?: string;
  condition?: string;
  weatherTemperature?: string;
  temperature?: string;
  weatherHigh?: string;
  weatherLow?: string;
  weatherDate?: string;
  dateLabel?: string;
  weatherSummary?: string;
  mode?: string;
  slackSocketMode?: boolean;
  slackSocketModeEnabled?: boolean;
  slackAppToken?: string;
  slackBotToken?: string;
};

type TaskToolArgs = FlattenGeneratedInput<P1TaskInput> &
  TaskToolRuntimeArgs & {
    autoApproveTools?: boolean;
    _defaultWorkspaceId?: string;
    _strictWorkspaceScope?: boolean;
    _contextAgentId?: string;
  };

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, unknown>>(
  base: T,
  updates: Record<string, unknown>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      (result as any)[key] = deepMergeWithNull(
        (result as any)[key] as Record<string, unknown>,
        value as Record<string, unknown>
      );
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseOptionalTaskPriority = (value: unknown): CreateTaskRequest['priority'] | undefined => {
  const normalized =
    typeof value === 'number' && Number.isInteger(value)
      ? `p${value}`
      : parseOptionalNonEmptyString(value);
  if (!normalized) return undefined;
  const lower = normalized.toLowerCase();
  if (lower === 'p0' || lower === 'p1' || lower === 'p2') {
    return lower;
  }
  return undefined;
};

const parseOptionalTaskResolution = (
  value: unknown
): CreateTaskRequest['resolution'] | undefined => {
  const normalized = parseOptionalNonEmptyString(value)?.toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) return undefined;
  switch (normalized) {
    case 'completed':
    case 'cancelled':
    case 'duplicate':
    case 'wont_do':
    case 'not_reproducible':
    case 'merged':
    case 'other':
      return normalized;
    default:
      return undefined;
  }
};

const getScopedWorkspaceId = (args: TaskToolArgs): string | undefined =>
  parseOptionalNonEmptyString(args.workspaceId);

const getDefaultWorkspaceId = (args: TaskToolArgs): string | undefined =>
  parseOptionalNonEmptyString(args._defaultWorkspaceId);

const shouldUseStrictWorkspaceScope = (args: TaskToolArgs): boolean =>
  args._strictWorkspaceScope === true;

const shouldUseFastTaskList = (args: TaskToolArgs): boolean =>
  (args as Record<string, unknown>)._fastList === true;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isExplicitCreateChatTask = (task: Task): boolean => {
  const sequence = isRecord(task.sequence) ? task.sequence : null;
  const toolNode = isRecord(sequence?.tool) ? sequence.tool : null;
  const config = isRecord(toolNode?.config) ? toolNode.config : null;
  const toolId =
    parseOptionalNonEmptyString(config?.toolId) === 'p1_system_chat'
      ? 'p1_chat'
      : parseOptionalNonEmptyString(config?.toolId);
  if (toolNode?.type !== 'call-tool' || toolId !== 'p1_chat') {
    return false;
  }
  const args = isRecord(config?.arguments) ? config.arguments : {};
  if (parseOptionalNonEmptyString(args.action)?.toLowerCase() !== 'send_message') {
    return false;
  }
  return Boolean(
    parseOptionalNonEmptyString(args.create_session_id) ??
      parseOptionalNonEmptyString(args.createSessionId)
  );
};

const resolveTaskAutoApproveDefault = (task: Task): boolean => {
  const sequence = isRecord(task.sequence) ? task.sequence : null;
  const toolNode = isRecord(sequence?.tool) ? sequence.tool : null;
  const config = isRecord(toolNode?.config) ? toolNode.config : null;
  const metadata = isRecord(config?.metadata) ? config.metadata : null;
  const taskExecution = isRecord(metadata?.taskExecution) ? metadata.taskExecution : null;
  return typeof taskExecution?.autoApproveTools === 'boolean'
    ? taskExecution.autoApproveTools
    : false;
};

const truncateLabel = (value: string, maxLength: number): string =>
  value.length > maxLength ? `${value.slice(0, Math.max(1, maxLength - 1)).trim()}…` : value;

const applyTaskPreviewImage = (
  sequence: unknown,
  options: { imageUrl: string; titleFallback?: string; subtitleFallback?: string }
): unknown => {
  if (!sequence || typeof sequence !== 'object') return sequence;
  const root = sequence as Record<string, any>;
  const toolNode = root.tool;
  if (!toolNode || typeof toolNode !== 'object') return sequence;
  const config = (toolNode as Record<string, any>).config;
  if (!config || typeof config !== 'object') return sequence;

  const metadata =
    config.metadata && typeof config.metadata === 'object'
      ? { ...(config.metadata as Record<string, any>) }
      : {};
  const existingPreview =
    metadata.uiPreview && typeof metadata.uiPreview === 'object'
      ? { ...(metadata.uiPreview as Record<string, any>) }
      : {};

  metadata.uiPreview = {
    kind:
      typeof existingPreview.kind === 'string' && existingPreview.kind.trim().length > 0
        ? existingPreview.kind
        : 'article',
    ...existingPreview,
    imageUrl: options.imageUrl,
    title:
      typeof existingPreview.title === 'string' && existingPreview.title.trim().length > 0
        ? existingPreview.title
        : options.titleFallback,
    subtitle:
      typeof existingPreview.subtitle === 'string' && existingPreview.subtitle.trim().length > 0
        ? existingPreview.subtitle
        : options.subtitleFallback,
  };

  return {
    ...root,
    tool: {
      ...(toolNode as Record<string, any>),
      config: {
        ...config,
        metadata,
      },
    },
  };
};

const clearTaskPreviewImage = (sequence: unknown): unknown => {
  if (!sequence || typeof sequence !== 'object') return sequence;
  const root = sequence as Record<string, any>;
  const toolNode = root.tool;
  if (!toolNode || typeof toolNode !== 'object') return sequence;
  const config = (toolNode as Record<string, any>).config;
  if (!config || typeof config !== 'object') return sequence;
  const metadata = config.metadata;
  if (!metadata || typeof metadata !== 'object') return sequence;
  const uiPreview = (metadata as Record<string, any>).uiPreview;
  if (!uiPreview || typeof uiPreview !== 'object') return sequence;
  if (!Object.prototype.hasOwnProperty.call(uiPreview, 'imageUrl')) return sequence;

  const nextPreview = { ...(uiPreview as Record<string, any>) };
  delete nextPreview.imageUrl;

  return {
    ...root,
    tool: {
      ...(toolNode as Record<string, any>),
      config: {
        ...config,
        metadata: {
          ...(metadata as Record<string, any>),
          uiPreview: nextPreview,
        },
      },
    },
  };
};

const readTaskPreviewString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractTaskPreview = (task: Task): Record<string, string> | undefined => {
  const sequence = isRecord(task.sequence) ? task.sequence : null;
  const toolNode = isRecord(sequence?.tool) ? sequence.tool : null;
  const config = isRecord(toolNode?.config) ? toolNode.config : null;
  const metadata = isRecord(config?.metadata) ? config.metadata : null;
  const preview = isRecord(metadata?.uiPreview) ? metadata.uiPreview : null;
  if (!preview) {
    return undefined;
  }

  const normalized = {
    ...(readTaskPreviewString(preview.kind) ? { kind: readTaskPreviewString(preview.kind)! } : {}),
    ...(readTaskPreviewString(preview.title)
      ? { title: readTaskPreviewString(preview.title)! }
      : {}),
    ...(readTaskPreviewString(preview.subtitle)
      ? { subtitle: readTaskPreviewString(preview.subtitle)! }
      : {}),
    ...(readTaskPreviewString(preview.source)
      ? { source: readTaskPreviewString(preview.source)! }
      : {}),
    ...(readTaskPreviewString(preview.imageUrl)
      ? { imageUrl: readTaskPreviewString(preview.imageUrl)! }
      : {}),
    ...(readTaskPreviewString(preview.iconUrl)
      ? { iconUrl: readTaskPreviewString(preview.iconUrl)! }
      : {}),
    ...(readTaskPreviewString(preview.mediaType)
      ? { mediaType: readTaskPreviewString(preview.mediaType)! }
      : {}),
  };

  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const materializeTaskForOutput = (task: Task): Task => {
  const preview = extractTaskPreview(task);
  return preview ? ({ ...task, preview } as Task) : task;
};

const materializeTasksForOutput = (tasks: Task[]): Task[] => tasks.map(materializeTaskForOutput);

const readNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readStringList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = Array.from(
    new Set(value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean))
  );
  return normalized.length > 0 ? normalized : [];
};

const readRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

type TaskContinuationDecision = 'continued' | 'create_new' | 'needs_review';

type TaskContinuationCandidate = {
  taskId: string;
  ticketId?: string;
  chatSessionId?: string;
  agentId?: string;
  name: string;
  status: TaskStatus;
  score: number;
  reasons: string[];
  updatedAt?: string;
};

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'can',
  'do',
  'for',
  'from',
  'get',
  'has',
  'have',
  'how',
  'i',
  'in',
  'into',
  'is',
  'it',
  'of',
  'on',
  'or',
  'our',
  'that',
  'the',
  'this',
  'to',
  'up',
  'use',
  'we',
  'with',
  'work',
]);

const tokenizeForTaskMatching = (value: unknown): string[] => {
  if (typeof value !== 'string') {
    return [];
  }
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .map(token => token.trim())
    .filter(token => token.length >= 3 && !STOP_WORDS.has(token));
};

const getTaskRecordString = (task: Task, key: string): string | undefined =>
  parseOptionalNonEmptyString((task as Record<string, unknown>)[key]);

const getTaskTicketIdForOutput = (task: Task): string | undefined =>
  getTaskRecordString(task, 'ticketId');

const getTaskChatSessionIdForOutput = (task: Task): string | undefined =>
  getTaskRecordString(task, 'chatSessionId');

const getTaskAgentIdForOutput = (task: Task): string | undefined =>
  parseOptionalNonEmptyString(getConfiguredTaskAgentId(task)) ??
  getTaskRecordString(task, 'agentId');

const getTaskMatchIdentifierSet = (task: Task): Set<string> =>
  new Set(
    [task.id, getTaskTicketIdForOutput(task), getTaskChatSessionIdForOutput(task)]
      .map(value => parseOptionalNonEmptyString(value))
      .filter((value): value is string => Boolean(value))
  );

const clampMatchScore = (value: number): number =>
  Math.max(0, Math.min(1, Number(value.toFixed(3))));

const taskUpdatedAtMillis = (task: Task): number => {
  const updatedAt = Date.parse(String((task as Record<string, unknown>).updatedAt ?? ''));
  return Number.isFinite(updatedAt) ? updatedAt : 0;
};

const scoreTaskContinuationCandidate = (
  task: Task,
  objective: string,
  categories: string[],
  currentTaskId?: string,
  options: { includeCompleted?: boolean } = {}
): TaskContinuationCandidate | null => {
  if (task.status === 'completed' && options.includeCompleted !== true) {
    return null;
  }

  const reasons: string[] = [];
  let score = 0;
  const identifiers = getTaskMatchIdentifierSet(task);
  const normalizedCurrentTaskId = parseOptionalNonEmptyString(currentTaskId);
  if (normalizedCurrentTaskId && identifiers.has(normalizedCurrentTaskId)) {
    score += 0.9;
    reasons.push('matched the current task, ticket, or chat session id');
  }

  const objectiveTokens = new Set(tokenizeForTaskMatching(objective));
  const categoryTokens = new Set(categories.flatMap(tokenizeForTaskMatching));
  const taskCategories = Array.isArray(task.categories) ? task.categories.map(String) : [];
  const taskText = [task.name, task.description, ...taskCategories].filter(Boolean).join(' ');
  const taskTokens = new Set(tokenizeForTaskMatching(taskText));

  const sharedObjectiveTokens = [...objectiveTokens].filter(token => taskTokens.has(token));
  if (sharedObjectiveTokens.length > 0) {
    const coverage = sharedObjectiveTokens.length / Math.max(1, objectiveTokens.size);
    score += Math.min(0.5, 0.18 + coverage * 0.42);
    reasons.push(`matched objective terms: ${sharedObjectiveTokens.slice(0, 6).join(', ')}`);
  }

  const taskCategoryTokens = new Set(taskCategories.flatMap(tokenizeForTaskMatching));
  const sharedCategoryTokens = [...categoryTokens].filter(token => taskCategoryTokens.has(token));
  if (sharedCategoryTokens.length > 0) {
    score += Math.min(0.25, 0.1 + sharedCategoryTokens.length * 0.05);
    reasons.push(`matched categories: ${sharedCategoryTokens.slice(0, 4).join(', ')}`);
  }

  if (task.status === 'active') {
    score += 0.12;
    reasons.push('task is active');
  } else if (task.status === 'paused') {
    score += 0.07;
    reasons.push('task is paused and can be resumed');
  } else if (task.status === 'draft') {
    score += 0.03;
    reasons.push('task is a draft');
  } else if (task.status === 'completed') {
    reasons.push('task is completed; use as scope guardrail, not a continuation target');
  }

  const ageMs = Date.now() - taskUpdatedAtMillis(task);
  if (Number.isFinite(ageMs) && ageMs >= 0) {
    const daysOld = ageMs / 86_400_000;
    if (daysOld <= 7) {
      score += 0.1;
      reasons.push('updated in the last week');
    } else if (daysOld <= 30) {
      score += 0.05;
      reasons.push('updated in the last month');
    }
  }

  if (score < 0.18) {
    return null;
  }

  return {
    taskId: task.id,
    ...(getTaskTicketIdForOutput(task) ? { ticketId: getTaskTicketIdForOutput(task) } : {}),
    ...(getTaskChatSessionIdForOutput(task)
      ? { chatSessionId: getTaskChatSessionIdForOutput(task) }
      : {}),
    ...(getTaskAgentIdForOutput(task) ? { agentId: getTaskAgentIdForOutput(task) } : {}),
    name: task.name || task.id,
    status: task.status,
    score: clampMatchScore(score),
    reasons,
    ...(parseOptionalNonEmptyString((task as Record<string, unknown>).updatedAt)
      ? { updatedAt: parseOptionalNonEmptyString((task as Record<string, unknown>).updatedAt) }
      : {}),
  };
};

const extractAgentIdFromToolResult = (value: unknown): string | undefined => {
  const record = readRecord(value);
  const meta = readRecord(record?._meta);
  return readNonEmptyString(meta?.agentId) ?? readNonEmptyString(meta?.agent_id);
};

const extractTaskRunAgentId = (run: unknown): string | undefined => {
  const runRecord = readRecord(run);
  const actionSnapshot = readRecord(runRecord?.actionSnapshot);
  const workflowContext = readRecord(actionSnapshot?.workflowContext);
  const nodes = readRecord(workflowContext?.nodes);
  if (nodes) {
    for (const nodeValue of Object.values(nodes)) {
      const metadata = readRecord(readRecord(nodeValue)?.metadata);
      const nodeAgentId =
        readNonEmptyString(metadata?.chatAgentId) ??
        readNonEmptyString(metadata?.agentId) ??
        readNonEmptyString(metadata?.agent_id);
      if (nodeAgentId) {
        return nodeAgentId;
      }
    }
  }

  const results = readRecord(workflowContext?.results);
  if (results) {
    for (const resultValue of Object.values(results)) {
      const resultAgentId = extractAgentIdFromToolResult(resultValue);
      if (resultAgentId) {
        return resultAgentId;
      }
    }
  }

  return undefined;
};

export class TaskTool extends BaseTool {
  constructor(
    private readonly taskService: TaskService,
    private readonly taskWebhookService: TaskWebhookService
  ) {
    super();
  }

  get id(): string {
    return 'p1_task';
  }

  get displayName(): string {
    return 'Task';
  }

  get description(): string {
    return 'Unified automation task management. Use action="continue" before creating overlapping complex work so existing unfinished task chats can receive follow-ups. Use create for new reusable tasks/automations only after continuation search is not a strong match. For multi-step work, create explicit subtasks with parentTaskId and blockedByTaskIds before delegating or running independent work so the Tasks page can track progress and dependencies. Actions: continue, create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, create_ephemeral_play_music_task, create_ephemeral_play_video_task, update, delete, clone, list, get, run, cancel, and webhook/socket config.';
  }

  get shortDescription(): string {
    return 'Create and manage reusable tasks';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const inputArgs = args as TaskToolArgs;
    const { action } = inputArgs;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: continue, create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, update, delete, clone, list, get, run'
      );
    }

    try {
      const storageManager = container.resolve(FileStorageManager);
      const workspaceScope = await resolveWorkspaceScope(storageManager, inputArgs, context);
      const inferredAgentWorkspaceId =
        workspaceScope.workspaceId || !context?.agentId
          ? undefined
          : await this.resolveContextAgentWorkspaceId(
              context.agentId,
              workspaceScope.defaultWorkspaceId
            );
      const scopedArgs: TaskToolArgs = {
        ...inputArgs,
        ...(workspaceScope.workspaceId || inferredAgentWorkspaceId
          ? { workspaceId: workspaceScope.workspaceId || inferredAgentWorkspaceId }
          : {}),
        ...(workspaceScope.defaultWorkspaceId
          ? { _defaultWorkspaceId: workspaceScope.defaultWorkspaceId }
          : {}),
        ...(context?.agentId ? { _contextAgentId: context.agentId } : {}),
      };
      const typedAction = action as TaskAction;

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'create':
          return await this.createTask(scopedArgs);
        case 'create_ephemeral_browser_link_task':
          return await this.createEphemeralBrowserLinkTask(scopedArgs);
        case 'create_ephemeral_native_link_task':
          return await this.createEphemeralNativeLinkTask(scopedArgs);
        case 'create_ephemeral_play_music_task':
          return await this.createEphemeralPlayMusicTask(scopedArgs);
        case 'create_ephemeral_play_video_task':
          return await this.createEphemeralPlayVideoTask(scopedArgs);
        case 'update':
          return await this.updateTask(scopedArgs);
        case 'delete':
          return await this.deleteTask(scopedArgs);
        case 'clone':
          return await this.cloneTask(scopedArgs);
        case 'continue':
          return await this.continueTask(scopedArgs, context);
        case 'list':
          return await this.listTasks(scopedArgs);
        case 'get':
          return await this.getTask(scopedArgs);
        case 'run':
          return await this.runTask(scopedArgs);
        case 'cancel':
          return await this.cancelTask(scopedArgs);
        case 'list_runs':
          return await this.listTaskRuns(scopedArgs);
        case 'get_run':
          return await this.getTaskRun(scopedArgs);
        case 'record_run':
          return await this.recordTaskRun(scopedArgs);
        case 'get_config':
          return await this.getWebhookConfig();
        case 'enable':
          return await this.enableWebhook(scopedArgs);
        case 'disable':
          return await this.disableWebhook(scopedArgs);
        case 'list_api_keys':
          return await this.listWebhookApiKeys();
        case 'create_api_key':
          return await this.createWebhookApiKey(scopedArgs);
        case 'rename_api_key':
          return await this.renameWebhookApiKey(scopedArgs);
        case 'delete_api_key':
          return await this.deleteWebhookApiKey(scopedArgs);
        default:
          // TypeScript will error here if any TaskAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute task ${action}: ${message}`);
    }
  }

  private async resolveContextAgentWorkspaceId(
    agentId: string,
    fallbackWorkspaceId?: string
  ): Promise<string | undefined> {
    const normalizedAgentId = parseOptionalNonEmptyString(agentId);
    if (!normalizedAgentId) {
      return fallbackWorkspaceId;
    }

    try {
      const agentManagementService = container.resolve(AgentManagementService);
      const agent = await agentManagementService.getAgent(normalizedAgentId, {
        skipProviderHydration: true,
      });
      return getAgentWorkspaceId(agent, fallbackWorkspaceId);
    } catch {
      return fallbackWorkspaceId;
    }
  }

  private async findContinuationCandidates(
    args: TaskToolArgs,
    objective: string,
    categories: string[],
    currentTaskId: string | undefined,
    maxCandidates: number
  ): Promise<TaskContinuationCandidate[]> {
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    const strictWorkspaceScope = shouldUseStrictWorkspaceScope(args);
    const tasks = await this.taskService.listTasks({
      ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
      ...(defaultWorkspaceId && !strictWorkspaceScope ? { defaultWorkspaceId } : {}),
      includeLatestRuns: false,
    });

    return tasks
      .filter(task =>
        isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
          strict: strictWorkspaceScope,
        })
      )
      .map(task =>
        scoreTaskContinuationCandidate(task, objective, categories, currentTaskId)
      )
      .filter((candidate): candidate is TaskContinuationCandidate => Boolean(candidate))
      .sort(
        (a, b) =>
          b.score - a.score || String(b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
      )
      .slice(0, maxCandidates);
  }

  private async findRelatedCompletedTasks(
    args: TaskToolArgs,
    objective: string,
    categories: string[],
    maxCandidates = 3
  ): Promise<TaskContinuationCandidate[]> {
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    const strictWorkspaceScope = shouldUseStrictWorkspaceScope(args);
    const tasks = await this.taskService.listTasks({
      ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
      ...(defaultWorkspaceId && !strictWorkspaceScope ? { defaultWorkspaceId } : {}),
      includeLatestRuns: false,
    });

    return tasks
      .filter(task => task.status === 'completed')
      .filter(task =>
        isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
          strict: strictWorkspaceScope,
        })
      )
      .map(task =>
        scoreTaskContinuationCandidate(task, objective, categories, undefined, {
          includeCompleted: true,
        })
      )
      .filter((candidate): candidate is TaskContinuationCandidate => Boolean(candidate))
      .sort(
        (a, b) =>
          b.score - a.score || String(b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
      )
      .slice(0, maxCandidates);
  }

  private formatScopeGuardrail(relatedCompletedTasks: TaskContinuationCandidate[]): string | undefined {
    if (relatedCompletedTasks.length === 0) {
      return undefined;
    }
    return (
      'Related completed work exists; use it as scope guardrail and avoid undoing or reworking it: ' +
      relatedCompletedTasks
        .map(task => `${task.ticketId || task.taskId} (${task.name})`)
        .join('; ')
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { name, description, categories, status, trigger, sequence } = args;

    if (!name) {
      return this.createErrorResult('name is required for creating a new task.');
    }

    const imageUrl = parseOptionalNonEmptyString(args.imageUrl);
    const sequenceWithPreview =
      imageUrl && sequence
        ? applyTaskPreviewImage(sequence, {
            imageUrl,
            titleFallback: String(name),
            subtitleFallback: description ? String(description) : undefined,
          })
        : sequence;

    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const workspaceSource = buildTaskWorkspaceSource(scopedWorkspaceId);
    const explicitSource = parseOptionalNonEmptyString(args.source);
    const normalizedCategories = Array.isArray(categories) ? categories.map(String) : [];
    const creationObjective = [name, description, ...normalizedCategories].filter(Boolean).join(' ');
    const continuationCandidates = await this.findContinuationCandidates(
      args,
      creationObjective,
      normalizedCategories,
      undefined,
      3
    );
    const relatedCompletedTasks = await this.findRelatedCompletedTasks(
      args,
      creationObjective,
      normalizedCategories,
      3
    );

    const payload: CreateTaskRequest = {
      name: String(name),
      description: description ? String(description) : undefined,
      categories: normalizedCategories.length > 0 ? normalizedCategories : undefined,
      ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
      source: workspaceSource || explicitSource,
      ...(typeof args.isSystemTask === 'boolean' ? { isSystemTask: args.isSystemTask } : {}),
      systemTaskKey: parseOptionalNonEmptyString(args.systemTaskKey),
      parentTaskId: parseOptionalNonEmptyString((args as Record<string, unknown>).parentTaskId),
      blockedByTaskIds: readStringList((args as Record<string, unknown>).blockedByTaskIds),
      priority: parseOptionalTaskPriority((args as Record<string, unknown>).priority),
      resolution: parseOptionalTaskResolution((args as Record<string, unknown>).resolution),
      resolutionNote: parseOptionalNonEmptyString((args as Record<string, unknown>).resolutionNote),
      status: status as TaskStatus | undefined,
      trigger: trigger as CreateTaskRequest['trigger'],
      sequence: sequenceWithPreview as CreateTaskRequest['sequence'],
    };

    const task = materializeTaskForOutput(await this.taskService.createTask(payload));
    const strongestExisting = continuationCandidates[0];
    const continuationGuidance =
      strongestExisting && strongestExisting.score >= 0.32
        ? `Existing unfinished work may already cover this: ${
            strongestExisting.ticketId || strongestExisting.taskId
          } (${strongestExisting.name}). Prefer p1_task continue or a follow-up to its chat before creating more overlapping tasks.`
        : undefined;
    const scopeGuidance = this.formatScopeGuardrail(relatedCompletedTasks);
    return this.createSuccessResult(
      {
        success: true,
        action: 'create',
        task,
        ...(continuationCandidates.length > 0
          ? { continuationCandidates, continuationGuidance }
          : {}),
        ...(relatedCompletedTasks.length > 0 ? { relatedCompletedTasks } : {}),
        ...(scopeGuidance ? { scopeGuidance } : {}),
      },
      `Task created (${task.status}): ${task.name} [${task.id}]${
        continuationGuidance ? `\n${continuationGuidance}` : ''
      }${scopeGuidance ? `\n${scopeGuidance}` : ''}`
    );
  }

  private async createEphemeralBrowserLinkTask(args: TaskToolArgs): Promise<CallToolResult> {
    return this.createEphemeralLinkTask(args, { openMode: 'browser-tool' });
  }

  private async createEphemeralNativeLinkTask(args: TaskToolArgs): Promise<CallToolResult> {
    return this.createEphemeralLinkTask(args, { openMode: 'native-browser' });
  }

  private async createEphemeralPlayMusicTask(args: TaskToolArgs): Promise<CallToolResult> {
    return this.createEphemeralPlaybackTask(args, { mediaType: 'music' });
  }

  private async createEphemeralPlayVideoTask(args: TaskToolArgs): Promise<CallToolResult> {
    return this.createEphemeralPlaybackTask(args, { mediaType: 'video' });
  }

  private resolveEphemeralExpiry(args: TaskToolArgs): string {
    const explicit = typeof args.expiresAt === 'string' ? args.expiresAt.trim() : '';
    if (explicit) {
      const parsed = Date.parse(explicit);
      if (Number.isFinite(parsed)) {
        return new Date(parsed).toISOString();
      }
      throw new Error('expiresAt must be a valid ISO date/time string.');
    }

    const rawMinutes =
      typeof args.expiresInMinutes === 'number'
        ? args.expiresInMinutes
        : typeof args.expiresInMinutes === 'string'
          ? Number(args.expiresInMinutes)
          : NaN;
    const safeMinutes =
      Number.isFinite(rawMinutes) && rawMinutes > 0
        ? Math.min(Math.floor(rawMinutes), 60 * 24 * 30)
        : 60 * 24;
    return new Date(Date.now() + safeMinutes * 60_000).toISOString();
  }

  private async createEphemeralLinkTask(
    args: TaskToolArgs,
    options: { openMode: 'browser-tool' | 'native-browser' }
  ): Promise<CallToolResult> {
    const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const workspaceSource = buildTaskWorkspaceSource(scopedWorkspaceId);
    const actionName =
      options.openMode === 'native-browser'
        ? 'create_ephemeral_native_link_task'
        : 'create_ephemeral_browser_link_task';

    if (!rawUrl) {
      return this.createErrorResult(`url is required for ${actionName}.`);
    }

    let normalizedUrl: string;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return this.createErrorResult('url must use http:// or https:// for link tasks.');
      }
      normalizedUrl = parsed.toString();
    } catch {
      return this.createErrorResult('url must be a valid absolute URL.');
    }

    const titleRaw = typeof args.title === 'string' ? args.title.trim() : '';
    const sourceRaw = typeof args.source === 'string' ? args.source.trim() : '';
    const descriptionRaw = typeof args.description === 'string' ? args.description.trim() : '';
    const imageUrlRaw = typeof args.imageUrl === 'string' ? args.imageUrl.trim() : '';
    const openNow = args.openNow === true;
    const topicRaw = typeof args.topic === 'string' ? args.topic.trim().toLowerCase() : '';
    const expiresAt = this.resolveEphemeralExpiry(args);
    const weatherLocation =
      parseOptionalNonEmptyString(args.weatherLocation) ??
      parseOptionalNonEmptyString(args.location) ??
      parseOptionalNonEmptyString(args.weatherQuery) ??
      parseOptionalNonEmptyString(args.query);
    const weatherCondition =
      parseOptionalNonEmptyString(args.weatherCondition) ??
      parseOptionalNonEmptyString(args.condition);
    const weatherTemperature =
      parseOptionalNonEmptyString(args.weatherTemperature) ??
      parseOptionalNonEmptyString(args.temperature);
    const weatherHigh = parseOptionalNonEmptyString(args.weatherHigh);
    const weatherLow = parseOptionalNonEmptyString(args.weatherLow);
    const weatherDate =
      parseOptionalNonEmptyString(args.weatherDate) ??
      parseOptionalNonEmptyString(args.dateLabel) ??
      'Today';
    const weatherSummary = parseOptionalNonEmptyString(args.weatherSummary);

    const hostname = (() => {
      try {
        return new URL(normalizedUrl).hostname.replace(/^www\./i, '');
      } catch {
        return 'link';
      }
    })();

    const isWeatherTask =
      topicRaw === 'weather' ||
      /weather/i.test(hostname) ||
      /weather/i.test(sourceRaw) ||
      /weather/i.test(normalizedUrl);
    const weatherPrimary = weatherSummary
      ? weatherSummary
      : [weatherTemperature, weatherCondition].filter(Boolean).join(', ');
    const weatherRange = [
      weatherHigh ? `H ${weatherHigh}` : '',
      weatherLow ? `L ${weatherLow}` : '',
    ]
      .filter(Boolean)
      .join(' / ');
    const weatherDetail = [weatherPrimary, weatherRange].filter(Boolean).join(' • ');
    const weatherLocationLabel = weatherLocation || 'Local';
    const weatherTitleFallback = weatherDetail
      ? `${weatherLocationLabel} ${weatherDate}: ${weatherDetail}`
      : `${weatherLocationLabel} ${weatherDate} Weather`;
    const weatherSubtitleFallback = weatherDetail
      ? `${weatherDate} • ${weatherDetail}`
      : `${weatherDate} weather details`;

    const name =
      titleRaw || (isWeatherTask ? truncateLabel(weatherTitleFallback, 96) : `Open ${hostname}`);
    const description =
      descriptionRaw || (isWeatherTask ? weatherSubtitleFallback : `Open ${normalizedUrl}`);
    const categories = [
      'ephemeral',
      options.openMode === 'native-browser' ? 'native-link' : 'browser-link',
      ...(topicRaw ? [topicRaw] : []),
      ...(sourceRaw ? [sourceRaw] : []),
    ];

    const task = materializeTaskForOutput(
      await this.taskService.createTask({
        name,
        description,
        categories,
        ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
        source: workspaceSource || sourceRaw,
        status: 'draft',
        trigger: [],
        sequence: {
          tool: {
            id: `open-link-${Date.now()}`,
            type: 'call-tool',
            label: 'Open browser link',
            description:
              options.openMode === 'native-browser'
                ? 'Open an ephemeral link in the native browser.'
                : 'Open an ephemeral browser link.',
            config: {
              toolId:
                options.openMode === 'native-browser' ? 'native_browser_open_url' : 'p1_browser',
              agentId: 'root-agent',
              arguments:
                options.openMode === 'native-browser'
                  ? {
                      url: normalizedUrl,
                    }
                  : {
                      action: 'navigate',
                      url: normalizedUrl,
                      openInBackground: false,
                      background: false,
                      active: true,
                    },
              metadata: {
                taskExecution: {
                  openWindowedChat: false,
                  autoApproveTools: true,
                },
                taskLifecycle: {
                  ephemeral: true,
                  expiresAt,
                },
                uiPreview: {
                  kind: 'article',
                  title: titleRaw || undefined,
                  subtitle:
                    descriptionRaw ||
                    (isWeatherTask ? weatherSubtitleFallback : sourceRaw) ||
                    undefined,
                  imageUrl: imageUrlRaw || undefined,
                  url: normalizedUrl,
                  source: sourceRaw || undefined,
                  topic: topicRaw || undefined,
                },
              },
            },
          },
        },
      })
    );

    let runId: string | undefined;
    if (openNow) {
      const scheduler = container.resolve(TaskSchedulerService);
      const runResult = await scheduler.runTaskNow(task.id, {
        triggerSource: 'manual',
      });
      runId = runResult.runId;
    }

    return this.createSuccessResult(
      {
        success: true,
        action: actionName,
        taskId: task.id,
        task,
        expiresAt,
        ...(runId ? { runId } : {}),
      },
      `Ephemeral link task created: ${task.name} [${task.id}]`
    );
  }

  private async createEphemeralPlaybackTask(
    args: TaskToolArgs,
    options: { mediaType: 'music' | 'video' }
  ): Promise<CallToolResult> {
    const actionName =
      options.mediaType === 'music'
        ? 'create_ephemeral_play_music_task'
        : 'create_ephemeral_play_video_task';
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const workspaceSource = buildTaskWorkspaceSource(scopedWorkspaceId);
    const rawUrl =
      parseOptionalNonEmptyString(args.url) ??
      (options.mediaType === 'music'
        ? parseOptionalNonEmptyString(args.spotifyTrackUrl)
        : undefined);
    const rawPath = parseOptionalNonEmptyString(args.path);

    if (!rawUrl && !rawPath) {
      return this.createErrorResult(`${actionName} requires either path or url.`);
    }

    let normalizedUrl: string | undefined;
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return this.createErrorResult(`${actionName} url must use http:// or https://.`);
        }
        normalizedUrl = parsed.toString();
      } catch {
        return this.createErrorResult(`${actionName} url must be a valid absolute URL.`);
      }
    }

    const titleRaw = parseOptionalNonEmptyString(args.title);
    const descriptionRaw = parseOptionalNonEmptyString(args.description);
    const imageUrlRaw = parseOptionalNonEmptyString(args.imageUrl);
    const sourceRaw = parseOptionalNonEmptyString(args.source);
    const topicRaw =
      parseOptionalNonEmptyString(args.topic)?.toLowerCase() ??
      (options.mediaType === 'music' ? 'music' : 'video');
    const openNow = args.openNow === true;
    const expiresAt = this.resolveEphemeralExpiry(args);
    const playbackPath = rawPath ?? '';

    const hostname = normalizedUrl
      ? (() => {
          try {
            return new URL(normalizedUrl).hostname.replace(/^www\./i, '');
          } catch {
            return options.mediaType;
          }
        })()
      : undefined;
    const fileName =
      playbackPath.split(/[\\/]/).filter(Boolean).pop() ?? `${options.mediaType}-file`;

    const name =
      titleRaw ||
      (normalizedUrl
        ? options.mediaType === 'music'
          ? `Play ${hostname || 'music'}`
          : `Watch ${hostname || 'video'}`
        : options.mediaType === 'music'
          ? `Play ${fileName}`
          : `Watch ${fileName}`);
    const description =
      descriptionRaw ||
      (normalizedUrl
        ? `Open ${normalizedUrl}`
        : options.mediaType === 'music'
          ? `Play local audio: ${playbackPath}`
          : `Play local video: ${playbackPath}`);

    const categories = [
      'ephemeral',
      'playback',
      options.mediaType,
      ...(normalizedUrl ? ['native-link'] : ['in-app-player']),
      ...(topicRaw ? [topicRaw] : []),
      ...(sourceRaw ? [sourceRaw] : []),
    ];

    const toolId = normalizedUrl ? 'native_browser_open_url' : 'p1_system';
    const toolArguments = normalizedUrl
      ? {
          url: normalizedUrl,
        }
      : {
          action: options.mediaType === 'music' ? 'play_audio' : 'play_video',
          path: playbackPath,
          copy_to_session: true,
          ...(options.mediaType === 'video' &&
          typeof args.subtitlePath === 'string' &&
          args.subtitlePath.trim().length > 0
            ? { subtitle_path: args.subtitlePath.trim() }
            : {}),
          ...(options.mediaType === 'video' &&
          Array.isArray(args.subtitlePaths) &&
          args.subtitlePaths.some(
            (value: unknown) => typeof value === 'string' && value.trim().length > 0
          )
            ? {
                subtitle_paths: args.subtitlePaths.filter(
                  (value: unknown): value is string =>
                    typeof value === 'string' && value.trim().length > 0
                ),
              }
            : {}),
        };

    const task = materializeTaskForOutput(
      await this.taskService.createTask({
        name: truncateLabel(name, 96),
        description,
        categories,
        ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
        source: workspaceSource || sourceRaw,
        status: 'draft',
        trigger: [],
        sequence: {
          tool: {
            id: `play-${options.mediaType}-${Date.now()}`,
            type: 'call-tool',
            label: options.mediaType === 'music' ? 'Play music' : 'Play video',
            description: normalizedUrl
              ? `Open ${options.mediaType} playback in the native browser.`
              : `Play ${options.mediaType} in the built-in media player.`,
            config: {
              toolId,
              agentId: 'root-agent',
              arguments: toolArguments,
              metadata: {
                taskExecution: {
                  openWindowedChat: false,
                  autoApproveTools: true,
                },
                taskLifecycle: {
                  ephemeral: true,
                  expiresAt,
                },
                uiPreview: {
                  kind: options.mediaType === 'music' ? 'music' : 'video',
                  title: titleRaw || undefined,
                  subtitle: descriptionRaw || sourceRaw || undefined,
                  imageUrl: imageUrlRaw || undefined,
                  ...(normalizedUrl ? { url: normalizedUrl } : {}),
                  ...(playbackPath ? { path: playbackPath } : {}),
                  source: sourceRaw || undefined,
                  topic: topicRaw || undefined,
                  mediaType: options.mediaType,
                },
              },
            },
          },
        },
      })
    );

    let runId: string | undefined;
    if (openNow) {
      const scheduler = container.resolve(TaskSchedulerService);
      const runResult = await scheduler.runTaskNow(task.id, {
        triggerSource: 'manual',
      });
      runId = runResult.runId;
    }

    return this.createSuccessResult(
      {
        success: true,
        action: actionName,
        taskId: task.id,
        task,
        expiresAt,
        ...(runId ? { runId } : {}),
      },
      `Ephemeral playback task created: ${task.name} [${task.id}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId, ...updates } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for update action');
    }

    const existingTask = await this.taskService.getTask(taskId);
    if (!existingTask) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (
      !isTaskAccessibleForWorkspaceScope(existingTask, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    // Filter out action from updates
    const { action: _, ...cleanUpdates } = updates;

    const updateRequest: UpdateTaskRequest = {};
    if (cleanUpdates.name !== undefined) updateRequest.name = String(cleanUpdates.name);
    if (cleanUpdates.description !== undefined)
      updateRequest.description = String(cleanUpdates.description);
    if (Array.isArray(cleanUpdates.categories))
      updateRequest.categories = cleanUpdates.categories.map(String);
    if (cleanUpdates.source !== undefined)
      updateRequest.source = parseOptionalNonEmptyString(cleanUpdates.source);
    if (typeof cleanUpdates.isSystemTask === 'boolean')
      updateRequest.isSystemTask = cleanUpdates.isSystemTask;
    if (cleanUpdates.systemTaskKey !== undefined)
      updateRequest.systemTaskKey = parseOptionalNonEmptyString(cleanUpdates.systemTaskKey);
    if ((cleanUpdates as Record<string, unknown>).parentTaskId !== undefined)
      (updateRequest as Record<string, unknown>).parentTaskId = parseOptionalNonEmptyString(
        (cleanUpdates as Record<string, unknown>).parentTaskId
      );
    if ((cleanUpdates as Record<string, unknown>).blockedByTaskIds !== undefined)
      (updateRequest as Record<string, unknown>).blockedByTaskIds = readStringList(
        (cleanUpdates as Record<string, unknown>).blockedByTaskIds
      );
    if (cleanUpdates.status !== undefined) updateRequest.status = cleanUpdates.status as TaskStatus;
    if ((cleanUpdates as Record<string, unknown>).priority !== undefined)
      (updateRequest as Record<string, unknown>).priority =
        (cleanUpdates as Record<string, unknown>).priority === null
          ? null
          : parseOptionalTaskPriority((cleanUpdates as Record<string, unknown>).priority);
    if ((cleanUpdates as Record<string, unknown>).resolution !== undefined)
      (updateRequest as Record<string, unknown>).resolution =
        (cleanUpdates as Record<string, unknown>).resolution === null
          ? null
          : parseOptionalTaskResolution((cleanUpdates as Record<string, unknown>).resolution);
    if ((cleanUpdates as Record<string, unknown>).resolutionNote !== undefined)
      (updateRequest as Record<string, unknown>).resolutionNote =
        (cleanUpdates as Record<string, unknown>).resolutionNote === null
          ? null
          : parseOptionalNonEmptyString((cleanUpdates as Record<string, unknown>).resolutionNote);
    if (cleanUpdates.trigger !== undefined) {
      updateRequest.trigger = cleanUpdates.trigger as UpdateTaskRequest['trigger'];
    }
    if (cleanUpdates.sequence !== undefined) updateRequest.sequence = cleanUpdates.sequence;
    if (Object.prototype.hasOwnProperty.call(cleanUpdates, 'imageUrl')) {
      const imageUrl = parseOptionalNonEmptyString(cleanUpdates.imageUrl);
      const sourceSequence =
        cleanUpdates.sequence !== undefined ? cleanUpdates.sequence : existingTask.sequence;
      if (sourceSequence) {
        updateRequest.sequence = imageUrl
          ? (applyTaskPreviewImage(sourceSequence, {
              imageUrl,
              titleFallback:
                cleanUpdates.name !== undefined ? String(cleanUpdates.name) : existingTask.name,
              subtitleFallback:
                cleanUpdates.description !== undefined
                  ? String(cleanUpdates.description)
                  : existingTask.description,
            }) as UpdateTaskRequest['sequence'])
          : (clearTaskPreviewImage(sourceSequence) as UpdateTaskRequest['sequence']);
      }
    }
    if (cleanUpdates.nextRunAt !== undefined) {
      updateRequest.nextRunAt =
        cleanUpdates.nextRunAt === null ? null : String(cleanUpdates.nextRunAt);
    }

    if (Object.keys(updateRequest).length === 0) {
      return this.createErrorResult('Provide at least one field to update.');
    }

    const task = materializeTaskForOutput(await this.taskService.updateTask(taskId, updateRequest));
    return this.createSuccessResult(
      { success: true, action: 'update', task },
      `Task updated (${task.status}): ${task.name} [${task.id}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // DELETE
  // ─────────────────────────────────────────────────────────────

  private async deleteTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for delete action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    await this.taskService.deleteTask(taskId);
    return this.createSuccessResult(
      { success: true, action: 'delete', taskId },
      `Task deleted: ${task.name || taskId}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { cloneFrom, ...overrides } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourceTask = await this.taskService.getTask(cloneFrom);
    if (!sourceTask) {
      return this.createErrorResult(`Source task not found: ${cloneFrom}`);
    }
    if (
      !isTaskAccessibleForWorkspaceScope(sourceTask, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Source task not found: ${cloneFrom}`);
    }

    // Filter out action from overrides
    const { action: _, ...cleanOverrides } = overrides;

    const mergedConfig = deepMergeWithNull(
      {
        name: sourceTask.name,
        description: sourceTask.description,
        categories: sourceTask.categories,
        status: sourceTask.status,
        parentTaskId: (sourceTask as Record<string, unknown>).parentTaskId,
        blockedByTaskIds: (sourceTask as Record<string, unknown>).blockedByTaskIds,
        trigger: sourceTask.trigger,
        sequence: sourceTask.sequence,
      },
      {
        ...cleanOverrides,
        name: cleanOverrides.name ?? `${sourceTask.name} (Copy)`,
      }
    );

    const payload: CreateTaskRequest = {
      name: String(mergedConfig.name),
      description: mergedConfig.description ? String(mergedConfig.description) : undefined,
      categories: Array.isArray(mergedConfig.categories)
        ? mergedConfig.categories.map(String)
        : undefined,
      ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
      source:
        buildTaskWorkspaceSource(scopedWorkspaceId) ||
        parseOptionalNonEmptyString(cleanOverrides.source) ||
        parseOptionalNonEmptyString(sourceTask.source),
      parentTaskId: parseOptionalNonEmptyString(
        (mergedConfig as Record<string, unknown>).parentTaskId
      ),
      blockedByTaskIds: readStringList((mergedConfig as Record<string, unknown>).blockedByTaskIds),
      status: (cleanOverrides.status ?? sourceTask.status) as TaskStatus | undefined,
      trigger: mergedConfig.trigger,
      sequence: mergedConfig.sequence,
    };

    const task = materializeTaskForOutput(await this.taskService.createTask(payload));
    return this.createSuccessResult(
      { success: true, action: 'clone', task, clonedFrom: cloneFrom },
      `Task cloned (${task.status}): ${task.name} [${task.id}]\nCloned from: ${sourceTask.name} [${cloneFrom}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CONTINUE
  // ─────────────────────────────────────────────────────────────

  private async continueTask(
    args: TaskToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const objective = parseOptionalNonEmptyString((args as Record<string, unknown>).objective);
    if (!objective) {
      return this.createErrorResult('objective is required for continue action');
    }

    const followUpMessage =
      parseOptionalNonEmptyString((args as Record<string, unknown>).message) ?? objective;
    const categories = readStringList((args as Record<string, unknown>).categories) ?? [];
    const currentTaskId = parseOptionalNonEmptyString(
      (args as Record<string, unknown>).currentTaskId
    );
    const sendFollowUp = (args as Record<string, unknown>).sendFollowUp !== false;
    const focus = (args as Record<string, unknown>).focus === true;
    const rawMaxCandidates = (args as Record<string, unknown>).maxCandidates;
    const maxCandidates =
      typeof rawMaxCandidates === 'number' && Number.isInteger(rawMaxCandidates)
        ? Math.max(1, Math.min(10, rawMaxCandidates))
        : 5;

    const candidates = await this.findContinuationCandidates(
      args,
      objective,
      categories,
      currentTaskId,
      maxCandidates
    );
    const relatedCompletedTasks = await this.findRelatedCompletedTasks(
      args,
      objective,
      categories,
      3
    );
    const scopeGuidance = this.formatScopeGuardrail(relatedCompletedTasks);

    const top = candidates[0];
    const second = candidates[1];
    let decision: 'continued' | 'create_new' | 'needs_review' = 'create_new';
    let rationale = 'No sufficiently similar unfinished task was found.';
    let followUpQueued = false;
    let followUpResult: CallToolResult | null = null;

    if (top) {
      const exactCurrentTaskMatch =
        currentTaskId &&
        [top.taskId, top.ticketId, top.chatSessionId].filter(Boolean).includes(currentTaskId);
      const scoreGap = top.score - (second?.score ?? 0);
      if (exactCurrentTaskMatch || (top.score >= 0.55 && scoreGap >= 0.12)) {
        decision = 'continued';
        rationale = `Continue ${top.ticketId || top.taskId}; it is the strongest unfinished match.`;
      } else if (top.score >= 0.32) {
        decision = 'needs_review';
        rationale =
          second && top.score - second.score < 0.12
            ? 'Multiple unfinished tasks plausibly match this objective.'
            : 'A possible unfinished match exists, but the score is not strong enough to auto-select.';
      }
    }

    if (decision === 'continued' && sendFollowUp && top?.chatSessionId && top.agentId) {
      const toolsProvider = container.resolve(ToolsProviderService);
      followUpResult = await toolsProvider.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          agent_id: top.agentId,
          session_id: top.chatSessionId,
          message: followUpMessage,
          completion_mode: 'queued',
          focus,
        },
        {
          ...context,
          id: context?.id ?? `task-continue-${top.taskId}`,
          agentId: context?.agentId ?? top.agentId,
          sessionId: context?.sessionId ?? top.chatSessionId,
        }
      );
      followUpQueued = followUpResult.isError !== true;
      if (!followUpQueued) {
        rationale = `Matched ${top.ticketId || top.taskId}, but the follow-up could not be queued.`;
      }
    } else if (decision === 'continued' && sendFollowUp && top && !top.chatSessionId) {
      rationale = `Matched ${top.ticketId || top.taskId}, but it has no chat session to receive a follow-up.`;
    } else if (decision === 'continued' && sendFollowUp && top && !top.agentId) {
      rationale = `Matched ${top.ticketId || top.taskId}, but its owning agent could not be determined.`;
    }

    return this.createSuccessResult(
      {
        success: true,
        action: 'continue',
        decision,
        ...(decision === 'continued' && top
          ? {
              selectedTaskId: top.taskId,
              ...(top.ticketId ? { selectedTicketId: top.ticketId } : {}),
              ...(top.chatSessionId ? { selectedChatSessionId: top.chatSessionId } : {}),
            }
          : {}),
        followUpQueued,
        candidates,
        rationale,
        ...(relatedCompletedTasks.length > 0 ? { relatedCompletedTasks } : {}),
        ...(scopeGuidance ? { scopeGuidance } : {}),
        ...(followUpResult?._meta ? { followUp: followUpResult._meta } : {}),
      },
      `${this.formatContinuationSummary(decision, candidates, rationale)}${
        scopeGuidance ? `\n${scopeGuidance}` : ''
      }`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST
  // ─────────────────────────────────────────────────────────────

  private async listTasks(args: TaskToolArgs): Promise<CallToolResult> {
    const statusFilter = args.status as TaskStatus | undefined;
    const search = typeof args.search === 'string' ? args.search.toLowerCase().trim() : '';

    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    const strictWorkspaceScope = shouldUseStrictWorkspaceScope(args);
    const fastList = shouldUseFastTaskList(args);
    const tasks = await this.taskService.listTasks({
      ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
      ...(defaultWorkspaceId && !strictWorkspaceScope ? { defaultWorkspaceId } : {}),
      ...(fastList ? { includeLatestRuns: false } : {}),
    });
    const filtered = tasks.filter(task => {
      if (
        !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
          strict: strictWorkspaceScope,
        })
      ) {
        return false;
      }
      const matchesStatus = statusFilter ? task.status === statusFilter : true;
      if (!matchesStatus) return false;
      if (!search) return true;
      return (
        (task.name || '').toLowerCase().includes(search) ||
        (task.description || '').toLowerCase().includes(search)
      );
    });

    const enriched = scopedWorkspaceId && !fastList
      ? await enrichTasksWithRecentPreviews(filtered, {
          chatHistoryService: container.resolve(ChatHistoryService),
          workspaceId: scopedWorkspaceId,
          agentId:
            parseOptionalNonEmptyString(args._contextAgentId) ??
            parseOptionalNonEmptyString((args as Record<string, unknown>).agentId),
        })
      : filtered;

    return this.createSuccessResult(
      { success: true, action: 'list', tasks: materializeTasksForOutput(enriched) },
      this.formatListSummary(enriched)
    );
  }

  // ─────────────────────────────────────────────────────────────
  // GET
  // ─────────────────────────────────────────────────────────────

  private async getTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for get action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    return this.createSuccessResult(
      { success: true, action: 'get', task: materializeTaskForOutput(task) },
      this.formatTaskSummary(task)
    );
  }

  // ─────────────────────────────────────────────────────────────
  // RUN
  // ─────────────────────────────────────────────────────────────

  private async runTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;
    const requestedAutoApproveTools =
      typeof (args as Record<string, unknown>).autoApproveTools === 'boolean'
        ? ((args as Record<string, unknown>).autoApproveTools as boolean)
        : undefined;

    if (!taskId) {
      return this.createErrorResult('taskId is required for run action');
    }

    const task = await this.taskService.getTask(taskId);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    if (
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const autoApproveTools =
      typeof requestedAutoApproveTools === 'boolean'
        ? requestedAutoApproveTools
        : resolveTaskAutoApproveDefault(task);

    const scheduler = container.resolve(TaskSchedulerService);
    const triggerSource = args.triggerSource === 'scenario' ? 'scenario' : 'manual';

    const topLevelSessionId =
      typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : undefined;
    const shouldInheritTopLevelSessionId = !isExplicitCreateChatTask(task);
    const topLevelProvider =
      typeof args.provider === 'string' && args.provider.trim().length > 0
        ? args.provider.trim()
        : undefined;

    const baseToolArguments =
      args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? (args.arguments as Record<string, unknown>)
        : undefined;
    const runtimeParameters =
      args.parameters && typeof args.parameters === 'object' && !Array.isArray(args.parameters)
        ? (args.parameters as Record<string, unknown>)
        : undefined;
    const toolArguments = {
      ...(baseToolArguments ?? {}),
      ...(topLevelProvider ? { provider: topLevelProvider } : {}),
    };
    const executionContext =
      args.executionContext &&
      typeof args.executionContext === 'object' &&
      !Array.isArray(args.executionContext)
        ? (args.executionContext as Record<string, unknown>)
        : undefined;

    const runtime = {
      ...(runtimeParameters ? { parameters: runtimeParameters } : {}),
      ...(toolArguments ? { toolArguments } : {}),
      taskExecution: {
        autoApproveTools,
      },
      toolExecutionContext: {
        ...(typeof executionContext?.sessionId === 'string'
          ? { sessionId: executionContext.sessionId }
          : {}),
        ...(typeof executionContext?.publicApiAccessToken === 'string' &&
        executionContext.publicApiAccessToken.trim().length > 0
          ? { publicApiAccessToken: executionContext.publicApiAccessToken.trim() }
          : {}),
        ...(typeof executionContext?.userHidden === 'boolean'
          ? { userHidden: executionContext.userHidden }
          : {}),
        ...(typeof executionContext?.hiddenFromConversation === 'boolean'
          ? { hiddenFromConversation: executionContext.hiddenFromConversation }
          : {}),
        ...(typeof executionContext?.suppressDesktopFocus === 'boolean'
          ? { suppressDesktopFocus: executionContext.suppressDesktopFocus }
          : {}),
        ...(topLevelSessionId && shouldInheritTopLevelSessionId ? { sessionId: topLevelSessionId } : {}),
      },
    };

    const hasToolArguments = Object.keys(toolArguments).length > 0;
    const hasRuntimeContext = Object.keys(runtime.toolExecutionContext).length > 0;
    const hasTaskExecutionOverride = true;

    const runResult = await scheduler.runTaskNow(task.id, {
      triggerSource,
      ...(args.eventPayload !== undefined || args.eventType !== undefined
        ? {
            triggerEvent: {
              eventType: typeof args.eventType === 'string' ? args.eventType : undefined,
              payload: args.eventPayload,
            },
          }
        : {}),
      ...(hasToolArguments || hasRuntimeContext || hasTaskExecutionOverride
        ? {
            runtime: {
              ...(hasToolArguments ? { toolArguments } : {}),
              ...(hasTaskExecutionOverride ? { taskExecution: runtime.taskExecution } : {}),
              ...(hasRuntimeContext ? { toolExecutionContext: runtime.toolExecutionContext } : {}),
            },
          }
        : {}),
    });

    const taskAgentId = runResult.agentId ?? getConfiguredTaskAgentId(task);

    return this.createSuccessResult({
      success: true,
      action: 'run',
      taskId: task.id,
      runId: runResult.runId,
      ...(runResult.sessionId ? { sessionId: runResult.sessionId } : {}),
      ...(taskAgentId ? { agentId: taskAgentId } : {}),
    });
  }

  // ─────────────────────────────────────────────────────────────
  // CANCEL
  // ─────────────────────────────────────────────────────────────

  private async cancelTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for cancel action');
    }

    const task = await this.taskService.getTask(taskId);
    if (
      !task ||
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const scheduler = container.resolve(TaskSchedulerService);
    const cancelled = scheduler.requestCancel(taskId);

    return this.createSuccessResult({
      success: true,
      action: 'cancel',
      taskId,
      cancelled,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RUNS
  // ─────────────────────────────────────────────────────────────

  private async listTaskRuns(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for list_runs action');
    }

    const task = await this.taskService.getTask(taskId);
    if (
      !task ||
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const runs = await this.taskService.getTaskRunList(task.id);
    const taskAgentId = getConfiguredTaskAgentId(task);
    const runItems = Array.isArray(runs) ? runs : (runs.runs ?? []);
    return this.createSuccessResult({
      success: true,
      action: 'list_runs',
      taskId,
      ...(taskAgentId ? { agentId: taskAgentId } : {}),
      runs: runItems.map(run => {
        const runAgentId = extractTaskRunAgentId(run) ?? taskAgentId;
        return {
          ...run,
          ...(runAgentId ? { agentId: runAgentId } : {}),
        };
      }),
    });
  }

  private async getTaskRun(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId, runId } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for get_run action');
    }
    if (!runId) {
      return this.createErrorResult('runId is required for get_run action');
    }

    const task = await this.taskService.getTask(taskId);
    if (
      !task ||
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const run = await this.taskService.getTaskRunDetail(task.id, runId);
    if (!run) {
      return this.createErrorResult(`Task run not found: ${taskId}/${runId}`);
    }
    const runAgentId = extractTaskRunAgentId(run) ?? getConfiguredTaskAgentId(task);

    return this.createSuccessResult({
      success: true,
      action: 'get_run',
      taskId,
      ...(runAgentId ? { agentId: runAgentId } : {}),
      run,
    });
  }

  private async recordTaskRun(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId, run } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);

    if (!taskId) {
      return this.createErrorResult('taskId is required for record_run action');
    }
    if (!run || typeof run !== 'object') {
      return this.createErrorResult('run payload is required for record_run action');
    }

    const payload = run as Partial<TaskRunDetail> & { status: TaskRunDetail['status'] };
    if (!payload.status) {
      return this.createErrorResult('run.status is required for record_run action');
    }

    const task = await this.taskService.getTask(taskId);
    if (
      !task ||
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
        strict: shouldUseStrictWorkspaceScope(args),
      })
    ) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const recorded = await this.taskService.recordTaskRun(taskId, payload);
    return this.createSuccessResult({
      success: true,
      action: 'record_run',
      taskId,
      run: recorded,
    });
  }

  private async getWebhookConfig(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.getConfig();
    const slackSocketMode = await this.taskWebhookService.getSlackSocketModeStatus();
    return this.createSuccessResult({ success: true, ...config, slackSocketMode });
  }

  private async enableWebhook(args: TaskToolArgs): Promise<CallToolResult> {
    if (this.isSlackSocketModeAction(args)) {
      const status = await this.taskWebhookService.upsertSlackSocketModeConfig({
        enabled: this.resolveSlackSocketModeEnabled(args, true),
        appToken: parseOptionalNonEmptyString(args.slackAppToken),
        botToken: parseOptionalNonEmptyString(args.slackBotToken),
      });
      await this.reloadSlackSocketModeBridge();
      return this.createSuccessResult({
        success: true,
        mode: 'slack_socket_mode',
        slackSocketMode: status,
      });
    }

    const config = await this.taskWebhookService.enable();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async disableWebhook(args: TaskToolArgs): Promise<CallToolResult> {
    if (this.isSlackSocketModeAction(args)) {
      const status = await this.taskWebhookService.disableSlackSocketMode();
      await this.reloadSlackSocketModeBridge();
      return this.createSuccessResult({
        success: true,
        mode: 'slack_socket_mode',
        slackSocketMode: status,
      });
    }

    const config = await this.taskWebhookService.disable();
    return this.createSuccessResult({ success: true, ...config });
  }

  private async listWebhookApiKeys(): Promise<CallToolResult> {
    const keys = await this.taskWebhookService.listApiKeys();
    return this.createSuccessResult({ success: true, keys });
  }

  private async createWebhookApiKey(args: TaskToolArgs): Promise<CallToolResult> {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name) {
      return this.createErrorResult('name is required to create an API key');
    }
    const key = await this.taskWebhookService.createApiKey(name);
    return this.createSuccessResult({ success: true, key });
  }

  private async renameWebhookApiKey(args: TaskToolArgs): Promise<CallToolResult> {
    const rawKeyId = (args as Record<string, unknown>).keyId;
    const keyId = typeof rawKeyId === 'string' ? rawKeyId.trim() : '';
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!keyId) {
      return this.createErrorResult('keyId is required to rename an API key');
    }
    if (!name) {
      return this.createErrorResult('name is required to rename an API key');
    }
    const key = await this.taskWebhookService.renameApiKey(keyId, name);
    return this.createSuccessResult({ success: true, key });
  }

  private async deleteWebhookApiKey(args: TaskToolArgs): Promise<CallToolResult> {
    const rawKeyId = (args as Record<string, unknown>).keyId;
    const keyId = typeof rawKeyId === 'string' ? rawKeyId.trim() : '';
    if (!keyId) {
      return this.createErrorResult('keyId is required to delete an API key');
    }
    const deleted = await this.taskWebhookService.deleteApiKey(keyId);
    return this.createSuccessResult({ success: true, deleted });
  }

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  private formatListSummary(tasks: Task[]): string {
    if (tasks.length === 0) {
      return 'No tasks matched the requested filters.';
    }

    const describeSchedule = (triggers?: Record<string, any>[]) => {
      const timeTrigger = Array.isArray(triggers)
        ? triggers.find(trigger => trigger?.type === 'time')
        : null;
      if (timeTrigger?.timeOfDay) {
        return `${timeTrigger.frequency || 'once'} @ ${timeTrigger.timeOfDay}`;
      }
      if (timeTrigger?.frequency) {
        return timeTrigger.frequency;
      }
      if (Array.isArray(triggers) && triggers.length > 0) {
        return triggers[0]?.type || 'custom trigger';
      }
      return 'custom trigger';
    };

    const lines = tasks.map(task => {
      const schedule = describeSchedule(task.trigger as Record<string, any>[]);
      return `- ${task.name || 'Untitled task'} (${task.status}) - ${schedule} [${task.id}]`;
    });

    return ['Tasks found:', ...lines].join('\n');
  }

  private formatTaskSummary(task: Task): string {
    const timeTrigger = Array.isArray(task.trigger)
      ? (task.trigger.find(trigger => trigger?.type === 'time') as Record<string, any> | undefined)
      : undefined;
    const schedule = timeTrigger?.timeOfDay
      ? `${timeTrigger.frequency || 'once'} @ ${timeTrigger.timeOfDay} ${timeTrigger.timezone || 'UTC'}`
      : timeTrigger?.frequency || 'custom trigger';

    return [
      `Task: ${task.name || task.id} (${task.status})`,
      task.description ? `Description: ${task.description}` : undefined,
      `Schedule: ${schedule}`,
      `Next run: ${task.nextRunAt || 'unscheduled'}`,
      `Categories: ${(task.categories || []).join(', ') || 'none'}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private formatContinuationSummary(
    decision: TaskContinuationDecision,
    candidates: TaskContinuationCandidate[],
    rationale: string
  ): string {
    const lines = [
      `Task continuation decision: ${decision}`,
      `Rationale: ${rationale}`,
    ];
    if (candidates.length > 0) {
      lines.push('Candidates:');
      for (const candidate of candidates) {
        lines.push(
          `- ${candidate.ticketId || candidate.taskId}: ${candidate.name} (${candidate.status}, score ${candidate.score})`
        );
      }
    }
    return lines.join('\n');
  }

  private isSlackSocketModeAction(args: TaskToolArgs): boolean {
    const mode = parseOptionalNonEmptyString(args.mode)?.toLowerCase();
    return (
      mode === 'slack_socket_mode' ||
      mode === 'socket_mode' ||
      args.slackSocketMode === true ||
      parseOptionalNonEmptyString(args.slackAppToken) !== undefined ||
      parseOptionalNonEmptyString(args.slackBotToken) !== undefined
    );
  }

  private resolveSlackSocketModeEnabled(args: TaskToolArgs, fallback: boolean): boolean {
    if (typeof args.slackSocketModeEnabled === 'boolean') {
      return args.slackSocketModeEnabled;
    }
    if (typeof args.slackSocketMode === 'boolean') {
      return args.slackSocketMode;
    }
    return fallback;
  }

  private async reloadSlackSocketModeBridge(): Promise<void> {
    try {
      const service = container.resolve(TaskSlackSocketModeService);
      await service.reload();
    } catch (error) {
      console.warn('[TaskTool] Failed to reload Slack Socket Mode bridge:', error);
    }
  }
}
