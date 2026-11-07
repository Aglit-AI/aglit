import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { CustomerGuestConsolePrincipal } from '../../../../sdk/customer-guest-console-principal';
import { omitRetiredWorkspaceSelectors } from './workspace-scope';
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
 * - get_active_count: Count task runs currently starting or running and return queue guidance
 */

import { buildTaskMessagePresentation } from '@aglit-ai/runtime-api/node/conversations/task-message-presentation';
import {
  CallToolResult,
  buildTaskChatRouteLink,
  CreateTaskRequest,
  P1TaskInput,
  P1TaskGetRunOutput,
  buildRemoteBrowserRoutePath,
  Task,
  TaskStatus,
  UpdateTaskRequest,
} from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import { isEmployeePeerCoordinationAction } from '@aglit-ai/types/employee-task-delegation';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { container } from 'tsyringe';

import { PathManager } from '../../../../../utils/path-manager';
import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { ChatHistoryService, readSessionConfig } from '../../../../chat/chat-history-service';
import {
  getAutomaticProviderCapacity,
  hasProviderInvocationOwnerForSession,
} from '../../../../chat/chat-orchestrator-service';
import { getEmployeeCoordinationAuthor } from '../../../../chat/delegated-task-author';
import { compactDirectorSummary } from '../../../../chat/director-speak-sanitizer';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveTaskContinuationSender } from '../../../../chat/task-continuation-sender';
import { resolveMessageOrigin } from '../../../../chat/message-origin-runtime';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { delegatedTaskExecution } from '../../../../devices/canonical-employee-task';
import { assertEmployeeTaskBinding } from '../../../../devices/employee-task-binding';
import { executeEmployeeTaskOperation } from '../../../../devices/employee-task-dispatch';
import { SystemSettingsService } from '../../../../system-settings-service';
import { DurableTaskRuntimeStore } from '../../../../../runtime/desktop-task-runtime';
import { AideControllerService } from '../../../../task/aide-controller-service';
import { readAideRunEvidence } from '../../../../task/aide-run-evidence';
import { withResolvedTaskChatTarget } from '../../../../task/task-chat-target';
import { getTaskDefinitionEmployeeId } from '../../../../task/task-definition-contract';
import {
  TaskEmailRelayService,
  matchesInboundEmailTrigger,
} from '../../../../task/task-email-relay-service';
import {
  type TaskImageAttachment,
  resolveTaskImageAttachments,
} from '../../../../task/task-image-context';
import { getOrCreateTaskIntroSession } from '../../../../task/task-intro-session';
import { compactTasksForList, summarizeTaskForNavigation } from '../../../../task/task-list-output';
import { createTaskProjectResolver } from '../../../../task/task-project-reference';
import { readTaskRunActivity } from '../../../../task/task-run-activity';
import {
  TaskSchedulerService,
  getConfiguredTaskEmployeeId,
} from '../../../../task/task-scheduler-service';
import { TaskService } from '../../../../task/task-service';
import { handleTaskApprovalAction } from '../../../../task/task-approval-runtime';
import { TASK_APPROVAL_ACTIONS } from '../../../../task/task-approval-oversight';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import { TaskWebhookService } from '../../../../task/task-webhook-service';
import { recordProjectProgress } from '../../../../task/canonical-work-progress';
import { attentionCursor, readAttentionCursor, projectTaskAttention, type AttentionSessionState } from '../../../../task/task-attention';
import { getAppBaseUrl } from '../../../../../config/remote-config';
import {
  getManagedWorkspaceAgent,
  getManagedWorkspaceDeviceAssignments,
  resolveManagedWorkspacePrimaryEmployeeId,
} from '../../../../workspace/workspace-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ToolsProviderService } from '../../../tools-provider-service';
import { BaseTool } from '../../base-tool';
import {
  MANAGER_ROUTED_TASK_ACTIONS,
  authorizeTaskAction,
  isTaskPauseAction,
  isTeamTaskDependency,
  taskActionIdentifier,
} from './task-action-authorization';
import {
  getAgentWorkspaceId,
  isTaskAccessibleForWorkspaceScope,
  requireConfiguredTeamId,
  resolveWorkspaceScope,
} from './workspace-scope';

type FlattenGeneratedInput<T> = {
  [K in T extends unknown ? keyof T : never]?: T extends { [P in K]?: infer V } ? V : never;
};

type TaskAction = P1TaskInput['action'];

type TaskToolRuntimeArgs = {
  // Injected routing/handoff state, deliberately absent from the public p1_task input schema.
  workspaceId?: string;
  delegation_message?: string;
  estimated_duration_minutes?: number;
  rangeStartMs?: number;
  rangeEndMs?: number;
  rangeLabel?: string;
  default_workspace_id?: string;
  strict_workspace_scope?: boolean;
  prioritize_actionable?: boolean;
  include_cycleless?: boolean;
};

type TaskToolArgs = FlattenGeneratedInput<P1TaskInput> &
  TaskToolRuntimeArgs & {
    autoApproveTools?: boolean;
    _nativeConsoleAuthority?: CustomerGuestConsolePrincipal;
    _contextEmployeeId?: string;
    _contextSessionId?: string;
    _publicApiAccessToken?: string;
    _employeeTaskDelegation?: EmployeeTaskDelegation;
  };

const AGLIT_AGLE_EMPLOYEE_ID = 'aglit-agle-agent';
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

export const readTaskScopedIdentifier = (
  args: Record<string, unknown>,
  canonicalKey: 'task_id' | 'session_id' | 'run_id',
  legacyKey: 'taskId' | 'sessionId' | 'runId'
): string | undefined =>
  parseOptionalNonEmptyString(args[canonicalKey]) ?? parseOptionalNonEmptyString(args[legacyKey]);
