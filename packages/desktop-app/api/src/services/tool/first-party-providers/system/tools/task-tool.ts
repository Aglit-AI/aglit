import { withProjectHint } from '../../../../devices/employee-task-project-binding';
import { agentChatPolicy } from '../../../../task/agent-chat-policy';
import { withTaskSubmission } from '../../../../task/task-submission-activity';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { CustomerGuestConsolePrincipal } from '../../../../sdk/customer-guest-console-principal';
import { readModelUsage, readTaskListCardFacts, readTaskListModelUsage } from '../../../../task/task-session-lifecycle';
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
  buildEmployeeChatPath,
  Task,
  TaskStatus,
  UpdateTaskRequest,
} from '@aglit-ai/types';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { container } from 'tsyringe';

import { PathManager } from '../../../../../utils/path-manager';
import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { desktopTeamExtension, TEAM_UNAVAILABLE_MESSAGE } from '../../../../../edition';
import { ChatHistoryService, readSessionConfig } from '../../../../chat/chat-history-service';
import {
  getAutomaticProviderCapacity,
  hasProviderInvocationOwnerForSession,
} from '../../../../chat/chat-orchestrator-service';
import { compactDirectorSummary } from '../../../../chat/director-speak-sanitizer';
import { taskCardIncidentScope } from '../../../../chat/chat-incidents';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveTaskContinuationSender } from '../../../../chat/task-continuation-sender';
import { randomUUID } from 'node:crypto';
import { readSessionUserTurnTimestamps } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { containsReservedAttribution } from '@aglit-ai/runtime-api/provider/prompt';
import { saveFirstInput } from '../../../../chat/task-first-input';
import { resolveAuthenticatedMessageAuthor, resolveLocalSdkMessageAuthor } from '../../../../chat/authenticated-message-author';
import { FollowUpNotDeliveredError } from '../../../../chat/follow-up-delivery';
import { resolveMessageOrigin } from '../../../../chat/message-origin-runtime';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { reportUnexpectedDelegatedProjectError } from '../../../../devices/reassignment-project-diagnostics';
import { releaseProviderInvocationsForSession } from '../../../../chat/chat-orchestrator-service';
import { SessionTodoService } from '../../../../chat/session-todo-service';
import { executeEmployeeTaskOperation } from '../../../../devices/employee-task-dispatch';
import { SystemSettingsService } from '../../../../system-settings-service';
import { DurableTaskRuntimeStore } from '../../../../../runtime/desktop-task-runtime';
import { resolveTaskChatTarget, resolveTaskUsageChat, withResolvedTaskChatTarget } from '../../../../task/task-chat-target';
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
import { createTaskParentResolver } from '../../../../task/task-parent-reference';
import { pausedRunSummary } from '../../../../task/task-execution-projection';
import { readTaskRunActivity } from '../../../../task/task-run-activity';
import {
  TaskExecutionService,
  getConfiguredTaskEmployeeId,
} from '../../../../task/task-execution-service';
import { TaskService } from '../../../../task/task-service';
import type { TaskCreationAudience } from '../../../../task/task-creation-audience';
import { ReassignmentProjectResolutionError, resolveReassignmentProject, type ReassignmentProject } from '../../../../devices/task-reassignment-project';
import { assertTaskNotReassigning } from '../../../../devices/task-reassignment-state';
import { handleTaskApprovalAction } from '../../../../task/task-approval-runtime';
import { TASK_APPROVAL_ACTIONS } from '../../../../task/task-approval-oversight';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import { TaskWebhookService } from '../../../../task/task-webhook-service';
import { recordProjectProgress } from '../../../../task/canonical-work-progress';
import { attentionCursor, readAttentionCursor, projectTaskAttention, type AttentionSessionState } from '../../../../task/task-attention';
import { getAppBaseUrl } from '../../../../../config/remote-config';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { ToolsProviderService } from '../../../tools-provider-service';
import { BaseTool } from '../../base-tool';
import {
  authorizeTaskAction,
  explicitTaskCancel,
  explicitTaskCompletion,
  taskActionIdentifier,
} from './task-action-authorization';

type FlattenGeneratedInput<T> = {
  [K in T extends unknown ? keyof T : never]?: T extends { [P in K]?: infer V } ? V : never;
};

function taskConcurrencyFields(args: TaskToolArgs) {
  const {teamConcurrencyId, teamMaxConcurrency, employeeConcurrencyId, employeeMaxConcurrency} =
    args as TaskToolArgs & Pick<CreateTaskRequest,'teamConcurrencyId'|'teamMaxConcurrency'|'employeeConcurrencyId'|'employeeMaxConcurrency'>;
  return {teamConcurrencyId, teamMaxConcurrency, employeeConcurrencyId, employeeMaxConcurrency};
}

type TaskAction = P1TaskInput['action'];

type TaskToolRuntimeArgs = {
  // Injected routing/handoff state, deliberately absent from the public p1_task input schema.
  notifications?: boolean;
  require_review?: boolean;
  delegation_message?: string;
  hints?: unknown;
  onComplete?: unknown;
  estimated_duration_minutes?: number;
  rangeStartMs?: number;
  rangeEndMs?: number;
  rangeLabel?: string;
  swarm_until?: number;
  swarm_minutes?: number;
  prioritize_actionable?: boolean;
  reason?: string;
  complete_session_id?: string;
};

type TaskToolArgs = FlattenGeneratedInput<P1TaskInput> &
  TaskToolRuntimeArgs & {
    category?: string;
    model?: string;
    provider?: string;
    chat_model?: string;
    sort?: string;
    empty_if_project_unavailable?: boolean;
    autoApproveTools?: boolean;
    _nativeConsoleAuthority?: CustomerGuestConsolePrincipal;
    _contextEmployeeId?: string;
    _contextSessionId?: string;
    _publicApiAccessToken?: string;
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

import { parseSessionHints } from '../../../session-hints';
import { parseCompletionTask } from '../../../../task/task-completion';

const buildDefaultChatTaskSequence = (
  args: TaskToolArgs,
  autoApproveTools = true
): CreateTaskRequest['sequence'] => {
  const contextEmployeeId =
    parseOptionalNonEmptyString(args._contextEmployeeId) ??
    parseOptionalNonEmptyString((args as Record<string, unknown>).employeeId);
  if (!contextEmployeeId || contextEmployeeId === 'root-agent')
    throw new Error('Task creation requires an authenticated employee.');
  const name = parseOptionalNonEmptyString(args.name) ?? 'Task';
  const description = parseOptionalNonEmptyString(args.description);
  const delegationMessage = parseOptionalNonEmptyString(args.delegation_message);
  const message = delegationMessage ?? (description ? `${name}\n\n${description}` : name);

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
          ...(args.provider ? { provider: args.provider } : {}),
          ...(args.chat_model ? { chat_model: args.chat_model } : {}),
          ...(args.hints !== undefined ? {hints:parseSessionHints(args.hints)} : {}),
        },
        metadata: {
          taskExecution: {
            autoApproveTools,
            // Explicit handoff constraints are independent of the task display text.
            ...(delegationMessage ? { objectiveSource: 'delegation' } : {}),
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
  if (readRecord(readRecord(config?.metadata)?.taskExecution)?.objectiveSource === 'delegation')
    return false;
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

// Keep the immutable ID in structured results; use the team ticket in model-facing text.
const getTaskReferenceForOutput = (task: Task): string => getTaskTicketIdForOutput(task) ?? task.id;

const getTaskChatSessionIdForOutput = (task: Task): string | undefined =>
  getTaskRecordString(task, 'chatSessionId');

const getTaskEmployeeIdForOutput = (task: Task): string | undefined =>
  parseOptionalNonEmptyString(getConfiguredTaskEmployeeId(task)) ??
  getTaskRecordString(task, 'employeeId');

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


// Agents waiting on another task tend to call get in a tight loop (2,170 reads
// in 70 minutes on one device), and each read competes with every Console
// request on the main thread. Pace repeated reads of the same task from the
// same agent chat to one per interval. Console, desktop UI and CLI reads are
// never delayed: they ask not to be recorded (persistExecution: false), and a
// Console chat header passes its chat session, so the session alone cannot
// tell them apart from an agent. Paced callers waiting at the same time share
// one slot; stacking them made the fourth concurrent read wait 45 s.
const AGENT_TASK_POLL_INTERVAL_MS = 15_000;
const AGENT_TASK_POLL_LIMIT = 2_000;
const agentTaskPollAt = new Map<string, number>();
async function paceAgentTaskPoll(sessionId: unknown, taskId: unknown, context?: ToolExecutionContext): Promise<void> {
  if (context?.persistExecution === false) return;
  if (typeof sessionId !== 'string' || !sessionId || typeof taskId !== 'string' || !taskId) return;
  const key = sessionId + '\n' + taskId.trim();
  const now = Date.now();
  const previous = agentTaskPollAt.get(key);
  const due = previous === undefined ? now
    : previous > now ? previous : Math.max(now, previous + AGENT_TASK_POLL_INTERVAL_MS);
  const wait = due - now;
  agentTaskPollAt.delete(key);
  agentTaskPollAt.set(key, due);
  while (agentTaskPollAt.size > AGENT_TASK_POLL_LIMIT) {
    agentTaskPollAt.delete(agentTaskPollAt.keys().next().value as string);
  }
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
}
/**
 * Why a cancel that names a chat is refused, or undefined when it is honoured. The named
 * chat must be the task's own. The sender must be that chat (the assignee), the chat that
 * created the task, or the signed-in person's CLI on this computer; a delegating manager
 * cancels through its own path and never names a chat. Every refusal is logged.
 */
function agentTerminationRefusal(task: Task, employeeId: string | undefined,
  callerSessionId: string | undefined, terminatingSessionId: string, localSdkOperator: boolean): string | undefined {
  const creator = Boolean(callerSessionId) && task.creationOrigin?.employeeId === employeeId &&
    task.creationOrigin?.sessionId === callerSessionId;
  const refusal = !employeeId ? 'An employee chat is required to cancel a task.'
    : task.isSystemTask ? 'System tasks cannot be cancelled.'
    : task.kind === 'project' ? 'A project is closed from its project page, not cancelled from a chat.'
    : task.delegatedExecution?.role === 'manager'
      ? 'This task is being run by another employee. Cancel it from the chat of the employee doing the work.'
    : ![task.chatSessionId, task.latestRunChatSessionId].includes(terminatingSessionId)
      ? 'complete_session_id is not this task\'s chat.'
    : !localSdkOperator && !creator && callerSessionId !== terminatingSessionId
      ? 'Agents can only terminate a task from its own task chat or the chat that created it.'
    : undefined;
  if (refusal) console.warn('[TaskTool] Cancel refused for task ' + task.id + ' (status ' + task.status +
    ', employee ' + (employeeId ?? 'none') + ', caller chat ' + (callerSessionId ?? 'none') +
    ', named chat ' + terminatingSessionId + '): ' + refusal);
  return refusal;
}

type AuthorizedTaskActionContext = ToolExecutionContext & {
  [explicitTaskCancel]?: boolean;
  [explicitTaskCompletion]?: boolean;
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
    return 'Unified automation task management. Continue the task already linked to this chat. To track this chat, use p1_system set_chat_title with createTask=true instead of creating another task or chat for this objective. Search existing work with action="continue". Keep one task per independent outcome and reuse it for ordinary steps, recovery, validation, and feedback. Before substantive investigation, analysis, review, testing or implementation, initialize this chat with p1_system set_chat_title and createTask=true, reusing its existing linked task. Only simple answers, acknowledgments, pure delegation, status checks and routine coordination may stay unticketed. Use p1_employee for cross-device assignments and follow-ups. Actions: continue, create, create_ephemeral_browser_link_task, create_ephemeral_native_link_task, create_ephemeral_play_music_task, create_ephemeral_play_video_task, update, delete, clone, list, get, run, cancel, and webhook/socket config.';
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
    if (context?.employeeTaskDelegation)
      return this.createErrorResult('Legacy task delegation is retired. Use the current private employee tools.');
    if (Object.prototype.hasOwnProperty.call(args, '_employeeTaskDelegation'))
      return this.createErrorResult('Retired delegation receipts are not tool inputs.');
    if (Object.prototype.hasOwnProperty.call(args, '_nativeConsoleAuthority'))
      return this.createErrorResult('Private task authority is not a tool input.');
    if (args.action === 'list_runs' && !validateGeneratedToolInput('p1_task', args, {
      authenticatedEmployeeDelegation: Boolean(context?.employeeTaskDelegation),
    }).ok)
      return this.createErrorResult('Invalid run list input; use limit 1–50 and the cursor from this task.');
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
      if (action === 'record_task_progress') {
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
          return this.createErrorResult('Unknown task progress input');
        if (!context?.employeeId || !context.sessionId || context.employeeTaskDelegation)
          return this.createErrorResult('Authenticated canonical manager session is required');
        const storage = container.resolve(FileStorageManager);
        const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(getLocalSessionDeviceId());
        if (!installed || installed.employeeId !== context.employeeId)
          return this.createErrorResult('Original installed employee required');
        if (typeof args.task_id !== 'string' || typeof args.evidence_id !== 'string')
          return this.createErrorResult('Task and evidence references are required');
        const project = await this.taskService.getTaskForLifecycle(
          args.task_id
        );
        if (!project || getTaskDefinitionEmployeeId(project) !== context.employeeId)
          return this.createErrorResult('Task not owned by the authenticated employee');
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
          async id => this.taskService.getTaskForLifecycle(id)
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
      const requestedTask = requestedTaskId
        // A task whose saved definition is no longer runnable must still be readable,
        // editable (including pause) and cancellable; only running it needs that check.
        ? action === 'get' || action === 'update' || action === 'cancel'
          ? await this.taskService.getTaskForLifecycle(requestedTaskId)
          : await this.taskService.getTaskForExecution(requestedTaskId)
        : null;
      const authorization = authorizeTaskAction({ action, task: requestedTask, taskId: requestedTaskId,
        callerEmployeeId: context?.employeeId, callerSessionId: context?.sessionId,
        employeeIdProvided: args.employee_id !== undefined });
      if (!authorization.allowed) return this.createErrorResult(authorization.reason);
      const operatorCancel = action === 'cancel' && (context as AuthorizedTaskActionContext | undefined)?.[explicitTaskCancel] === true;
      if (operatorCancel && requestedTask?.isSystemTask)
        return this.createErrorResult('System tasks cannot be cancelled.');
      if (requestedTask?.chatSessionId && !['get', 'get_run', 'list_runs'].includes(action)) {
        const { assertIncomingTaskActivated } = await import('../../../../devices/task-reassignment-state');
        assertIncomingTaskActivated(container.resolve(FileStorageManager).userDataPath, requestedTask.id, requestedTask.chatSessionId);
      }
      if (requestedTask?.reassignment && !['get', 'list_runs', 'get_run'].includes(action)) {
        const storage = container.resolve(FileStorageManager);
        const transfer = await import('../../../../devices/task-reassignment');
        if (['committed', 'completed'].includes(requestedTask.reassignment.status)) {
          // The runtime attaches private context (_contextEmployeeId, _contextSessionId,
          // _publicApiAccessToken, _nativeConsoleAuthority) to args. Validate and forward only
          // the public input; the receiving computer derives authority from its own channel.
          const forwardedArgs = Object.fromEntries(
            Object.entries(args).filter(([key]) => !key.startsWith('_'))
          );
          const validation = validateGeneratedToolInput('p1_task', forwardedArgs);
          if (!validation.ok)
            return this.createErrorResult('Invalid forwarded task input: ' +
              validation.issues.map(issue => issue.path + ' ' + issue.message).join('; ') + '.');
          if (action === 'cancel' && (operatorCancel || typeof forwardedArgs.complete_session_id === 'string'))
            return await this.cancelReassignedTask(requestedTask, forwardedArgs, context, storage, operatorCancel);
          return transfer.forwardReassignedTaskOperation(storage, requestedTask.id, forwardedArgs, context);
        }
        // Before the cutover this computer still owns the task. The same authority
        // that may cancel, resume or resolve it may abandon the unfinished transfer.
        const resolves = action === 'update' && (args.status === 'completed' ||
          (args.resolution !== undefined && args.resolution !== null));
        if (action !== 'cancel' && action !== 'resume' && !resolves)
          return this.createErrorResult('Task reassignment is pending; the original execution is fenced. ' +
            'Resume, cancel or resolve this task to abandon the unfinished transfer.');
        if (action === 'resume') {
          await inputArgs._nativeConsoleAuthority?.assertCurrent();
          const { runId, sessionId } = await transfer.requestTaskReassignmentResume(
            storage, requestedTask.id, readTaskScopedIdentifier(args, 'run_id', 'runId')
          );
          return this.createSuccessResult({
            success: true, action: 'resume', task_id: requestedTask.id,
            run_id: runId, session_id: sessionId, resumed: false, deferred: true,
          });
        }
        const { advisory } = await transfer.abandonTaskReassignment(storage, requestedTask.id);
        if (advisory) console.warn('[TaskReassignment] Abandoned transfer for ' + requestedTask.id + ': ' + advisory);
      }

      // Only the authenticated request context may provide delegation authority.
      const publicInputArgs = { ...inputArgs };
      delete publicInputArgs._contextEmployeeId;
      delete publicInputArgs._contextSessionId;
      delete publicInputArgs._publicApiAccessToken;
      const scopedArgs: TaskToolArgs = {
        ...publicInputArgs,
        ...(context?.employeeId ? { _contextEmployeeId: context.employeeId } : {}),
        ...(context?.sessionId ? { _contextSessionId: context.sessionId } : {}),
        ...(context?.publicApiAccessToken
          ? { _publicApiAccessToken: context.publicApiAccessToken }
          : {}),
      };
      await inputArgs._nativeConsoleAuthority?.assertCurrent();
      const typedAction = action as TaskAction;

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'list_pending_approvals':
        case 'approve_pending_tool':
        case 'reject_pending_tool':
          return this.createSuccessResult(
            await handleTaskApprovalAction(inputArgs, context, this.taskService)
          );
        case 'record_task_progress':
          return this.createErrorResult(
            'Task progress must pass the authenticated manager boundary'
          );
        case 'create':
          return await withTaskSubmission(() => this.createTask(scopedArgs, context?.metadata?.enrolledEmployeeTaskCreate === true,
            context?.metadata?.enrolledEmployeeTaskCreate === true
              ? context.metadata.enrolledEmployeeTaskAudience as TaskCreationAudience | undefined : undefined,
            context?.metadata?.enrolledEmployeeTaskCreate === true
              ? context.metadata.enrolledEmployeeTaskProject as ReassignmentProject | undefined : undefined));
        case 'create_ephemeral_browser_link_task':
          return await this.createEphemeralBrowserLinkTask(scopedArgs);
        case 'create_ephemeral_native_link_task':
          return await this.createEphemeralNativeLinkTask(scopedArgs);
        case 'create_ephemeral_play_music_task':
          return await this.createEphemeralPlayMusicTask(scopedArgs);
        case 'create_ephemeral_play_video_task':
          return await this.createEphemeralPlayVideoTask(scopedArgs);
        case 'update':
          return await this.updateTask(scopedArgs, context);
        case 'delete':
          return await this.deleteTask(scopedArgs);
        case 'clone':
          return await this.cloneTask(scopedArgs);
        case 'continue':
          return await this.withMessagePresentation(
            await withTaskSubmission(() => this.continueTask(scopedArgs, context)),
            scopedArgs,
            context
          );
        case 'list':
          return await this.listTasks(scopedArgs, context);
        case 'attention':
          return await this.listTaskAttention(scopedArgs, context);
        case 'get_notification_preferences':
        case 'set_notification_preferences':
          return await this.notificationPreferences(scopedArgs, context);
        case 'get':
          await paceAgentTaskPoll(scopedArgs._contextSessionId, scopedArgs.taskId, context);
          return await this.getTask(scopedArgs);
        case 'send_intro_email':
          return await this.sendIntroEmail(scopedArgs);
        case 'add_participant':
          return await this.addTaskParticipant(scopedArgs);
        case 'get_active_count':
          return await this.getActiveTaskCount(scopedArgs, context);
        case 'run':
          return await this.runTask(scopedArgs);
        case 'pause_until':
          return await this.pauseTaskUntil(scopedArgs);
        case 'resume':
          return await this.resumeTask(scopedArgs);
        case 'cancel':
          return await this.cancelTask(scopedArgs, context);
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

  private canReadTask(task: Task, args: TaskToolArgs): boolean {
    const employeeId = parseOptionalNonEmptyString(args._contextEmployeeId);
    return Boolean(employeeId && getTaskDefinitionEmployeeId(task) === employeeId &&
      (!args._nativeConsoleAuthority || args._nativeConsoleAuthority.canReadTask(task)));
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

    const task = options?.requireExecutable === true
      ? await this.taskService.getTaskForExecution(normalizedIdentifier)
      : await this.taskService.getTaskForLifecycle(normalizedIdentifier);

    if (
      !task || options?.requireExecutable === true && task.kind === 'chat' ||
      args._nativeConsoleAuthority && !args._nativeConsoleAuthority.canReadTask(task) ||
      !this.canReadTask(task, args)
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
    // An explicit task identifier is already a complete routing key. Resolving it by listing the
    // entire task store turns a deterministic continuation into an O(all tasks) read and used to
    // hydrate hundreds of unrelated records before touching the requested run. Keep the broad
    // scan only for the session-only fallback where no task identity is available.
    const tasks = taskId
      ? [await this.resolveAccessibleTask(taskId, args)].filter(
          (task): task is Task => task !== null
        )
      : await this.taskService.listTasks({
          includeLatestRuns: false,
        });

    const accessibleTasks = tasks
      .filter(
        task =>
          (!args._nativeConsoleAuthority || args._nativeConsoleAuthority.canReadTask(task)) &&
          // Only explicit task or chat identifiers reach here; a follow-up to a completed or
          // cancelled task reopens it (continueTaskRun), so finished tasks stay candidates.
          (task.status !== 'draft' || (!!taskId && (args as Record<string, unknown>).send_follow_up !== false)) &&
          this.canReadTask(task, args)
      )
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

    const candidates: TaskContinuationCandidate[] = [];
    for (const task of accessibleTasks) {
      const candidate = taskToContinuationCandidate(task, [
        'matched every explicit task and chat session identifier',
      ]);
      const recoverableSessionIds: string[] = [];
      // An exact canonical chat needs no historical run hydration.
      if ((!candidate.chatSessionId || (sessionId && candidate.chatSessionId !== sessionId)) &&
          typeof this.taskService.listTaskRuns === 'function') {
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

  private async createTask(args: TaskToolArgs, delegatedCreate: boolean, sourceAudience?: TaskCreationAudience, syncedProject?: ReassignmentProject): Promise<CallToolResult> {
    args = withProjectHint(args);
    const { name, description, categories, status, trigger, sequence } = args;

    if (!name) {
      return this.createErrorResult('name is required for creating a new task.');
    }

    const imageAttachments = resolveTaskImageAttachments({
      images: (args as Record<string, unknown>).images,
      storageManager: container.resolve(FileStorageManager),
      contextEmployeeId: parseOptionalNonEmptyString(args._contextEmployeeId),
      contextSessionId: parseOptionalNonEmptyString(args._contextSessionId),
    });
    const imageUrl =
      imageAttachments[0]?.imageAssetUri ?? parseOptionalNonEmptyString(args.imageUrl);
    const agentChatTask =
      Boolean(args._contextEmployeeId && args._contextSessionId) &&
      !delegatedCreate && !sequence && args.isSystemTask !== true;
    const activateOnCreate = agentChatTask && status == null;
    const taskStatus = activateOnCreate ? 'active' : status;
    const startOnAvailability = agentChatTask && taskStatus === 'active' && !trigger?.length;
    const requestedAt = startOnAvailability ? new Date().toISOString() : undefined;
    const taskTrigger: CreateTaskRequest['trigger'] = requestedAt
      ? [{
          type: 'time',
          frequency: 'once',
          startDate: requestedAt.slice(0, 10),
          timeOfDay: requestedAt.slice(11, 16),
          timezone: 'UTC',
          runOnNextAvailability: true,
        }]
      : (trigger ?? (taskStatus === 'draft' ? [] : undefined)) as CreateTaskRequest['trigger'];
    if (sequence && (args.provider || args.chat_model))
      return this.createErrorResult('For custom workflows, put provider and chat_model on the chat step.');
    if (sequence && args.hints !== undefined)
      return this.createErrorResult('For custom workflows, put hints on the new chat step.');
    const defaultSequence = sequence ?? buildDefaultChatTaskSequence(
      args,
      !delegatedCreate && !activateOnCreate && !startOnAvailability
    );
    const baseSequence = defaultSequence;
    let chatProject: { binding: ReassignmentProject; workingDirectory: string } | undefined;
    if (syncedProject) {
      const employeeId = parseOptionalNonEmptyString(args._contextEmployeeId);
      if (!delegatedCreate || !employeeId ||
          baseSequence?.tool?.config?.toolId !== 'p1_chat' ||
          baseSequence.tool.config.employeeId !== employeeId)
        return this.createErrorResult('A synced project requires a delegated chat task and its original receiver.');
      try {
        const workingDirectory = await resolveReassignmentProject(container.resolve(FileStorageManager), employeeId, syncedProject);
        chatProject = { binding: syncedProject, workingDirectory };
      } catch (error) {
        const projectContext = `Synced project ${syncedProject.groupId} on receiving device ${getLocalSessionDeviceId()}:`;
        if (error instanceof ReassignmentProjectResolutionError) {
          const guidance = {
            registration: 'Not registered or enabled. Open Sync on the receiving computer and enable this project for the correct team.',
            snapshot: 'No usable synced copy. Open the project in Sync on the receiving computer and retry once it is available.',
            directory: 'Working directory unavailable. Choose an existing directory within the synced project.',
          };
          return this.createErrorResult(`${projectContext} ${guidance[error.reason]}`);
        }
        return this.createErrorResult(`${projectContext} ${reportUnexpectedDelegatedProjectError(syncedProject.groupId, error)}`);
      }
    }
    const sequenceWithPreview =
      imageUrl && baseSequence
        ? applyTaskPreviewImage(baseSequence, {
            imageUrl,
            imageAttachments,
            titleFallback: String(name),
            subtitleFallback: description ? String(description) : undefined,
          })
        : baseSequence;

    const resolvedSource = parseOptionalNonEmptyString(args.source);
    const normalizedCategories = Array.isArray(categories) ? categories.map(String) : [];
    const creationObjective = [name, description, ...normalizedCategories]
      .filter(Boolean)
      .join(' ');
    const continuationCandidates = await this.findContinuationCandidates(
          args,
          creationObjective,
          normalizedCategories,
          undefined,
          undefined,
          3
        );
    const relatedCompletedTasks = await this.findRelatedCompletedTasks(args, creationObjective, normalizedCategories, 3);

    // Inherit only from the runtime-injected caller, never from a supplied
    // parent/task routing ID. Explicit requester input retains its existing policy.
    const callerEmployeeId = parseOptionalNonEmptyString(args._contextEmployeeId);
    const callerSessionId = parseOptionalNonEmptyString(args._contextSessionId);
    const callerConfig = (() => {
      if (!callerEmployeeId || !callerSessionId ||
          !/^[a-zA-Z0-9_-]+$/.test(callerEmployeeId) || !/^[a-zA-Z0-9_-]+$/.test(callerSessionId)) {
        return null;
      }
      const owned = readSessionConfig(
        employeeStoragePath(PathManager.getUserDataPath(), callerEmployeeId, 'sessions', callerSessionId)
      );
      if (owned) return !owned.employeeId || owned.employeeId === callerEmployeeId ? owned : null;
      const legacy = readSessionConfig(
        container.resolve(FileStorageManager).getFullFilePath(['sessions', callerSessionId])
      );
      return legacy?.employeeId === callerEmployeeId ? legacy : null;
    })();
    const callerTask =
      callerConfig && callerSessionId
        ? await this.taskService.resolveTaskBySessionId(callerSessionId)
        : null;
    const explicitParentId = parseOptionalNonEmptyString(args.parentTaskId);

    const callerParentId = callerTask && callerTask.kind !== 'chat' &&
      getTaskDefinitionEmployeeId(callerTask) === callerEmployeeId
      ? callerTask.id
      : undefined;
    const requestedParentId = explicitParentId ?? (delegatedCreate ? undefined : callerParentId);
    if (
      requestedParentId &&
      !(await this.resolveAccessibleTask(requestedParentId, args))
    ) {
      return this.createErrorResult(delegatedCreate
        ? `Parent task ${requestedParentId} is not accessible on receiving device ${getLocalSessionDeviceId()}. Use an accessible parent on that device, or omit parentTaskId and include the sender-side ticket in the delegation message.`
        : `Parent task not found or inaccessible: ${requestedParentId}`);
    }
    const inheritedRequester =
      sourceAudience?.requesterEmail ??
      parseOptionalNonEmptyString(callerConfig?.requestedByEmail) ??
      parseOptionalNonEmptyString(callerConfig?.remoteAuth?.userEmail) ??
      parseOptionalNonEmptyString((callerTask as Record<string, unknown> | null)?.requestedByEmail);

    const payload: CreateTaskRequest & {
      requiredResources?: Array<{ kind: 'physical_iphone'; id: string }>;
      chatSessionId?: string;
    } = {
      name: String(name),
      kind: 'task',
      ...(args.icon != null ? { icon: args.icon } : {}),
      ...(args.reportHandoffPolicy ? { reportHandoffPolicy: args.reportHandoffPolicy } : {}),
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
      ...(args.onComplete !== undefined ? {onComplete:parseCompletionTask(args.onComplete)} : {}),
      ...taskConcurrencyFields(args),
      parentTaskId: requestedParentId,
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
      status: taskStatus as TaskStatus | undefined,
      trigger: taskTrigger,
      sequence: sequenceWithPreview as CreateTaskRequest['sequence'],
      ...(imageAttachments.length > 0 ? { imageAttachments } : {}),
    };

    const task = materializeTaskForOutput(
      await this.taskService.createTask(payload, undefined,
        sourceAudience ?? (callerTask
          ? await this.taskService.resolveTaskAudience(callerTask)
          : callerConfig ? {
              requesterEmail: inheritedRequester,
              participantEmails: [...new Set([
                ...(inheritedRequester ? [inheritedRequester.toLowerCase()] : []),
                ...(readStringList(callerConfig.participantEmails) ?? []).map(value => value.toLowerCase()),
              ])],
            } : undefined), chatProject,
        !delegatedCreate && callerConfig && callerEmployeeId && callerSessionId
          ? { employeeId: callerEmployeeId, sessionId: callerSessionId }
          : undefined,
        delegatedCreate || callerConfig ? agentChatPolicy(args) : undefined)
    );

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
      `Task created (${task.status}): ${task.name} [${getTaskReferenceForOutput(task)}]${
        continuationGuidance ? `\n${continuationGuidance}` : ''
      }${scopeGuidance ? `\n${scopeGuidance}` : ''}`
    );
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
      const scheduler = container.resolve(TaskExecutionService);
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
      `Ephemeral link task created: ${task.name} [${getTaskReferenceForOutput(task)}]`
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
      const scheduler = container.resolve(TaskExecutionService);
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
      `Ephemeral playback task created: ${task.name} [${getTaskReferenceForOutput(task)}]`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateTask(args: TaskToolArgs, context?: ToolExecutionContext): Promise<CallToolResult> {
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
    for (const key of ['teamConcurrencyId','employeeConcurrencyId'] as const) {
      const value = (cleanUpdates as Record<string, unknown>)[key];
      if (value !== undefined) Object.assign(updateRequest, {[key]:value});
    }
    if (cleanUpdates.completion_artifacts !== undefined) {
      updateRequest.completionArtifacts = cleanUpdates.completion_artifacts;
    }
    if (cleanUpdates.complexity !== undefined) updateRequest.complexity = cleanUpdates.complexity;
    if (cleanUpdates.name !== undefined) updateRequest.name = String(cleanUpdates.name);
    if (cleanUpdates.kind !== undefined) updateRequest.kind = cleanUpdates.kind;
    if (cleanUpdates.icon !== undefined) updateRequest.icon = cleanUpdates.icon;
    if (cleanUpdates.reportHandoffPolicy !== undefined)
      updateRequest.reportHandoffPolicy = cleanUpdates.reportHandoffPolicy;
    if (cleanUpdates.project_color !== undefined)
      updateRequest.projectColor = cleanUpdates.project_color;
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
      if (parentId && (!accessibleParent || accessibleParent.kind === 'chat'))
        return this.createErrorResult(`Parent task not found or inaccessible: ${parentId}`);
      updateRequest.parentTaskId = accessibleParent?.id ?? null;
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
      updateRequest.status === 'completed' || updateRequest.status === 'cancelled' ||
      (updateRequest.resolution !== undefined && updateRequest.resolution !== null);

    if (updateRequest.resolution === 'cancelled' || updateRequest.status === 'cancelled') {
      if (existingTask.delegatedExecution?.role === 'manager') {
        return this.createErrorResult('Cancel this task on the employee device that owns its execution.');
      }
      updateRequest.status = 'cancelled';
      updateRequest.nextRunAt = null;
    }

    const task = materializeTaskForOutput(await this.taskService.updateTask(existingTask.id, updateRequest, undefined, {
      explicitCompletion: (context as AuthorizedTaskActionContext | undefined)?.[explicitTaskCompletion] === true,
    }));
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
      const scheduler = container.resolve(TaskExecutionService);
      await scheduler.prepareTaskForContinuation(task, {
        sessionId:
          parseOptionalNonEmptyString((task as unknown as Record<string, unknown>).chatSessionId) ??
          null,
      });
    }
    if (
      (requestsTerminalState || updateRequest.status === 'paused') &&
      task.delegatedExecution?.role !== 'manager' &&
      (task.status === 'completed' || task.status === 'cancelled' || task.status === 'paused')
    ) {
      const scheduler = container.resolve(TaskExecutionService);
      await scheduler.stopTaskForTerminalStatus(task, {
        callerSessionId: args._contextSessionId,
        fromProvider: context?.source === 'mcp_stdio' || context?.source === 'mcp-stdio',
      });
    }
    this.notifyTaskUpdated(task, args._publicApiAccessToken);
    return this.createSuccessResult(
      { success: true, action: 'update', task },
      `Task updated (${task.status}): ${task.name} [${getTaskReferenceForOutput(task)}]`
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
      `Task cloned (${task.status}): ${task.name} [${getTaskReferenceForOutput(task)}]\nCloned from: ${sourceTask.name} [${getTaskReferenceForOutput(sourceTask)}]`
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
    let continuationRun: {
      runId: string;
      sessionId: string;
      employeeId?: string;
      delivery?: string;
    } | null = null;

    if (top) {
      // Candidates already resolved the supplied task ID and verified any explicit chat session.
      decision = 'continued';
      rationale = `Continue ${top.ticketId || top.taskId}; every explicit task and chat session identifier matches.`;
    } else if (taskId || sessionId) {
      decision = 'needs_review';
      rationale =
        'No accessible unfinished task matches every explicit task and chat session identifier; refusing to create a replacement task.';
    }

    if (sendFollowUp && taskId && top?.employeeId && !runId &&
        top.status !== 'completed' && top.status !== 'ready_for_review') {
      const task = await this.resolveAccessibleTask(top.taskId, args);
      const config = task?.sequence?.tool?.config;
      if (task && !task.delegatedExecution && !task.reassignment && config?.toolId === 'p1_chat' &&
          config.arguments?.action === 'send_message' && config.employeeId === top.employeeId &&
          (!sessionId || task.chatSessionId === sessionId)) {
        const storage = container.resolve(FileStorageManager);
        const session = task.chatSessionId ?? top.chatSessionId;
        const started = (candidate = session) => !!candidate && readSessionUserTurnTimestamps(
          employeeStoragePath(PathManager.getUserDataPath(), top.employeeId!, 'sessions', candidate)
        ).length > 0;
        if (!started()) {
          if (containsReservedAttribution(followUpMessage))
            return this.createErrorResult('Sender attribution is set by the runtime.');
          const sender = await resolveTaskContinuationSender(context,
            id => (this.employeeManagementService ?? container.resolve(EmployeeManagementService)).getAgent(id),
            resolveMessageOrigin);
          const author = sender.author ?? (sender.userMetadata?.localSdkOperator
            ? await resolveLocalSdkMessageAuthor(storage, await resolveMessageOrigin(context), context?.sessionId)
            : await resolveAuthenticatedMessageAuthor(storage, sender.userMetadata?.remoteAuth?.userEmail));
          await args._nativeConsoleAuthority?.assertCurrent();
          if (saveFirstInput(task.id, top.employeeId, {
            id: context?.id || randomUUID(), message: followUpMessage, attachments: [],
            author: author ?? { kind: 'unknown', id: 'unknown', displayName: 'Unknown sender' },
          }, started)) {
            const rationale = 'Saved for the first run.';
            return this.createSuccessResult({
              success: true, action: 'continue', decision, selectedTaskId: task.id,
              selectedTicketId: top.ticketId, followUpQueued: true, followUpDelivery: 'saved_for_first_run',
              candidates, rationale,
            }, rationale);
          }
        }
      }
    }
    if (top?.status === 'draft') {
      return this.createErrorResult('Draft follow-ups require an exact eligible task and no run selector.');
    }
    if (decision === 'continued' && sendFollowUp && top?.chatSessionId && top.employeeId) {
      const continuedTask = await this.resolveAccessibleTask(top.taskId, args);
      if (!continuedTask) {
        return this.createErrorResult(`Task not found or inaccessible: ${top.taskId}`);
      }
      const scheduler = container.resolve(TaskExecutionService);
      const sender = await resolveTaskContinuationSender(
        context,
        id =>
          (this.employeeManagementService ?? container.resolve(EmployeeManagementService)).getAgent(id),
        resolveMessageOrigin
      );
      try {
        continuationRun = await scheduler.continueTaskRun(continuedTask, {
          ...sender,
          sessionId: top.chatSessionId,
          message: followUpMessage,
          ...(runId ? { runId } : {}),
          focus,
        });
      } catch (error) {
        if (!(error instanceof FollowUpNotDeliveredError)) throw error;
        // Never report "continued" for a message nothing will read. The caller must see
        // that no provider turn started and why, with the exact task and chat it targeted.
        return {
          ...this.createErrorResult(
            `${error.message}\nTask: ${top.ticketId ?? top.taskId}\nChat session: ${top.chatSessionId}`
          ),
          _meta: {
            result: {
              success: false,
              action: 'continue',
              decision: 'not_delivered',
              selectedTaskId: top.taskId,
              ...(top.ticketId ? { selectedTicketId: top.ticketId } : {}),
              selectedChatSessionId: top.chatSessionId,
              followUpQueued: false,
              followUpDelivered: false,
              followUpSavedInChat: true,
              delivery: error.delivery,
              deliveryBlocker: error.blocker,
            },
          },
        };
      }
      followUpQueued = Boolean(continuationRun);
      if (!continuationRun) {
        rationale = `Matched ${top.ticketId || top.taskId}, but no durable run could be reopened for its existing chat session.`;
      } else if (continuationRun.delivery === 'queued_for_capacity') {
        rationale = `Matched ${top.ticketId || top.taskId}; the follow-up is queued because no provider slot is free on this computer. It starts when capacity frees up.`;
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
        ...(continuationRun?.delivery ? { followUpDelivery: continuationRun.delivery } : {}),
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
          ? `\nMatched task: ${top.name}\nTask ID: ${top.ticketId ?? top.taskId}${
              followUpQueued ? `\nFollow-up sent: ${JSON.stringify(userSummary)}` : ''
            }`
          : ''
      }${scopeGuidance ? `\n${scopeGuidance}` : ''}`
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
    const tasks = await this.taskService.getTasksForCapacity(activeRuns.map(run => run.taskId));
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
    Map<string, ReturnType<typeof createTaskParentResolver>>
  >();

  private async listTasks(args: TaskToolArgs, context?: Parameters<typeof taskCardIncidentScope>[1]): Promise<CallToolResult> {
    const statusFilter = args.status as TaskStatus | undefined;
    const search = typeof args.search === 'string' ? args.search.toLowerCase().trim() : '';
    const categoryFilter = parseOptionalNonEmptyString(args.category);
    const modelFilter = parseOptionalNonEmptyString(args.model);
    const assigneeFilter = parseOptionalNonEmptyString(args.assignee);
    const parentTaskId = parseOptionalNonEmptyString(args.parent_task_id);
    const originSessionId = parseOptionalNonEmptyString(args.origin_session_id);
    const originEmployeeId = args._nativeConsoleAuthority?.employeeId ?? args._contextEmployeeId;
    const originDeviceId = originSessionId ? getLocalSessionDeviceId() : undefined;

    const {teamConcurrencyId, employeeConcurrencyId} = taskConcurrencyFields(args);
    if (args.swarm_until !== undefined || args.swarm_minutes !== undefined) {
      const employeeId = args._contextEmployeeId;
      if (!employeeId || !args.summary_only || args._nativeConsoleAuthority || args.cursor ||
          args.search || args.status || args.prioritize_actionable ||
          args.category || args.model || args.assignee || args.parent_task_id || args.origin_session_id ||
          args.needs_attention || args.kind || args.range_start || args.range_end || args.sort)
        throw Error('Swarm reporting requires an authorized employee summary and group filters only');
      const page = await container.resolve(FileStorageManager).queryTaskDiscovery({
        employeeId, authorizedEmployeeIds:[employeeId],
        query:{teamConcurrencyId,employeeConcurrencyId,limit:args.limit,
          swarm_until:args.swarm_until,swarm_minutes:args.swarm_minutes}
      });
      return this.createSuccessResult({success:true,action:'list',tasks:[],swarm:page.swarm});
    }
    if (teamConcurrencyId || employeeConcurrencyId) {
      const employeeId = args._contextEmployeeId;
      if (statusFilter === 'cancelled') throw Error('Cancelled status is not available in employee discovery');
      if (!employeeId || !args.summary_only || args.sort || args.range_start || args.range_end ||
          args.category || args.model || args.assignee || args.parent_task_id || args.origin_session_id ||
          args.needs_attention || args.kind)
        throw Error('Concurrency filters require an employee summary list with optional search and status');
      const page = await container.resolve(FileStorageManager).queryTaskDiscovery({
        employeeId, authorizedEmployeeIds:[employeeId],
        query:{teamConcurrencyId, employeeConcurrencyId, status:statusFilter, search:search || undefined,
          limit:args.limit, cursor:args.cursor}
      });
      const records = await this.taskService.getTasksForCapacity(page.tasks.map(row => row.task_id));
      const tasks = page.tasks.flatMap(row => {
        const task = records.get(row.task_id);
        if (!task || task.id !== row.task_id || !this.canReadTask(task,args) ||
            (teamConcurrencyId && task.teamConcurrencyId !== teamConcurrencyId) ||
            (employeeConcurrencyId && task.employeeConcurrencyId !== employeeConcurrencyId)) return [];
        return [{id:task.id,ticketId:task.ticketId,name:task.name,status:task.status,kind:task.kind,
          teamConcurrencyId:task.teamConcurrencyId,employeeConcurrencyId:task.employeeConcurrencyId,
          parentTaskId:task.parentTaskId,updatedAt:task.updatedAt,chatSessionId:task.chatSessionId,
          latestRunId:row.run_id,latestRunChatSessionId:row.chat_session_id,
          latestRunExecution:{runId:row.run_id,state:row.run_state,isActive:row.run_is_active,reason:row.run_reason}}];
      });
      await args._nativeConsoleAuthority?.assertCurrent();
      return this.createSuccessResult({success:true,action:'list',tasks,hasMore:page.has_more,nextCursor:page.next_cursor});
    }

    // Task status is durable state. The board's hot list path must not inspect every task run or
    // session timeline: large task stores can otherwise exceed the remote generation proxy
    // deadline and render the board empty. Only the authorized output page reads scalar run
    // identities and execution evidence below; detail/run requests hydrate full evidence on demand.
    const allTasks = await this.taskService.listTaskBoardCandidates();
    const tasks = allTasks.filter(task => this.canReadTask(task, args));
    await args._nativeConsoleAuthority?.assertCurrent();
    // Reuse the authorized snapshot across pages; each filter/range is evaluated
    // against its SQL index rather than re-filtering and sorting the full catalogue.
    let scopedSnapshots = this.taskListSnapshots.get(tasks);
    if (!scopedSnapshots) {
      scopedSnapshots = new Map();
      this.taskListSnapshots.set(tasks, scopedSnapshots);
    }
    const scope = JSON.stringify([
      args._nativeConsoleAuthority?.employeeId,
      args._nativeConsoleAuthority?.deviceId,
      args._contextEmployeeId,
      args._contextSessionId,
      args.kind,
      parentTaskId,
      originSessionId,
      args.needs_attention === true,
    ]);
    let scopedTasks = scopedSnapshots.get(scope);
    let projectResolvers = this.taskProjectResolvers.get(tasks);
    if (!projectResolvers) {
      projectResolvers = new Map();
      this.taskProjectResolvers.set(tasks, projectResolvers);
    }
    const authorizationScope = JSON.stringify([
      args._contextEmployeeId,
      args._contextSessionId,
    ]);
    let projectResolver = projectResolvers.get(authorizationScope);
    if (!projectResolver) {
      projectResolver = createTaskParentResolver(
        tasks.filter(task =>
          this.canReadTask(task, args)
        )
      );
      projectResolvers.set(authorizationScope, projectResolver);
    }
    if (!scopedTasks) {
      scopedTasks = tasks.filter(
        task =>
          task.kind !== 'chat' &&
          this.canReadTask(task, args) &&
          (!args.kind || (task.kind ?? 'task') === args.kind) &&
          ((!parentTaskId && !originSessionId) ||
            (parentTaskId && task.id !== parentTaskId &&
              (projectResolver.resolve(task)?.parentId ?? task.parentTaskId) === parentTaskId) ||
            (originSessionId && originEmployeeId && task.id !== parentTaskId && (
              (task.creationOrigin?.employeeId === originEmployeeId &&
                task.creationOrigin.sessionId === originSessionId) ||
              (originDeviceId && task.delegatedExecution?.role === 'manager' &&
                task.delegatedExecution.managerDeviceId === originDeviceId &&
                task.delegatedExecution.managerEmployeeId === originEmployeeId &&
                task.delegatedExecution.originSessionId === originSessionId)))) &&
          (args.needs_attention !== true || Boolean(task.attentionReason?.trim()))
      );
      scopedSnapshots.set(scope, scopedTasks);
    }
    const localDeviceId = getLocalSessionDeviceId();
    const usageSort = args.sort === 'duration-desc' || args.sort === 'cost-desc' ||
      args.sort === 'input-desc' || args.sort === 'output-desc';
    const sortSources = usageSort ? scopedTasks.map(task => ({
      taskId: task.id,
      ...resolveTaskUsageChat(task.id,
        resolveTaskChatTarget(task, localDeviceId, getConfiguredTaskEmployeeId(task)), localDeviceId),
    })) : undefined;
    let usageMetrics: Record<string, number> | undefined;
    if (sortSources) {
      if (args.sort === 'duration-desc') {
        const facts = await readTaskListCardFacts(sortSources);
        usageMetrics = Object.fromEntries([...facts].flatMap(([id, { runDurationMs }]) =>
          runDurationMs == null ? [] : [[id, runDurationMs]]));
      } else {
        const usage = await readTaskListModelUsage(sortSources);
        usageMetrics = Object.fromEntries([...usage].flatMap(([id, row]) => {
          const metric = args.sort === 'input-desc' ? row.inputTokens
            : args.sort === 'output-desc' ? row.outputTokens : row.estimatedCostUsd;
          return metric === null ? [] : [[id, metric]];
        }));
      }
    }
    const { page, total, hasMore, nextCursor } = await container
      .resolve(FileStorageManager)
      .queryTaskList(scopedTasks, {
        scope,
        status: statusFilter,
        search,
        category: categoryFilter,
        model: modelFilter,
        ...(assigneeFilter ? { assignee: assigneeFilter, defaultAssignee: originEmployeeId } : {}),
        sort: args.sort,
        ...(usageMetrics ? { usageMetrics } : {}),
        prioritizeActionable: args.prioritize_actionable === true,
        rangeStart: args.range_start,
        rangeEnd: args.range_end,
        dateField: args.date_field,
        limit: args.limit,
        cursor: args.cursor,
      });

    const enriched = await this.taskService.attachCanonicalProgress(
      await this.taskService.projectTaskPageExecution((await this.taskService.hydrateTaskBoardPage(page)).map(projectResolver.project)),
      undefined, args.summary_only === true ? undefined : allTasks
    );

    const taskOutputs = materializeTasksForOutput(enriched);
    const usageSources = taskOutputs.map(({ id, chatTarget }) => ({
      taskId: id,
      ...resolveTaskUsageChat(id, chatTarget, localDeviceId),
    }));
    const [usageByTask, cardFactsByTask] = await Promise.all([
      readTaskListModelUsage(usageSources),
      args.summary_only === true || usageSources.length === 0 ? undefined : (async () => {
        const incidentScope = args._nativeConsoleAuthority ? undefined : await taskCardIncidentScope(
          container.resolve(FileStorageManager), context,
        ).catch(() => undefined);
        return readTaskListCardFacts(usageSources, incidentScope);
      })(),
    ]);
    const listedTasks = args.summary_only === true
      ? taskOutputs.map(summarizeTaskForNavigation)
      : compactTasksForList(taskOutputs);
    return this.createSuccessResult(
      {
        success: true,
        action: 'list',
        tasks: listedTasks.map(task => {
          if (typeof task.id !== 'string') return task;
          const usage = usageByTask.get(task.id);
          return { ...task, ...cardFactsByTask?.get(task.id), ...(usage ? { usage } : {}) };
        }),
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
    if (!context?.employeeId || !context.sessionId)
      return this.createErrorResult('Authenticated employee session required for attention');
    const deadlineAt = Date.now() + 20000;
    const storage = container.resolve(FileStorageManager);
    const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(getLocalSessionDeviceId());
    if (!installed || installed.employeeId !== context?.employeeId)
      return this.createErrorResult('Attention requires the original installed employee');
    const scope = createHash('sha256').update(JSON.stringify([
      installed.deviceId, installed.deviceIdentityFingerprint, context.employeeId, context.sessionId,
    ])).digest('hex');
    const after = readAttentionCursor(args.cursor, scope);
    const limit = args.limit ?? 25;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      return this.createErrorResult('Attention limit must be between 1 and 50');
    const tasks = (await this.taskService.listTasks({ includeLatestRuns: false,
      includeFastRunState: false, includeSessionMetadata: false
})).filter(task => this.canReadTask(task, args))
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
        const chatUrl = target ? new URL(buildEmployeeChatPath(target.employeeId, {
          deviceId: target.deviceId, sessionId: target.sessionId,
        }), getAppBaseUrl()) : undefined;
        if (chatUrl) {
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
    // no longer passes the current tool schema. Employee ownership still applies.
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
    const projectResolver = createTaskParentResolver(ancestry, resolvedAliases);

    // A delegated create may start its run even if the manager's signed response
    // times out. Include the persisted run identity in the exact recovery read so
    // the manager can link its canonical task to the already-running chat.
    const latestRun =
      task.delegatedExecution?.role === 'employee'
        ? (await this.taskService.listTaskRuns(task.id))[0]
        : undefined;
    const [detail] = await this.taskService.projectTaskPageExecution(
      await this.taskService.attachCanonicalProgress([projectResolver.project(task)], latestRun)
    );
    const execution = detail.latestRunExecution;
    const pause = pausedRunSummary(
      typeof detail.latestRunStatus === 'string' ? detail.latestRunStatus : undefined,
      execution?.state, execution?.reason,
      task.chatSessionId && task.chatSessionId === detail.latestRunChatSessionId
        ? task.reassignment?.status : undefined
    );
    const outputTask = materializeTaskForOutput({
      ...detail,
      ...(pause ? { latestRunSummary: pause } : {}),
      participantEmails: await this.taskService.resolveTaskParticipantEmails(task),
    });
    const usage = await readModelUsage({
      taskId: task.id,
      chat: resolveTaskUsageChat(task.id, outputTask.chatTarget, getLocalSessionDeviceId()),
    });
    const chatLink = buildTaskChatRouteLink(outputTask);
    return this.createSuccessResult(
      {
        success: true,
        action: 'get',
        task: outputTask,
        ...(usage ? { usage } : {}),
        chatLink,
        ...(latestRun
          ? {
              runId: latestRun.id,
              ...(latestRun.chatSessionId ? { sessionId: latestRun.chatSessionId } : {}),
            }
          : {}),
      },
      this.formatTaskSummary(outputTask) + (chatLink ? `\n\n[Open original task chat](${chatLink})` : '')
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
    const team = desktopTeamExtension();
    if (!team) return this.createErrorResult(TEAM_UNAVAILABLE_MESSAGE);
    const task = await this.resolveAccessibleTask(args.task_id, args, { requireExecutable: true });
    if (!task) return this.createErrorResult(`Task not found: ${args.task_id}`);
    const target = materializeTaskForOutput(task).chatTarget;
    if (!target || target.deviceId !== getLocalSessionDeviceId()) {
      return this.createErrorResult(
        'Participant access requires an existing task chat on its owning device.'
      );
    }
    const participants = await team.changeChatParticipant(container.resolve(ChatHistoryService),
      { action: 'add', employeeId: target.employeeId, sessionId: target.sessionId, email });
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

    const scheduler = container.resolve(TaskExecutionService);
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
      ...(Object.keys(toolArguments).length ? { toolArguments } : {}),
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

    let runResult: Awaited<ReturnType<TaskExecutionService['runTaskNow']>>;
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
        runtime,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const resourceUnavailable = message.startsWith('resource_unavailable:');
      if (resourceUnavailable) {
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
      if (!message.endsWith('cannot start: max_concurrency')) {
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
        status: 'queued',
        completionPending: true,
        taskId: task.id,
        queuedAt,
        reason: 'max_concurrency',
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
    const scheduler = container.resolve(TaskExecutionService);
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

      if (!blockingTask || blockingTask.id === task.id)
        return this.createErrorResult('Pause dependencies require a different task owned by this employee');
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
    const durablePauseCondition = condition as Record<string, unknown>;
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
      .resolve(TaskExecutionService)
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

  /**
   * Cancel task from Notifications for a task that already moved to another employee.
   * The receiver owns the execution, and this chat's id means nothing there, so the
   * receiving task is resolved as cancelled; this computer then closes its fenced
   * original record. (Forwarding the cancel unchanged was refused by the receiver and
   * the original stayed active, so the card came back: EFTO-276, 2026-11-24.)
   */
  private async cancelReassignedTask(task: Task, args: Record<string, unknown>,
    context: ToolExecutionContext | undefined, storage: FileStorageManager, operatorCancel: boolean): Promise<CallToolResult> {
    const sessionId = operatorCancel ? task.latestRunChatSessionId ?? task.chatSessionId : args.complete_session_id as string;
    const employeeId = context?.employeeId;
    if (!operatorCancel) {
      const refusal = agentTerminationRefusal(task, employeeId, context?.sessionId, args.complete_session_id as string,
        context?.metadata?.localSdkOperator === true);
      if (refusal) return this.createErrorResult(refusal);
    }
    const resolution = args.resolution === 'duplicate' || args.resolution === 'wont_do' ? args.resolution : 'cancelled';
    const reason = 'Cancelled from Notifications; remaining work was cancelled.';
    const transfer = await import('../../../../devices/task-reassignment');
    // The person cancelled this task on its original computer, after the same checks
    // as a local cancel. The receiving computer is asked first, for at most 45 s.
    // Whatever it answers, this original record closes, so the card does not come
    // back; the result says when the receiving copy was not confirmed closed
    // (EFTO-276, 2026-11-25: the receiver refused with HTTP 500 and the record stayed open).
    const wait = AbortSignal.timeout(45_000);
    let receiverProblem: string | undefined;
    let forwarded: CallToolResult | undefined;
    try {
      forwarded = await transfer.forwardReassignedTaskOperation(storage, task.id, {
        action: 'update', taskId: task.id, status: 'completed', resolution, resolutionNote: reason,
        ...(typeof args.x_aglit_ai_tool_reason === 'string' ? { x_aglit_ai_tool_reason: args.x_aglit_ai_tool_reason } : {}),
      }, { ...context, id: context?.id ?? task.id,
        abortSignal: context?.abortSignal ? AbortSignal.any([context.abortSignal, wait]) : wait });
    } catch (error) {
      if (context?.abortSignal?.aborted) throw error;
      receiverProblem = (error instanceof Error ? error.message : '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'no answer';
    }
    if (forwarded?.isError) {
      const text = forwarded.content?.[0]?.type === 'text' ? forwarded.content[0].text : '';
      receiverProblem = text.replace(/\s+/g, ' ').trim().slice(0, 300) || 'refused';
    }
    // A task that already ended on the receiving computer keeps that result here too.
    const remote = (receiverProblem ? undefined : forwarded?._meta as { result?: { success?: unknown; action?: unknown;
      taskId?: unknown; alreadyClosed?: unknown; resolvedOriginalRecord?: unknown;
      task?: { id?: unknown; status?: unknown; resolution?: unknown; resolutionNote?: unknown } } } | undefined)?.result;
    const ownerTask = remote?.success === true && remote.action === 'update' && remote.task?.id === task.id &&
      (remote.task?.status === 'completed' || remote.task?.status === 'cancelled') ? remote.task : undefined;
    const ownerTaskMissing = remote?.success === true && remote.action === 'update' && remote.taskId === task.id &&
      remote.resolvedOriginalRecord === true;
    if (!receiverProblem && !ownerTask && !ownerTaskMissing) {
      receiverProblem = 'the receiving computer did not return a terminal receipt for this task';
    }
    const adopted = remote?.alreadyClosed === true && typeof ownerTask?.resolution === 'string' &&
      ownerTask.resolution !== 'cancelled' ? ownerTask : undefined;
    const source = await this.taskService.getTaskForLifecycle(task.id);
    if (source && source.status !== 'completed' && source.status !== 'cancelled') {
      await this.taskService.updateTask(task.id, { status: 'completed', nextRunAt: null,
        resolution: adopted ? adopted.resolution : resolution,
        resolutionNote: adopted
          ? (typeof adopted.resolutionNote === 'string' && adopted.resolutionNote.trim()
            ? adopted.resolutionNote : 'Already resolved on the receiving computer.')
          : receiverProblem
            ? reason + ' The receiving computer did not confirm (' + receiverProblem + '), so its copy may still be open.'
            : reason,
      } as Parameters<TaskService['updateTask']>[1]);
    }
    const closed = await this.taskService.getTaskForLifecycle(task.id);
    if (closed && closed.status !== 'completed' && closed.status !== 'cancelled')
      return this.createErrorResult(receiverProblem
        ? 'The receiving computer did not confirm the cancel (' + receiverProblem + '), and this original record could not be verified as closed.'
        : 'The task was cancelled on the receiving employee, but this original record could not be verified as closed.');
    try {
      if (typeof sessionId === 'string' && sessionId && employeeId) {
        const todos = container.resolve(SessionTodoService);
        const summary = await todos.getSummary(employeeId, sessionId);
        for (const item of summary.unresolvedItems) {
          if (item.type !== 'message') await todos.markCancelled(employeeId, sessionId, item.id, 'no_longer_needed', reason);
        }
      }
    } catch (error) {
      console.warn('[TaskTool] To-dos of the original chat were not cancelled for ' + task.id + ': ' +
        (error instanceof Error ? error.message : 'unknown'));
    }
    if (closed) this.notifyTaskUpdated(materializeTaskForOutput(closed), context?.publicApiAccessToken);
    return this.createSuccessResult({ success: true, action: 'cancel', taskId: task.id, cancelled: !adopted,
      ...(adopted ? { alreadyResolved: adopted.resolution,
        advisory: 'The task had already ended on the receiving computer; this record now shows that result.' } : {}),
      ...(receiverProblem ? { closedOnThisComputerOnly: true, receiverError: receiverProblem,
        advisory: 'Only this computer\'s record was closed. The receiving computer did not confirm, so its copy may still be open.' } : {}) });
  }

  private async cancelTask(args: TaskToolArgs, context?: AuthorizedTaskActionContext): Promise<CallToolResult> {
    const { taskId } = args;

    if (!taskId) {
      return this.createErrorResult('taskId is required for cancel action');
    }

    const task = await this.resolveAccessibleTask(taskId, args);
    if (!task) {
      return this.createErrorResult(`Task not found: ${taskId}`);
    }

    const scheduler = container.resolve(TaskExecutionService);
    const operatorCancel = context?.[explicitTaskCancel] === true;
    // After a handoff the receiving scheduler may have no local cancellation waiter,
    // even while its chat is waiting for input. Finalize the linked session as for a UI cancel.
    const localCancel = !task.isSystemTask && !args.complete_session_id && !task.delegatedExecution?.role &&
      task.status !== 'completed' && task.status !== 'cancelled';
    if (operatorCancel || localCancel) {
      assertTaskNotReassigning(container.resolve(FileStorageManager).userDataPath, task.id);
      const resolution = args.resolution === 'duplicate' || args.resolution === 'wont_do' ? args.resolution : 'cancelled';
      const closed = await this.taskService.updateTask(task.id, {
        status: 'cancelled', nextRunAt: null, resolution,
        resolutionNote: args.reason?.trim() || (operatorCancel
          ? 'Cancelled from the task UI; remaining work was cancelled.'
          : 'Cancelled; remaining work was cancelled.'),
      }, undefined, { preserveCompleted: true });
      if (closed.status !== 'cancelled' && closed.status !== 'completed')
        return this.createErrorResult('The task could not be verified as cancelled.');
      if (closed.status === 'cancelled') {
        await scheduler.stopTaskForTerminalStatus(closed, {
          excludeToolExecutionId: context?.id,
          callerSessionId: operatorCancel ? undefined : args._contextSessionId,
          fromProvider: !operatorCancel && (context?.source === 'mcp_stdio' || context?.source === 'mcp-stdio'),
        });
      }
      this.notifyTaskUpdated(materializeTaskForOutput(closed), args._publicApiAccessToken);
      return this.createSuccessResult({ success: true, action: 'cancel', taskId: task.id,
        cancelled: closed.status === 'cancelled', alreadyClosed: closed.status === 'completed',
        ...(closed.resolution ? { alreadyResolved: closed.resolution } : {}) });
    }
    const terminatingSession = args.complete_session_id;
    const employeeId = args._contextEmployeeId;
    // The chat's to-dos and scope belong to the task's employee, who may not be the caller.
    const taskEmployeeId = getTaskDefinitionEmployeeId(task) ?? employeeId;
    if (terminatingSession) {
      const refusal = agentTerminationRefusal(task, employeeId, args._contextSessionId, terminatingSession,
        context?.metadata?.localSdkOperator === true);
      if (refusal) return this.createErrorResult(refusal);
      const { userDataPath } = container.resolve(FileStorageManager);
      assertTaskNotReassigning(userDataPath, task.id, terminatingSession);
      // Already ended: the person's goal (this task closed) holds, so answer success
      // and say so instead of cancelled:false, which Notifications showed as a failure.
      if (task.status === 'completed' || task.status === 'cancelled') return this.createSuccessResult({
        success: true, action: 'cancel', taskId: task.id, cancelled: task.status === 'cancelled', alreadyClosed: true,
        ...(task.resolution ? { alreadyResolved: task.resolution } : {}),
      });
    }
    const schedulerCancelled = scheduler.requestCancel(task.id);
    const orphanCancelled = schedulerCancelled
      ? false
      : await scheduler.reconcileOrphanedRunningRunCancellation(task);
    let cancelled = schedulerCancelled || orphanCancelled;

    // A manager's cancel of its delegated task is final. The receiver used to refuse it
    // while the idle resident Codex owner was still registered after the turn
    // ("active_run_provider_preserved"), answer cancelled:false and leave the task active
    // on both computers (AGLE-341 probe AGLI-98, EFTO-439). Stop the run's providers,
    // cancel the run and close the task, and report only what was verified.
    if (!terminatingSession && task.delegatedExecution?.role === 'employee' &&
        task.status !== 'completed' && task.status !== 'cancelled') {
      const reason = 'Cancelled by the managing employee.';
      if (!cancelled) {
        const latestRun = (await this.taskService.listTaskRuns(task.id))[0] as { chatSessionId?: unknown } | undefined;
        const sessions = new Set([latestRun?.chatSessionId, task.latestRunChatSessionId, task.chatSessionId]
          .filter((id): id is string => typeof id === 'string' && id.length > 0));
        for (const sessionId of sessions) await releaseProviderInvocationsForSession(sessionId, { reason, pausedByUser: true });
        cancelled = await scheduler.reconcileOrphanedRunningRunCancellation(task, { explicit: true });
      }
      const closed = await this.taskService.updateTask(task.id, { status: 'cancelled', nextRunAt: null, resolution: 'cancelled', resolutionNote: reason });
      // A cancel with a reason is saved as completed with that resolution; both mean the task is closed.
      if (closed.status !== 'cancelled' && closed.status !== 'completed') return this.createErrorResult('The task could not be verified as cancelled.');
      this.notifyTaskUpdated(materializeTaskForOutput(closed), args._publicApiAccessToken);
      return this.createSuccessResult({ success: true, action: 'cancel', taskId: task.id, cancelled: true,
        ...(cancelled ? {} : { runCancelled: false, advisory: 'The task is closed; its last run had no active work to stop.' }) });
    }

    if (terminatingSession && taskEmployeeId) {
      const resolution = args.resolution === 'duplicate' || args.resolution === 'wont_do' ? args.resolution : 'cancelled';
      // Only a sender agentTerminationRefusal accepted reaches here; a cancel from Notifications is the operator path above.
      const reason = 'Cancelled; remaining work was cancelled.';
      await releaseProviderInvocationsForSession(terminatingSession, { reason, pausedByUser: true });
      const todos = container.resolve(SessionTodoService);
      const summary = await todos.getSummary(taskEmployeeId, terminatingSession);
      for (const item of summary.unresolvedItems) {
        if (item.type !== 'message') await todos.markCancelled(taskEmployeeId, terminatingSession, item.id, 'no_longer_needed', reason);
      }
      const closed = await this.taskService.updateTask(task.id, { status: 'cancelled', nextRunAt: null, resolution, resolutionNote: reason });
      // A cancel with a reason is saved as completed with that resolution; both mean the task is closed.
      if (closed.status !== 'cancelled' && closed.status !== 'completed') return this.createErrorResult('The task could not be verified as cancelled.');
      this.notifyTaskUpdated(materializeTaskForOutput(closed), args._publicApiAccessToken);
      return this.createSuccessResult({ success: true, action: 'cancel', taskId: task.id, cancelled: true });
    }

    // No chat was named: stopping a run is not enough, the task itself must close. This path used
    // to answer success with cancelled:false and leave the task open.
    if (task.status !== 'completed' && task.status !== 'cancelled') {
      const resolution = args.resolution === 'duplicate' || args.resolution === 'wont_do' ? args.resolution : 'cancelled';
      const closed = await this.taskService.updateTask(task.id, { status: 'cancelled', nextRunAt: null, resolution, resolutionNote: 'Cancelled; remaining work was cancelled.' });
      if (closed.status !== 'cancelled' && closed.status !== 'completed') return this.createErrorResult('The task could not be verified as cancelled.');
      this.notifyTaskUpdated(materializeTaskForOutput(closed), args._publicApiAccessToken);
      return this.createSuccessResult({ success: true, action: 'cancel', taskId: task.id, cancelled: true,
        ...(cancelled ? {} : { runCancelled: false }) });
    }
    return this.createSuccessResult({
      success: true,
      action: 'cancel',
      taskId: task.id,
      cancelled,
      alreadyClosed: true,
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
    const durableRun = await container.resolve(DurableTaskRuntimeStore).get(runId);
    const durable = durableRun?.taskId === task.id ? durableRun : undefined;
    const pause = pausedRunSummary(
      run.status, durable?.state, durable?.waitReason,
      run.chatSessionId && run.chatSessionId === task.chatSessionId && durable?.sessionId === run.chatSessionId
        ? task.reassignment?.status : undefined
    );
    const staleCancellation = durable?.state === 'cancelled' &&
      (run.status === 'pending' || run.status === 'running');
    const finishedAt = staleCancellation && durable.finishedAt !== null
      ? new Date(durable.finishedAt).toISOString() : run.finishedAt;
    const activity = await readTaskRunActivity({
      taskId: task.id,
      employeeId: runEmployeeId,
      sessionId: typeof run.chatSessionId === 'string' ? run.chatSessionId : undefined,
      startedAt: run.startedAt,
      finishedAt,
      waitReason: durable?.waitReason,
      history: container.resolve(ChatHistoryService),
      hasProviderOwner: hasProviderInvocationOwnerForSession,
    });

    return this.createSuccessResult({
      success: true,
      action: 'get_run',
      activity,
      taskId: task.id,
      task: {
        name: task.name || 'Untitled task',
        status: task.status || 'active',
      },
      ...(runEmployeeId ? { employeeId: runEmployeeId } : {}),
      run: {
        id: run.id,
        taskId: run.taskId,
        status: staleCancellation ? 'cancelled' : run.status,
        startedAt: run.startedAt,
        ...(finishedAt ? { finishedAt } : {}),
        ...(run.chatSessionId ? { chatSessionId: run.chatSessionId } : {}),
        ...(pause ? { summary: pause }
          : staleCancellation ? { summary: 'Task run was cancelled.' }
          : run.summary ? { summary: run.summary.slice(0, 1200) } : {}),
        ...(run.errorDetails ? { errorDetails: run.errorDetails.slice(0, 1200) } : {}),
      },
      ...(durable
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
      return `- ${task.name || 'Untitled task'} (${task.status}) - ${schedule} [${getTaskReferenceForOutput(task)}]`;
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

    // Starting a turn can briefly consume the due time before the scheduler
    // records the next occurrence. The recurring trigger is still configured.
    const recurring = task.status === 'active' && timeTrigger?.frequency && timeTrigger.frequency !== 'once';
    const nextRun = task.nextRunAt || (recurring ? 'recurring, next time pending' : 'unscheduled');

    return [
      `Task: ${task.name || task.id} (${task.status})`,
      `Task ID: ${getTaskReferenceForOutput(task)}`,
      task.description ? `Description: ${task.description}` : undefined,
      `Schedule: ${schedule}`,
      `Next run: ${nextRun}`,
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