const readToolResultText = (value: unknown, depth = 0): string | undefined => {
  if (depth > 8) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = readToolResultText(item, depth + 1);
      if (nested) return nested;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key of [
    'finalMessage',
    'lastAssistantMessage',
    'responseText',
    'response',
    'result',
    'message',
    'text',
    'content',
    'data',
  ]) {
    const nested = readToolResultText(record[key], depth + 1);
    if (nested) return nested;
  }
  return undefined;
};
const truncateTaskEvidence = (value: unknown, maxLength = 280): string | undefined => {
  const text = parseOptionalNonEmptyString(value);
  if (!text) return undefined;
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trim()}…` : text;
};
const isTaskQualityReviewText = (value: string | undefined): value is string =>
  !!value &&
  value.length >= 200 &&
  /evidence quality/i.test(value) &&
  /(incorrectly resolved|blockers and stalls)/i.test(value);

const WORKSPACE_TASK_REVIEW_DATABASE = 'workspace-task-review-artifacts';
const WORKSPACE_TASK_REVIEW_MAX_MARKDOWN_LENGTH = 16_000;
const WORKSPACE_TASK_REVIEW_REFRESH_INTERVAL_MS = 8 * 60 * 60 * 1000;
const activeWorkspaceTaskReviews = new Map<string, Promise<void>>();

type WorkspaceTaskReviewArtifact = {
  status: 'loading' | 'ready' | 'stale' | 'error';
  markdown?: string;
  updatedAt?: number;
  requestedAt?: number;
  sourceFingerprint?: string;
  error?: string;
};

type WorkspaceTaskReviewArtifacts = {
  version: 1;
  workspaceId: string;
  primaryEmployeeId: string;
  fingerprint: string;
  quickSummary: {
    markdown: string;
    updatedAt: number;
    taskCount: number;
  };
  agentReview: WorkspaceTaskReviewArtifact;
};

const looksLikeTaskTicketId = (value: string): boolean =>
  /^[A-Za-z][A-Za-z0-9]{1,15}-\d+$/.test(value);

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
  const normalized = parseOptionalNonEmptyString(value)
    ?.toLowerCase()
    .replace(/[\s-]+/g, '_');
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
  parseOptionalNonEmptyString(args.workspaceId) ??
  parseOptionalNonEmptyString((args as Record<string, unknown>).workspace_id);

const getDefaultWorkspaceId = (args: TaskToolArgs): string | undefined =>
  parseOptionalNonEmptyString(args.default_workspace_id);

const shouldUseStrictWorkspaceScope = (args: TaskToolArgs): boolean =>
  args.strict_workspace_scope === true;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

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
  options: {
    imageUrl: string;
    imageAttachments?: TaskImageAttachment[];
    titleFallback?: string;
    subtitleFallback?: string;
  }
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
  if (options.imageAttachments?.length) {
    metadata.taskImageAttachments = options.imageAttachments;
  }

  const existingArguments =
    config.arguments && typeof config.arguments === 'object'
      ? { ...(config.arguments as Record<string, any>) }
      : {};
  const existingAttachments = Array.isArray(existingArguments.attachments)
    ? existingArguments.attachments.filter(attachment => {
        if (!attachment || typeof attachment !== 'object') return true;
        const record = attachment as Record<string, unknown>;
        return record.kind !== 'image' && !String(record.mimeType ?? '').startsWith('image/');
      })
    : [];
  if (options.imageAttachments?.length) {
    existingArguments.attachments = [
      ...existingAttachments,
      ...options.imageAttachments.map(attachment => ({
        path: attachment.imageAssetUri,
        label: attachment.name,
      })),
    ];
  }

  return {
    ...root,
    tool: {
      ...(toolNode as Record<string, any>),
      config: {
        ...config,
        arguments: existingArguments,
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

const buildDefaultChatTaskSequence = (args: TaskToolArgs): CreateTaskRequest['sequence'] => {
  const contextEmployeeId =
    parseOptionalNonEmptyString(args._contextEmployeeId) ??
    parseOptionalNonEmptyString((args as Record<string, unknown>).employeeId);
  if (!contextEmployeeId || contextEmployeeId === 'root-agent')
    throw new Error('Task creation requires an authenticated employee.');
  const name = parseOptionalNonEmptyString(args.name) ?? 'Task';
  const description = parseOptionalNonEmptyString(args.description);
  const message =
    parseOptionalNonEmptyString(args.delegation_message) ??
    (description ? `${name}\n\n${description}` : name);

  return {
    tool: {
      id: `task-chat-${Date.now()}`,
      type: 'call-tool',
      label: 'Continue task',
      description: 'Send the task objective to the owning agent.',
      config: {
        toolId: 'p1_chat',
        employeeId: contextEmployeeId,
        arguments: {
          action: 'send_message',
          message,
          create_session_id: '{{workflow.sessionId}}',
          await_final_message: true,
        },
        metadata: {
          taskExecution: {
            autoApproveTools: true,
          },
        },
      },
    },
  };
};

const isPlaceholderChatTaskSequence = (sequence: unknown): boolean => {
  const root = readRecord(sequence);
  const toolNode = readRecord(root?.tool);
  const config = readRecord(toolNode?.config);
  const args = readRecord(config?.arguments);
  return (
    toolNode?.type === 'call-tool' &&
    parseOptionalNonEmptyString(config?.toolId) === 'p1_chat' &&
    parseOptionalNonEmptyString(config?.employeeId) === 'root-agent' &&
    parseOptionalNonEmptyString(args?.action)?.toLowerCase() === 'send_message' &&
    parseOptionalNonEmptyString(args?.message) === 'Describe the task that should be performed.'
  );
};

const isGeneratedDefaultChatTaskSequence = (task: Task): boolean => {
  const root = readRecord(task.sequence);
  const toolNode = readRecord(root?.tool);
  const config = readRecord(toolNode?.config);
  const args = readRecord(config?.arguments);
  const expectedMessage = [task.name, task.description]
    .map(value => parseOptionalNonEmptyString(value))
    .filter((value): value is string => Boolean(value))
    .join('\n\n');
  return (
    toolNode?.type === 'call-tool' &&
    parseOptionalNonEmptyString(config?.toolId) === 'p1_chat' &&
    parseOptionalNonEmptyString(args?.action)?.toLowerCase() === 'send_message' &&
    parseOptionalNonEmptyString(args?.create_session_id) === '{{workflow.sessionId}}' &&
    parseOptionalNonEmptyString(args?.message) === expectedMessage
  );
};

const getTaskSequenceEmployeeId = (sequence: unknown): string | undefined => {
  const root = readRecord(sequence);
  const toolNode = readRecord(root?.tool);
  const config = readRecord(toolNode?.config);
  return parseOptionalNonEmptyString(config?.employeeId);
};

const getTaskNotificationAgentName = (employeeId: string): string =>
  employeeId === AGLIT_AGLE_EMPLOYEE_ID ? 'Agle' : 'Aglit AI';

const buildUpdatedDefaultChatTaskSequence = (
  task: Task,
  args: TaskToolArgs,
  updates: UpdateTaskRequest
): CreateTaskRequest['sequence'] => {
  const sequence = readRecord(task.sequence);
  const tool = readRecord(sequence?.tool);
  const config = readRecord(tool?.config);
  const generated = buildDefaultChatTaskSequence({
    ...args,
    name: updates.name ?? task.name,
    description: updates.description ?? task.description,
  });
  const generatedTool = generated.tool;
  const generatedConfig = generatedTool.config;
  // Refresh only the generated objective. The persisted node owns delegation,
  // parent-task authorization, handoff metadata, and execution settings.
  return {
    ...task.sequence,
    tool: {
      ...generatedTool,
      ...tool,
      config: {
        ...generatedConfig,
        ...config,
        ...(isPlaceholderChatTaskSequence(task.sequence)
          ? { employeeId: generatedConfig?.employeeId }
          : {}),
        arguments: {
          ...readRecord(generatedConfig?.arguments),
          ...readRecord(config?.arguments),
          message: readRecord(generatedConfig?.arguments)?.message,
        },
      },
    },
  } as CreateTaskRequest['sequence'];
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
  return withResolvedTaskChatTarget(
    preview ? ({ ...task, preview } as Task) : task,
    getLocalSessionDeviceId(),
    getConfiguredTaskEmployeeId(task)
  );
};

const materializeTasksForOutput = (tasks: Task[]): Task[] => tasks.map(materializeTaskForOutput);

const hasTaskIdentity = (task: unknown): task is Task =>
  isRecord(task) && Boolean(parseOptionalNonEmptyString(task.id));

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
  employeeId?: string;
  name: string;
  status: TaskStatus;
  reasons: string[];
  updatedAt?: string;
};

const getTaskRecordString = (task: Task, key: string): string | undefined =>
  parseOptionalNonEmptyString((task as Record<string, unknown>)[key]);

const getTaskTicketIdForOutput = (task: Task): string | undefined =>
  getTaskRecordString(task, 'ticketId');

const getTaskChatSessionIdForOutput = (task: Task): string | undefined =>
  getTaskRecordString(task, 'chatSessionId');

const getTaskEmployeeIdForOutput = (task: Task): string | undefined =>
  parseOptionalNonEmptyString(getConfiguredTaskEmployeeId(task)) ??
  getTaskRecordString(task, 'employeeId');

const getTaskMatchIdentifierSet = (task: Task): Set<string> =>
  new Set(
    [task.id, getTaskTicketIdForOutput(task), getTaskChatSessionIdForOutput(task)]
      .map(value => parseOptionalNonEmptyString(value))
      .filter((value): value is string => Boolean(value))
  );

const taskToContinuationCandidate = (task: Task, reasons: string[]): TaskContinuationCandidate => ({
  taskId: task.id,
  ...(getTaskTicketIdForOutput(task) ? { ticketId: getTaskTicketIdForOutput(task) } : {}),
  ...(getTaskChatSessionIdForOutput(task)
    ? { chatSessionId: getTaskChatSessionIdForOutput(task) }
    : {}),
  ...(getTaskEmployeeIdForOutput(task) ? { employeeId: getTaskEmployeeIdForOutput(task) } : {}),
  name: task.name || task.id,
  status: task.status,
  reasons,
  ...(parseOptionalNonEmptyString((task as Record<string, unknown>).updatedAt)
    ? { updatedAt: parseOptionalNonEmptyString((task as Record<string, unknown>).updatedAt) }
    : {}),
});

const getRecoverableTaskRunSessionId = (run: unknown): string | undefined => {
  const runRecord = readRecord(run);
  if (!runRecord || parseOptionalNonEmptyString(runRecord.status) === 'cancelled') {
    return undefined;
  }
  return parseOptionalNonEmptyString(runRecord.chatSessionId);
};

const extractEmployeeIdFromToolResult = (value: unknown): string | undefined => {
  const record = readRecord(value);
  const meta = readRecord(record?._meta);
  return readNonEmptyString(meta?.employeeId) ?? readNonEmptyString(meta?.employee_id);
};

const extractTaskRunEmployeeId = (run: unknown): string | undefined => {
  const runRecord = readRecord(run);
  const actionSnapshot = readRecord(runRecord?.actionSnapshot);
  const workflowContext = readRecord(actionSnapshot?.workflowContext);
  const nodes = readRecord(workflowContext?.nodes);
  if (nodes) {
    for (const nodeValue of Object.values(nodes)) {
      const metadata = readRecord(readRecord(nodeValue)?.metadata);
      const nodeEmployeeId =
        readNonEmptyString(metadata?.chatEmployeeId) ??
        readNonEmptyString(metadata?.employeeId) ??
        readNonEmptyString(metadata?.employee_id);
      if (nodeEmployeeId) {
        return nodeEmployeeId;
      }
    }
  }

  const results = readRecord(workflowContext?.results);
  if (results) {
    for (const resultValue of Object.values(results)) {
      const resultEmployeeId = extractEmployeeIdFromToolResult(resultValue);
      if (resultEmployeeId) {
        return resultEmployeeId;
      }
    }
  }

  return undefined;
};

export class TaskTool extends BaseTool {
  constructor(
    private readonly taskService: TaskService,
    private readonly taskWebhookService: TaskWebhookService,
    private readonly employeeManagementService?: EmployeeManagementService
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
    return 'Unified automation task management. Continue the task already linked to this chat. To track this chat, use p1_system set_chat_title with createTask=true instead of creating another task or chat for this objective. Search existing work with action="continue". Keep one task per independent outcome and reuse it for ordinary steps, recovery, validation, and feedback. Manager conversations stay unticketed; use p1_employee for cross-device assignments and follow-ups. Actions: continue, create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, create_ephemeral_play_music_task, create_ephemeral_play_video_task, update, delete, clone, list, get, run, cancel, and webhook/socket config.';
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
    if (Object.prototype.hasOwnProperty.call(args, '_nativeConsoleAuthority'))
      return this.createErrorResult('Private task authority is not a tool input.');
    if (args.action === 'list_runs' && !validateGeneratedToolInput('p1_task', args, {
      authenticatedEmployeeDelegation: Boolean(context?.employeeTaskDelegation),
    }).ok)
      return this.createErrorResult('Invalid run list input; use limit 1–50 and the cursor from this task.');
    args = omitRetiredWorkspaceSelectors(args);
    const inputArgs = args as TaskToolArgs;
    const { action } = inputArgs;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: continue, create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, update, delete, clone, list, get, get_active_count, run'
      );
    }

    try {
      const native=context?.metadata?.nativeConsoleAuthority as CustomerGuestConsolePrincipal|undefined;
      if(native){
        await native.assertCurrent();
        if(context?.employeeId!==native.employeeId)throw Error('Original native task agent required');
        if(inputArgs.sequence && getTaskDefinitionEmployeeId({sequence:inputArgs.sequence} as Task)!==native.employeeId)throw Error('Original native task execution agent required');
      }
      if (action === 'record_project_progress') {
        const fields = [
          'action',
          'task_id',
          'operation',
          'evidence_id',
          'deliverable_ids',
          'deliverable_id',
          'decision',
          'deployment_state',
        ];
        const metadata = [
          'x_aglit_ai_tool_reason',
          'x_aglit_ai_risk_score',
          'x_aglit_ai_approval_request',
          'x_aglit_ai_tool_approval_image',
        ];
        if (Object.keys(args).some(key => !fields.includes(key) && !metadata.includes(key)))
          return this.createErrorResult('Unknown project progress input');
        if (!context?.employeeId || !context.sessionId || context.employeeTaskDelegation)
          return this.createErrorResult('Authenticated canonical manager session is required');
        const storage = container.resolve(FileStorageManager);
        const workspace = await resolveWorkspaceScope(storage, {}, context);
        if (workspace.workspaceIdSource !== 'device' || !workspace.workspaceId)
          return this.createErrorResult('Authenticated workspace membership is required');
        const assignments = await getManagedWorkspaceDeviceAssignments(
          storage,
          workspace.workspaceId
        );
        const manager = assignments.find(
          entry =>
            entry.employeeId === context.employeeId &&
            entry.primaryLaptopDeviceId === getLocalSessionDeviceId()
        );
        if (!manager) return this.createErrorResult('Authenticated team membership is required');
        if (typeof args.task_id !== 'string' || typeof args.evidence_id !== 'string')
          return this.createErrorResult('Project and evidence references are required');
        const project = await this.taskService.getTaskForLifecycle(
          args.task_id,
          workspace.workspaceId
        );
        if (!project)
          return this.createErrorResult('Project not found in the authenticated workspace');
        await recordProjectProgress(
          storage,
          project,
          context.employeeId,
          {
            operation: args.operation as 'declare_scope' | 'review' | 'deployment',
            evidenceId: args.evidence_id,
            deliverableIds: args.deliverable_ids as string[] | undefined,
            deliverableId: args.deliverable_id as string | undefined,
            decision: args.decision as 'pending' | 'accepted' | 'rejected' | undefined,
            deploymentState: args.deployment_state as 'deployed' | 'not_deployed' | undefined,
          },
          async id => this.taskService.getTaskForLifecycle(id, workspace.workspaceId)
        );
        return this.createSuccessResult(
          {
            success: true,
            action,
            task: materializeTaskForOutput(
              (await this.taskService.attachCanonicalProgress([project]))[0]
            ),
          },
          'Recorded canonical project progress evidence'
        );
      }
      if (['attention', 'get_notification_preferences', 'set_notification_preferences'].includes(action)) {
        const fields = action === 'attention' ? ['action', 'limit', 'cursor'] :
          action === 'set_notification_preferences' ? ['action', 'preferences'] : ['action'];
        const metadata = ['x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image'];
        if (Object.keys(args).some(key => !fields.includes(key) && !metadata.includes(key)))
          return this.createErrorResult('Unknown task attention or notification settings input');
      }
      if (['attention', 'get_notification_preferences', 'set_notification_preferences'].includes(action) &&
        (!context?.employeeId || !context.sessionId)) {
        return this.createErrorResult('Authenticated agent and session context are required');
      }
      const requestedTaskId = taskActionIdentifier(action, args);
      if (TASK_APPROVAL_ACTIONS.has(action) && !validateGeneratedToolInput('p1_task', args).ok)
        return this.createErrorResult('Invalid scoped approval input.');
      // Validate public inputs before attaching the private, function-bearing
      // receipt supplied by the authenticated HTTP execution boundary.
      if (native) inputArgs._nativeConsoleAuthority = native;
      let requestedTask: Task | null = null;
      let managedEmployeeHasManager = false;
      let authenticatedWorkspaceId: string | undefined;
      if (
        !context?.employeeTaskDelegation &&
        context?.employeeId &&
        context.sessionId &&
        requestedTaskId
      ) {
        const storage = container.resolve(FileStorageManager);
        const workspace = await resolveWorkspaceScope(storage, {}, context);
        if (workspace.workspaceIdSource === 'device' && workspace.workspaceId) {
          const assignments = await getManagedWorkspaceDeviceAssignments(
            storage,
            workspace.workspaceId
          );
          const employee = assignments.find(
            entry =>
              entry.employeeId === context.employeeId &&
              entry.primaryLaptopDeviceId === getLocalSessionDeviceId()
          );
          managedEmployeeHasManager = Boolean(employee);
          if (employee) authenticatedWorkspaceId = workspace.workspaceId;
        }
      }

      if (
        !context?.employeeTaskDelegation &&
        requestedTaskId &&
        (MANAGER_ROUTED_TASK_ACTIONS.has(action) ||
          managedEmployeeHasManager ||
          authenticatedWorkspaceId ||
          action === 'add_participant' ||
          action === 'send_intro_email')
      ) {
        requestedTask =
          action === 'get' || (action === 'update' && args.attention_reason !== undefined)
            ? await this.taskService.getTaskForLifecycle(requestedTaskId)
            : await this.taskService.getTaskForExecution(requestedTaskId);
      }

      const authorization = authorizeTaskAction({
        action,
        task: requestedTask,
        taskId: requestedTaskId,
        callerEmployeeId: context?.employeeId,
        callerSessionId: context?.sessionId,
        employeeIdProvided: args.employee_id !== undefined,
        managedEmployeeHasManager,
        authenticatedWorkspaceId,
        requireLocalOwnership:
          action === 'add_participant' ||
          action === 'send_intro_email' ||
          ((context?.source === 'mcp_stdio' || context?.source === 'mcp-stdio') &&
            isTaskPauseAction(args)),
        delegation: context?.employeeTaskDelegation,
      });
      if (!authorization.allowed) return this.createErrorResult(authorization.reason);

      // get reads the same local canonical manager record returned by list. Execution/run
      // operations still route to its employee; a missing employee mirror cannot hide
      // the manager's accepted Completed record or substitute employee status for it.
      if (
        !context?.employeeTaskDelegation &&
        action !== 'get' &&
        MANAGER_ROUTED_TASK_ACTIONS.has(action)
      ) {
        const task = requestedTask;
        if (task?.delegatedExecution?.role === 'manager') {
          if (
            action === 'update' &&
            (args.status === 'completed' || args.attention_reason !== undefined)
          ) {
            if (
              !authenticatedWorkspaceId ||
              (args.employee_id !== undefined &&
                args.employee_id !== task.delegatedExecution.employeeId)
            ) {
              return this.createErrorResult(
                'Task acceptance requires authenticated team membership and the addressed employee.'
              );
            }
            if (
              args.status !== 'completed' &&
              Object.keys(args).some(
                key =>
                  !['action', 'taskId', 'employee_id', 'attention_reason'].includes(key) &&
                  !key.startsWith('_') &&
                  !key.startsWith('x_aglit_ai_')
              )
            ) {
              return this.createErrorResult(
                'Update manager attention separately; employee execution edits use p1_employee.'
              );
            }
            // Acceptance and review gaps belong to the manager record, not the employee execution.
            args = { ...args };
            delete args.employee_id;
          } else if (context?.employeeId && context.sessionId) {
            const employeeId =
              typeof args.employee_id === 'string' && args.employee_id
                ? args.employee_id
                : task.delegatedExecution.employeeId;
            const receiptId = task.delegatedExecution.taskId || task.id;
            const snakeCase = [
              'resume',
              'pause_until',
              'continue',
              'list_pending_approvals',
              'approve_pending_tool',
              'reject_pending_tool',
            ].includes(action);
            return await executeEmployeeTaskOperation(
              {
                ...args,
                action,
                employee_id: employeeId,
                ...(snakeCase
                  ? { task_id: typeof args.task_id === 'string' ? args.task_id : receiptId }
                  : { taskId: typeof args.taskId === 'string' ? args.taskId : receiptId }),
              },
              context
            );
          } else if (args.employee_id === undefined) {
            args = { ...args, employee_id: task.delegatedExecution.employeeId };
          }
        }
      }
      if (context?.employeeTaskDelegation) {
        const delegation = context.employeeTaskDelegation;
        const ordinaryCoordination =
          action !== 'create' && isEmployeePeerCoordinationAction(action);
        let task =
          action === 'create'
            ? await this.taskService.getDelegatedTaskForExecution(delegation.employeeTaskId)
            : await this.taskService.getTaskForLifecycle(delegation.employeeTaskId);
        assertEmployeeTaskBinding(task, delegation, action);
        if (action === 'create' && task) {
          return this.createErrorResult('Task already exists; use continue with its exact task ID');
        }
        if (
          task &&
          !ordinaryCoordination &&
          delegation.canonicalTicketId &&
          delegation.canonicalTicketNumber
        ) {
          const assignments = await getManagedWorkspaceDeviceAssignments(
            container.resolve(FileStorageManager),
            await requireConfiguredTeamId(container.resolve(FileStorageManager))
          );
          const manager = assignments.find(
            entry => entry.employeeId === delegation.managerEmployeeId
          );
          if (!manager) throw new Error('Canonical manager assignment is unavailable');
          task = await this.taskService.linkDelegatedTaskExecution(
            task.id,
            delegatedTaskExecution(delegation, manager.employeeId, 'employee'),
            {
              ticketId: delegation.canonicalTicketId,
              ticketNumber: delegation.canonicalTicketNumber,
            }
          );
        }
        if (task) {
          if (action === 'continue' || action === 'pause_until') {
            const runs = await this.taskService.listTaskRuns(task.id);
            const run = runs.find(
              entry =>
                entry.chatSessionId &&
                (args.run_id === undefined || args.run_id === entry.id) &&
                (args.session_id === undefined || args.session_id === entry.chatSessionId)
            );
            const fallbackSessionId =
              (typeof run?.chatSessionId === 'string' && run.chatSessionId) ||
              parseOptionalNonEmptyString(args.session_id) ||
              getTaskChatSessionIdForOutput(task);
            if (action === 'continue' && !fallbackSessionId) {
              return await this.runTask({
                ...args,
                action: 'run',
                taskId: task.id,
                message:
                  parseOptionalNonEmptyString(
                    (args as Record<string, unknown>).employee_instructions
                  ) ??
                  parseOptionalNonEmptyString(args.message) ??
                  parseOptionalNonEmptyString(args.objective),
              });
            }
            if (typeof fallbackSessionId !== 'string' || !fallbackSessionId)
              return this.createErrorResult(
                'The delegated task has no matching existing run session'
              );
            if (getConfiguredTaskEmployeeId(task) !== delegation.employeeId) {
              return this.createErrorResult('The delegated task agent does not match its employee');
            }
            if (action === 'continue') {
              const rawContinue = args as Record<string, unknown>;
              const employeeInstructions =
                parseOptionalNonEmptyString(rawContinue.employee_instructions) ??
                parseOptionalNonEmptyString(args.message) ??
                parseOptionalNonEmptyString(args.objective);
              const userSummary =
                parseOptionalNonEmptyString(rawContinue.user_summary) ??
                compactDirectorSummary(employeeInstructions ?? '');
              const message = employeeInstructions;
              if (!message)
                return this.createErrorResult(
                  'An actionable follow-up objective or message is required'
                );
              if (args.send_follow_up === false)
                return this.createErrorResult('Employee continuation requires a follow-up message');
              const storage = container.resolve(FileStorageManager);
              const author = await getEmployeeCoordinationAuthor(delegation, storage);
              const continued = await container
                .resolve(TaskSchedulerService)
                .continueTaskRun(task, {
                  sessionId: fallbackSessionId,
                  ...(run?.id ? { runId: run.id } : {}),
                  message,
                  focus: args.focus === true,
                  author,
                });
              const result = this.createSuccessResult(
                {
                  success: true,
                  action: 'continue',
                  decision: continued ? 'continued' : 'needs_review',
                  candidates: [],
                  selectedTaskId: task.id,
                  selectedChatSessionId: fallbackSessionId,
                  execution: { employeeId: delegation.employeeId },
                  followUpQueued: Boolean(continued),
                  task: await this.taskService.getTaskForExecution(task.id),
                  ...(continued ? { runId: continued.runId } : {}),
                },
                continued
                  ? `${author.displayName} updated task: ${userSummary}`
                  : 'The existing employee task session could not be continued.'
              );
              return this.withMessagePresentation(result, rawContinue, context, author);
            }
            // The control request's audit session is never the employee task run.
            args.session_id = fallbackSessionId;
            if (run?.id) args.run_id = run.id;
          }
        } else if (action !== 'create') {
          return this.createErrorResult('The delegated employee task has not been created');
        }
      }
      const storageManager = container.resolve(FileStorageManager);
      const workspaceScope = await resolveWorkspaceScope(storageManager, inputArgs, context);
      const inferredAgentWorkspaceId =
        (workspaceScope.workspaceId && workspaceScope.workspaceIdSource !== 'default') ||
        !context?.employeeId
          ? undefined
          : await this.resolveContextAgentWorkspaceId(
              context.employeeId,
              workspaceScope.defaultWorkspaceId
            );
      const effectiveWorkspaceId =
        inferredAgentWorkspaceId &&
        (!workspaceScope.workspaceId ||
          inferredAgentWorkspaceId !== workspaceScope.defaultWorkspaceId)
          ? inferredAgentWorkspaceId
          : workspaceScope.workspaceId;
      // Only the authenticated request context may provide delegation authority.
      const publicInputArgs = { ...inputArgs };
      delete publicInputArgs._employeeTaskDelegation;
      const scopedArgs: TaskToolArgs = {
        ...publicInputArgs,
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        ...(workspaceScope.defaultWorkspaceId
          ? { default_workspace_id: workspaceScope.defaultWorkspaceId }
          : {}),
        ...(context?.employeeId ? { _contextEmployeeId: context.employeeId } : {}),
        ...(context?.sessionId ? { _contextSessionId: context.sessionId } : {}),
        ...(context?.employeeTaskDelegation
          ? { _employeeTaskDelegation: context.employeeTaskDelegation }
          : {}),
        ...(context?.publicApiAccessToken
          ? { _publicApiAccessToken: context.publicApiAccessToken }
          : {}),
      };
      await inputArgs._nativeConsoleAuthority?.assertCurrent();
      const typedAction = action as TaskAction | 'summarize_workspace';

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'list_pending_approvals':
        case 'approve_pending_tool':
        case 'reject_pending_tool':
          return this.createSuccessResult(
            await handleTaskApprovalAction(inputArgs, context, this.taskService)
          );
        case 'record_project_progress':
          return this.createErrorResult(
            'Project progress must pass the authenticated manager boundary'
          );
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
          return await this.withMessagePresentation(
            await this.continueTask(scopedArgs, context),
            scopedArgs,
            context
          );
        case 'summarize_workspace':
          return await this.summarizeWorkspace(scopedArgs, context);
        case 'list':
          return await this.listTasks(scopedArgs);
        case 'attention':
          return await this.listTaskAttention(scopedArgs, context);
        case 'get_notification_preferences':
        case 'set_notification_preferences':
          return await this.notificationPreferences(scopedArgs, context);
        case 'get':
          return await this.getTask(scopedArgs);
        case 'send_intro_email':
          return await this.sendIntroEmail(scopedArgs);
        case 'add_participant':
          return await this.addTaskParticipant(scopedArgs);
        case 'open_project_chat':
          return await this.openProjectChat(scopedArgs);
        case 'get_active_count':
          return await this.getActiveTaskCount(scopedArgs, context);
        case 'run':
          return await this.runTask(scopedArgs);
        case 'pause_until':
          return await this.pauseTaskUntil(scopedArgs);
        case 'resume':
          return await this.resumeTask(scopedArgs);
        case 'cancel':
          return await this.cancelTask(scopedArgs);
        case 'list_runs':
          return await this.listTaskRuns(scopedArgs);
        case 'get_run':
          return await this.getTaskRun(scopedArgs);
        case 'get_webhook_config':
          return await this.getWebhookConfig();
        case 'enable_webhook':
          return await this.enableWebhook(scopedArgs);
        case 'disable_webhook':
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
    employeeId: string,
    fallbackWorkspaceId?: string
  ): Promise<string | undefined> {
    const normalizedEmployeeId = parseOptionalNonEmptyString(employeeId);
    if (!normalizedEmployeeId) {
      return fallbackWorkspaceId;
    }

    try {
      const employeeManagementService = container.resolve(EmployeeManagementService);
      const agent = await employeeManagementService.getAgent(normalizedEmployeeId, {
        skipProviderHydration: true,
      });
      return getAgentWorkspaceId(agent, fallbackWorkspaceId);
    } catch {
      return fallbackWorkspaceId;
    }
  }

  private async resolveAccessibleTask(
    identifier: string | undefined,
    args: TaskToolArgs,
    options?: { requireExecutable?: boolean }
  ): Promise<Task | null> {
    await args._nativeConsoleAuthority?.assertCurrent();
    const normalizedIdentifier = parseOptionalNonEmptyString(identifier);
    if (!normalizedIdentifier) {
      return null;
    }

    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    const strict = shouldUseStrictWorkspaceScope(args);
    const getTaskForExecution = (
      this.taskService as TaskService & {
        getTaskForExecution?: (taskId: string, workspaceId?: string) => Promise<Task | null>;
      }
    ).getTaskForExecution;
    const getTaskForLifecycle = (
      this.taskService as TaskService & {
        getTaskForLifecycle?: (taskId: string, workspaceId?: string) => Promise<Task | null>;
      }
    ).getTaskForLifecycle;
    const directTaskResolver =
      options?.requireExecutable === true || typeof getTaskForLifecycle !== 'function'
        ? getTaskForExecution
        : getTaskForLifecycle;
    const task =
      (typeof directTaskResolver === 'function'
        ? await directTaskResolver.call(this.taskService, normalizedIdentifier, scopedWorkspaceId)
        : await this.taskService.getTask(normalizedIdentifier)) ??
      (looksLikeTaskTicketId(normalizedIdentifier)
        ? await this.taskService.resolveTaskByTicketId(normalizedIdentifier, scopedWorkspaceId)
        : null);

    if (
      !task ||
      args._nativeConsoleAuthority && !args._nativeConsoleAuthority.canReadTask(task) ||
      !isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, { strict })
    ) {
      return null;
    }

    await args._nativeConsoleAuthority?.assertCurrent();
    return task;
  }

  private async findContinuationCandidates(
    args: TaskToolArgs,
    _objective: string,
    _categories: string[],
    taskId: string | undefined,
    sessionId: string | undefined,
    maxCandidates: number
  ): Promise<TaskContinuationCandidate[]> {
    if (!taskId && !sessionId) {
      return [];
    }
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    const strictWorkspaceScope = shouldUseStrictWorkspaceScope(args);
    // An explicit task identifier is already a complete routing key. Resolving it by listing the
    // entire workspace turns a deterministic continuation into an O(all tasks) read and used to
    // hydrate hundreds of unrelated records before touching the requested run. Keep the broad
    // scan only for the session-only fallback where no task identity is available.
    const tasks = taskId
      ? [await this.resolveAccessibleTask(taskId, args)].filter(
          (task): task is Task => task !== null
        )
      : await this.taskService.listTasks({
          ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
          ...(defaultWorkspaceId && !strictWorkspaceScope ? { defaultWorkspaceId } : {}),
          includeLatestRuns: false,
        });

    const accessibleTasks = tasks
      .filter(
        task =>
          (!args._nativeConsoleAuthority || args._nativeConsoleAuthority.canReadTask(task)) &&
          task.status !== 'completed' &&
          isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
            strict: strictWorkspaceScope,
          }) &&
          (!taskId || getTaskMatchIdentifierSet(task).has(taskId))
      )
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

    const candidates: TaskContinuationCandidate[] = [];
    for (const task of accessibleTasks) {
      const candidate = taskToContinuationCandidate(task, [
        'matched every explicit task and chat session identifier',
      ]);
      const recoverableSessionIds: string[] = [];
      if (typeof this.taskService.listTaskRuns === 'function') {
        const runs = await this.taskService.listTaskRuns(candidate.taskId);
        recoverableSessionIds.push(
          ...runs
            .map(run => getRecoverableTaskRunSessionId(run))
            .filter((value): value is string => Boolean(value))
        );
      }
      const sessionMatches =
        !sessionId ||
        candidate.chatSessionId === sessionId ||
        recoverableSessionIds.includes(sessionId);
      if (!sessionMatches) {
        continue;
      }
      // The task's canonical chat binding is the exact continuation target. Historical runs are
      // only a fallback when the task record has no binding; otherwise a successful older run can
      // silently redirect a task-id-only continuation into the wrong session.
      const selectedSessionId = sessionId ?? candidate.chatSessionId ?? recoverableSessionIds[0];
      if (selectedSessionId) candidate.chatSessionId = selectedSessionId;
      candidates.push(candidate);
      if (candidates.length >= maxCandidates) break;
    }

    return candidates;
  }

  private async findRelatedCompletedTasks(
    _args: TaskToolArgs,
    _objective: string,
    _categories: string[],
    _maxCandidates = 3
  ): Promise<TaskContinuationCandidate[]> {
    return [];
  }

  private formatScopeGuardrail(
    relatedCompletedTasks: TaskContinuationCandidate[]
  ): string | undefined {
    if (relatedCompletedTasks.length === 0) {
      return undefined;
    }
    return (
      'Related completed work exists; use it as scope guardrail and avoid undoing or reworking it: ' +
      relatedCompletedTasks.map(task => `${task.ticketId || task.taskId} (${task.name})`).join('; ')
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
    const cycleStartDate = args.cycle_start_date;
    if (cycleStartDate === null) {
      return this.createErrorResult(
        'cycle_start_date cannot be null on create; omit it for Backlog. Use update to clear an existing cycle.'
      );
    }

    const imageAttachments = resolveTaskImageAttachments({
      images: (args as Record<string, unknown>).images,
      storageManager: container.resolve(FileStorageManager),
      contextEmployeeId: parseOptionalNonEmptyString(args._contextEmployeeId),
      contextSessionId: parseOptionalNonEmptyString(args._contextSessionId),
    });
    const imageUrl =
      imageAttachments[0]?.imageAssetUri ?? parseOptionalNonEmptyString(args.imageUrl);
    const defaultSequence = sequence ?? buildDefaultChatTaskSequence(args);
    const baseSequence = args._employeeTaskDelegation
      ? {
          ...defaultSequence,
          tool: {
            ...(defaultSequence as any).tool,
            config: {
              ...(defaultSequence as any).tool.config,
              metadata: {
                ...(defaultSequence as any).tool.config.metadata,
                employeeTaskDelegation: args._employeeTaskDelegation,
                originParentTaskId: args.parentTaskId,
                employeeTaskHandoff: {
                  message: args.delegation_message,
                  estimatedDurationMinutes: args.estimated_duration_minutes,
                  estimateSource: args.estimated_duration_minutes === undefined ? null : 'manager',
                },
              },
            },
          },
        }
      : defaultSequence;
    const sequenceWithPreview =
      imageUrl && baseSequence
        ? applyTaskPreviewImage(baseSequence, {
            imageUrl,
            imageAttachments,
            titleFallback: String(name),
            subtitleFallback: description ? String(description) : undefined,
          })
        : baseSequence;

    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const nativeWorkspaceId = args._nativeConsoleAuthority?.workspaceId;
    // The code-owned native receipt supplies the default scope for new work.
    // Without it a newly created task cannot pass this same boundary on run.
    const resolvedSource = parseOptionalNonEmptyString(args.source) ??
      (nativeWorkspaceId ? `workspace:${nativeWorkspaceId}` : undefined);
    const normalizedCategories = Array.isArray(categories) ? categories.map(String) : [];
    const creationObjective = [name, description, ...normalizedCategories]
      .filter(Boolean)
      .join(' ');
    const continuationCandidates = args._employeeTaskDelegation
      ? []
      : await this.findContinuationCandidates(
          args,
          creationObjective,
          normalizedCategories,
          undefined,
          undefined,
          3
        );
    const relatedCompletedTasks = args._employeeTaskDelegation
      ? []
      : await this.findRelatedCompletedTasks(args, creationObjective, normalizedCategories, 3);

    // Inherit only from the runtime-injected caller, never from a supplied
    // parent/task routing ID. Explicit requester input retains its existing policy.
    const callerEmployeeId = parseOptionalNonEmptyString(args._contextEmployeeId);
    const callerSessionId = parseOptionalNonEmptyString(args._contextSessionId);
    const callerConfig =
      callerEmployeeId &&
      callerSessionId &&
      /^[a-zA-Z0-9_-]+$/.test(callerEmployeeId) &&
      /^[a-zA-Z0-9_-]+$/.test(callerSessionId)
        ? readSessionConfig(
            employeeStoragePath(PathManager.getUserDataPath(), callerEmployeeId, 'sessions', callerSessionId)
          )
        : null;
    const callerTask =
      callerConfig && callerSessionId
        ? await this.taskService.resolveTaskBySessionId(callerSessionId)
        : null;
    const explicitParentId = parseOptionalNonEmptyString(args.parentTaskId);
    const projectId = parseOptionalNonEmptyString((args as Record<string, unknown>).project_id);
    if (projectId && (explicitParentId || args.kind === 'project')) {
      return this.createErrorResult(
        'A Project task cannot also have another parent or be a Project'
      );
    }
    if (
      args._employeeTaskDelegation?.projectParentTaskId &&
      (explicitParentId !== args._employeeTaskDelegation.projectParentTaskId || projectId)
    ) {
      return this.createErrorResult('Signed Project creation scope mismatch');
    }
    const inheritedProjectId =
      callerTask?.kind === 'project'
        ? callerTask.id
        : callerTask?.parentTaskId
          ? (await this.resolveAccessibleTask(callerTask.parentTaskId, args))?.kind === 'project'
            ? callerTask.parentTaskId
            : undefined
          : undefined;
    const requestedParentId =
      projectId ?? explicitParentId ?? (args.kind === 'project' ? undefined : inheritedProjectId);
    if (projectId) {
      const project = await this.resolveAccessibleTask(projectId, args);
      if (
        !project ||
        project.kind !== 'project' ||
        getTaskDefinitionEmployeeId(project) !== callerEmployeeId
      ) {
        return this.createErrorResult('Project is not owned by this agent in the task workspace');
      }
    } else if (
      requestedParentId &&
      !args._employeeTaskDelegation?.projectParentTaskId &&
      !(await this.resolveAccessibleTask(requestedParentId, args))
    ) {
      return this.createErrorResult(`Parent task not found or inaccessible: ${requestedParentId}`);
    }
    const inheritedRequester =
      args._employeeTaskDelegation?.requestedByEmail ??
      parseOptionalNonEmptyString(callerConfig?.requestedByEmail) ??
      parseOptionalNonEmptyString(callerConfig?.remoteAuth?.userEmail) ??
      parseOptionalNonEmptyString((callerTask as Record<string, unknown> | null)?.requestedByEmail);

    const payload: CreateTaskRequest & {
      requiredResources?: Array<{ kind: 'physical_iphone'; id: string }>;
      chatSessionId?: string;
    } = {
      name: String(name),
      kind: args.kind ?? 'task',
      ...(args.icon != null ? { icon: args.icon } : {}),
      ...(args.reportHandoffPolicy ? { reportHandoffPolicy: args.reportHandoffPolicy } : {}),
      ...(args.kind === 'project' ? { projectColor: args.project_color ?? '#6366F1' } : {}),
      description: description ? String(description) : undefined,
      // Creating independent work does not bind it to the caller's provider session.
      // The scheduler assigns its owning session on run; set_chat_title handles chat conversion.
      requestedByEmail: (
        parseOptionalNonEmptyString((args as Record<string, unknown>).requestedByEmail) ??
        inheritedRequester
      )?.toLowerCase(),
      allowedNotificationRecipientEmails: readStringList(
        (args as Record<string, unknown>).allowedNotificationRecipientEmails
      )?.map(value => value.toLowerCase()),
      categories: normalizedCategories.length > 0 ? normalizedCategories : undefined,
      source: resolvedSource,
      ...(typeof args.isSystemTask === 'boolean' ? { isSystemTask: args.isSystemTask } : {}),
      systemTaskKey: parseOptionalNonEmptyString(args.systemTaskKey),
      parentTaskId: requestedParentId,
      ...(cycleStartDate !== undefined ? { cycleStartDate } : {}),
      blockedByTaskIds: readStringList((args as Record<string, unknown>).blockedByTaskIds),
      requiredResources: Array.isArray((args as Record<string, unknown>).required_resources)
        ? ((args as Record<string, unknown>).required_resources as unknown[])
            .filter((value): value is { kind: 'physical_iphone'; id: string } =>
              Boolean(
                value &&
                typeof value === 'object' &&
                (value as Record<string, unknown>).kind === 'physical_iphone' &&
                parseOptionalNonEmptyString((value as Record<string, unknown>).id)
              )
            )
            .map(value => ({ kind: value.kind, id: value.id.trim() }))
        : undefined,
      priority: parseOptionalTaskPriority((args as Record<string, unknown>).priority),
      complexity: args.complexity,
      resolution: parseOptionalTaskResolution((args as Record<string, unknown>).resolution),
      resolutionNote: parseOptionalNonEmptyString((args as Record<string, unknown>).resolutionNote),
      status: status as TaskStatus | undefined,
      trigger: trigger as CreateTaskRequest['trigger'],
      sequence: sequenceWithPreview as CreateTaskRequest['sequence'],
      ...(imageAttachments.length > 0 ? { imageAttachments } : {}),
    };

    let trustedIdentity: Parameters<TaskService['createTask']>[1];
    if (args._employeeTaskDelegation) {
      const scope = args._employeeTaskDelegation;
      const assignments = await getManagedWorkspaceDeviceAssignments(
        container.resolve(FileStorageManager),
        await requireConfiguredTeamId(container.resolve(FileStorageManager))
      );
      const manager = assignments.find(entry => entry.employeeId === scope.managerEmployeeId);
      if (!manager) return this.createErrorResult('Canonical manager assignment is unavailable');
      trustedIdentity = {
        taskId: scope.employeeTaskId,
        ...(scope.canonicalTicketId && scope.canonicalTicketNumber
          ? {
              ticketId: scope.canonicalTicketId,
              ticketNumber: scope.canonicalTicketNumber,
            }
          : {}),
        delegatedExecution: delegatedTaskExecution(scope, manager.employeeId, 'employee'),
      };
    }
    const task = materializeTaskForOutput(
      await this.taskService.createTask(payload, trustedIdentity,
        args._employeeTaskDelegation ? undefined : callerTask
          ? await this.taskService.resolveTaskAudience(callerTask)
          : callerConfig ? {
              requesterEmail: inheritedRequester,
              participantEmails: [...new Set([
                ...(inheritedRequester ? [inheritedRequester.toLowerCase()] : []),
                ...(readStringList(callerConfig.participantEmails) ?? []).map(value => value.toLowerCase()),
              ])],
            } : undefined)
    );
    if (args._employeeTaskDelegation) {
      return await this.runDelegatedTaskAfterCreate(task, {
        ...args,
        action: 'run',
        taskId: task.id,
        focus: false,
      });
    }
    if (!args._employeeTaskDelegation)
      this.notifyTaskCreated(
        task,
        args._publicApiAccessToken,
        parseOptionalNonEmptyString((args as Record<string, unknown>).x_aglit_ai_tool_reason)
      );
    const strongestExisting = continuationCandidates[0];
    const continuationGuidance = strongestExisting
      ? `Existing unfinished work may already cover this: ${
          strongestExisting.ticketId || strongestExisting.taskId
        } (${strongestExisting.name}). Prefer p1_task continue or a follow-up to its chat before creating more overlapping tasks.`
      : undefined;
    const scopeGuidance = this.formatScopeGuardrail(relatedCompletedTasks);
    return this.createSuccessResult(
      {
        success: true,
        action: 'create',
        taskId: task.id,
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

  private async runDelegatedTaskAfterCreate(
    task: Task,
    args: TaskToolArgs
  ): Promise<CallToolResult> {
    const result = await this.runTask(args);
    const outcome =
      result._meta?.result &&
      typeof result._meta.result === 'object' &&
      !Array.isArray(result._meta.result)
        ? (result._meta.result as Record<string, unknown>)
        : {};
    const persisted = (await this.taskService.getDelegatedTaskForExecution(task.id)) ?? task;
    return {
      ...result,
      _meta: {
        ...result._meta,
        result: { ...outcome, task: materializeTaskForOutput(persisted) },
      },
    };
  }

  private notifyTaskCreated(task: Task, publicApiAccessToken?: string, toolReason?: string): void {
    if (!this.employeeManagementService?.sendTaskCreatedPushNotification) {
      return;
    }
    const targetEmployeeId = getTaskSequenceEmployeeId(task.sequence);
    if (!targetEmployeeId || targetEmployeeId === 'root-agent') return;
    const requestedByEmail = parseOptionalNonEmptyString(task.requestedByEmail)?.toLowerCase();
    const allowedNotificationRecipientEmails = Array.isArray(task.allowedNotificationRecipientEmails)
      ? task.allowedNotificationRecipientEmails.map(value => value.toLowerCase())
      : requestedByEmail ? [requestedByEmail] : [];
    void this.employeeManagementService
      .sendTaskCreatedPushNotification(
        targetEmployeeId,
        getTaskNotificationAgentName(targetEmployeeId),
        task.id,
        task.name,
        {
          ticketId: task.ticketId,
          sessionId: task.chatSessionId,
          imageUrl: parseOptionalNonEmptyString(task.imageAttachments?.[0]?.imageAssetUri),
          toolReason,
          allowedNotificationRecipientEmails,
          accessToken: publicApiAccessToken,
        }
      )
      .catch(error => {
        console.warn('[TaskTool] Failed to send task created notification:', error);
      });
  }

  private notifyTaskUpdated(_task: Task, _publicApiAccessToken?: string): void {
    // Task metadata edits, including terminal status changes, are intentionally silent.
    // The only finished-task notification comes from the task-linked session's validated
    // respond_to_user action so its body and image are the actual user-facing handoff.
    return;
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

    const hostname = (() => {
      try {
        return new URL(normalizedUrl).hostname.replace(/^www\./i, '');
      } catch {
        return 'link';
      }
    })();

    const name = titleRaw || `Open ${hostname}`;
    const description = descriptionRaw || `Open ${normalizedUrl}`;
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
        source: sourceRaw,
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
                options.openMode === 'native-browser' ? 'native_browser_open_url' : 'p1_browser_use',
              employeeId: 'root-agent',
              arguments:
                options.openMode === 'native-browser'
                  ? {
                      url: normalizedUrl,
                    }
                  : {
                      action: 'execute',
                      code: `var aglitLinkTab = await cua.createBrowserTab("chrome",${JSON.stringify(normalizedUrl)},{sessionName:${JSON.stringify(name)}});`,
                      title: name.slice(0, 160),
                    },
              metadata: {
                taskExecution: {
                  autoApproveTools: true,
                },
                taskLifecycle: {
                  ephemeral: true,
                  expiresAt,
                },
                uiPreview: {
                  kind: 'article',
                  title: titleRaw || undefined,
                  subtitle: descriptionRaw || sourceRaw || undefined,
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
        source: sourceRaw,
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
              employeeId: 'root-agent',
              arguments: toolArguments,
              metadata: {
                taskExecution: {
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

    if (!taskId) {
      return this.createErrorResult('taskId is required for update action');
    }

    const existingTask = await this.resolveAccessibleTask(taskId, args);
    if (!existingTask) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    // Filter out action from updates
    const { action: _, ...cleanUpdates } = updates;

    const updateRequest: UpdateTaskRequest = {};
    if (cleanUpdates.completion_artifacts !== undefined) {
      updateRequest.completionArtifacts = cleanUpdates.completion_artifacts;
    }
    let accessibleProjectParent: Task | null = null;
    if (cleanUpdates.complexity !== undefined) updateRequest.complexity = cleanUpdates.complexity;
    if (cleanUpdates.name !== undefined) updateRequest.name = String(cleanUpdates.name);
    if (cleanUpdates.kind !== undefined) updateRequest.kind = cleanUpdates.kind;
    if (cleanUpdates.icon !== undefined) updateRequest.icon = cleanUpdates.icon;
    if (cleanUpdates.reportHandoffPolicy !== undefined)
      updateRequest.reportHandoffPolicy = cleanUpdates.reportHandoffPolicy;
    if (cleanUpdates.project_color !== undefined)
      updateRequest.projectColor = cleanUpdates.project_color;
    if (cleanUpdates.cycle_start_date !== undefined)
      updateRequest.cycleStartDate = cleanUpdates.cycle_start_date;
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
    if ((cleanUpdates as Record<string, unknown>).parentTaskId !== undefined) {
      const parentId = parseOptionalNonEmptyString(cleanUpdates.parentTaskId);
      const accessibleParent = parentId ? await this.resolveAccessibleTask(parentId, args) : null;
      if (accessibleParent?.kind === 'project') accessibleProjectParent = accessibleParent;
      if (
        parentId &&
        !accessibleParent &&
        args._employeeTaskDelegation?.projectParentTaskId !== parentId
      ) {
        return this.createErrorResult(`Parent task not found or inaccessible: ${parentId}`);
      }
      (updateRequest as Record<string, unknown>).parentTaskId = parentId ?? null;
    }
    if ((cleanUpdates as Record<string, unknown>).blockedByTaskIds !== undefined)
      (updateRequest as Record<string, unknown>).blockedByTaskIds = readStringList(
        (cleanUpdates as Record<string, unknown>).blockedByTaskIds
      );
    if ((cleanUpdates as Record<string, unknown>).required_resources !== undefined) {
      const requiredResources = (cleanUpdates as Record<string, unknown>).required_resources;
      (updateRequest as Record<string, unknown>).requiredResources = Array.isArray(
        requiredResources
      )
        ? requiredResources
            .filter((value): value is { kind: 'physical_iphone'; id: string } =>
              Boolean(
                value &&
                typeof value === 'object' &&
                (value as Record<string, unknown>).kind === 'physical_iphone' &&
                parseOptionalNonEmptyString((value as Record<string, unknown>).id)
              )
            )
            .map(value => ({ kind: value.kind, id: value.id.trim() }))
        : [];
    }
    if (cleanUpdates.status !== undefined) updateRequest.status = cleanUpdates.status as TaskStatus;
    if (cleanUpdates.attention_reason !== undefined)
      updateRequest.attentionReason = cleanUpdates.attention_reason;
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
    if (
      cleanUpdates.sequence === undefined &&
      updateRequest.sequence === undefined &&
      (updateRequest.name !== undefined || updateRequest.description !== undefined) &&
      (isPlaceholderChatTaskSequence(existingTask.sequence) ||
        isGeneratedDefaultChatTaskSequence(existingTask))
    ) {
      updateRequest.sequence = buildUpdatedDefaultChatTaskSequence(
        existingTask,
        args,
        updateRequest
      );
    }
    if (cleanUpdates.nextRunAt !== undefined) {
      updateRequest.nextRunAt =
        cleanUpdates.nextRunAt === null ? null : String(cleanUpdates.nextRunAt);
    }

    if (Object.keys(updateRequest).length === 0) {
      return this.createErrorResult('Provide at least one field to update.');
    }

    const requestsTerminalState =
      updateRequest.status === 'completed' ||
      (updateRequest.resolution !== undefined && updateRequest.resolution !== null);

    const task = materializeTaskForOutput(
      !args._employeeTaskDelegation &&
        accessibleProjectParent &&
        Boolean(getScopedWorkspaceId(args)) &&
        Object.keys(updateRequest).length === 1 &&
        updateRequest.parentTaskId === accessibleProjectParent.id
        ? await this.taskService.assignTaskToProject(
            existingTask.id,
            accessibleProjectParent.id,
            getScopedWorkspaceId(args)!
          )
        : await this.taskService.updateTask(
            existingTask.id,
            updateRequest,
            args._employeeTaskDelegation?.projectParentTaskId
              ? {
                  id: args._employeeTaskDelegation.projectParentTaskId,
                }
              : undefined
          )
    );
    if (task.priority && updateRequest.priority !== undefined) {
      const durableRuntime = container.resolve(DurableTaskRuntimeStore);
      const activeRun = await durableRuntime.getActiveByTaskId(task.id);
      if (activeRun && activeRun.priority !== task.priority) {
        await durableRuntime.setPriority(activeRun.id, task.priority);
      }
    }
    if (
      updateRequest.status === 'active' &&
      existingTask.status === 'paused' &&
      task.status === 'active'
    ) {
      const scheduler = container.resolve(TaskSchedulerService);
      await scheduler.prepareTaskForContinuation(task, {
        sessionId:
          parseOptionalNonEmptyString((task as unknown as Record<string, unknown>).chatSessionId) ??
          null,
      });
    }
    if (
      (requestsTerminalState || updateRequest.status === 'paused') &&
      task.delegatedExecution?.role !== 'manager' &&
      (task.status === 'completed' || task.status === 'paused')
    ) {
      const scheduler = container.resolve(TaskSchedulerService);
      await scheduler.stopTaskForTerminalStatus(task, {
        callerSessionId: args._contextSessionId,
      });
    }
    this.notifyTaskUpdated(task, args._publicApiAccessToken);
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

    if (!taskId) {
      return this.createErrorResult('taskId is required for delete action');
    }

    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    await this.taskService.deleteTask(task.id);
    return this.createSuccessResult(
      { success: true, action: 'delete', taskId: task.id },
      `Task deleted: ${task.name || taskId}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { cloneFrom, ...overrides } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);

    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourceTask = await this.resolveAccessibleTask(cloneFrom, args);
    if (!sourceTask) {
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
      source:
        parseOptionalNonEmptyString(cleanOverrides.source) ||
        parseOptionalNonEmptyString(sourceTask.source),
      parentTaskId: parseOptionalNonEmptyString(
        (mergedConfig as Record<string, unknown>).parentTaskId
      ),
      blockedByTaskIds: readStringList((mergedConfig as Record<string, unknown>).blockedByTaskIds),
      status: (cleanOverrides.status ?? sourceTask.status) as TaskStatus | undefined,
      complexity: cleanOverrides.complexity ?? sourceTask.complexity,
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

  private async withMessagePresentation(
    result: CallToolResult,
    args: Record<string, unknown>,
    context?: ToolExecutionContext,
    coordinationAuthor?: unknown
  ): Promise<CallToolResult> {
    const outcome = result._meta?.result as Record<string, unknown> | undefined;
    if (
      result.isError ||
      outcome?.followUpQueued !== true ||
      !context?.employeeId ||
      !this.employeeManagementService ||
      context.metadata?.userInitiated === true
    ) return result;
    const sessionId = outcome.selectedChatSessionId;
    const execution = outcome.execution as { employeeId?: string } | undefined;
    const candidate = (outcome.candidates as Array<{ taskId?: string; employeeId?: string }> | undefined)
      ?.find(entry => entry.taskId === outcome.selectedTaskId);
    const employeeId = execution?.employeeId ?? candidate?.employeeId;
    if (
      typeof sessionId !== 'string' ||
      !employeeId ||
      (employeeId === context.employeeId && sessionId === context.sessionId)
    ) return result;
    try {
      const sender = await this.employeeManagementService.getAgent(context.employeeId);
      const destination = await resolveMessageOrigin({ ...context, employeeId, sessionId });
      const recipient = await this.employeeManagementService.getAgent(employeeId, {
        skipProviderHydration: true,
      });
      const presentation = buildTaskMessagePresentation(
        coordinationAuthor ?? (sender ? { kind: 'agent', id: sender.id, displayName: sender.name } : undefined),
        destination,
        args.user_summary ?? args.message ?? args.objective,
        recipient?.name
      );
      return { ...result, _meta: { ...result._meta, ...presentation } };
    } catch {
      return result;
    }
  }

  private async continueTask(
    args: TaskToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const objective = parseOptionalNonEmptyString((args as Record<string, unknown>).objective);
    if (!objective) {
      return this.createErrorResult('objective is required for continue action');
    }

    const followUpMessage =
      parseOptionalNonEmptyString((args as Record<string, unknown>).employee_instructions) ??
      parseOptionalNonEmptyString((args as Record<string, unknown>).message) ??
      objective;
    const userSummary =
      parseOptionalNonEmptyString((args as Record<string, unknown>).user_summary) ??
      compactDirectorSummary(followUpMessage);
    const categories = readStringList((args as Record<string, unknown>).categories) ?? [];
    const rawArgs = args as Record<string, unknown>;
    const taskId = readTaskScopedIdentifier(rawArgs, 'task_id', 'taskId');
    const sessionId = readTaskScopedIdentifier(rawArgs, 'session_id', 'sessionId');
    const runId = readTaskScopedIdentifier(rawArgs, 'run_id', 'runId');
    const explicitIdentifiers = Array.from(
      new Set([taskId, sessionId].filter((value): value is string => Boolean(value)))
    );
    const sendFollowUp = (args as Record<string, unknown>).send_follow_up !== false;
    const focus = (args as Record<string, unknown>).focus === true;
    const rawMaxCandidates = (args as Record<string, unknown>).max_candidates;
    const maxCandidates =
      typeof rawMaxCandidates === 'number' && Number.isInteger(rawMaxCandidates)
        ? Math.max(1, Math.min(10, rawMaxCandidates))
        : 5;

    const candidates = await this.findContinuationCandidates(
      args,
      objective,
      categories,
      taskId,
      sessionId,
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
    let decision: 'continued' | 'create_new' | 'needs_review' = 'create_new';
    let rationale = 'No sufficiently similar unfinished task was found.';
    let followUpQueued = false;
    let continuationRun: { runId: string; sessionId: string; employeeId?: string } | null = null;

    if (top) {
      const candidateIdentifiers = new Set(
        [top.taskId, top.ticketId, top.chatSessionId].filter((value): value is string =>
          Boolean(value)
        )
      );
      const exactIdentifierMatch =
        explicitIdentifiers.length > 0 &&
        explicitIdentifiers.every(identifier => candidateIdentifiers.has(identifier));
      if (exactIdentifierMatch) {
        decision = 'continued';
        rationale = `Continue ${top.ticketId || top.taskId}; every explicit task and chat session identifier matches.`;
      }
    } else if (explicitIdentifiers.length > 0) {
      decision = 'needs_review';
      rationale =
        'No accessible unfinished task matches every explicit task and chat session identifier; refusing to create a replacement task.';
    }

    if (decision === 'continued' && sendFollowUp && top?.chatSessionId && top.employeeId) {
      const continuedTask = await this.resolveAccessibleTask(top.taskId, args);
      if (!continuedTask) {
        return this.createErrorResult(`Task not found or inaccessible: ${top.taskId}`);
      }
      const scheduler = container.resolve(TaskSchedulerService);
      const sender = await resolveTaskContinuationSender(
        context,
        id =>
          (this.employeeManagementService ?? container.resolve(EmployeeManagementService)).getAgent(id),
        resolveMessageOrigin
      );
      continuationRun = await scheduler.continueTaskRun(continuedTask, {
        ...sender,
        sessionId: top.chatSessionId,
        message: followUpMessage,
        ...(runId ? { runId } : {}),
        focus,
      });
      followUpQueued = Boolean(continuationRun);
      if (!continuationRun) {
        rationale = `Matched ${top.ticketId || top.taskId}, but no durable run could be reopened for its existing chat session.`;
      }
    } else if (decision === 'continued' && sendFollowUp && top && !top.chatSessionId) {
      rationale = `Matched ${top.ticketId || top.taskId}, but it has no chat session to receive a follow-up.`;
    } else if (decision === 'continued' && sendFollowUp && top && !top.employeeId) {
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
              selectedTaskName: top.name,
              ...(top.ticketId ? { selectedTicketId: top.ticketId } : {}),
              ...(top.chatSessionId ? { selectedChatSessionId: top.chatSessionId } : {}),
            }
          : {}),
        followUpQueued,
        ...(followUpQueued ? { followUpMessageSent: userSummary } : {}),
        ...(continuationRun
          ? {
              durableRunId: continuationRun.runId,
              execution: {
                taskId: top?.taskId,
                runId: continuationRun.runId,
                sessionId: continuationRun.sessionId,
                ...(continuationRun.employeeId ? { employeeId: continuationRun.employeeId } : {}),
              },
            }
          : {}),
        candidates,
        rationale,
        ...(relatedCompletedTasks.length > 0 ? { relatedCompletedTasks } : {}),
        ...(scopeGuidance ? { scopeGuidance } : {}),
      },
      `${this.formatContinuationSummary(decision, candidates, rationale)}${
        decision === 'continued' && top
          ? `\nMatched task: ${top.name}\nTask ID: ${top.taskId}${
              followUpQueued ? `\nFollow-up sent: ${JSON.stringify(userSummary)}` : ''
            }`
          : ''
      }${scopeGuidance ? `\n${scopeGuidance}` : ''}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // SUMMARIZE WORKSPACE
  // ─────────────────────────────────────────────────────────────
  private async summarizeWorkspace(
    args: TaskToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const workspaceId = getScopedWorkspaceId(args);
    if (!workspaceId) {
      return this.createErrorResult('workspaceId is required for summarize_workspace action');
    }
    const storageManager = container.resolve(FileStorageManager);
    const primaryEmployeeId = await resolveManagedWorkspacePrimaryEmployeeId(storageManager, workspaceId);
    if (!primaryEmployeeId) {
      return this.createErrorResult(
        `Workspace ${workspaceId} has no canonical primary assistant agent.`
      );
    }
    const allTasks = await this.taskService.listTasks({
      workspaceId,
      includeLatestRuns: true,
      includeFastRunState: true,
    });
    const tasks = allTasks.filter(task =>
      isTaskAccessibleForWorkspaceScope(task, workspaceId, getDefaultWorkspaceId(args), {
        strict: true,
      })
    );
    const taskEvidence = tasks.map(task => {
      const record = task as unknown as Record<string, unknown>;
      const latestRun = isRecord(record.latestRun) ? record.latestRun : undefined;
      const latestRunStatus = latestRun?.status ?? record.latestRunStatus;
      const recentRuns = latestRunStatus
        ? [
            {
              id: latestRun?.id,
              status: latestRunStatus,
              startedAt: latestRun?.startedAt ?? record.latestRunStartedAt,
              finishedAt: latestRun?.finishedAt ?? record.latestRunFinishedAt,
              summary: truncateTaskEvidence(latestRun?.summary ?? record.latestRunSummary),
              errorDetails: truncateTaskEvidence(latestRun?.errorDetails),
            },
          ]
        : [];
      return {
        id: task.id,
        ticketId: record.ticketId,
        name: task.name,
        status: task.status || 'active',
        resolution: record.resolution,
        resolutionNote: truncateTaskEvidence(record.resolutionNote),
        updatedAt: record.updatedAt,
        lastRunAt: record.lastRunAt,
        nextRunAt: record.nextRunAt,
        chatSessionId: record.chatSessionId ?? record.latestRunChatSessionId,
        blockedByTaskIds: record.blockedByTaskIds,
        description: truncateTaskEvidence(task.description),
        recentRuns,
      };
    });
    // Scheduling timestamps change on every scheduler reconciliation and are not review content.
    // Hash only operator-visible task state so a mounted Tasks page cannot continuously restart the
    // hidden quality-review agent while the underlying task evidence is unchanged.
    const reviewFingerprintEvidence = taskEvidence.map(task => ({
      id: task.id,
      ticketId: task.ticketId,
      name: task.name,
      status: task.status,
      resolution: task.resolution,
      resolutionNote: task.resolutionNote,
      blockedByTaskIds: task.blockedByTaskIds,
      description: task.description,
      recentRuns: task.recentRuns.map(run => ({
        status: run.status,
        summary: run.summary,
        errorDetails: run.errorDetails,
      })),
    }));
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(reviewFingerprintEvidence))
      .digest('hex');
    const classify = (task: (typeof taskEvidence)[number]) => {
      const status = String(task.status ?? '').toLowerCase();
      const latestRun = task.recentRuns[0];
      const runStatus = String(latestRun?.status ?? '').toLowerCase();
      if (status === 'completed' || task.resolution) return 'completed';
      if (['failed', 'error', 'cancelled', 'timed_out'].includes(runStatus)) return 'blocked';
      if (['paused', 'blocked'].includes(status)) return 'blocked';
      if (['running', 'pending', 'queued', 'processing'].includes(runStatus)) return 'running';
      if (['completed', 'succeeded', 'success'].includes(runStatus)) return 'succeeded-active';
      return 'runnable';
    };
    const buckets = {
      completed: taskEvidence.filter(task => classify(task) === 'completed'),
      blocked: taskEvidence.filter(task => classify(task) === 'blocked'),
      running: taskEvidence.filter(task => classify(task) === 'running'),
      succeededActive: taskEvidence.filter(task => classify(task) === 'succeeded-active'),
      runnable: taskEvidence.filter(task => classify(task) === 'runnable'),
    };
    const hasActiveTasks =
      buckets.blocked.length > 0 ||
      buckets.running.length > 0 ||
      buckets.succeededActive.length > 0 ||
      buckets.runnable.length > 0;
    const sortReviewEvidence = (
      left: (typeof taskEvidence)[number],
      right: (typeof taskEvidence)[number]
    ): number =>
      String(right.updatedAt ?? right.lastRunAt ?? '').localeCompare(
        String(left.updatedAt ?? left.lastRunAt ?? '')
      ) || String(left.ticketId ?? left.id).localeCompare(String(right.ticketId ?? right.id));
    const takeReviewEvidence = (
      items: Array<(typeof taskEvidence)[number]>,
      limit: number
    ): Array<(typeof taskEvidence)[number]> =>
      items.slice().sort(sortReviewEvidence).slice(0, limit);
    const reviewEvidence = [
      ...takeReviewEvidence(buckets.blocked, 6),
      ...takeReviewEvidence(buckets.succeededActive, 6),
      ...takeReviewEvidence(buckets.running, 4),
      ...takeReviewEvidence(buckets.runnable, 6),
      ...takeReviewEvidence(buckets.completed, 2),
    ];
    const formatRows = (rows: typeof taskEvidence) =>
      rows.slice(0, 12).map(task => {
        const latestRun = task.recentRuns[0];
        const detail =
          latestRun?.errorDetails ??
          (latestRun && 'summary' in latestRun ? latestRun.summary : undefined) ??
          task.resolutionNote;
        return `- ${task.ticketId ?? task.id}: ${task.name}${detail ? ` — ${detail}` : ''}`;
      });
    const quickSummaryMarkdown = [
      '# Quick Summary',
      `Updated ${new Date().toISOString()} from ${taskEvidence.length} canonical task records and their latest known run.`,
      '',
      `- ${buckets.running.length} running`,
      `- ${buckets.succeededActive.length} succeeded but still active`,
      `- ${buckets.blocked.length} blocked or failed`,
      `- ${buckets.runnable.length} runnable or idle`,
      `- ${buckets.completed.length} completed`,
      '',
      '## Succeeded but still active',
      ...(formatRows(buckets.succeededActive).length
        ? formatRows(buckets.succeededActive)
        : ['- None']),
      '',
      '## Blocked or failed',
      ...(formatRows(buckets.blocked).length ? formatRows(buckets.blocked) : ['- None']),
      '',
      '## Running',
      ...(formatRows(buckets.running).length ? formatRows(buckets.running) : ['- None']),
      '',
      '## Runnable or idle',
      ...(formatRows(buckets.runnable).length ? formatRows(buckets.runnable) : ['- None']),
    ]
      .join('\n')
      .slice(0, WORKSPACE_TASK_REVIEW_MAX_MARKDOWN_LENGTH);
    const now = Date.now();
    const existing = await storageManager.get<WorkspaceTaskReviewArtifacts>(
      WORKSPACE_TASK_REVIEW_DATABASE,
      workspaceId
    );
    const previousReviewRequestedAt = existing?.agentReview.requestedAt;
    const reviewIntervalElapsed =
      !previousReviewRequestedAt ||
      now - previousReviewRequestedAt >= WORKSPACE_TASK_REVIEW_REFRESH_INTERVAL_MS;
    const reviewRefreshDue = hasActiveTasks && reviewIntervalElapsed;
    const reviewIsFresh =
      existing?.agentReview.status === 'ready' &&
      !reviewRefreshDue &&
      (existing.agentReview.sourceFingerprint === fingerprint || !hasActiveTasks);
    const artifacts: WorkspaceTaskReviewArtifacts = {
      version: 1,
      workspaceId,
      primaryEmployeeId,
      fingerprint,
      quickSummary: {
        markdown: quickSummaryMarkdown,
        updatedAt: now,
        taskCount: taskEvidence.length,
      },
      agentReview: reviewIsFresh
        ? existing.agentReview
        : {
            status: existing?.agentReview.markdown ? 'stale' : 'loading',
            ...(existing?.agentReview.markdown ? { markdown: existing.agentReview.markdown } : {}),
            ...(existing?.agentReview.updatedAt
              ? { updatedAt: existing.agentReview.updatedAt }
              : {}),
            requestedAt: reviewRefreshDue ? now : previousReviewRequestedAt,
            sourceFingerprint: fingerprint,
          },
    };
    await storageManager.put(WORKSPACE_TASK_REVIEW_DATABASE, workspaceId, artifacts);
    const rangeLabel = parseOptionalNonEmptyString(args.rangeLabel) ?? 'the current Tasks view';
    // A fixed review session grows without bound and p1_chat treats subsequent prompts as a bare
    // continuation of the old conversation. Keep each rate-limited review attempt isolated so it
    // receives the current bounded evidence and never hydrates the historical audit transcript.
    const reviewSessionId = [
      'workspace-task-quality-review',
      workspaceId,
      fingerprint.slice(0, 12),
      Math.floor(now / WORKSPACE_TASK_REVIEW_REFRESH_INTERVAL_MS),
    ].join('-');
    const prompt = [
      'You are the canonical workspace primary agent performing an operator-facing task-system audit.',
      'Use only the canonical task records and bounded recent run evidence below. Do not hydrate or scan full sessions.',
      'Audit evidence quality, acceptance criteria, stale or paused work, incorrectly completed work, duplicates, blockers, running work, and safely runnable work.',
      'For every task that is not finishing, name the concrete evidence-backed stall cause. Distinguish succeeded-but-active, failed, running, idle, blocked, duplicate, and genuinely complete work.',
      'Follow up only in an identified original task session. Never create a replacement task, duplicate a run, or create a new recovery session.',
      'When evidence proves a task or todo was incorrectly resolved, reopen it using the canonical task/todo action if supported. Otherwise recommend the exact correction.',
      'Request clarification only for a genuine user blocker; repair and continue recoverable runtime, tooling, authentication, or deployment failures autonomously.',
      'If evidence is insufficient, say exactly what evidence is missing instead of guessing.',
      'Return concise Markdown with sections: Evidence quality, Incorrectly resolved, Duplicates, Blockers and stalls, Runnable, Continuations. Keep issue keys/task ids and concrete causes visible.',
      `Workspace: ${workspaceId}`,
      `UI range context: ${rangeLabel}`,
      `Canonical inventory counts: ${JSON.stringify({
        total: taskEvidence.length,
        blocked: buckets.blocked.length,
        succeededActive: buckets.succeededActive.length,
        running: buckets.running.length,
        runnable: buckets.runnable.length,
        completed: buckets.completed.length,
      })}`,
      `Deterministic high-signal sample (${reviewEvidence.length} of ${taskEvidence.length} canonical tasks):`,
      JSON.stringify(reviewEvidence),
    ].join('\n');
    if (reviewRefreshDue && !activeWorkspaceTaskReviews.has(workspaceId)) {
      const toolsProvider = container.resolve(ToolsProviderService);
      const reviewPromise = toolsProvider
        .executeTool(
          'p1_chat',
          {
            action: 'send_message',
            employee_id: primaryEmployeeId,
            create_session_id: reviewSessionId,
            message: prompt,
            await_response: true,
            await_final_message: true,
            completion_mode: 'finalized',
            hidden: true,
            focus: false,
            // The bounded evidence is embedded above. Giving the reviewer p1_task lets it call
            // summarize_workspace recursively, producing nested reviews and unbounded Tasks.
            tool_ids: ['p1_system'],
            workspace_id: workspaceId,
            context: {
              timeoutMs: 120_000,
              workspaceTaskQualityReview: true,
              taskCount: taskEvidence.length,
              sourceFingerprint: fingerprint,
            },
          },
          {
            ...context,
            id: context?.id ?? `task-quality-review-${workspaceId}`,
            employeeId: primaryEmployeeId,
            sessionId: reviewSessionId,
            metadata: {
              ...context?.metadata,
              workspaceTaskQualityReview: true,
            },
          }
        )
        .then(async reviewResult => {
          const resultText = reviewResult.isError ? undefined : readToolResultText(reviewResult);
          const reviewConversation = await container
            .resolve(ChatHistoryService)
            .getConversationById(reviewSessionId, primaryEmployeeId, {
              includeMessages: true,
              includeToolExecutions: false,
              includeFullToolData: false,
              messageLimit: 8,
              messageOffset: 0,
            })
            .catch(() => null);
          const latestAssistantMessage = reviewConversation?.messages
            ?.slice()
            .reverse()
            .find(message => message.role === 'assistant' && typeof message.content === 'string');
          const historyText =
            typeof latestAssistantMessage?.content === 'string'
              ? latestAssistantMessage.content.trim()
              : undefined;
          const historyTimestamp = latestAssistantMessage?.timestamp
            ? new Date(latestAssistantMessage.timestamp).getTime()
            : Number.NaN;
          const responseText = isTaskQualityReviewText(resultText)
            ? resultText
            : isTaskQualityReviewText(historyText) &&
                Number.isFinite(historyTimestamp) &&
                historyTimestamp >= now - 1_000
              ? historyText
              : undefined;
          const latest =
            (await storageManager.get<WorkspaceTaskReviewArtifacts>(
              WORKSPACE_TASK_REVIEW_DATABASE,
              workspaceId
            )) ?? artifacts;
          await storageManager.put(WORKSPACE_TASK_REVIEW_DATABASE, workspaceId, {
            ...latest,
            agentReview: responseText
              ? {
                  status: 'ready',
                  markdown: responseText.slice(0, WORKSPACE_TASK_REVIEW_MAX_MARKDOWN_LENGTH),
                  updatedAt: Date.now(),
                  requestedAt: latest.agentReview.requestedAt,
                  sourceFingerprint: fingerprint,
                }
              : {
                  ...latest.agentReview,
                  ...(isTaskQualityReviewText(historyText)
                    ? {
                        markdown: historyText.slice(0, WORKSPACE_TASK_REVIEW_MAX_MARKDOWN_LENGTH),
                        updatedAt: Number.isFinite(historyTimestamp)
                          ? historyTimestamp
                          : latest.agentReview.updatedAt,
                      }
                    : {}),
                  status:
                    isTaskQualityReviewText(historyText) || latest.agentReview.markdown
                      ? 'stale'
                      : 'error',
                  error: reviewResult.isError
                    ? (truncateTaskEvidence(reviewResult) ?? 'Agent review failed')
                    : 'Workspace primary agent returned no new review text.',
                },
          });
        })
        .catch(error => {
          console.warn('[TaskTool] Failed to refresh workspace task quality review:', error);
        })
        .finally(() => {
          activeWorkspaceTaskReviews.delete(workspaceId);
        });
      activeWorkspaceTaskReviews.set(workspaceId, reviewPromise);
    }
    return this.createSuccessResult(
      {
        success: true,
        action: 'summarize_workspace',
        workspaceId,
        primaryEmployeeId,
        artifacts,
      },
      quickSummaryMarkdown
    );
  }
  // ─────────────────────────────────────────────────────────────
  // ACTIVE COUNT
  // ─────────────────────────────────────────────────────────────

  private async getActiveTaskCount(
    args: TaskToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const activeRuns = await container.resolve(DurableTaskRuntimeStore).listActive(500);
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const tasks = await this.taskService.getTasksForCapacity(activeRuns.map(run => run.taskId), scopedWorkspaceId);
    const visibleRuns: Array<{
      taskId: string;
      name: string;
      priority?: Task['priority'];
      state: string;
      waitReason?: string;
      sessionId?: string;
    }> = [];
    for (const run of activeRuns) {
      const task = tasks.get(run.taskId);
      if (
        !task ||
        args._nativeConsoleAuthority && !args._nativeConsoleAuthority.canReadTask(task) ||
        (context?.employeeId && getConfiguredTaskEmployeeId(task) !== context.employeeId)
      ) {
        continue;
      }
      visibleRuns.push({
        taskId: task.id,
        name: task.name,
        ...(task.priority ? { priority: task.priority } : {}),
        state: run.state,
        ...(run.waitReason ? { waitReason: run.waitReason } : {}),
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
      });
    }
    const startingCount = visibleRuns.filter(run => run.state === 'starting').length;
    const runningCount = visibleRuns.filter(run => run.state === 'running').length;
    const activeCount = startingCount + runningCount;
    const capacity = getAutomaticProviderCapacity('task-scheduler');
    const finiteCapacity = Number.isFinite(capacity.maxConcurrent);
    const shouldQueueNewTasks = finiteCapacity && capacity.availableSlots <= 0;
    const advisory = `${activeCount} task runs are starting or running. ${finiteCapacity
      ? `${capacity.availableSlots} task-provider slots are currently available (limit ${capacity.maxConcurrent}).`
      : 'There is no configured task-provider slot limit;'} This read-only snapshot does not reserve a run.`;

    return this.createSuccessResult(
      {
        success: true,
        action: 'get_active_count',
        activeCount,
        startingCount,
        runningCount,
        activeProviderCount: capacity.activeCount,
        maxConcurrentProviders: Number.isFinite(capacity.maxConcurrent)
          ? capacity.maxConcurrent
          : null,
        availableProviderSlots: Number.isFinite(capacity.availableSlots)
          ? capacity.availableSlots
          : null,
        shouldQueueNewTasks,
        tasks: visibleRuns.slice(0, 20),
        advisory,
      },
      advisory
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST
  // ─────────────────────────────────────────────────────────────

  private readonly taskListSnapshots = new WeakMap<Task[], Map<string, Task[]>>();
  private readonly taskProjectResolvers = new WeakMap<
    Task[],
    Map<string, ReturnType<typeof createTaskProjectResolver>>
  >();

  private async listTasks(args: TaskToolArgs): Promise<CallToolResult> {
    const statusFilter = args.status as TaskStatus | undefined;
    const search = typeof args.search === 'string' ? args.search.toLowerCase().trim() : '';
    let projectId = parseOptionalNonEmptyString(args.project_id);
    const cycleFilter = parseOptionalNonEmptyString(args.cycle_start_date);
    if (cycleFilter && cycleFilter !== 'backlog' && !/^\d{4}-\d{2}-\d{2}$/.test(cycleFilter)) {
      return this.createErrorResult('Cycle filter must be a Monday ISO date or backlog');
    }
    if (cycleFilter && cycleFilter !== 'backlog') {
      const date = new Date(`${cycleFilter}T00:00:00.000Z`);
      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== cycleFilter ||
        date.getUTCDay() !== 1
      ) {
        return this.createErrorResult('Cycle filter must be a Monday ISO date or backlog');
      }
    }
    if (projectId && projectId !== 'unassigned') {
      const project = await this.resolveAccessibleTask(projectId, args);
      if (!project || project.kind !== 'project') {
        return this.createErrorResult(`Project not found or inaccessible: ${projectId}`);
      }
      projectId = project.id;
    }

    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const defaultWorkspaceId = getDefaultWorkspaceId(args);
    const strictWorkspaceScope = shouldUseStrictWorkspaceScope(args);
    // Task status is durable state. The board's hot list path must not inspect every task run or
    // session timeline: large task stores can otherwise exceed the remote generation proxy
    // deadline and render the board empty. Only the authorized output page reads scalar run
    // identities and execution evidence below; detail/run requests hydrate full evidence on demand.
    const allTasks = await this.taskService.listTaskBoardCandidates();
    const tasks=args._nativeConsoleAuthority?allTasks.filter(task=>args._nativeConsoleAuthority!.canReadTask(task)):allTasks;
    await args._nativeConsoleAuthority?.assertCurrent();
    // Reuse the authorized snapshot across pages; each filter/range is evaluated
    // against its SQL index rather than re-filtering and sorting the full catalogue.
    let scopedSnapshots = this.taskListSnapshots.get(tasks);
    if (!scopedSnapshots) {
      scopedSnapshots = new Map();
      this.taskListSnapshots.set(tasks, scopedSnapshots);
    }
    const includeCycleless =
      !!cycleFilter && cycleFilter !== 'backlog' && args.include_cycleless === true;
    const scope = JSON.stringify([
      args._nativeConsoleAuthority?.employeeId,
      args._nativeConsoleAuthority?.deviceId,
      scopedWorkspaceId,
      defaultWorkspaceId,
      strictWorkspaceScope,
      args.kind,
      projectId,
      cycleFilter,
      includeCycleless,
      args.needs_attention === true,
    ]);
    let scopedTasks = scopedSnapshots.get(scope);
    let projectResolvers = this.taskProjectResolvers.get(tasks);
    if (!projectResolvers) {
      projectResolvers = new Map();
      this.taskProjectResolvers.set(tasks, projectResolvers);
    }
    const authorizationScope = JSON.stringify([
      scopedWorkspaceId,
      defaultWorkspaceId,
      strictWorkspaceScope,
    ]);
    let projectResolver = projectResolvers.get(authorizationScope);
    if (!projectResolver) {
      projectResolver = createTaskProjectResolver(
        tasks.filter(task =>
          isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
            strict: strictWorkspaceScope,
          })
        )
      );
      projectResolvers.set(authorizationScope, projectResolver);
    }
    if (!scopedTasks) {
      scopedTasks = tasks.filter(
        task =>
          isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId, {
            strict: strictWorkspaceScope,
          }) &&
          (!args.kind || (task.kind ?? 'task') === args.kind) &&
          (args.needs_attention !== true || Boolean(task.attentionReason?.trim())) &&
          (!cycleFilter ||
            (cycleFilter === 'backlog'
              ? !task.cycleStartDate && task.kind !== 'project'
              : task.cycleStartDate === cycleFilter ||
                task.workedCycleStartDates?.includes(cycleFilter) ||
                (includeCycleless && !task.cycleStartDate && task.kind !== 'project'))) &&
          (!projectId ||
            (projectId === 'unassigned'
              ? projectResolver.resolve(task).status === 'none' && task.kind !== 'project'
              : projectResolver.resolve(task).projectId === projectId))
      );
      scopedSnapshots.set(scope, scopedTasks);
    }
    const { page, total, hasMore, nextCursor } = await container
      .resolve(FileStorageManager)
      .queryTaskList(scopedTasks, {
        scope,
        status: statusFilter,
        search,
        prioritizeActionable: args.prioritize_actionable === true,
        rangeStart: args.range_start,
        rangeEnd: args.range_end,
        dateField: args.date_field,
        limit: args.limit,
        cursor: args.cursor,
      });

    const enriched = await this.taskService.attachCanonicalProgress(
      await this.taskService.projectTaskPageExecution((await this.taskService.hydrateTaskBoardPage(page)).map(projectResolver.project))
    );

    return this.createSuccessResult(
      {
        success: true,
        action: 'list',
        tasks:
          args.summary_only === true
            ? materializeTasksForOutput(enriched).map(summarizeTaskForNavigation)
            : compactTasksForList(materializeTasksForOutput(enriched)),
        total,
        hasMore,
        ...(nextCursor ? { nextCursor } : {}),
      },
      this.formatListSummary(enriched, { total, hasMore })
    );
  }

  // ─────────────────────────────────────────────────────────────
  // GET
  // ─────────────────────────────────────────────────────────────

  private async notificationPreferences(args: TaskToolArgs, context?: ToolExecutionContext): Promise<CallToolResult> {
    const service = this.employeeManagementService ?? container.resolve(EmployeeManagementService);
    const fields = {
      notifications_from_ics: 'notificationsFromICs',
      notifications_from_managers: 'notificationsFromManagers',
      task_created: 'taskCreated',
      cross_agent_communication: 'crossAgentCommunication',
    } as const;
    let updates: Record<string, boolean> | undefined;
    if (args.action === 'set_notification_preferences') {
      const preferences = (args as Record<string, unknown>).preferences;
      if (!isRecord(preferences) || !Object.keys(preferences).length ||
        Object.entries(preferences).some(([key, value]) => !Object.prototype.hasOwnProperty.call(fields, key) || typeof value !== 'boolean')) {
        return this.createErrorResult('Provide known boolean notification preferences');
      }
      updates = Object.fromEntries(Object.entries(preferences).map(([key, value]) =>
        [fields[key as keyof typeof fields], value])) as Record<string, boolean>;
    }
    const response = await service.manageUserNotificationPreferences(context, updates);
    const preferences = response.preferences;
    return this.createSuccessResult({
      success: true, action: args.action, scope: 'user',
      preferences: {
        notificationsFromICs: preferences.notificationsFromICs,
        notificationsFromManagers: preferences.notificationsFromManagers,
        taskCreated: preferences.taskCreated,
        crossAgentCommunication: preferences.crossAgentCommunication,
      },
    }, args.action === 'set_notification_preferences' ? 'Notification preferences saved.' : 'Notification preferences loaded.');
  }

  private async listTaskAttention(args: TaskToolArgs, context?: ToolExecutionContext): Promise<CallToolResult> {
    const deadlineAt = Date.now() + 20000;
    const storage = container.resolve(FileStorageManager);
    // Team selection is installed device configuration; request/session IDs grant no access.
    const workspace = await resolveWorkspaceScope(storage, {}, context);
    if (workspace.workspaceIdSource !== 'device' || !workspace.workspaceId)
      return this.createErrorResult('An assigned device team is required for attention');
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId);
    const actors = assignments.filter(entry => entry.employeeId === context?.employeeId &&
      entry.primaryLaptopDeviceId === getLocalSessionDeviceId());
    const actor = actors.length === 1 ? actors[0] : undefined;
    if (!actor)
      return this.createErrorResult('Attention requires the authenticated workspace employee');
    const allowedOwners = new Set([context!.employeeId, ...assignments
      .filter(entry => actor && entry.managerEmployeeId === actor.employeeId).map(entry => entry.employeeId)]);
    const scope = createHash('sha256').update(JSON.stringify([workspace.workspaceId, context?.employeeId, context?.sessionId, context?.employeeTaskDelegation?.employeeTaskId])).digest('hex');
    const after = readAttentionCursor(args.cursor, scope);
    const limit = args.limit ?? 25;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      return this.createErrorResult('Attention limit must be between 1 and 50');
    const tasks = (await this.taskService.listTasks({
      workspaceId: workspace.workspaceId, includeLatestRuns: false,
      includeFastRunState: false, includeSessionMetadata: false,
    })).filter(task => isTaskAccessibleForWorkspaceScope(task, workspace.workspaceId, workspace.defaultWorkspaceId, { strict: true }) &&
      allowedOwners.has(task.delegatedExecution?.employeeId ?? getTaskDefinitionEmployeeId(task) ?? '') &&
      (!context?.employeeTaskDelegation || task.id === context.employeeTaskDelegation.employeeTaskId))
      .sort((a, b) => a.id.localeCompare(b.id));
    const candidates = tasks.filter(task => !after || task.id.localeCompare(after) > 0);
    const page: Task[] = [];
    const authorizedById = new Map(tasks.map(task => [task.id, task]));
    const attention = [];
    const unavailableTaskIds: string[] = [];
    for (const candidate of candidates.slice(0, limit)) {
      // Leave unscanned rows behind the returned cursor. This includes time to
      // acquire an exact read receipt without creating an uninvoked reservation.
      if (deadlineAt - Date.now() <= 6000) break;
      page.push(candidate);
      const task = materializeTaskForOutput(candidate);
      const target = task.chatTarget;
      let state: AttentionSessionState = { awaitingUserMessage: task.delegatedExecution?.reportedStatus === 'needs_input' };
      if (target?.deviceId === getLocalSessionDeviceId()) {
        try {
        const conversation = await Promise.race([container.resolve(ChatHistoryService).getConversationById(
          target.sessionId, target.employeeId,
          { includeMessages: false, includeToolExecutions: true, includeFullToolData: false, toolExecutionLimit: 20 }
        ), new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), Math.max(1, deadlineAt - Date.now())); timer.unref?.(); })]);
        // The authorized canonical task target selected this read. Hydrated owner
        // metadata may differ and cannot grant or revoke access.
        if (conversation) state = {
          ...conversation.sessionContext,
          pendingExecution: conversation.toolExecutions?.some(execution =>
            (execution as { isExecuting?: boolean }).isExecuting === true || execution.result === 'PENDING_EXECUTION'),
        };
        else unavailableTaskIds.push(task.id);
        } catch { unavailableTaskIds.push(task.id); }
      } else if (target && task.delegatedExecution?.role === 'manager' && task.delegatedExecution.runId) {
        try {
          const result = await executeEmployeeTaskOperation({
            action: 'get_run', taskId: task.id, runId: task.delegatedExecution.runId,
            employee_id: task.delegatedExecution.employeeId,
          }, context!, { deadlineAt });
          const outcome = result._meta?.result as P1TaskGetRunOutput | undefined;
          if (result.isError || outcome?.taskId !== task.id || outcome.run?.taskId !== task.id ||
            outcome.run.id !== task.delegatedExecution.runId || outcome.employeeId !== target.employeeId ||
            outcome.run.chatSessionId !== target.sessionId || outcome.activity?.status !== 'available' ||
            outcome.activity.session_id !== target.sessionId) {
            unavailableTaskIds.push(task.id);
          } else {
            task.latestRunStatus = outcome.run.status;
            state = {
              awaitingUserMessage: outcome.activity.blocker?.kind === 'input',
              hasPendingApproval: outcome.activity.blocker?.kind === 'approval',
              pendingExecution: !outcome.run.finishedAt && outcome.activity.provider_owner_present,
              executionStatus: outcome.activity.blocker?.kind === 'execution' ? 'blocked' : outcome.durable_state?.status,
            };
          }
        } catch { unavailableTaskIds.push(task.id); }
      } else if (target) {
        unavailableTaskIds.push(task.id);
      }
      const item = projectTaskAttention(task, {
        ...state,
        blockedDependencyIds: task.blockedByTaskIds?.filter(id => {
          const dependency = authorizedById.get(id);
          return dependency !== undefined && dependency.status !== 'completed';
        }),
      });
      if (item) {
        const chatUrl = target ? new URL(buildRemoteBrowserRoutePath('deviceChatSession', {
          deviceId: target.deviceId, sessionId: target.sessionId,
        }), getAppBaseUrl()) : undefined;
        if (chatUrl) {
          chatUrl.searchParams.set('employeeId', target!.employeeId);
          chatUrl.searchParams.set('taskId', task.id);
        }
        attention.push({ ...item, ...(chatUrl ? { chatUrl: chatUrl.toString() } : {}) });
      }
    }
    if (page.length < Math.min(limit, candidates.length)) {
      unavailableTaskIds.push(...candidates.slice(page.length, limit).map(task => task.id));
    }
    const hasMore = candidates.length > page.length;
    return this.createSuccessResult({
      success: true, action: 'attention', tasks: attention, scannedCount: page.length, hasMore, unavailableTaskIds,
      ...(hasMore && page.length ? { nextCursor: attentionCursor(scope, page[page.length - 1].id) } :
        hasMore && args.cursor ? { nextCursor: args.cursor } : {}),
    }, `${attention.length} task(s) need attention on this page.${hasMore ? page.length ? ' Continue with nextCursor; unscanned candidates remain.' : ' Read budget exhausted before scanning; retry the same cursor.' : ''}`);
  }

  private async getTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for get action');
    }

    // Reads must preserve historical and manager records even when their execution payload
    // no longer passes the current tool schema. Workspace authorization still applies.
    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (!hasTaskIdentity(task)) {
      return this.createErrorResult(`Task data is incomplete for ${taskId}`);
    }

    // Exact details use the same authorized resolver as get, without loading
    // every task/run merely to classify one historic parent reference.
    const ancestry = [task];
    const resolvedAliases: { task: Task; identifier: string }[] = [];
    const seen = new Set([task.id]);
    let ancestor = task;
    for (let depth = 0; depth < 64 && ancestor.parentTaskId; depth++) {
      const identifier = ancestor.parentTaskId.trim();
      const parent = await this.resolveAccessibleTask(identifier, args);
      if (!parent) break;
      resolvedAliases.push({ task: parent, identifier });
      if (seen.has(parent.id)) break;
      ancestry.push(parent);
      seen.add(parent.id);
      if (parent.kind === 'project') break;
      ancestor = parent;
    }
    const projectResolver = createTaskProjectResolver(ancestry, resolvedAliases);

    // A delegated create may start its run even if the manager's signed response
    // times out. Include the persisted run identity in the exact recovery read so
    // the manager can link its canonical task to the already-running chat.
    const latestRun =
      task.delegatedExecution?.role === 'employee'
        ? (await this.taskService.listTaskRuns(task.id))[0]
        : undefined;
    const outputTask = materializeTaskForOutput({
      ...(await this.taskService.attachCanonicalProgress([projectResolver.project(task)], latestRun))[0],
      participantEmails: await this.taskService.resolveTaskParticipantEmails(task),
    });
    const chatLink = buildTaskChatRouteLink(outputTask);
    return this.createSuccessResult(
      {
        success: true,
        action: 'get',
        task: outputTask,
        chatLink,
        ...(latestRun
          ? {
              runId: latestRun.id,
              ...(latestRun.chatSessionId ? { sessionId: latestRun.chatSessionId } : {}),
            }
          : {}),
      },
      this.formatTaskSummary(task) + (chatLink ? `\n\n[Open original task chat](${chatLink})` : '')
    );
  }

  private async sendIntroEmail(args: TaskToolArgs): Promise<CallToolResult> {
    if (!args.taskId || !args.recipientEmail || !args._contextEmployeeId) {
      return this.createErrorResult(
        'Intro requires a task, recipient chat, email, and authenticated local agent context.'
      );
    }
    const task = await this.resolveAccessibleTask(args.taskId, args, { requireExecutable: true });
    if (
      !task ||
      task.status !== 'active' ||
      getTaskDefinitionEmployeeId(task) !== args._contextEmployeeId
    ) {
      return this.createErrorResult(
        'Intro requires the calling agent’s existing active email-trigger task.'
      );
    }
    const triggers = task.trigger.filter(
      trigger => trigger.type === 'email' && trigger.provider === 'gmail'
    );
    const trigger = triggers[0];
    if (triggers.length !== 1 || trigger.type !== 'email' || !trigger.mailbox || !trigger.to) {
      return this.createErrorResult(
        'Intro requires one explicit Gmail mailbox and reply alias on the existing task.'
      );
    }
    const employeeManagementService =
      this.employeeManagementService ?? container.resolve(EmployeeManagementService);
    const agent = await employeeManagementService.getAgent(args._contextEmployeeId, {
      skipProviderHydration: true,
    });
    const agentName = agent?.name?.trim();
    if (!agentName) return this.createErrorResult('The sender agent name is unavailable.');
    const relay = container.resolve(TaskEmailRelayService);
    const recipientEmail = args.recipientEmail.trim().toLowerCase();
    const inbound = {
      eventType: 'gmail.message_received',
      messageId: 'intro-policy-check',
      threadId: 'intro-policy-check',
      subject: `Re: Meet ${agentName} — your Aglit assistant`,
      text: 'Please help with this task.',
      fromEmail: recipientEmail,
      toEmails: [trigger.to],
      ccEmails: [],
      references: [],
      receivedAt: new Date().toISOString(),
    };
    if (!matchesInboundEmailTrigger(inbound, trigger)) {
      return this.createErrorResult(
        'The existing email trigger does not accept replies from this recipient.'
      );
    }
    const access = await relay.evaluateAccessPolicyForInbound(inbound, trigger);
    if (!access.allowed) {
      return this.createErrorResult(
        'The recipient is not authorized by the existing email access policy. No access was granted.'
      );
    }
    const teamConfigurationId = getScopedWorkspaceId(args);
    if (!teamConfigurationId)
      return this.createErrorResult('The email task has no configured team.');
    const sessionId =
      args.session_id ||
      (await getOrCreateTaskIntroSession(
        {
          taskId: task.id,
          employeeId: args._contextEmployeeId,
          recipientEmail,
        },
        {
          employeeManagementService,
          storageManager: container.resolve(FileStorageManager),

          systemSettingsService: container.resolve(SystemSettingsService),
          pendingUserMessageService: container.resolve(PendingUserMessageService),

          taskService: this.taskService,
        }
      ));
    const result = await relay.sendIntroEmail({
      employeeId: args._contextEmployeeId,
      sessionId,
      recipientEmail,
      mailboxEmail: trigger.mailbox!,
      replyAlias: trigger.to!,
      agentName,
      emailTaskId: task.id,
    });
    if (!result.sent)
      return this.createErrorResult(result.error || result.reason || 'Intro was not sent.');
    return this.createSuccessResult(
      {
        success: true,
        action: 'send_intro_email',
        taskId: task.id,
        session_id: sessionId,
        ...result,
      },
      result.alreadySent
        ? 'Intro already sent; returning its original Gmail receipt.'
        : 'Intro sent; recipient login and reply verification remain pending.'
    );
  }

  private async addTaskParticipant(args: TaskToolArgs): Promise<CallToolResult> {
    const email = parseOptionalNonEmptyString(args.email);
    if (!args.task_id || !email) {
      return this.createErrorResult('task_id and email are required for add_participant');
    }
    const task = await this.resolveAccessibleTask(args.task_id, args, { requireExecutable: true });
    if (!task) return this.createErrorResult(`Task not found: ${args.task_id}`);
    const target = materializeTaskForOutput(task).chatTarget;
    if (!target || target.deviceId !== getLocalSessionDeviceId()) {
      return this.createErrorResult(
        'Participant access requires an existing task chat on its owning device.'
      );
    }
    const participants = await container
      .resolve(ChatHistoryService)
      .addSessionParticipantEmail(target.employeeId, target.sessionId, email);
    return this.createSuccessResult(
      {
        success: true,
        action: 'add_participant',
        task_id: task.id,
        email: email.toLowerCase(),
        participant_emails: participants,
      },
      `Added ${email} to the existing task chat.`
    );
  }

  private async openProjectChat(args: TaskToolArgs): Promise<CallToolResult> {
    if (!args.task_id) return this.createErrorResult('task_id is required');
    const task = await this.resolveAccessibleTask(args.task_id, args, { requireExecutable: true });
    if (!task || task.kind !== 'project' || task.id !== args.task_id) {
      return this.createErrorResult('Project not found in this workspace');
    }
    const project = await this.taskService.openProjectChat(task.id);
    return this.createSuccessResult(
      { success: true, action: 'open_project_chat', task: materializeTaskForOutput(project) },
      `Project chat ready: ${project.name}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // RUN
  // ─────────────────────────────────────────────────────────────

  private async runTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;
    const requestedFocus = typeof args.focus === 'boolean' ? args.focus : undefined;
    const requestedAutoApproveTools =
      typeof (args as Record<string, unknown>).autoApproveTools === 'boolean'
        ? ((args as Record<string, unknown>).autoApproveTools as boolean)
        : undefined;

    if (!taskId) {
      return this.createErrorResult('taskId is required for run action');
    }

    const task = await this.resolveAccessibleTask(taskId, args, { requireExecutable: true });
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }
    if (!hasTaskIdentity(task)) {
      return this.createErrorResult(`Task data is incomplete for ${taskId}`);
    }

    const autoApproveTools =
      typeof requestedAutoApproveTools === 'boolean'
        ? requestedAutoApproveTools
        : resolveTaskAutoApproveDefault(task);

    const scheduler = container.resolve(TaskSchedulerService);
    const triggerSource = args.triggerSource === 'scenario' ? 'scenario' : 'manual';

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
      ...(typeof args.message === 'string' && args.message.trim().length > 0
        ? { message: args.message }
        : {}),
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
        // A direct p1_task run has manual/scenario provenance. Email reply context is injected only
        // by the authenticated email-trigger path; stored requester metadata is not provenance.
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
        ...(typeof executionContext?.suppressDesktopFocus === 'boolean'
          ? { suppressDesktopFocus: executionContext.suppressDesktopFocus }
          : requestedFocus === false
            ? { suppressDesktopFocus: true }
            : {}),
        // Task runs own scoped sessions. Never reuse the caller/root conversation here:
        // doing so injects unrelated history and lets a task mutate the wrong todo state.
        // Recovery targets the durable task/run IDs returned below.
      },
    };

    const hasToolArguments = Object.keys(toolArguments).length > 0;
    const hasRuntimeContext = Object.keys(runtime.toolExecutionContext).length > 0;
    const hasTaskExecutionOverride = true;

    let runResult: Awaited<ReturnType<TaskSchedulerService['runTaskNow']>>;
    try {
      runResult = await scheduler.runTaskNow(task.id, {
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
                // The signed delegation request is the exact launch identity;
                // model-supplied task inputs cannot select a run ID.
                ...(args._employeeTaskDelegation
                  ? { runId: args._employeeTaskDelegation.requestId }
                  : {}),
                ...(hasToolArguments ? { toolArguments } : {}),
                ...(hasTaskExecutionOverride ? { taskExecution: runtime.taskExecution } : {}),
                ...(hasRuntimeContext
                  ? { toolExecutionContext: runtime.toolExecutionContext }
                  : {}),
              },
            }
          : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const resourceUnavailable = message.startsWith('resource_unavailable:');
      if (resourceUnavailable && !args._employeeTaskDelegation) {
        return this.createSuccessResult({
          success: true,
          action: 'run',
          status: 'waiting',
          completionPending: true,
          taskId: task.id,
          reason: 'exclusive_resource_busy',
          resource_key: message.slice('resource_unavailable:'.length),
        });
      }
      if (!resourceUnavailable && !message.endsWith('cannot start: max_concurrency')) {
        throw error;
      }
      const queuedAt = new Date().toISOString();
      const queuedTrigger =
        Array.isArray(task.trigger) && task.trigger.length > 0
          ? task.trigger.map(trigger =>
              trigger?.type === 'time' && trigger.frequency === 'once'
                ? { ...trigger, runOnNextAvailability: true }
                : trigger
            )
          : task.trigger;
      await this.taskService.updateTask(task.id, {
        status: 'active',
        nextRunAt: queuedAt,
        ...(Array.isArray(task.trigger) && task.trigger.length > 0
          ? { trigger: queuedTrigger }
          : {}),
      });
      return this.createSuccessResult({
        success: true,
        action: 'run',
        status: resourceUnavailable ? 'waiting' : 'queued',
        completionPending: true,
        taskId: task.id,
        queuedAt,
        reason: resourceUnavailable ? 'exclusive_resource_busy' : 'max_concurrency',
        ...(resourceUnavailable
          ? { resource_key: message.slice('resource_unavailable:'.length) }
          : {}),
      });
    }

    const taskEmployeeId = runResult.employeeId ?? getConfiguredTaskEmployeeId(task);

    return this.createSuccessResult({
      success: true,
      action: 'run',
      status: 'started',
      completionPending: true,
      taskId: task.id,
      runId: runResult.runId,
      ...(runResult.sessionId ? { sessionId: runResult.sessionId } : {}),
      ...(taskEmployeeId ? { employeeId: taskEmployeeId } : {}),
      recovery: {
        tool: 'p1_task',
        action: 'get_run',
        taskId: task.id,
        runId: runResult.runId,
      },
    });
  }

  // ─────────────────────────────────────────────────────────────
  // CANCEL
  // ─────────────────────────────────────────────────────────────

  private async pauseTaskUntil(args: TaskToolArgs): Promise<CallToolResult> {
    const rawArgs = args as Record<string, unknown>;
    const taskId = readTaskScopedIdentifier(rawArgs, 'task_id', 'taskId');
    const explicitSessionId = readTaskScopedIdentifier(rawArgs, 'session_id', 'sessionId');
    const sessionId = explicitSessionId ?? (!taskId ? args._contextSessionId : undefined);
    const reason = parseOptionalNonEmptyString((args as Record<string, unknown>).reason);
    const condition = (args as Record<string, unknown>).condition;
    if (!reason || !condition || typeof condition !== 'object') {
      return this.createErrorResult('reason and condition are required.');
    }
    const scheduler = container.resolve(TaskSchedulerService);
    const task = taskId
      ? await this.resolveAccessibleTask(taskId, args)
      : sessionId
        ? await scheduler.getActiveTaskForSession(sessionId)
        : null;
    if (!task) {
      return this.createErrorResult(
        taskId ? `Task not found: ${taskId}` : 'No active task run matches the current session.'
      );
    }
    const pauseCondition = condition as Record<string, unknown>;
    let conditionLabel = 'The resource becomes available';
    if (pauseCondition.type === 'task_completed' || pauseCondition.type === 'action_completed') {
      const blockingTaskId = parseOptionalNonEmptyString(pauseCondition.task_id);
      const blockingTask = blockingTaskId
        ? await this.resolveAccessibleTask(blockingTaskId, args)
        : null;
      if (args._employeeTaskDelegation) {
        if (!blockingTask || blockingTask.id === task.id) {
          return this.createErrorResult(
            'Pause dependencies must be an existing, different task on the employee laptop'
          );
        }
        if (!isTeamTaskDependency(task, blockingTask)) {
          return this.createErrorResult('Pause dependencies must belong to the authenticated team');
        }
      }
      if (pauseCondition.type === 'task_completed') {
        conditionLabel = blockingTask?.name
          ? `${blockingTask.name} finishes`
          : 'The blocking task finishes';
      } else {
        const action = (blockingTask?.sequence as any)?.tool;
        conditionLabel =
          action?.id === pauseCondition.action_id &&
          typeof action?.label === 'string' &&
          action.label.trim()
            ? `${action.label.trim()} finishes`
            : 'The blocking action finishes';
      }
    }
    const resource = (args as Record<string, unknown>).resource as
      | { kind?: unknown; id?: unknown }
      | undefined;
    const resourceKey =
      resource?.kind === 'physical_iphone' && typeof resource.id === 'string'
        ? `physical_iphone:${resource.id.trim()}`
        : undefined;
    let durablePauseCondition = condition as Record<string, unknown>;
    const delegation = args._employeeTaskDelegation;
    const isManagerPause =
      Boolean(delegation) &&
      Boolean(args._contextSessionId) &&
      args._contextSessionId !== sessionId;
    if (delegation && isManagerPause) {
      const assignments = await getManagedWorkspaceDeviceAssignments(
        container.resolve(FileStorageManager),
        await requireConfiguredTeamId(container.resolve(FileStorageManager))
      );
      const manager = assignments.find(entry => entry.employeeId === delegation.managerEmployeeId);
      const managerProfile =
        manager &&
        (await getManagedWorkspaceAgent(
          container.resolve(FileStorageManager),
          await requireConfiguredTeamId(container.resolve(FileStorageManager)),
          manager.employeeId
        ));
      if (manager) {
        durablePauseCondition = {
          ...durablePauseCondition,
          pause_actor: {
            kind: 'agent',
            id: manager.employeeId,
            display_name: managerProfile?.name ?? manager.employeeId,
          },
        };
      }
    }
    const run = await scheduler.pauseTaskUntil({
      task,
      runId: readTaskScopedIdentifier(rawArgs, 'run_id', 'runId'),
      sessionId,
      callerSessionId: args._contextSessionId,
      reason,
      condition: durablePauseCondition,
      resourceKey,
    });
    return this.createSuccessResult({
      success: true,
      action: 'pause_until',
      task_id: task.id,
      run_id: run.id,
      session_id: run.sessionId ?? sessionId ?? '',
      status: 'waiting',
      task_name: task.name,
      ...(task.ticketId ? { ticket_id: task.ticketId } : {}),
      condition_label: conditionLabel,
      reason,
      condition,
    });
  }

  private async resumeTask(args: TaskToolArgs): Promise<CallToolResult> {
    const rawArgs = args as Record<string, unknown>;
    const taskId = readTaskScopedIdentifier(rawArgs, 'task_id', 'taskId');
    if (!taskId) return this.createErrorResult('task_id is required for resume action.');
    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) return this.createErrorResult(`Task not found: ${taskId}`);
    const run = await container
      .resolve(TaskSchedulerService)
      .resumeTaskRun(task, readTaskScopedIdentifier(rawArgs, 'run_id', 'runId'));
    return this.createSuccessResult({
      success: true,
      action: 'resume',
      task_id: task.id,
      resumed: Boolean(run),
      ...(run ? { run_id: run.id, session_id: run.sessionId ?? undefined } : {}),
    });
  }

  private async describePauseCondition(
    condition: Record<string, unknown> | null,
    args: TaskToolArgs
  ): Promise<string | null> {
    if (!condition) return null;
    if (condition.type !== 'task_completed' && condition.type !== 'action_completed')
      return 'The resource becomes available';
    const taskId = parseOptionalNonEmptyString(condition.task_id);
    const task = taskId ? await this.resolveAccessibleTask(taskId, args) : null;
    if (condition.type === 'task_completed')
      return task?.name ? `${task.name} finishes` : 'The blocking task finishes';
    const action = (task?.sequence as any)?.tool;
    return action?.id === condition.action_id &&
      typeof action?.label === 'string' &&
      action.label.trim()
      ? `${action.label.trim()} finishes`
      : 'The blocking action finishes';
  }

  private async cancelTask(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for cancel action');
    }

    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const scheduler = container.resolve(TaskSchedulerService);
    const schedulerCancelled = scheduler.requestCancel(task.id);
    const orphanCancelled = schedulerCancelled
      ? false
      : await scheduler.reconcileOrphanedRunningRunCancellation(task);
    const cancelled = schedulerCancelled || orphanCancelled;

    return this.createSuccessResult({
      success: true,
      action: 'cancel',
      taskId: task.id,
      cancelled,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RUNS
  // ─────────────────────────────────────────────────────────────

  private async listTaskRuns(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for list_runs action');
    }

    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const page = await this.taskService.getTaskRunSummaryPageForCanonicalTaskId(task.id, {
      limit: args.limit,
      cursor: args.cursor,
    });
    const taskEmployeeId = getConfiguredTaskEmployeeId(task);
    return this.createSuccessResult({
      success: true,
      action: 'list_runs',
      taskId: task.id,
      ...(taskEmployeeId ? { employeeId: taskEmployeeId } : {}),
      ...page,
      runs: page.runs.map(run => {
        const runEmployeeId = run.employeeId ?? taskEmployeeId;
        return {
          ...run,
          ...(runEmployeeId ? { employeeId: runEmployeeId } : {}),
        };
      }),
    });
  }

  private async getTaskRun(args: TaskToolArgs): Promise<CallToolResult> {
    const { taskId, runId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for get_run action');
    }
    if (!runId) {
      return this.createErrorResult('runId is required for get_run action');
    }

    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const detail = await this.taskService.getTaskRunDetail(task.id, runId);
    if (!detail) {
      return this.createErrorResult(`Task run not found: ${taskId}/${runId}`);
    }
    const { run } = detail;
    const runEmployeeId = extractTaskRunEmployeeId(run) ?? getConfiguredTaskEmployeeId(task);
    const durable = await container.resolve(DurableTaskRuntimeStore).get(runId);
    const activity = await readTaskRunActivity({
      taskId: task.id,
      employeeId: runEmployeeId,
      sessionId: typeof run.chatSessionId === 'string' ? run.chatSessionId : undefined,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      waitReason: durable?.taskId === task.id ? durable.waitReason : undefined,
      history: container.resolve(ChatHistoryService),
      hasProviderOwner: hasProviderInvocationOwnerForSession,
    });

    const aideEvidence = await readAideRunEvidence({
      task, run, deviceId: getLocalSessionDeviceId(),
      controller: new AideControllerService(container.resolve(FileStorageManager)),
      durable: container.resolve(DurableTaskRuntimeStore), tasks: this.taskService,
      history: container.resolve(ChatHistoryService), storage: container.resolve(FileStorageManager),
    });

    return this.createSuccessResult({
      success: true,
      action: 'get_run',
      activity,
      ...(aideEvidence ? { aideEvidence } : {}),
      taskId: task.id,
      task: {
        name: task.name || 'Untitled task',
        status: task.status || 'active',
      },
      ...(runEmployeeId ? { employeeId: runEmployeeId } : {}),
      run: {
        id: run.id,
        taskId: run.taskId,
        status: run.status,
        startedAt: run.startedAt,
        ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
        ...(run.chatSessionId ? { chatSessionId: run.chatSessionId } : {}),
        ...(run.summary ? { summary: run.summary.slice(0, 1200) } : {}),
        ...(run.errorDetails ? { errorDetails: run.errorDetails.slice(0, 1200) } : {}),
      },
      ...(durable?.taskId === task.id
        ? {
            durable_state: {
              status: durable.state,
              wait_reason: durable.waitReason,
              wait_condition: durable.waitCondition,
              condition_label: await this.describePauseCondition(durable.waitCondition, args),
            },
          }
        : {}),
    });
  }

  private async getWebhookConfig(): Promise<CallToolResult> {
    const config = await this.taskWebhookService.getConfig();
    return this.createSuccessResult({
      success: true,
      action: 'get_webhook_config',
      ...config,
    });
  }

  private async enableWebhook(_args: TaskToolArgs): Promise<CallToolResult> {
    const config = await this.taskWebhookService.enable();
    return this.createSuccessResult({
      success: true,
      action: 'enable_webhook',
      ...config,
    });
  }

  private async disableWebhook(_args: TaskToolArgs): Promise<CallToolResult> {
    const config = await this.taskWebhookService.disable();
    return this.createSuccessResult({
      success: true,
      action: 'disable_webhook',
      ...config,
    });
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

  private formatListSummary(tasks: Task[], page?: { total: number; hasMore: boolean }): string {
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

    const pageSummary = page
      ? `Showing ${tasks.length} of ${page.total} matching tasks${page.hasMore ? '; use nextCursor for more.' : '.'}`
      : 'Tasks found:';
    return [pageSummary, ...lines].join('\n');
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
    const lines = [`Task continuation decision: ${decision}`, `Rationale: ${rationale}`];
    if (candidates.length > 0) {
      lines.push('Candidates:');
      for (const candidate of candidates) {
        lines.push(
          `- ${candidate.ticketId || candidate.taskId}: ${candidate.name} (${candidate.status})`
        );
      }
    }
    return lines.join('\n');
  }
}
