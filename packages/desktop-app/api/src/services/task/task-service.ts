import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import {
  CreateTaskRequest,
  Task,
  TaskId,
  TaskRun,
  TaskRunDetail,
  TaskRunListResponse,
  TaskRunResponse,
  TaskStatus,
  UpdateTaskRequest,
  FirstPartyToolId,
} from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { broadcastSessionEventGlobally } from '../chat/chat-orchestrator-service';
import { getCanonicalSessionPath, resolveSessionPath } from '../chat/session-path-resolver';
import { readRecentSessionTimelineEntries } from '../chat/session-timeline-log';
import { getManagedResourcesSnapshot, isManagedTaskId } from '../workspace/workspace-service';
import { isTaskAccessibleForWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';

// Type-safe tool IDs to catch renames at compile time
const TOOL_IDS = {
  chat: 'p1_chat' as const satisfies FirstPartyToolId,
};
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const TASK_LIFECYCLE_METADATA_KEY = 'taskLifecycle';
type TaskExecutionMetadata = {
  openWindowedChat: boolean;
  autoApproveTools: boolean;
};
type TaskLifecycleMetadata = {
  ephemeral: boolean;
  expiresAt?: string;
};
const DEFAULT_TASK_EXECUTION_METADATA: TaskExecutionMetadata = {
  openWindowedChat: true,
  autoApproveTools: true,
};
const DEFAULT_TASK_LIFECYCLE_METADATA: TaskLifecycleMetadata = {
  ephemeral: false,
};
const SESSION_CONFIG_FILENAME = 'session-config.json';
const TASK_DATABASE = 'tasks';
const TASK_KEY_PREFIX = 'task:';
const TASK_COUNTER_KEY_PREFIX = 'counter:';
const TASK_COUNTER_LOCK_STALE_MS = 30_000;
const TASK_COUNTER_LOCK_RETRY_MS = 25;
const RUN_KEY_PREFIX = 'run:';
const MANAGED_TASK_RUNTIME_DATABASE = 'managed-task-runtime';
const MANAGED_TASK_RUNTIME_KEY_PREFIX = 'runtime:';
const EMAIL_TRIGGER_RUNTIME_DATABASE = 'task-email-runtime';
const EMAIL_TRIGGER_RUNTIME_KEY_PREFIX = 'email:';
const EMAIL_MESSAGE_CONSUMPTION_KEY_PREFIX = 'consumed:';
const MAX_PROCESSED_EMAIL_MESSAGE_IDS = 200;
const TASK_LIST_CACHE_TTL_MS = 10_000;
const TASK_LIST_CACHE_STALE_MS = 60_000;
const TASK_LIST_CACHE_REFRESH_TIMEOUT_MS = 15_000;
const TASK_FAST_RUN_STATE_CONCURRENCY = 8;

function appendTaskServiceDebugLog(event: string, details: Record<string, unknown> = {}): void {
  // This diagnostic runs on hot listTasks paths and uses synchronous file I/O.
  // Leaving it enabled in normal prod/dev operation can grow the log by tens
  // of megabytes and block health/WebRTC signaling under VM disk pressure.
  if (process.env.AGLIT_TASK_SERVICE_DEBUG_LOG !== '1') {
    return;
  }
  try {
    const userDataPath = process.env.AGLIT_USER_DATA_PATH;
    if (!userDataPath) {
      return;
    }
    const logsDir = path.join(userDataPath, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(
      path.join(logsDir, 'task-service-debug.jsonl'),
      `${JSON.stringify({
        ts: new Date().toISOString(),
        event,
        pid: process.pid,
        ...details,
      })}\n`,
      'utf8'
    );
  } catch {
    // Best-effort diagnostics only.
  }
}
type ManagedTaskRuntimeState = {
  nextRunAt?: string;
  lastRunAt?: string;
  chatSessionId?: string;
  latestRunChatSessionId?: string;
  status?: TaskStatus;
  priority?: Task['priority'];
  resolution?: Task['resolution'];
  resolutionNote?: string;
  updatedAt: string;
};
type EmailTriggerRuntimeState = {
  processedMessageIds: string[];
  updatedAt: string;
};

type ListTasksOptions = {
  workspaceId?: string;
  defaultWorkspaceId?: string;
  includeLatestRuns?: boolean;
  includeFastRunState?: boolean;
};

type CachedTaskList = {
  tasks: Task[];
  expiresAt: number;
  promise?: Promise<Task[]>;
};

type ChatSessionTaskMetadataUpdate = {
  title?: string | null;
  latestUpdate?: string | null;
  requestedByEmail?: string | null;
};

type TodoFileItem = { id?: string; type?: string; status?: string };

const readNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const PLACEHOLDER_TASK_PROMPTS = new Set([
  'describe the task that should be performed.',
  'describe the task that should be performed',
]);

const isPlaceholderTaskPrompt = (value: unknown): boolean =>
  typeof value === 'string' && PLACEHOLDER_TASK_PROMPTS.has(value.trim().toLowerCase());

const getLatestRunToolResult = (
  run: TaskRunDetail | null | undefined
): Record<string, unknown> | null => {
  const actionSnapshot = asRecord(run?.actionSnapshot);
  const workflowContext = asRecord(actionSnapshot?.workflowContext);
  const nodes = asRecord(workflowContext?.nodes);
  if (nodes) {
    const nodeValues = Object.values(nodes).filter((node): node is Record<string, unknown> =>
      Boolean(asRecord(node))
    );
    for (const node of [...nodeValues].reverse()) {
      const result = asRecord(node.result);
      if (result) {
        return result;
      }
    }
  }
  const results = asRecord(workflowContext?.results);
  if (results) {
    const resultValues = Object.values(results).filter(
      (result): result is Record<string, unknown> => Boolean(asRecord(result))
    );
    return resultValues.at(-1) ?? null;
  }
  return null;
};

const getTaskRunResultMetadata = (
  run: TaskRunDetail | null | undefined
): Record<string, unknown> | null => asRecord(getLatestRunToolResult(run)?._meta);

const metadataHasStructuredFinalMessageHandoff = (
  metadata: Record<string, unknown> | null | undefined
): boolean => {
  if (!metadata) {
    return false;
  }
  if (
    metadata.awaitFinalMessageTimedOut === true ||
    metadata.await_final_message_timed_out === true ||
    metadata.awaitFinalMessageBlockedByUnresolvedTodos === true ||
    metadata.await_final_message_blocked_by_unresolved_todos === true ||
    metadata.emailRelayFinalResponseMissing === true ||
    metadata.email_relay_final_response_missing === true
  ) {
    return false;
  }
  const completionMode = readNonEmptyString(
    metadata.completionMode ?? metadata.completion_mode
  )?.toLowerCase();
  const awaitedFinalMessage =
    metadata.awaitFinalMessage === true || metadata.await_final_message === true;
  const finalMessage = readNonEmptyString(metadata.finalMessage ?? metadata.final_message);
  return Boolean(
    finalMessage &&
    (awaitedFinalMessage ||
      completionMode === 'response' ||
      completionMode === 'finalized' ||
      completionMode === 'final_response' ||
      completionMode === 'respond_to_user')
  );
};

const getTaskRunResultText = (run: TaskRunDetail | null | undefined): string | undefined => {
  const result = getLatestRunToolResult(run);
  const content = result?.content;
  if (!Array.isArray(content)) {
    return undefined;
  }
  for (const item of content) {
    const record = asRecord(item);
    const text = readNonEmptyString(record?.text);
    if (text) {
      return text;
    }
  }
  return undefined;
};

const didTaskRunReceiveFinalResponse = (run: TaskRunDetail | null | undefined): boolean => {
  if (!run || run.status !== 'succeeded') {
    return false;
  }
  const metadata = getTaskRunResultMetadata(run);
  if (metadata?.awaitFinalMessageTimedOut === true) {
    return false;
  }
  if (metadata?.emailRelayFinalResponseMissing === true) {
    return false;
  }
  if (metadataHasStructuredFinalMessageHandoff(metadata)) {
    return true;
  }
  return false;
};

const getLatestRunSessionId = (run: TaskRunDetail | null | undefined): string | undefined => {
  if (!run) {
    return undefined;
  }
  const runRecord = run as Record<string, unknown>;
  const runSessionId = typeof run.id === 'string' && run.id.trim() ? run.id.trim() : undefined;
  const directSessionId =
    typeof runRecord.chatSessionId === 'string' && runRecord.chatSessionId.trim()
      ? runRecord.chatSessionId.trim()
      : typeof runRecord.sessionId === 'string' && runRecord.sessionId.trim()
        ? runRecord.sessionId.trim()
        : undefined;
  if (directSessionId && directSessionId !== 'hidden' && !directSessionId.startsWith('task-')) {
    return directSessionId;
  }
  const actionSnapshot =
    run.actionSnapshot && typeof run.actionSnapshot === 'object'
      ? (run.actionSnapshot as Record<string, unknown>)
      : null;
  const workflowContext =
    actionSnapshot?.workflowContext && typeof actionSnapshot.workflowContext === 'object'
      ? (actionSnapshot.workflowContext as Record<string, unknown>)
      : null;
  const nodes =
    workflowContext?.nodes && typeof workflowContext.nodes === 'object'
      ? Object.values(workflowContext.nodes as Record<string, unknown>)
      : [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') {
      continue;
    }
    const nodeRecord = node as Record<string, unknown>;
    const metadataRecord = asRecord(nodeRecord.metadata);
    const resultRecord = asRecord(nodeRecord.result);
    const resultMetadataRecord = asRecord(resultRecord?._meta);
    for (const value of [
      metadataRecord?.chatSessionId,
      metadataRecord?.taskSessionId,
      resultMetadataRecord?.sessionId,
      resultMetadataRecord?.session_id,
    ]) {
      if (typeof value === 'string' && value.trim() && value.trim() !== 'hidden') {
        return value.trim();
      }
    }
  }
  if (runSessionId && runSessionId !== 'hidden') {
    return runSessionId;
  }
  const workflowSessionId =
    typeof workflowContext?.sessionId === 'string' && workflowContext.sessionId.trim()
      ? workflowContext.sessionId.trim()
      : undefined;
  return workflowSessionId && workflowSessionId !== 'hidden' ? workflowSessionId : undefined;
};

const dedupeSessionIds = (values: Array<string | undefined>): string[] =>
  Array.from(
    new Set(values.map(value => value?.trim()).filter((value): value is string => Boolean(value)))
  );

const getTaskRunActivityAt = (
  run: TaskRun | TaskRunDetail | null | undefined
): string | undefined => run?.finishedAt ?? run?.startedAt;

const readTodoSummaryForSessionPath = (sessionPath: string): Record<string, unknown> | null => {
  const todoPath = path.join(sessionPath, 'todo-list.json');
  try {
    const raw = fs.readFileSync(todoPath, 'utf8');
    const parsed = JSON.parse(raw) as
      | { items?: TodoFileItem[]; todos?: TodoFileItem[] }
      | TodoFileItem[];
    const rawItems = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.items)
        ? parsed.items
        : Array.isArray(parsed.todos)
          ? parsed.todos
          : [];
    const todoItems = rawItems.filter(item => !item.type || item.type === 'todo');
    if (todoItems.length === 0) {
      return null;
    }
    const counts = {
      pending: 0,
      inProgress: 0,
      processing: 0,
      completed: 0,
      cancelled: 0,
    };
    const unresolvedIds: string[] = [];
    for (const item of todoItems) {
      const status = typeof item.status === 'string' ? item.status : '';
      if (status === 'completed') {
        counts.completed += 1;
      } else if (status === 'cancelled') {
        counts.cancelled += 1;
      } else if (status === 'processing') {
        counts.processing += 1;
        if (item.id) unresolvedIds.push(item.id);
      } else if (status === 'in_progress') {
        counts.inProgress += 1;
        if (item.id) unresolvedIds.push(item.id);
      } else {
        counts.pending += 1;
        if (item.id) unresolvedIds.push(item.id);
      }
    }
    return {
      total: todoItems.length,
      ...counts,
      allResolved: unresolvedIds.length === 0,
      unresolvedIds,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[TaskService] Failed to read task session todo summary:', error);
    }
    return null;
  }
};

const taskTodoSummaryHasUnresolvedWork = (todoSummary: Record<string, unknown> | null): boolean => {
  if (!todoSummary) {
    return false;
  }
  if (todoSummary.allResolved === false) {
    return true;
  }
  const toCount = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const unresolvedIds = todoSummary.unresolvedIds;
  if (Array.isArray(unresolvedIds) && unresolvedIds.length > 0) {
    return true;
  }
  const total = toCount(todoSummary.total);
  const resolved = toCount(todoSummary.completed) + toCount(todoSummary.cancelled);
  return (
    toCount(todoSummary.pending) > 0 ||
    toCount(todoSummary.inProgress) > 0 ||
    toCount(todoSummary.processing) > 0 ||
    (total > 0 && resolved < total)
  );
};

const taskTodoSummaryAllResolved = (todoSummary: Record<string, unknown> | null): boolean => {
  if (!todoSummary) {
    return false;
  }
  const total =
    typeof todoSummary.total === 'number' && Number.isFinite(todoSummary.total)
      ? todoSummary.total
      : 0;
  if (total <= 0 || todoSummary.allResolved === false) {
    return false;
  }
  return !taskTodoSummaryHasUnresolvedWork(todoSummary);
};

const taskHasProgressEvidence = (task: Task): boolean => {
  const taskRecord = task as Record<string, unknown>;
  return Boolean(
    task.lastRunAt ||
    task.nextRunAt ||
    getTaskChatSessionId(task) ||
    taskRecord.latestRunStatus ||
    taskRecord.latestRunStartedAt ||
    taskRecord.latestRunFinishedAt ||
    taskRecord.latestRunChatSessionId ||
    taskRecord.todoSummary
  );
};

export type EnsureTaskForChatSessionParams = {
  sessionId: string;
  agentId: string;
  taskId?: string | null;
  workspaceId?: string | null;
  agentName?: string | null;
  title?: string | null;
  requestedByEmail?: string | null;
  parentTaskId?: string | null;
  blockedByTaskIds?: string[] | null;
  hiddenFromConversation?: boolean | null;
};

export type ChatSessionTaskMetadata = {
  taskId: string;
  ticketId: string;
  ticketNumber: number;
  workspaceId?: string;
  parentTaskId?: string;
  blockedByTaskIds?: string[];
};

type ResolvedEmailTriggerRuntimeState = {
  primaryKey: string;
  state: EmailTriggerRuntimeState | null;
};

function ensureTaskId(id: string): TaskId {
  return id as TaskId;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const NOTIFICATION_RECIPIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

function normalizeNotificationRecipientEmails(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (!normalized || !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
}

function resolveAllowedNotificationRecipientEmails(params: {
  requestedByEmail?: string | null;
  allowedNotificationRecipientEmails?: unknown;
}): string[] {
  const requestedByEmail = toTrimmedString(params.requestedByEmail)?.toLowerCase();
  const explicitRecipients = normalizeNotificationRecipientEmails(
    params.allowedNotificationRecipientEmails
  );
  if (explicitRecipients.length > 0 && !requestedByEmail) {
    throw new Error(
      'requestedByEmail is required when allowedNotificationRecipientEmails is provided.'
    );
  }
  const recipients = requestedByEmail
    ? [requestedByEmail, ...explicitRecipients]
    : explicitRecipients;
  return Array.from(new Set(recipients));
}

function normalizePathForOriginKey(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function normalizeOriginToken(value: string): string {
  return value.trim().toLowerCase();
}

function parsePackageSlugFromSourceUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const match = /^package:@aglit-ai\/([a-z0-9._-]+)$/i.exec(trimmed);
  if (!match?.[1]) {
    return null;
  }
  return normalizeOriginToken(match[1]);
}

function parseIsoTime(value: string | undefined): number {
  if (!value) {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toOptionalTaskSource(value: unknown): string | undefined {
  const normalized = toTrimmedString(value);
  return normalized ?? undefined;
}

function toOptionalSystemTaskKey(value: unknown): string | undefined {
  const normalized = toTrimmedString(value);
  return normalized ?? undefined;
}

function toOptionalTaskPriority(value: unknown): Task['priority'] | undefined {
  const normalized =
    typeof value === 'number' && Number.isInteger(value) ? `p${value}` : toTrimmedString(value);
  if (!normalized) {
    return undefined;
  }
  const lower = normalized.toLowerCase();
  if (lower === 'p0' || lower === 'p1' || lower === 'p2') {
    return lower;
  }
  return undefined;
}

function toOptionalTaskResolution(value: unknown): Task['resolution'] | undefined {
  const normalized = toTrimmedString(value)
    ?.toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!normalized) {
    return undefined;
  }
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
}

function toOptionalResolutionNote(value: unknown): string | undefined {
  const normalized = toTrimmedString(value);
  return normalized ?? undefined;
}

function toIsSystemTask(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function toOptionalTaskId(value: unknown): string | undefined {
  return toTrimmedString(value) ?? undefined;
}

function toTaskIdList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = Array.from(
    new Set(value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean))
  );
  return normalized.length > 0 ? normalized : [];
}

function normalizeWorkspaceTicketPrefix(value: string | null | undefined): string | null {
  const normalized =
    value
      ?.trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') ?? '';
  return normalized.length > 0 ? normalized.slice(0, 8) : null;
}

function deriveWorkspaceTicketPrefix(workspaceId: string | undefined): string {
  const source = (workspaceId ?? 'TASK').trim();
  const normalized = source.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return (normalized || 'TASK').slice(0, 4);
}

function normalizeWorkspaceCounterKey(workspaceId: string | undefined): string {
  return workspaceId ? workspaceId.trim() : 'default';
}

function normalizeWorkspaceCounterLockToken(workspaceId: string | undefined): string {
  return normalizeWorkspaceCounterKey(workspaceId).replace(/[^a-z0-9._-]/gi, '_') || 'default';
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

function toPositiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return null;
  }
  return value;
}

function getTaskTicketId(task: Task): string | null {
  return toTrimmedString((task as Record<string, unknown>).ticketId);
}

function getTaskTicketNumberFromId(ticketId: string | null | undefined): number | null {
  const normalized = toTrimmedString(ticketId);
  if (!normalized) {
    return null;
  }
  const match = /^[A-Z0-9]+-(\d+)$/i.exec(normalized);
  if (!match) {
    return null;
  }
  return toPositiveInteger(Number.parseInt(match[1], 10));
}

function getTaskTicketNumber(task: Task): number | null {
  return (
    toPositiveInteger((task as Record<string, unknown>).ticketNumber) ??
    getTaskTicketNumberFromId(getTaskTicketId(task))
  );
}

function getTaskWorkspaceId(task: Task): string | null {
  return toTrimmedString((task as Record<string, unknown>).workspaceId);
}

function getTaskTicketPrefix(ticketId: string | null | undefined): string | null {
  const normalized = toTrimmedString(ticketId);
  if (!normalized) {
    return null;
  }
  const match = /^([A-Z0-9]+)-\d+$/i.exec(normalized);
  return normalizeWorkspaceTicketPrefix(match?.[1]);
}

function getTaskChatSessionId(task: Task): string | null {
  return toTrimmedString((task as Record<string, unknown>).chatSessionId);
}

function readTaskDependencyIds(task: Task): string[] {
  const record = task as Record<string, unknown>;
  return toTaskIdList(record.blockedByTaskIds) ?? toTaskIdList(record.dependsOnTaskIds) ?? [];
}

function toTaskExecutionMetadata(value: unknown): TaskExecutionMetadata {
  if (!value || typeof value !== 'object') {
    return { ...DEFAULT_TASK_EXECUTION_METADATA };
  }

  const candidate = value as Partial<TaskExecutionMetadata>;
  return {
    openWindowedChat:
      typeof candidate['openWindowedChat'] === 'boolean'
        ? candidate['openWindowedChat']
        : DEFAULT_TASK_EXECUTION_METADATA.openWindowedChat,
    autoApproveTools:
      typeof candidate['autoApproveTools'] === 'boolean'
        ? candidate['autoApproveTools']
        : DEFAULT_TASK_EXECUTION_METADATA.autoApproveTools,
  };
}

function toTaskLifecycleMetadata(value: unknown): TaskLifecycleMetadata {
  if (!value || typeof value !== 'object') {
    return { ...DEFAULT_TASK_LIFECYCLE_METADATA };
  }
  const candidate = value as Partial<TaskLifecycleMetadata>;
  const expiresAt =
    typeof candidate.expiresAt === 'string' && candidate.expiresAt.trim().length > 0
      ? candidate.expiresAt.trim()
      : undefined;
  return {
    ephemeral:
      typeof candidate.ephemeral === 'boolean'
        ? candidate.ephemeral
        : DEFAULT_TASK_LIFECYCLE_METADATA.ephemeral,
    ...(expiresAt ? { expiresAt } : {}),
  };
}

function withDefaultTaskExecutionMetadata(sequence: CreateTaskRequest['sequence']) {
  const toolNode = sequence?.tool;
  if (!toolNode || !toolNode.config) {
    return sequence;
  }

  const metadata = (toolNode.config.metadata ?? {}) as Record<string, unknown>;
  return {
    ...sequence,
    tool: {
      ...toolNode,
      config: {
        ...toolNode.config,
        metadata: {
          ...metadata,
          [TASK_EXECUTION_METADATA_KEY]: toTaskExecutionMetadata(
            metadata[TASK_EXECUTION_METADATA_KEY]
          ),
        },
      },
    },
  };
}

function getTaskLifecycleMetadata(task: Task): TaskLifecycleMetadata {
  const metadata = asRecord(task.sequence?.tool?.config?.metadata);
  return toTaskLifecycleMetadata(metadata?.[TASK_LIFECYCLE_METADATA_KEY]);
}

function isTaskExpired(task: Task, now = Date.now()): boolean {
  const lifecycle = getTaskLifecycleMetadata(task);
  if (!lifecycle.ephemeral || !lifecycle.expiresAt) {
    return false;
  }
  const expiresAtMs = Date.parse(lifecycle.expiresAt);
  if (!Number.isFinite(expiresAtMs)) {
    return false;
  }
  return expiresAtMs <= now;
}

function hasManagedSource(task: Task): boolean {
  const taskRecord = asRecord(task);
  if (!taskRecord) {
    return false;
  }
  return !!asRecord(taskRecord.managedSource);
}

function isLegacyPackageImportedTask(task: Task): boolean {
  const taskRecord = asRecord(task);
  if (!taskRecord || hasManagedSource(task)) {
    return false;
  }

  const importSource = asRecord(taskRecord.importSource);
  const importSourceUrl = toTrimmedString(importSource?.sourceUrl);
  const importTaskId = toTrimmedString(importSource?.taskId);
  if (!importSourceUrl || !importTaskId) {
    return false;
  }
  return parsePackageSlugFromSourceUrl(importSourceUrl) !== null;
}

function normalizeTaskTriggers(triggers: unknown): Task['trigger'] {
  if (!Array.isArray(triggers)) {
    return [];
  }
  return triggers.filter((trigger): trigger is Task['trigger'][number] => {
    const triggerRecord = asRecord(trigger);
    const type = triggerRecord?.type;
    return type === 'time' || type === 'webhook' || type === 'email';
  });
}

function normalizeTaskCategories(categories: unknown): string[] {
  if (!Array.isArray(categories)) {
    return [];
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const category of categories) {
    const trimmed = typeof category === 'string' ? category.trim() : '';
    if (!trimmed || trimmed.toLowerCase() === 'ad hoc') {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(trimmed);
  }
  return normalized;
}

function normalizeTask(task: Task): Task {
  const rawTriggers = (task as { trigger?: unknown }).trigger;
  const normalizedTriggers = normalizeTaskTriggers(rawTriggers);
  const normalizedCategories = normalizeTaskCategories(
    (task as { categories?: unknown }).categories
  );
  const rawCategories = Array.isArray((task as { categories?: unknown }).categories)
    ? ((task as { categories?: unknown }).categories as unknown[])
    : [];
  const categoriesMatch =
    rawCategories.length === normalizedCategories.length &&
    rawCategories.every((category, index) => category === normalizedCategories[index]);
  if (
    Array.isArray(rawTriggers) &&
    normalizedTriggers.length === rawTriggers.length &&
    categoriesMatch
  ) {
    return task;
  }
  return {
    ...task,
    trigger: normalizedTriggers,
    categories: normalizedCategories,
  };
}

function matchesLegacyImportedTaskId(candidateId: string | null, requestedTaskId: string): boolean {
  if (!candidateId) {
    return false;
  }
  const legacyImportMatch = /^import[0-9a-f]+_(.+)$/i.exec(candidateId);
  return legacyImportMatch?.[1] === requestedTaskId;
}

@singleton()
export class TaskService {
  private readonly taskListCache = new Map<string, CachedTaskList>();
  private readonly taskListComputations = new Map<string, Promise<Task[]>>();
  private taskListCacheRevision = 0;
  private legacyBareTaskKeyMigration: Promise<void> | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  private buildListTasksCacheKey(options?: ListTasksOptions): string {
    return JSON.stringify({
      workspaceId: toTrimmedString(options?.workspaceId) ?? null,
      defaultWorkspaceId: toTrimmedString(options?.defaultWorkspaceId) ?? null,
      includeLatestRuns: options?.includeLatestRuns !== false,
      includeFastRunState: options?.includeFastRunState === true,
    });
  }

  private clearTaskListCache(): void {
    this.taskListCacheRevision += 1;
    this.taskListCache.clear();
  }

  private refreshTaskListCache(cacheKey: string, options?: ListTasksOptions): Promise<Task[]> {
    const cached = this.taskListCache.get(cacheKey);
    if (cached?.promise) {
      return cached.promise;
    }

    let computation = this.taskListComputations.get(cacheKey);
    if (!computation) {
      const cacheRevision = this.taskListCacheRevision;
      const startedComputation = this.computeListTasks(options).then(tasks => {
        if (this.taskListCacheRevision === cacheRevision) {
          this.taskListCache.set(cacheKey, {
            tasks,
            expiresAt: Date.now() + TASK_LIST_CACHE_TTL_MS,
          });
        }
        return tasks;
      });
      computation = startedComputation.finally(() => {
        if (this.taskListComputations.get(cacheKey) === computation) {
          this.taskListComputations.delete(cacheKey);
        }
      });
      this.taskListComputations.set(cacheKey, computation);
    }

    const promise = this.withTaskListTimeout(computation, cacheKey)
      .catch(error => {
        const current = this.taskListCache.get(cacheKey);
        if (current?.promise === promise) {
          if (current.tasks.length > 0) {
            this.taskListCache.set(cacheKey, {
              tasks: current.tasks,
              expiresAt: Date.now() + Math.min(TASK_LIST_CACHE_TTL_MS, 2_000),
            });
          } else {
            this.taskListCache.delete(cacheKey);
          }
        }
        throw error;
      });

    this.taskListCache.set(cacheKey, {
      tasks: cached?.tasks ?? [],
      expiresAt: cached?.expiresAt ?? 0,
      promise,
    });
    return promise;
  }

  private withTaskListTimeout<T>(promise: Promise<T>, cacheKey: string): Promise<T> {
    let timeout: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<T>((_, reject) => {
      timeout = setTimeout(() => {
        reject(
          new Error(
            `Timed out refreshing task list cache for ${cacheKey} after ${TASK_LIST_CACHE_REFRESH_TIMEOUT_MS}ms`
          )
        );
      }, TASK_LIST_CACHE_REFRESH_TIMEOUT_MS);
      timeout.unref?.();
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timeout) {
        clearTimeout(timeout);
      }
    });
  }

  private getTaskKey(taskId: string): string {
    return `${TASK_KEY_PREFIX}${taskId}`;
  }

  private async migrateLegacyBareTaskKeys(): Promise<void> {
    if (process.env.AGLIT_MANAGED_DEVICE === '1') {
      return;
    }
    if (this.legacyBareTaskKeyMigration) {
      return this.legacyBareTaskKeyMigration;
    }

    const migration = (async () => {
      const keys = await this.storageManager.list(TASK_DATABASE);
      const bareKeys = keys.filter(
        key => !key.startsWith(TASK_KEY_PREFIX) && !key.startsWith(TASK_COUNTER_KEY_PREFIX)
      );
      if (bareKeys.length === 0) {
        return;
      }

      let migratedCount = 0;
      let removedLegacyContainerCount = 0;
      for (const key of bareKeys) {
        const task = await this.storageManager.get<Task>(TASK_DATABASE, key);
        const taskId = toTrimmedString((task as Record<string, unknown> | null)?.id);
        if (!task || !taskId || taskId !== key) {
          if (key === 'tasks') {
            await this.storageManager.delete(TASK_DATABASE, key);
            removedLegacyContainerCount += 1;
          }
          continue;
        }

        const canonicalKey = this.getTaskKey(taskId);
        const existing = await this.storageManager.get<Task>(TASK_DATABASE, canonicalKey);
        if (!existing) {
          await this.storageManager.put(TASK_DATABASE, canonicalKey, normalizeTask(task));
        } else {
          const existingUpdatedAt = parseIsoTime(existing.updatedAt);
          const nextUpdatedAt = parseIsoTime(task.updatedAt);
          if (nextUpdatedAt > existingUpdatedAt) {
            await this.storageManager.put(TASK_DATABASE, canonicalKey, normalizeTask(task));
          }
        }
        await this.storageManager.delete(TASK_DATABASE, key);
        migratedCount += 1;
      }

      if (migratedCount > 0 || removedLegacyContainerCount > 0) {
        this.clearTaskListCache();
        console.warn(
          `[TaskService] Migrated ${migratedCount} legacy bare task key(s) and removed ${removedLegacyContainerCount} legacy task container(s).`
        );
      }
    })().catch(error => {
      this.legacyBareTaskKeyMigration = null;
      throw error;
    });

    this.legacyBareTaskKeyMigration = migration;
    return migration;
  }

  private getTaskCounterKey(workspaceId: string | undefined): string {
    return `${TASK_COUNTER_KEY_PREFIX}${normalizeWorkspaceCounterKey(workspaceId)}`;
  }

  private getTaskCounterLockPath(workspaceId: string | undefined): string {
    return path.join(
      this.storageManager.userDataPath,
      'locks',
      `task-ticket-${normalizeWorkspaceCounterLockToken(workspaceId)}.lock`
    );
  }

  private getRunsDatabase(taskId: string): string {
    return `task-runs/${taskId}`;
  }

  private getRunKey(runId: string): string {
    return `${RUN_KEY_PREFIX}${runId}`;
  }

  private getManagedTaskRuntimeKey(taskId: string): string {
    return `${MANAGED_TASK_RUNTIME_KEY_PREFIX}${taskId}`;
  }

  private getEmailTriggerRuntimeKey(taskId: string): string {
    return `${EMAIL_TRIGGER_RUNTIME_KEY_PREFIX}${taskId}`;
  }

  private getConsumedEmailMessageKey(mailboxIdentity: string): string {
    return `${EMAIL_MESSAGE_CONSUMPTION_KEY_PREFIX}${normalizeOriginToken(mailboxIdentity)}`;
  }

  private getStableEmailTriggerRuntimeToken(task: Task | null): string | null {
    if (!task || task.isSystemTask !== true) {
      return null;
    }
    const systemTaskKey = toOptionalSystemTaskKey(task.systemTaskKey);
    return systemTaskKey ? `system:${systemTaskKey}` : null;
  }

  private async listLocalTasks(): Promise<Task[]> {
    await this.migrateLegacyBareTaskKeys();
    const keys = await this.storageManager.list(TASK_DATABASE, TASK_KEY_PREFIX);
    const tasks = await Promise.all(
      keys.map(async key => {
        const task = await this.storageManager.get<Task>(TASK_DATABASE, key);
        return task ? normalizeTask(task) : null;
      })
    );
    return tasks.filter((task): task is Task => task !== null);
  }

  private async withTaskCounterLock<T>(
    workspaceId: string | undefined,
    callback: () => Promise<T>
  ): Promise<T> {
    const lockPath = this.getTaskCounterLockPath(workspaceId);
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
    const startedAt = Date.now();
    let handle: Awaited<ReturnType<typeof fs.promises.open>> | null = null;

    while (!handle) {
      try {
        handle = await fs.promises.open(lockPath, 'wx');
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
          'utf8'
        );
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'EEXIST') {
          throw error;
        }
        try {
          const stat = await fs.promises.stat(lockPath);
          if (Date.now() - stat.mtimeMs > TASK_COUNTER_LOCK_STALE_MS) {
            await fs.promises.rm(lockPath, { force: true });
            continue;
          }
        } catch (statError) {
          const statCode = (statError as NodeJS.ErrnoException | undefined)?.code;
          if (statCode !== 'ENOENT') {
            throw statError;
          }
        }
        if (Date.now() - startedAt > TASK_COUNTER_LOCK_STALE_MS) {
          await fs.promises.rm(lockPath, { force: true });
          continue;
        }
        await sleep(TASK_COUNTER_LOCK_RETRY_MS);
      }
    }

    try {
      return await callback();
    } finally {
      await handle.close().catch(() => {
        // Ignore close errors; removing the lock is the important cleanup.
      });
      await fs.promises.rm(lockPath, { force: true }).catch(() => {
        // Ignore cleanup errors.
      });
    }
  }

  private async resolveWorkspaceTicketPrefix(workspaceId: string | undefined): Promise<string> {
    const workspaceKey = normalizeWorkspaceCounterKey(workspaceId);
    if (workspaceKey !== 'default') {
      const snapshot = await getManagedResourcesSnapshot(this.storageManager);
      const reference = snapshot.references.find(
        entry => normalizeWorkspaceCounterKey(entry.id) === workspaceKey
      );
      const configuredPrefix = normalizeWorkspaceTicketPrefix(
        (reference as Record<string, unknown> | undefined)?.taskIdPrefix as string | undefined
      );
      if (configuredPrefix) {
        return configuredPrefix;
      }
    }

    return deriveWorkspaceTicketPrefix(workspaceId);
  }

  private async getNextTicketNumber(workspaceId: string | undefined): Promise<number> {
    return this.withTaskCounterLock(workspaceId, async () => {
      const counterKey = this.getTaskCounterKey(workspaceId);
      const counter = await this.storageManager.get<{ nextNumber?: number }>(
        TASK_DATABASE,
        counterKey
      );
      const storedNext = toPositiveInteger(counter?.nextNumber);
      const workspaceKey = normalizeWorkspaceCounterKey(workspaceId);
      const ticketPrefix = await this.resolveWorkspaceTicketPrefix(workspaceId);
      const existingTasks = await this.listLocalTasks();
      const snapshot = await getManagedResourcesSnapshot(this.storageManager);
      const taskPool = [...existingTasks, ...snapshot.tasks.map(entry => entry.task)];
      const highestExistingNumber = taskPool.reduce((highest, task) => {
        const taskWorkspaceKey = normalizeWorkspaceCounterKey(
          getTaskWorkspaceId(task) ?? undefined
        );
        const taskTicketId = getTaskTicketId(task);
        const sharesTicketNamespace =
          (taskTicketId && getTaskTicketPrefix(taskTicketId) === ticketPrefix) ||
          taskWorkspaceKey === workspaceKey;
        if (!sharesTicketNamespace) {
          return highest;
        }
        return Math.max(highest, getTaskTicketNumber(task) ?? 0);
      }, 0);
      const nextNumber = Math.max(storedNext ?? 1, highestExistingNumber + 1);
      await this.storageManager.put(TASK_DATABASE, counterKey, { nextNumber: nextNumber + 1 });
      return nextNumber;
    });
  }

  private async assignTaskTicketFields(
    task: Task,
    options?: {
      workspaceId?: string | null;
      now?: string;
    }
  ): Promise<Task> {
    const record = task as Record<string, unknown>;
    const existingTicketId = toTrimmedString(record.ticketId);
    const existingTicketNumber = toPositiveInteger(record.ticketNumber);
    const derivedExistingTicketNumber = getTaskTicketNumberFromId(existingTicketId);
    const resolvedExistingTicketNumber = existingTicketNumber ?? derivedExistingTicketNumber;
    const workspaceId =
      toTrimmedString(options?.workspaceId) ?? getTaskWorkspaceId(task) ?? undefined;

    if (existingTicketId && resolvedExistingTicketNumber) {
      if (workspaceId) {
        const expectedPrefix = await this.resolveWorkspaceTicketPrefix(workspaceId);
        const existingPrefix = getTaskTicketPrefix(existingTicketId);
        if (existingPrefix !== expectedPrefix) {
          const ticketNumber = await this.getNextTicketNumber(workspaceId);
          const previousTicketIds = Array.isArray(record.previousTicketIds)
            ? record.previousTicketIds.filter(
                (value): value is string => typeof value === 'string' && value.trim().length > 0
              )
            : [];
          return {
            ...task,
            workspaceId,
            previousTicketIds: Array.from(new Set([...previousTicketIds, existingTicketId])),
            ticketId: `${expectedPrefix}-${ticketNumber}`,
            ticketNumber,
            updatedAt: options?.now ?? task.updatedAt,
          } as Task;
        }
      }
      return {
        ...task,
        ...(workspaceId ? { workspaceId } : {}),
        ticketNumber: resolvedExistingTicketNumber,
      } as Task;
    }

    const ticketNumber =
      resolvedExistingTicketNumber ?? (await this.getNextTicketNumber(workspaceId));
    const prefix = await this.resolveWorkspaceTicketPrefix(workspaceId);
    const ticketId =
      existingTicketId && resolvedExistingTicketNumber ? existingTicketId : `${prefix}-${ticketNumber}`;
    return {
      ...task,
      ...(workspaceId ? { workspaceId } : {}),
      ticketId,
      ticketNumber,
      updatedAt: options?.now ?? task.updatedAt,
    } as Task;
  }

  private async resolveEmailTriggerRuntimeKeys(taskId: string): Promise<{
    primaryKey: string;
    legacyKeys: string[];
  }> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const legacyTaskKey = this.getEmailTriggerRuntimeKey(canonicalTaskId);
    const task = await this.getTaskForExecution(canonicalTaskId);
    const stableToken = this.getStableEmailTriggerRuntimeToken(task);
    if (!stableToken) {
      return {
        primaryKey: legacyTaskKey,
        legacyKeys: [],
      };
    }

    const primaryKey = this.getEmailTriggerRuntimeKey(stableToken);
    const legacyKeys = new Set<string>([legacyTaskKey]);
    if (toOptionalSystemTaskKey(task?.systemTaskKey) === 'default-email-router') {
      const runtimeKeys = await this.storageManager.list(
        EMAIL_TRIGGER_RUNTIME_DATABASE,
        EMAIL_TRIGGER_RUNTIME_KEY_PREFIX
      );
      for (const key of runtimeKeys) {
        if (key === primaryKey) {
          continue;
        }
        if (key.startsWith(`${EMAIL_TRIGGER_RUNTIME_KEY_PREFIX}system:`)) {
          continue;
        }
        legacyKeys.add(key);
      }
    }

    return {
      primaryKey,
      legacyKeys: Array.from(legacyKeys).filter(key => key !== primaryKey),
    };
  }

  private mergeEmailTriggerRuntimeStates(
    states: EmailTriggerRuntimeState[]
  ): EmailTriggerRuntimeState {
    const processedMessageIds: string[] = [];
    const seen = new Set<string>();
    let updatedAt = '';

    for (const state of states) {
      for (const rawMessageId of state.processedMessageIds ?? []) {
        const messageId = typeof rawMessageId === 'string' ? rawMessageId.trim() : '';
        if (!messageId || seen.has(messageId)) {
          continue;
        }
        seen.add(messageId);
        processedMessageIds.push(messageId);
        if (processedMessageIds.length >= MAX_PROCESSED_EMAIL_MESSAGE_IDS) {
          break;
        }
      }
      if (processedMessageIds.length >= MAX_PROCESSED_EMAIL_MESSAGE_IDS) {
        break;
      }
    }

    for (const state of states) {
      if (parseIsoTime(state.updatedAt) > parseIsoTime(updatedAt)) {
        updatedAt = state.updatedAt;
      }
    }

    return {
      processedMessageIds,
      updatedAt: updatedAt || new Date().toISOString(),
    };
  }

  private async getResolvedEmailTriggerRuntimeState(
    taskId: string
  ): Promise<ResolvedEmailTriggerRuntimeState> {
    const { primaryKey, legacyKeys } = await this.resolveEmailTriggerRuntimeKeys(taskId);
    const primaryRuntime = await this.storageManager.get<EmailTriggerRuntimeState>(
      EMAIL_TRIGGER_RUNTIME_DATABASE,
      primaryKey
    );
    const legacyRuntimes = await Promise.all(
      legacyKeys.map(key =>
        this.storageManager.get<EmailTriggerRuntimeState>(EMAIL_TRIGGER_RUNTIME_DATABASE, key)
      )
    );
    const availableStates = [primaryRuntime, ...legacyRuntimes].filter(
      (state): state is EmailTriggerRuntimeState =>
        !!state && Array.isArray(state.processedMessageIds)
    );

    if (availableStates.length === 0) {
      return { primaryKey, state: null };
    }

    const mergedState = this.mergeEmailTriggerRuntimeStates(availableStates);
    const hasLegacyState = legacyRuntimes.some(
      runtime =>
        !!runtime &&
        Array.isArray(runtime.processedMessageIds) &&
        runtime.processedMessageIds.length > 0
    );
    const shouldPersistMergedState =
      !primaryRuntime ||
      hasLegacyState ||
      mergedState.processedMessageIds.length !== primaryRuntime.processedMessageIds.length ||
      mergedState.updatedAt !== primaryRuntime.updatedAt;

    if (shouldPersistMergedState) {
      await this.storageManager.put<EmailTriggerRuntimeState>(
        EMAIL_TRIGGER_RUNTIME_DATABASE,
        primaryKey,
        mergedState
      );
    }

    if (legacyKeys.length > 0) {
      await Promise.all(
        legacyKeys.map(key => this.storageManager.delete(EMAIL_TRIGGER_RUNTIME_DATABASE, key))
      );
    }

    return {
      primaryKey,
      state: mergedState,
    };
  }

  private async resolveCanonicalTaskId(taskId: string): Promise<string> {
    const normalizedTaskId = toTrimmedString(taskId);
    if (!normalizedTaskId) {
      return taskId;
    }

    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const managedMatch = snapshot.tasks.find(entry => {
      if (entry.id === normalizedTaskId) {
        return true;
      }
      const managedSource = asRecord(entry.task.managedSource);
      const managedResourceId = toTrimmedString(managedSource?.resourceId);
      if (managedResourceId === normalizedTaskId) {
        return true;
      }
      return matchesLegacyImportedTaskId(entry.id, normalizedTaskId);
    });
    if (managedMatch) {
      return managedMatch.id;
    }

    const localExact = await this.storageManager.get<Task>(
      TASK_DATABASE,
      this.getTaskKey(normalizedTaskId)
    );
    if (localExact) {
      return normalizedTaskId;
    }

    const taskKeys = await this.storageManager.list(TASK_DATABASE, TASK_KEY_PREFIX);
    for (const key of taskKeys) {
      const localTask = await this.storageManager.get<Task>(TASK_DATABASE, key);
      const localRecord = asRecord(localTask);
      if (!localTask || !localRecord) {
        continue;
      }
      const localTaskId = toTrimmedString(localRecord.id);
      if (
        localTaskId === normalizedTaskId ||
        matchesLegacyImportedTaskId(localTaskId, normalizedTaskId) ||
        getTaskTicketId(localTask) === normalizedTaskId ||
        getTaskChatSessionId(localTask) === normalizedTaskId
      ) {
        return localTaskId ?? normalizedTaskId;
      }
      const managedSource = asRecord(localRecord.managedSource);
      if (toTrimmedString(managedSource?.resourceId) === normalizedTaskId) {
        return localTaskId ?? normalizedTaskId;
      }
      const importSource = asRecord(localRecord.importSource);
      if (toTrimmedString(importSource?.taskId) === normalizedTaskId) {
        return localTaskId ?? normalizedTaskId;
      }
    }

    return normalizedTaskId;
  }

  async resolveTaskBySessionId(sessionId: string): Promise<Task | null> {
    const normalizedSessionId = toTrimmedString(sessionId);
    if (!normalizedSessionId) {
      return null;
    }
    const localTasks = await this.listLocalTasks();
    const match = localTasks.find(task => getTaskChatSessionId(task) === normalizedSessionId);
    return match ?? null;
  }

  private readChatSessionConfigForTask(task: Task): Record<string, unknown> | null {
    const sessionId = getTaskChatSessionId(task);
    if (!sessionId) {
      return null;
    }
    try {
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
      const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private readChatSessionPreviewForTask(task: Task): {
    firstUserMessage?: string;
    latestMessage?: string;
  } {
    const sessionId = getTaskChatSessionId(task);
    if (!sessionId) {
      return {};
    }
    try {
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
      const entries = readRecentSessionTimelineEntries(sessionPath, {
        limit: 80,
        newestFirst: false,
        predicate: entry => {
          const record = entry as unknown as Record<string, unknown>;
          if (record.hiddenFromConversation === true || record.hidden_from_conversation === true) {
            return false;
          }
          return entry.role === 'user' || entry.role === 'assistant';
        },
      });
      let firstUserMessage: string | undefined;
      let latestMessage: string | undefined;
      for (const entry of entries) {
        const content = toTrimmedString((entry as unknown as Record<string, unknown>).content);
        if (!content) {
          continue;
        }
        if (!firstUserMessage && entry.role === 'user') {
          firstUserMessage = content;
        }
        latestMessage = content;
      }
      return { firstUserMessage, latestMessage };
    } catch {
      return {};
    }
  }

  private buildChatTaskTitleFromMessage(message: string | undefined): string | undefined {
    const raw = toTrimmedString(message);
    if (!raw) {
      return undefined;
    }
    const taskTitleMatch = raw.match(/^Task title:\s*(.+)$/im);
    const explicitTaskMatch = raw.match(/^Task:\s*(.+)$/im);
    const userRequestMatch = raw.match(
      /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
    );
    const normalized = (
      taskTitleMatch?.[1]?.trim() ||
      explicitTaskMatch?.[1]?.trim() ||
      userRequestMatch?.[1]?.trim() ||
      raw
    )
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => {
        if (!line) return false;
        if (/^background task execution:/i.test(line)) return false;
        if (/^important task execution instruction:/i.test(line)) return false;
        if (/^this message is the actual user task/i.test(line)) return false;
        if (/^do not merely acknowledge readiness/i.test(line)) return false;
        if (/^you are being invoked via/i.test(line)) return false;
        if (/^you are continuing an existing chat triggered via/i.test(line)) return false;
        if (/^answer the request below/i.test(line)) return false;
        if (/^respond with the best possible answer/i.test(line)) return false;
        if (/^continue the conversation naturally/i.test(line)) return false;
        return true;
      })
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!normalized || isPlaceholderTaskPrompt(normalized)) {
      return undefined;
    }
    const words = normalized
      .replace(/[.!?]+$/g, '')
      .split(' ')
      .filter(Boolean)
      .slice(0, 8);
    if (words.length === 0) {
      return undefined;
    }
    const title = words.join(' ');
    return title.length > 72 ? `${title.slice(0, 69).trim()}...` : title;
  }

  private async enrichChatSessionTaskFromSessionConfig(task: Task): Promise<Task> {
    const sessionConfig = this.readChatSessionConfigForTask(task);
    const remoteAuth = asRecord(sessionConfig?.remoteAuth);
    const title = toTrimmedString(sessionConfig?.title);
    const requestedByEmail = toTrimmedString(remoteAuth?.userEmail)?.toLowerCase();
    const taskRecord = task as Record<string, unknown>;
    const currentName = toTrimmedString(task.name);
    const currentDescription = toTrimmedString(task.description);
    const currentRequestedByEmail =
      toTrimmedString(taskRecord.requestedByEmail)?.toLowerCase() ??
      toTrimmedString(taskRecord.requestedBy)?.toLowerCase();
    const isGenericChatTaskName =
      !currentName ||
      currentName.toLowerCase() === 'untitled task' ||
      currentName.toLowerCase().startsWith('chat with ');
    const isGenericChatTaskDescription =
      !currentDescription || currentDescription.toLowerCase() === 'chat session task';
    const timelinePreview =
      isGenericChatTaskName || isGenericChatTaskDescription
        ? this.readChatSessionPreviewForTask(task)
        : {};
    const inferredTitle = this.buildChatTaskTitleFromMessage(timelinePreview.firstUserMessage);
    const nextName =
      title && isGenericChatTaskName && !title.toLowerCase().startsWith('chat with ')
        ? title
        : inferredTitle && isGenericChatTaskName
          ? inferredTitle
          : task.name;
    const nextDescription =
      timelinePreview.latestMessage && isGenericChatTaskDescription
        ? timelinePreview.latestMessage
        : task.description;
    const shouldSetRequester = requestedByEmail && requestedByEmail !== currentRequestedByEmail;

    if (nextName === task.name && nextDescription === task.description && !shouldSetRequester) {
      return task;
    }

    const nextTask = {
      ...task,
      name: nextName,
      description: nextDescription,
      ...(requestedByEmail ? { requestedByEmail } : {}),
      updatedAt: new Date().toISOString(),
    } as Task;
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(task.id), nextTask);
    this.clearTaskListCache();
    return nextTask;
  }

  async syncChatSessionTaskMetadata(
    sessionId: string,
    updates: ChatSessionTaskMetadataUpdate
  ): Promise<Task | null> {
    const normalizedSessionId = toTrimmedString(sessionId);
    if (!normalizedSessionId) {
      return null;
    }
    const task = await this.resolveTaskBySessionId(normalizedSessionId);
    if (!task) {
      return null;
    }

    const title = toTrimmedString(updates.title);
    const latestUpdate = toTrimmedString(updates.latestUpdate);
    const requestedByEmail = toTrimmedString(updates.requestedByEmail)?.toLowerCase();
    const currentName = toTrimmedString(task.name);
    const currentDescription = toTrimmedString(task.description);
    const taskRecord = task as Record<string, unknown>;
    const currentRequestedByEmail =
      toTrimmedString(taskRecord.requestedByEmail)?.toLowerCase() ??
      toTrimmedString(taskRecord.requestedBy)?.toLowerCase();
    const isGenericChatTaskName =
      !currentName ||
      currentName.toLowerCase() === 'untitled task' ||
      currentName.toLowerCase().startsWith('chat with ');
    const isGenericChatTaskDescription =
      !currentDescription || currentDescription.toLowerCase() === 'chat session task';
    const nextName = title && (isGenericChatTaskName || currentName !== title) ? title : task.name;
    const nextDescription =
      latestUpdate && (isGenericChatTaskDescription || currentDescription !== latestUpdate)
        ? latestUpdate
        : task.description;
    const nextRequestedByEmail =
      requestedByEmail && requestedByEmail !== currentRequestedByEmail
        ? requestedByEmail
        : currentRequestedByEmail;
    if (
      nextName === task.name &&
      nextDescription === task.description &&
      nextRequestedByEmail === currentRequestedByEmail
    ) {
      return task;
    }

    const nextTask: Task = {
      ...task,
      name: nextName,
      description: nextDescription,
      ...(nextRequestedByEmail ? { requestedByEmail: nextRequestedByEmail } : {}),
      updatedAt: new Date().toISOString(),
    } as Task;

    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(task.id), nextTask);
    this.clearTaskListCache();
    return nextTask;
  }

  async resolveTaskByTicketId(ticketId: string, workspaceId?: string | null): Promise<Task | null> {
    const normalizedTicketId = toTrimmedString(ticketId);
    if (!normalizedTicketId) {
      return null;
    }
    const normalizedWorkspaceId = toTrimmedString(workspaceId);
    const localTasks = await this.listLocalTasks();
    return (
      localTasks.find(task => {
        if (getTaskTicketId(task) !== normalizedTicketId) {
          return false;
        }
        return !normalizedWorkspaceId || getTaskWorkspaceId(task) === normalizedWorkspaceId;
      }) ?? null
    );
  }

  private async getManagedTaskRuntimeState(
    taskId: string
  ): Promise<ManagedTaskRuntimeState | null> {
    const runtime = await this.storageManager.get<ManagedTaskRuntimeState>(
      MANAGED_TASK_RUNTIME_DATABASE,
      this.getManagedTaskRuntimeKey(taskId)
    );
    if (!runtime || typeof runtime !== 'object') {
      return null;
    }
    return runtime;
  }

  private async putManagedTaskRuntimeState(
    taskId: string,
    state: ManagedTaskRuntimeState
  ): Promise<void> {
    await this.storageManager.put(
      MANAGED_TASK_RUNTIME_DATABASE,
      this.getManagedTaskRuntimeKey(taskId),
      state
    );
  }

  private applyManagedTaskRuntimeState(task: Task, runtime: ManagedTaskRuntimeState | null): Task {
    if (!runtime) {
      return task;
    }

    return {
      ...task,
      ...(runtime.status !== undefined ? { status: runtime.status } : {}),
      ...(runtime.priority !== undefined ? { priority: runtime.priority } : {}),
      ...(runtime.resolution !== undefined ? { resolution: runtime.resolution } : {}),
      ...(runtime.resolutionNote !== undefined ? { resolutionNote: runtime.resolutionNote } : {}),
      ...(runtime.nextRunAt !== undefined ? { nextRunAt: runtime.nextRunAt } : {}),
      ...(runtime.lastRunAt !== undefined ? { lastRunAt: runtime.lastRunAt } : {}),
      ...(runtime.chatSessionId !== undefined ? { chatSessionId: runtime.chatSessionId } : {}),
      ...(runtime.latestRunChatSessionId !== undefined
        ? { latestRunChatSessionId: runtime.latestRunChatSessionId }
        : {}),
    };
  }

  private shouldAttachLatestRun(task: Task): boolean {
    return Boolean(
      task.lastRunAt ||
      task.nextRunAt ||
      getTaskChatSessionId(task) ||
      (Array.isArray(task.trigger) && task.trigger.length > 0)
    );
  }

  private shouldAttachFastRunState(task: Task): boolean {
    const taskRecord = task as Record<string, unknown>;
    const status = toTrimmedString(task.status)?.toLowerCase();
    return Boolean(
      status === 'active' ||
      task.lastRunAt ||
      task.nextRunAt ||
      taskRecord.latestRunStatus ||
      taskRecord.latestRunStartedAt ||
      taskRecord.latestRunFinishedAt ||
      taskRecord.latestRunChatSessionId ||
      (Array.isArray(task.trigger) && task.trigger.length > 0)
    );
  }

  private async attachLatestRun(task: Task): Promise<Task> {
    if (!this.shouldAttachLatestRun(task)) {
      return this.normalizeAndBackfillTaskLifecycle(this.attachSessionTodoSummary(task), null);
    }
    const runs = await this.listTaskRunsForCanonicalTaskId(task.id).catch(() => []);
    const latestRun = runs[0];
    if (!latestRun) {
      return this.normalizeAndBackfillTaskLifecycle(this.attachSessionTodoSummary(task), null);
    }
    const effectiveLatestRun = this.getEffectiveLatestRun(latestRun as TaskRunDetail);
    const latestRunRecord = effectiveLatestRun as Record<string, unknown>;
    const latestRunSessionId = getLatestRunSessionId(effectiveLatestRun);
    const latestRunFinalResponse = didTaskRunReceiveFinalResponse(effectiveLatestRun);
    const latestRunText = getTaskRunResultText(effectiveLatestRun);
    const attached = this.attachSessionTodoSummary({
      ...task,
      latestRun: effectiveLatestRun,
      latestRunStatus: effectiveLatestRun.status,
      latestRunStartedAt: effectiveLatestRun.startedAt,
      ...(getTaskRunActivityAt(effectiveLatestRun)
        ? { lastRunAt: getTaskRunActivityAt(effectiveLatestRun) }
        : {}),
      ...(effectiveLatestRun.finishedAt
        ? { latestRunFinishedAt: effectiveLatestRun.finishedAt }
        : { latestRunFinishedAt: undefined }),
      ...(effectiveLatestRun.summary ? { latestRunSummary: effectiveLatestRun.summary } : {}),
      ...(latestRunText ? { recentPreviewLatestMessage: latestRunText } : {}),
      ...(latestRunFinalResponse ? { recentPreviewLatestKind: 'respond_to_user' } : {}),
      ...(latestRunSessionId && !getTaskChatSessionId(task)
        ? { chatSessionId: latestRunSessionId }
        : {}),
      ...(latestRunSessionId ? { latestRunChatSessionId: latestRunSessionId } : {}),
      ...(typeof latestRunRecord.recentPreviewFramePath === 'string'
        ? { recentPreviewFramePath: latestRunRecord.recentPreviewFramePath }
        : {}),
    } as Task);
    return this.normalizeAndBackfillTaskLifecycle(attached, effectiveLatestRun);
  }

  private async attachFastRunState(task: Task): Promise<Task> {
    if (!this.shouldAttachFastRunState(task)) {
      return task;
    }
    const runs = await this.listTaskRunsForCanonicalTaskId(task.id).catch(() => []);
    const latestRun = runs[0];
    if (!latestRun) {
      return task;
    }
    // The fast list path must remain bounded. Only succeeded runs need a bounded timeline check:
    // a later user/assistant turn means the native session resumed and the old success record is
    // no longer the current state. Other statuses can use the durable run directly.
    const durableLatestRun = latestRun as TaskRunDetail;
    const hasRunSessionState = this.getTaskRunSessionIds(durableLatestRun).some(
      sessionId => this.getCandidateSessionPaths(sessionId).length > 0
    );
    const effectiveLatestRun =
      durableLatestRun.status === 'succeeded' && hasRunSessionState
        ? this.getEffectiveLatestRun(durableLatestRun)
        : durableLatestRun;
    const latestRunSessionId = getLatestRunSessionId(effectiveLatestRun);
    const latestRunFinalResponse = didTaskRunReceiveFinalResponse(effectiveLatestRun);
    const latestRunText = getTaskRunResultText(effectiveLatestRun);
    const latestRunRecord = effectiveLatestRun as Record<string, unknown>;
    const attached = {
      ...task,
      latestRunStatus: effectiveLatestRun.status,
      latestRunStartedAt: effectiveLatestRun.startedAt,
      ...(getTaskRunActivityAt(effectiveLatestRun)
        ? { lastRunAt: getTaskRunActivityAt(effectiveLatestRun) }
        : {}),
      ...(effectiveLatestRun.finishedAt
        ? { latestRunFinishedAt: effectiveLatestRun.finishedAt }
        : { latestRunFinishedAt: undefined }),
      ...(effectiveLatestRun.summary ? { latestRunSummary: effectiveLatestRun.summary } : {}),
      ...(latestRunText ? { recentPreviewLatestMessage: latestRunText } : {}),
      ...(latestRunFinalResponse ? { recentPreviewLatestKind: 'respond_to_user' } : {}),
      ...(latestRunSessionId && !getTaskChatSessionId(task)
        ? { chatSessionId: latestRunSessionId }
        : {}),
      ...(latestRunSessionId ? { latestRunChatSessionId: latestRunSessionId } : {}),
      ...(typeof latestRunRecord.recentPreviewFramePath === 'string'
        ? { recentPreviewFramePath: latestRunRecord.recentPreviewFramePath }
        : {}),
    } as Task;
    const fastNormalized = this.normalizeTaskLifecycleForFastList(attached, effectiveLatestRun);
    // Avoid deep session reconciliation for the common row whose durable run does not change its
    // lifecycle. When a status transition is required, or a real session exists that can contain
    // completion/resume evidence, reconcile and persist it so the Tasks page does not regress on
    // the next refresh.
    if (
      fastNormalized.status !== task.status ||
      hasRunSessionState ||
      didTaskRunReceiveFinalResponse(effectiveLatestRun)
    ) {
      return this.normalizeAndBackfillTaskLifecycle(attached, effectiveLatestRun);
    }
    return fastNormalized;
  }

  private normalizeTaskLifecycleForFastList(task: Task, latestRun: TaskRunDetail): Task {
    const taskRecord = task as Record<string, unknown>;
    const todoSummary = asRecord(taskRecord.todoSummary);
    const hasUnresolvedTodos = taskTodoSummaryHasUnresolvedWork(todoSummary);
    let status = task.status;

    if (
      latestRun.status === 'running' ||
      latestRun.status === 'failed' ||
      latestRun.status === 'cancelled' ||
      hasUnresolvedTodos
    ) {
      status = 'active';
    } else if (latestRun.status === 'succeeded' && taskTodoSummaryAllResolved(todoSummary)) {
      status = 'completed';
    }

    return status === task.status ? task : ({ ...task, status } as Task);
  }

  private async attachFastRunStates(tasks: Task[]): Promise<Task[]> {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const results = new Array<Task>(tasks.length);
    const slowTasks: Array<{ taskId: string; elapsedMs: number }> = [];
    let tasksWithRuns = 0;
    let nextIndex = 0;
    const workers = Array.from(
      { length: Math.min(TASK_FAST_RUN_STATE_CONCURRENCY, tasks.length) },
      async () => {
        while (nextIndex < tasks.length) {
          const index = nextIndex;
          nextIndex += 1;
          const taskStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          results[index] = await this.attachFastRunState(tasks[index]);
          if ((results[index] as Record<string, unknown>).latestRunStatus) {
            tasksWithRuns += 1;
          }
          const taskFinishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const elapsedMs = Math.round(taskFinishedAt - taskStartedAt);
          if (elapsedMs >= 250) {
            slowTasks.push({ taskId: tasks[index].id, elapsedMs });
          }
        }
      }
    );
    await Promise.all(workers);
    const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.attach_fast_run_state.summary', {
      taskCount: tasks.length,
      tasksWithRuns,
      elapsedMs: Math.round(finishedAt - startedAt),
      slowTasks: slowTasks.sort((a, b) => b.elapsedMs - a.elapsedMs).slice(0, 12),
    });
    return results;
  }

  private attachSessionTodoSummary(task: Task): Task {
    const taskRecord = task as Record<string, unknown>;
    const sessionId =
      toTrimmedString(taskRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
    if (!sessionId) {
      return task;
    }
    const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
    const todoSummary = readTodoSummaryForSessionPath(sessionPath);
    if (!todoSummary) {
      return task;
    }
    return {
      ...task,
      todoSummary,
    } as Task;
  }

  private getTaskRunSessionIds(run: TaskRunDetail): string[] {
    const runRecord = run as Record<string, unknown>;
    const actionSnapshot = asRecord(run.actionSnapshot);
    const workflowContext = asRecord(actionSnapshot?.workflowContext);
    return dedupeSessionIds([
      run.id,
      toTrimmedString(runRecord.chatSessionId) ?? undefined,
      toTrimmedString(runRecord.sessionId) ?? undefined,
      toTrimmedString(workflowContext?.sessionId) ?? undefined,
      getLatestRunSessionId(run),
    ]);
  }

  private getCandidateSessionPaths(sessionId: string): string[] {
    const normalizedSessionId = toTrimmedString(sessionId);
    if (!normalizedSessionId) {
      return [];
    }

    const paths: string[] = [];
    const addPath = (candidate: string): void => {
      if (!paths.includes(candidate)) {
        paths.push(candidate);
      }
    };

    addPath(
      getCanonicalSessionPath(this.storageManager, normalizedSessionId, {
        ensureParent: false,
      })
    );

    const resolvedPath = resolveSessionPath(this.storageManager, {
      sessionId: normalizedSessionId,
    });
    addPath(resolvedPath);

    try {
      const agentsPath = this.storageManager.getFullFilePath(['agents'], {
        ensureParent: false,
      });
      for (const agentEntry of fs.readdirSync(agentsPath, { withFileTypes: true })) {
        if (!agentEntry.isDirectory() || agentEntry.name.startsWith('.')) {
          continue;
        }
        addPath(
          this.storageManager.getFullFilePath([
            'agents',
            agentEntry.name,
            'sessions',
            normalizedSessionId,
          ])
        );
      }
    } catch {
      // Agent-scoped sessions are legacy/best-effort; canonical path remains authoritative.
    }

    return paths.filter(candidatePath => fs.existsSync(candidatePath));
  }

  private hasSessionTimelineActivity(sessionId: string): boolean {
    const normalizedSessionId = toTrimmedString(sessionId);
    if (!normalizedSessionId) {
      return false;
    }
    for (const sessionPath of this.getCandidateSessionPaths(normalizedSessionId)) {
      const timelineDir = path.join(sessionPath, 'timeline');
      try {
        const hasActivity = fs
          .readdirSync(timelineDir)
          .filter(fileName => fileName.endsWith('.jsonl'))
          .some(fileName => {
            try {
              return fs.statSync(path.join(timelineDir, fileName)).size > 0;
            } catch {
              return false;
            }
          });
        if (hasActivity) {
          return true;
        }
      } catch {
        // Keep scanning other candidate session roots.
      }
    }
    return false;
  }

  private didSucceededRunSessionResume(run: TaskRunDetail): boolean {
    if (run.status !== 'succeeded' || !run.finishedAt) {
      return false;
    }
    const finishedAtMs = Date.parse(run.finishedAt);
    if (!Number.isFinite(finishedAtMs)) {
      return false;
    }
    return this.getTaskRunSessionIds(run).some(sessionId =>
      this.getCandidateSessionPaths(sessionId).some(sessionPath => {
        try {
          const recentEntries = readRecentSessionTimelineEntries(sessionPath, {
            limit: 80,
            newestFirst: true,
          });
          if (recentEntries.some(entry => {
            const timestamp = Date.parse(entry.timestamp ?? '');
            return (
              (entry.role === 'user' || entry.role === 'assistant') &&
              Number.isFinite(timestamp) &&
              timestamp > finishedAtMs
            );
          })) {
            return true;
          }
          const timelineDir = path.join(sessionPath, 'timeline');
          const chunkNames = fs
            .readdirSync(timelineDir)
            .filter(fileName => fileName.endsWith('.jsonl'))
            .sort()
            .slice(-4);
          return chunkNames.some(fileName => {
            const lines = fs
              .readFileSync(path.join(timelineDir, fileName), 'utf8')
              .split(/\r?\n/)
              .filter(Boolean)
              .slice(-80);
            return lines.some(line => {
              try {
                const entry = JSON.parse(line) as Record<string, unknown>;
                const timestamp = Date.parse(toTrimmedString(entry.timestamp) ?? '');
                return (
                  (entry.role === 'user' || entry.role === 'assistant') &&
                  Number.isFinite(timestamp) &&
                  timestamp > finishedAtMs
                );
              } catch {
                return false;
              }
            });
          });
        } catch {
          return false;
        }
      })
    );
  }

  private getEffectiveLatestRun(run: TaskRunDetail): TaskRunDetail {
    if (!this.didSucceededRunSessionResume(run)) {
      return run;
    }
    return {
      ...run,
      status: 'running',
      finishedAt: undefined,
      summary: 'Task session resumed after the previously completed run.',
    };
  }

  private taskHasProgressEvidence(task: Task, latestRun: TaskRunDetail | null): boolean {
    const taskRecord = task as Record<string, unknown>;
    const sessionIds = dedupeSessionIds([
      getTaskChatSessionId(task) ?? undefined,
      toTrimmedString(taskRecord.latestRunChatSessionId) ?? undefined,
      latestRun ? getLatestRunSessionId(latestRun) : undefined,
    ]);
    const hasTimelineActivity =
      sessionIds.length === 0 ||
      sessionIds.some(sessionId => this.hasSessionTimelineActivity(sessionId));
    return Boolean(
      task.lastRunAt ||
      task.nextRunAt ||
      (getTaskChatSessionId(task) && hasTimelineActivity) ||
      taskRecord.latestRunStatus ||
      taskRecord.latestRunStartedAt ||
      taskRecord.latestRunFinishedAt ||
      (taskRecord.latestRunChatSessionId && hasTimelineActivity) ||
      taskRecord.todoSummary
    );
  }

  private didTaskRunReachUserHandoff(run: TaskRunDetail | null): boolean {
    if (!run || run.status !== 'succeeded') {
      return false;
    }
    if (didTaskRunReceiveFinalResponse(run)) {
      return true;
    }
    for (const sessionId of this.getTaskRunSessionIds(run)) {
      for (const sessionPath of this.getCandidateSessionPaths(sessionId)) {
        try {
          const entries = readRecentSessionTimelineEntries(sessionPath, {
            limit: 120,
            newestFirst: true,
            predicate: entry => entry.role === 'tool' && entry.tool_name === 'p1_system',
          });
          for (const entry of entries) {
            const record = entry as unknown as Record<string, unknown>;
            if (
              record.role !== 'tool' ||
              record.tool_name !== 'p1_system' ||
              record.is_error === true ||
              record.content === 'PENDING_EXECUTION'
            ) {
              continue;
            }
            const args = asRecord(record.arguments);
            const action = toTrimmedString(args?.action);
            if (action === 'respond_to_user' || action === 'request_clarification') {
              return true;
            }
          }
        } catch {
          // Fall through to the legacy chunk scan below.
        }
        const timelineDir = path.join(sessionPath, 'timeline');
        let fileNames: string[];
        try {
          fileNames = fs.readdirSync(timelineDir).filter(fileName => fileName.endsWith('.jsonl'));
        } catch {
          continue;
        }
        for (const fileName of fileNames.sort().reverse()) {
          const filePath = path.join(timelineDir, fileName);
          let content: string;
          try {
            content = fs.readFileSync(filePath, 'utf8');
          } catch {
            continue;
          }
          const lines = content.split(/\r?\n/).filter(line => line.trim());
          for (const line of lines.reverse()) {
            let event: Record<string, unknown>;
            try {
              event = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (
              event.role !== 'tool' ||
              event.tool_name !== 'p1_system' ||
              event.is_error === true ||
              event.content === 'PENDING_EXECUTION'
            ) {
              continue;
            }
            const args = asRecord(event.arguments);
            const action = toTrimmedString(args?.action);
            if (action === 'respond_to_user' || action === 'request_clarification') {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  private deriveDurableTaskLifecycleStatus(
    task: Task,
    latestRun: TaskRunDetail | null
  ): TaskStatus {
    const taskRecord = task as Record<string, unknown>;
    const currentStatus = toTrimmedString(task.status)?.toLowerCase();
    const latestRunStatus =
      latestRun?.status ?? toTrimmedString(taskRecord.latestRunStatus)?.toLowerCase();
    const todoSummary = asRecord(taskRecord.todoSummary);
    const hasUnresolvedTodos = taskTodoSummaryHasUnresolvedWork(todoSummary);

    if (
      latestRunStatus === 'succeeded' &&
      !hasUnresolvedTodos &&
      (this.didTaskRunReachUserHandoff(latestRun) || taskTodoSummaryAllResolved(todoSummary))
    ) {
      return 'completed' as TaskStatus;
    }

    if (
      latestRunStatus === 'running' ||
      latestRunStatus === 'failed' ||
      latestRunStatus === 'cancelled' ||
      hasUnresolvedTodos ||
      this.taskHasProgressEvidence(task, latestRun)
    ) {
      return 'active';
    }

    if (currentStatus === 'active' || currentStatus === 'paused') {
      return currentStatus as TaskStatus;
    }

    return 'draft';
  }

  private async normalizeAndBackfillTaskLifecycle(
    task: Task,
    latestRun: TaskRunDetail | null
  ): Promise<Task> {
    const nextStatus = this.deriveDurableTaskLifecycleStatus(task, latestRun);
    if (task.status === nextStatus) {
      return task;
    }

    const normalizedTask = {
      ...task,
      status: nextStatus,
    } as Task;

    await this.backfillTaskLifecycleStatus(task.id, nextStatus).catch(error => {
      console.warn('[TaskService] Failed to backfill task lifecycle status:', error);
    });
    return normalizedTask;
  }

  private async backfillTaskLifecycleStatus(taskId: string, status: TaskStatus): Promise<void> {
    const localKey = this.getTaskKey(taskId);
    const localTask = await this.storageManager.get<Task>(TASK_DATABASE, localKey);
    if (localTask) {
      if (localTask.status !== status) {
        await this.storageManager.put(TASK_DATABASE, localKey, {
          ...localTask,
          status,
          updatedAt: new Date().toISOString(),
        });
        this.clearTaskListCache();
      }
      return;
    }

    if (await isManagedTaskId(this.storageManager, taskId)) {
      const now = new Date().toISOString();
      const runtime = (await this.getManagedTaskRuntimeState(taskId)) ?? { updatedAt: now };
      if (runtime.status !== status) {
        await this.putManagedTaskRuntimeState(taskId, {
          ...runtime,
          status,
          updatedAt: now,
        });
        this.clearTaskListCache();
      }
    }
  }

  private sortTasks(tasks: Task[]): Task[] {
    return [...tasks].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  private sortRuns(runs: TaskRun[]): TaskRun[] {
    return [...runs].sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );
  }

  private deriveTaskOriginKey(task: Task): string | null {
    const taskRecord = asRecord(task);
    if (!taskRecord) {
      return null;
    }

    const managedSource = asRecord(taskRecord.managedSource);
    const managedSlug = toTrimmedString(managedSource?.slug);
    const managedResourceId = toTrimmedString(managedSource?.resourceId);
    const managedSourcePath = toTrimmedString(managedSource?.sourcePath);
    if (managedSlug && managedResourceId) {
      return `managed:${normalizeOriginToken(managedSlug)}:${normalizeOriginToken(managedResourceId)}`;
    }
    if (managedSourcePath && managedResourceId) {
      return `managed-path:${normalizePathForOriginKey(managedSourcePath)}:${normalizeOriginToken(managedResourceId)}`;
    }

    const importSource = asRecord(taskRecord.importSource);
    const importSourceUrl = toTrimmedString(importSource?.sourceUrl);
    const importTaskId = toTrimmedString(importSource?.taskId);
    if (importSourceUrl && importTaskId) {
      const packageSlug = parsePackageSlugFromSourceUrl(importSourceUrl);
      if (packageSlug) {
        // Legacy package imports should collapse into the managed pointer origin key.
        return `managed:${packageSlug}:${normalizeOriginToken(importTaskId)}`;
      }
      return `import:${importSourceUrl}:${importTaskId}`;
    }

    const taskId = toTrimmedString(taskRecord.id);
    if (taskId) {
      const legacyImportMatch = /^import[0-9a-f]+_(.+)$/i.exec(taskId);
      if (legacyImportMatch?.[1]) {
        return `legacy-import:${legacyImportMatch[1]}`;
      }
    }

    return null;
  }

  private dedupeImportedTasks(tasks: Task[]): Task[] {
    const byOrigin = new Map<string, Task>();
    const passthrough: Task[] = [];

    for (const task of tasks) {
      const originKey = this.deriveTaskOriginKey(task);
      if (!originKey) {
        passthrough.push(task);
        continue;
      }

      const existing = byOrigin.get(originKey);
      if (!existing) {
        byOrigin.set(originKey, task);
        continue;
      }

      const existingManaged = hasManagedSource(existing);
      const nextManaged = hasManagedSource(task);
      if (existingManaged !== nextManaged) {
        byOrigin.set(originKey, existingManaged ? existing : task);
        continue;
      }

      const existingUpdatedAt = parseIsoTime(existing.updatedAt);
      const nextUpdatedAt = parseIsoTime(task.updatedAt);
      if (nextUpdatedAt > existingUpdatedAt) {
        byOrigin.set(originKey, task);
        continue;
      }
      if (nextUpdatedAt < existingUpdatedAt) {
        continue;
      }

      const existingCreatedAt = parseIsoTime(existing.createdAt);
      const nextCreatedAt = parseIsoTime(task.createdAt);
      if (nextCreatedAt > existingCreatedAt) {
        byOrigin.set(originKey, task);
      }
    }

    return [...passthrough, ...Array.from(byOrigin.values())];
  }

  private async pruneLegacyImportedTaskCopies(
    localTasks: Task[],
    managedTasks: Task[]
  ): Promise<Task[]> {
    if (localTasks.length === 0 || managedTasks.length === 0) {
      return localTasks;
    }

    const managedIds = new Set(managedTasks.map(task => task.id));
    const managedOrigins = new Set(
      managedTasks
        .map(task => this.deriveTaskOriginKey(task))
        .filter((origin): origin is string => typeof origin === 'string' && origin.length > 0)
    );

    const keptLocalTasks: Task[] = [];
    for (const task of localTasks) {
      const isLocalShadowOfManagedId = !hasManagedSource(task) && managedIds.has(task.id);
      const localOrigin = this.deriveTaskOriginKey(task);
      const isLegacyPackageShadow =
        isLegacyPackageImportedTask(task) && !!localOrigin && managedOrigins.has(localOrigin);

      if (isLocalShadowOfManagedId || isLegacyPackageShadow) {
        await this.storageManager.delete(TASK_DATABASE, this.getTaskKey(task.id));
        continue;
      }

      keptLocalTasks.push(task);
    }

    return keptLocalTasks;
  }

  private async pruneDuplicateSystemTasks(tasks: Task[]): Promise<Task[]> {
    const byKey = new Map<string, Task>();
    const duplicatesToDelete: string[] = [];
    const passthrough: Task[] = [];

    for (const task of tasks) {
      const systemTaskKey = toOptionalSystemTaskKey(task.systemTaskKey);
      if (task.isSystemTask !== true || !systemTaskKey) {
        passthrough.push(task);
        continue;
      }

      const existing = byKey.get(systemTaskKey);
      if (!existing) {
        byKey.set(systemTaskKey, task);
        continue;
      }

      const existingUpdatedAt = parseIsoTime(existing.updatedAt);
      const nextUpdatedAt = parseIsoTime(task.updatedAt);
      if (nextUpdatedAt > existingUpdatedAt) {
        duplicatesToDelete.push(existing.id);
        byKey.set(systemTaskKey, task);
      } else {
        duplicatesToDelete.push(task.id);
      }
    }

    for (const taskId of duplicatesToDelete) {
      await this.deleteLocalTaskAndRuns(taskId);
    }

    return [...passthrough, ...Array.from(byKey.values())];
  }

  private async pruneOrphanManagedTaskRuntimeState(validTaskIds: Set<string>): Promise<void> {
    const runtimeKeys = await this.storageManager.list(
      MANAGED_TASK_RUNTIME_DATABASE,
      MANAGED_TASK_RUNTIME_KEY_PREFIX
    );

    for (const key of runtimeKeys) {
      const taskId = key.startsWith(MANAGED_TASK_RUNTIME_KEY_PREFIX)
        ? key.slice(MANAGED_TASK_RUNTIME_KEY_PREFIX.length)
        : '';
      if (!taskId || validTaskIds.has(taskId)) {
        continue;
      }
      await this.storageManager.delete(MANAGED_TASK_RUNTIME_DATABASE, key);
    }
  }

  private async deleteLocalTaskAndRuns(taskId: string): Promise<void> {
    await this.storageManager.delete(TASK_DATABASE, this.getTaskKey(taskId));
    const runsDb = this.getRunsDatabase(taskId);
    const runKeys = await this.storageManager.list(runsDb, RUN_KEY_PREFIX);
    await Promise.all(runKeys.map(key => this.storageManager.delete(runsDb, key)));
  }

  async listTasks(options?: ListTasksOptions): Promise<Task[]> {
    const cacheKey = this.buildListTasksCacheKey(options);
    const cached = this.taskListCache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.tasks.length > 0 && cached.expiresAt > now) {
      return cached.tasks;
    }
    if (cached?.promise) {
      return cached.tasks.length > 0 ? cached.tasks : cached.promise;
    }
    if (cached && cached.tasks.length > 0 && cached.expiresAt + TASK_LIST_CACHE_STALE_MS > now) {
      void this.refreshTaskListCache(cacheKey, options).catch(error => {
        console.warn('[TaskService] Failed to refresh stale task list cache:', error);
      });
      return cached.tasks;
    }
    return this.refreshTaskListCache(cacheKey, options);
  }

  private async computeListTasks(options?: ListTasksOptions): Promise<Task[]> {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const scopedWorkspaceId = toTrimmedString(options?.workspaceId) ?? undefined;
    const defaultWorkspaceId = toTrimmedString(options?.defaultWorkspaceId) ?? undefined;
    appendTaskServiceDebugLog('list_tasks.compute.start', {
      scopedWorkspaceId: scopedWorkspaceId ?? null,
      includeLatestRuns: options?.includeLatestRuns !== false,
      includeFastRunState: options?.includeFastRunState === true,
    });
    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'migrate_legacy_bare_keys' });
    await this.migrateLegacyBareTaskKeys();
    appendTaskServiceDebugLog('list_tasks.phase.end', { phase: 'migrate_legacy_bare_keys' });
    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'list_local_task_keys' });
    const keys = await this.storageManager.list(TASK_DATABASE, TASK_KEY_PREFIX);
    const listedKeysAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'list_local_task_keys',
      keyCount: keys.length,
      elapsedMs: Math.round(listedKeysAt - startedAt),
    });
    const now = Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.start', {
      phase: 'load_local_tasks',
      keyCount: keys.length,
    });
    const localTaskReads = await Promise.all(
      keys.map(async key => {
        const task = await this.storageManager.get<Task>(TASK_DATABASE, key);
        if (!task) {
          return { task: null, expiredTaskId: null as string | null };
        }
        const normalizedTask = normalizeTask(task);
        if (normalizedTask !== task) {
          await this.storageManager.put(TASK_DATABASE, key, normalizedTask);
        }
        if (isTaskExpired(normalizedTask, now)) {
          return { task: null, expiredTaskId: normalizedTask.id };
        }
        const enrichedTask =
          getTaskChatSessionId(normalizedTask) &&
          asRecord(normalizedTask)?.source === 'chat-session'
            ? await this.enrichChatSessionTaskFromSessionConfig(normalizedTask)
            : normalizedTask;
        return { task: enrichedTask, expiredTaskId: null as string | null };
      })
    );
    const localTasksLoadedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'load_local_tasks',
      elapsedMs: Math.round(localTasksLoadedAt - listedKeysAt),
    });
    const expiredTaskIds = localTaskReads
      .map(entry => entry.expiredTaskId)
      .filter((taskId): taskId is string => typeof taskId === 'string' && taskId.length > 0);
    if (expiredTaskIds.length > 0) {
      appendTaskServiceDebugLog('list_tasks.phase.start', {
        phase: 'delete_expired_tasks',
        expiredTaskCount: expiredTaskIds.length,
      });
      await Promise.all(expiredTaskIds.map(taskId => this.deleteLocalTaskAndRuns(taskId)));
      appendTaskServiceDebugLog('list_tasks.phase.end', {
        phase: 'delete_expired_tasks',
        expiredTaskCount: expiredTaskIds.length,
      });
    }
    const expiredTasksDeletedAt =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tasks = localTaskReads
      .map(entry => entry.task)
      .filter((task): task is Task => task !== null);
    const scopedLocalTasks = scopedWorkspaceId
      ? tasks.filter(task =>
          isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId)
        )
      : tasks;

    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'prune_duplicate_system_tasks' });
    const dedupedSystemTasks = await this.pruneDuplicateSystemTasks(scopedLocalTasks);
    const dedupedSystemTasksAt =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'prune_duplicate_system_tasks',
      taskCount: dedupedSystemTasks.length,
      elapsedMs: Math.round(dedupedSystemTasksAt - expiredTasksDeletedAt),
    });
    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'managed_resources_snapshot' });
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const snapshotLoadedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'managed_resources_snapshot',
      taskCount: snapshot.tasks.length,
      elapsedMs: Math.round(snapshotLoadedAt - dedupedSystemTasksAt),
    });
    const scopedManagedEntries = scopedWorkspaceId
      ? snapshot.tasks.filter(entry =>
          isTaskAccessibleForWorkspaceScope(entry.task, scopedWorkspaceId, defaultWorkspaceId)
        )
      : snapshot.tasks;
    const managedTasks = scopedManagedEntries.map(entry => entry.task);
    appendTaskServiceDebugLog('list_tasks.phase.start', {
      phase: 'prune_legacy_imported_task_copies',
      localTaskCount: dedupedSystemTasks.length,
      managedTaskCount: managedTasks.length,
    });
    const retainedLocalTasks = await this.pruneLegacyImportedTaskCopies(
      dedupedSystemTasks,
      managedTasks
    );
    const retainedLocalTasksAt =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'prune_legacy_imported_task_copies',
      retainedLocalTaskCount: retainedLocalTasks.length,
      elapsedMs: Math.round(retainedLocalTasksAt - snapshotLoadedAt),
    });
    const byId = new Map<string, Task>();
    retainedLocalTasks.forEach(task => byId.set(task.id, task));
    appendTaskServiceDebugLog('list_tasks.phase.start', {
      phase: 'load_managed_runtime',
      scopedManagedTaskCount: scopedManagedEntries.length,
    });
    const managedTasksWithRuntime = await Promise.all(
      scopedManagedEntries.map(async entry => {
        const runtimeState = await this.getManagedTaskRuntimeState(entry.task.id);
        return normalizeTask(this.applyManagedTaskRuntimeState(entry.task, runtimeState));
      })
    );
    const managedRuntimeLoadedAt =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'load_managed_runtime',
      elapsedMs: Math.round(managedRuntimeLoadedAt - retainedLocalTasksAt),
    });
    for (const task of managedTasksWithRuntime) {
      byId.set(task.id, task);
    }

    const deduped = this.dedupeImportedTasks(Array.from(byId.values()));
    const dedupedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!scopedWorkspaceId) {
      appendTaskServiceDebugLog('list_tasks.phase.start', {
        phase: 'prune_orphan_managed_runtime_state',
        dedupedTaskCount: deduped.length,
      });
      await this.pruneOrphanManagedTaskRuntimeState(new Set(deduped.map(task => task.id)));
      appendTaskServiceDebugLog('list_tasks.phase.end', {
        phase: 'prune_orphan_managed_runtime_state',
      });
    }
    const includeLatestRuns = options?.includeLatestRuns !== false;
    const includeFastRunState = options?.includeFastRunState === true;
    appendTaskServiceDebugLog('list_tasks.phase.start', {
      phase: includeLatestRuns
        ? 'attach_latest_runs'
        : includeFastRunState
          ? 'attach_fast_run_state'
          : 'attach_session_todo_summary',
      dedupedTaskCount: deduped.length,
    });
    const enriched = includeLatestRuns
      ? await Promise.all(deduped.map(task => this.attachLatestRun(task)))
      : includeFastRunState
        ? await this.attachFastRunStates(deduped)
        : await Promise.all(
            deduped.map(task =>
              this.normalizeAndBackfillTaskLifecycle(this.attachSessionTodoSummary(task), null)
            )
          );
    const enrichedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const completedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: includeLatestRuns
        ? 'attach_latest_runs'
        : includeFastRunState
          ? 'attach_fast_run_state'
          : 'attach_session_todo_summary',
      elapsedMs: Math.round(enrichedAt - dedupedAt),
    });
    appendTaskServiceDebugLog('list_tasks.compute.end', {
      finalTaskCount: deduped.length,
      totalMs: Math.round(completedAt - startedAt),
    });
    if (process.env.NODE_ENV !== 'production') {
      console.log('[TaskService] listTasks:timing', {
        scopedWorkspaceId: scopedWorkspaceId ?? null,
        keyCount: keys.length,
        localTaskCount: tasks.length,
        scopedLocalTaskCount: scopedLocalTasks.length,
        expiredTaskCount: expiredTaskIds.length,
        managedTaskCount: snapshot.tasks.length,
        scopedManagedTaskCount: scopedManagedEntries.length,
        finalTaskCount: deduped.length,
        totalMs: Math.round(completedAt - startedAt),
        listKeysMs: Math.round(listedKeysAt - startedAt),
        localReadsMs: Math.round(localTasksLoadedAt - listedKeysAt),
        expiredDeletesMs: Math.round(expiredTasksDeletedAt - localTasksLoadedAt),
        systemDedupMs: Math.round(dedupedSystemTasksAt - expiredTasksDeletedAt),
        snapshotMs: Math.round(snapshotLoadedAt - dedupedSystemTasksAt),
        localPruneMs: Math.round(retainedLocalTasksAt - snapshotLoadedAt),
        managedRuntimeMs: Math.round(managedRuntimeLoadedAt - retainedLocalTasksAt),
        finalDedupMs: Math.round(dedupedAt - managedRuntimeLoadedAt),
        orphanRuntimePruneMs: Math.round(enrichedAt - dedupedAt),
        latestRunMs: Math.round(completedAt - enrichedAt),
      });
    }
    return this.sortTasks(enriched);
  }

  async getTask(taskId: string): Promise<Task | null> {
    const task = await this.getTaskForExecution(taskId);
    return task ? this.attachLatestRun(task) : null;
  }

  /**
   * Resolve the durable task definition without hydrating run timelines, todo summaries, or
   * lifecycle backfills. Launch/cancel paths use this bounded read so a stale or large prior
   * session cannot block execution of the task itself.
   */
  async getTaskForExecution(taskId: string, workspaceId?: string): Promise<Task | null> {
    const bundledTask = this.readBundledTaskForExecution(taskId, workspaceId);
    if (bundledTask) {
      return normalizeTask(bundledTask);
    }
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const managed = snapshot.tasks.find(entry => entry.id === canonicalTaskId);
    if (managed) {
      const runtimeState = await this.getManagedTaskRuntimeState(canonicalTaskId);
      return normalizeTask(this.applyManagedTaskRuntimeState(managed.task, runtimeState));
    }

    const local = await this.storageManager.get<Task>(
      TASK_DATABASE,
      this.getTaskKey(canonicalTaskId)
    );
    if (local) {
      if (isTaskExpired(local)) {
        await this.deleteLocalTaskAndRuns(canonicalTaskId);
        return null;
      }
      const normalizedTask = normalizeTask(local);
      if (normalizedTask !== local) {
        await this.storageManager.put(
          TASK_DATABASE,
          this.getTaskKey(canonicalTaskId),
          normalizedTask
        );
      }
      return normalizedTask;
    }
    return null;
  }

  private readBundledTaskForExecution(taskId: string, workspaceId?: string): Task | null {
    const normalizedTaskId = toTrimmedString(taskId);
    if (!normalizedTaskId) {
      return null;
    }
    const roots = [
      toTrimmedString(process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT),
      typeof process.resourcesPath === 'string'
        ? path.join(process.resourcesPath, 'workspaces')
        : undefined,
      path.join(process.cwd(), 'resources', 'workspaces'),
    ].filter((value): value is string => Boolean(value));
    const candidateFiles: string[] = [];
    const addWorkspaceTaskFiles = (parent: string) => {
      try {
        for (const entry of fs.readdirSync(parent, { withFileTypes: true }).slice(0, 200)) {
          if (entry.isDirectory()) {
            candidateFiles.push(path.join(parent, entry.name, 'tasks', 'tasks.json'));
          }
        }
      } catch {
        // Optional packaged resource root.
      }
    };
    for (const root of roots) {
      candidateFiles.push(path.join(root, 'tasks', 'tasks.json'));
      addWorkspaceTaskFiles(root);
      addWorkspaceTaskFiles(path.join(root, 'workspaces'));
    }
    for (const filePath of Array.from(new Set(candidateFiles))) {
      try {
        if (!fs.existsSync(filePath)) continue;
        const templates = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
        if (!Array.isArray(templates)) continue;
        const match = templates.find(value => {
          const record = asRecord(value);
          return record ? toTrimmedString(record.id) === normalizedTaskId : false;
        });
        const record = asRecord(match);
        if (!record) continue;
        const task = asRecord(record.task);
        if (!task) continue;
        return {
          ...task,
          id: normalizedTaskId,
          ...(workspaceId ? { workspaceId } : {}),
        } as Task;
      } catch {
        // A malformed unrelated workspace bundle must not block exact task lookup.
      }
    }
    return null;
  }

  private createDefaultTrigger(): CreateTaskRequest['trigger'] {
    const now = new Date();
    const isoDate = now.toISOString().slice(0, 10);

    return [
      {
        type: 'time',
        frequency: 'once',
        startDate: isoDate,
        timeOfDay: '09:00',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      },
    ];
  }

  private createDefaultSequence(): CreateTaskRequest['sequence'] {
    const nodeId = randomUUID();
    return {
      tool: {
        id: nodeId,
        type: 'call-tool',
        label: 'Create chat',
        description: 'Send a message to an agent',
        config: {
          toolId: TOOL_IDS.chat,
          agentId: 'root-agent',
          arguments: {
            action: 'send_message',
            message: 'Describe the task that should be performed.',
            create_session_id: '{{workflow.sessionId}}',
          },
          metadata: {
            [TASK_EXECUTION_METADATA_KEY]: { ...DEFAULT_TASK_EXECUTION_METADATA },
          },
        },
      },
    };
  }

  async createTask(payload: CreateTaskRequest): Promise<Task> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const payloadRecord = payload as Record<string, unknown>;
    const workspaceId = toTrimmedString(payloadRecord.workspaceId);
    const chatSessionId = toTrimmedString(payloadRecord.chatSessionId);
    const parentTaskId = toOptionalTaskId(payloadRecord.parentTaskId);
    const blockedByTaskIds = toTaskIdList(payloadRecord.blockedByTaskIds);
    const priority = toOptionalTaskPriority(payloadRecord.priority);
    const resolution = toOptionalTaskResolution(payloadRecord.resolution);
    const resolutionNote = toOptionalResolutionNote(payloadRecord.resolutionNote);
    const requestedByEmail = toTrimmedString(payloadRecord.requestedByEmail)?.toLowerCase();
    const allowedNotificationRecipientEmails = resolveAllowedNotificationRecipientEmails({
      requestedByEmail,
      allowedNotificationRecipientEmails: payloadRecord.allowedNotificationRecipientEmails,
    });
    const requestedStatus = payload.status ?? 'draft';

    const taskWithoutTicket: Task = {
      id: ensureTaskId(id),
      name: payload.name || 'Untitled Task',
      description: payload.description || '',
      categories: normalizeTaskCategories(payload.categories),
      status: requestedStatus,
      ...(toOptionalTaskSource(payload.source)
        ? { source: toOptionalTaskSource(payload.source) }
        : {}),
      ...(toIsSystemTask(payload.isSystemTask) !== undefined
        ? { isSystemTask: payload.isSystemTask === true }
        : {}),
      ...(toOptionalSystemTaskKey(payload.systemTaskKey)
        ? { systemTaskKey: toOptionalSystemTaskKey(payload.systemTaskKey) }
        : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(chatSessionId ? { chatSessionId } : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      ...(allowedNotificationRecipientEmails.length > 0
        ? { allowedNotificationRecipientEmails }
        : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds ? { blockedByTaskIds } : {}),
      ...(priority ? { priority } : {}),
      ...(resolution ? { resolution } : {}),
      ...(resolutionNote ? { resolutionNote } : {}),
      trigger: normalizeTaskTriggers(payload.trigger ?? this.createDefaultTrigger()),
      sequence: payload.sequence
        ? withDefaultTaskExecutionMetadata(payload.sequence)
        : this.createDefaultSequence(),
      createdAt: now,
      updatedAt: now,
      lastRunAt: undefined,
      nextRunAt: undefined,
    };
    const task = await this.assignTaskTicketFields(taskWithoutTicket, {
      workspaceId,
      now,
    });

    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(id), task);
    this.clearTaskListCache();
    return task;
  }

  async ensureTaskForChatSession(
    params: EnsureTaskForChatSessionParams
  ): Promise<ChatSessionTaskMetadata | null> {
    const sessionId = toTrimmedString(params.sessionId);
    const agentId = toTrimmedString(params.agentId);
    if (!sessionId || !agentId) {
      return null;
    }

    const workspaceId = toTrimmedString(params.workspaceId) ?? undefined;
    const requestedByEmail = toTrimmedString(params.requestedByEmail)?.toLowerCase();
    const parentTaskId = toOptionalTaskId(params.parentTaskId);
    const blockedByTaskIds = toTaskIdList(params.blockedByTaskIds);
    const now = new Date().toISOString();
    const sourceTaskId = toOptionalTaskId(params.taskId);
    const sourceTask = sourceTaskId ? await this.getTask(sourceTaskId) : null;
    if (sourceTask) {
      const sourceRecord = sourceTask as Record<string, unknown>;
      const existingSourceChatSessionId = getTaskChatSessionId(sourceTask);
      const canonicalChatSessionId = existingSourceChatSessionId ?? sessionId;
      const shouldPatch =
        !existingSourceChatSessionId ||
        (workspaceId && getTaskWorkspaceId(sourceTask) !== workspaceId) ||
        (requestedByEmail && toTrimmedString(sourceRecord.requestedByEmail) !== requestedByEmail) ||
        (parentTaskId && sourceRecord.parentTaskId !== parentTaskId) ||
        (blockedByTaskIds !== undefined &&
          JSON.stringify(sourceRecord.blockedByTaskIds ?? []) !== JSON.stringify(blockedByTaskIds));

      const patched = shouldPatch
        ? await this.assignTaskTicketFields(
            {
              ...sourceTask,
              chatSessionId: canonicalChatSessionId,
              ...(workspaceId ? { workspaceId } : {}),
              ...(requestedByEmail ? { requestedByEmail } : {}),
              ...(parentTaskId ? { parentTaskId } : {}),
              ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
              updatedAt: now,
            } as Task,
            { workspaceId, now }
          )
        : sourceTask;

      if (shouldPatch) {
        await this.storageManager.put(TASK_DATABASE, this.getTaskKey(patched.id), patched);
        this.clearTaskListCache();
      }

      const ticketId = getTaskTicketId(patched);
      const ticketNumber = getTaskTicketNumber(patched);
      if (!ticketId || !ticketNumber) {
        return null;
      }
      return {
        taskId: patched.id,
        ticketId,
        ticketNumber,
        ...(getTaskWorkspaceId(patched) ? { workspaceId: getTaskWorkspaceId(patched)! } : {}),
        ...(toOptionalTaskId((patched as Record<string, unknown>).parentTaskId)
          ? { parentTaskId: toOptionalTaskId((patched as Record<string, unknown>).parentTaskId) }
          : {}),
        ...(toTaskIdList((patched as Record<string, unknown>).blockedByTaskIds)?.length
          ? {
              blockedByTaskIds: toTaskIdList((patched as Record<string, unknown>).blockedByTaskIds),
            }
          : {}),
      };
    }

    const existing = await this.resolveTaskBySessionId(sessionId);

    if (existing) {
      const existingRecord = existing as Record<string, unknown>;
      const shouldPatch =
        !getTaskTicketId(existing) ||
        !getTaskTicketNumber(existing) ||
        (workspaceId && getTaskWorkspaceId(existing) !== workspaceId) ||
        (requestedByEmail &&
          toTrimmedString((existingRecord as Record<string, unknown>).requestedByEmail) !==
            requestedByEmail) ||
        (parentTaskId && existingRecord.parentTaskId !== parentTaskId) ||
        (blockedByTaskIds !== undefined &&
          JSON.stringify(existingRecord.blockedByTaskIds ?? []) !==
            JSON.stringify(blockedByTaskIds));

      const patched = shouldPatch
        ? await this.assignTaskTicketFields(
            {
              ...existing,
              ...(workspaceId ? { workspaceId } : {}),
              ...(requestedByEmail ? { requestedByEmail } : {}),
              ...(parentTaskId ? { parentTaskId } : {}),
              ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
              updatedAt: now,
            } as Task,
            { workspaceId, now }
          )
        : existing;

      if (shouldPatch) {
        await this.storageManager.put(TASK_DATABASE, this.getTaskKey(patched.id), patched);
        this.clearTaskListCache();
      }

      const ticketId = getTaskTicketId(patched);
      const ticketNumber = getTaskTicketNumber(patched);
      if (!ticketId || !ticketNumber) {
        return null;
      }
      return {
        taskId: patched.id,
        ticketId,
        ticketNumber,
        ...(getTaskWorkspaceId(patched) ? { workspaceId: getTaskWorkspaceId(patched)! } : {}),
        ...(toOptionalTaskId((patched as Record<string, unknown>).parentTaskId)
          ? { parentTaskId: toOptionalTaskId((patched as Record<string, unknown>).parentTaskId) }
          : {}),
        ...(toTaskIdList((patched as Record<string, unknown>).blockedByTaskIds)?.length
          ? {
              blockedByTaskIds: toTaskIdList((patched as Record<string, unknown>).blockedByTaskIds),
            }
          : {}),
      };
    }

    if (params.hiddenFromConversation === true) {
      return null;
    }

    const id = randomUUID();
    const title = toTrimmedString(params.title);
    const taskWithoutTicket: Task = {
      id: ensureTaskId(id),
      name: title ?? `Chat with ${params.agentName ?? agentId}`,
      description: 'Chat session task',
      categories: [],
      status: 'active',
      source: 'chat-session',
      ...(workspaceId ? { workspaceId } : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      chatSessionId: sessionId,
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
      trigger: [],
      sequence: this.createDefaultSequence(),
      createdAt: now,
      updatedAt: now,
      lastRunAt: undefined,
      nextRunAt: undefined,
    } as Task;
    const task = await this.assignTaskTicketFields(taskWithoutTicket, {
      workspaceId,
      now,
    });
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(id), task);
    this.clearTaskListCache();

    const ticketId = getTaskTicketId(task);
    const ticketNumber = getTaskTicketNumber(task);
    if (!ticketId || !ticketNumber) {
      return null;
    }
    return {
      taskId: task.id,
      ticketId,
      ticketNumber,
      ...(workspaceId ? { workspaceId } : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds?.length ? { blockedByTaskIds } : {}),
    };
  }

  async updateTask(taskId: string, updates: UpdateTaskRequest): Promise<Task> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const managedTask = await isManagedTaskId(this.storageManager, canonicalTaskId);
    if (managedTask) {
      const providedKeys = Object.entries(updates)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key);
      const updateRecord = updates as Record<string, unknown>;
      const chatSessionId =
        updateRecord.chatSessionId === undefined
          ? undefined
          : toTrimmedString(updateRecord.chatSessionId);
      const disallowed = providedKeys.filter(
        key =>
          key !== 'nextRunAt' &&
          key !== 'status' &&
          key !== 'chatSessionId' &&
          key !== 'priority' &&
          key !== 'resolution' &&
          key !== 'resolutionNote'
      );
      if (disallowed.length > 0) {
        throw new Error(
          `Task "${taskId}" is managed by an Aglit pointer reference and is read-only. Open the Aglits page to update the source reference.`
        );
      }

      const existing = await this.getTask(canonicalTaskId);
      if (!existing) {
        throw new Error(`Task not found: ${taskId}`);
      }
      if (providedKeys.length === 0) {
        return existing;
      }

      const now = new Date().toISOString();
      const runtime = (await this.getManagedTaskRuntimeState(canonicalTaskId)) ?? {
        updatedAt: now,
      };
      const nextRuntime: ManagedTaskRuntimeState = {
        ...runtime,
        ...(updates.status !== undefined ? { status: updates.status as TaskStatus } : {}),
        ...(updates.nextRunAt !== undefined ? { nextRunAt: updates.nextRunAt ?? undefined } : {}),
        ...(updateRecord.priority !== undefined
          ? { priority: toOptionalTaskPriority(updateRecord.priority) }
          : {}),
        ...(updateRecord.resolution !== undefined
          ? { resolution: toOptionalTaskResolution(updateRecord.resolution) }
          : {}),
        ...(updateRecord.resolutionNote !== undefined
          ? { resolutionNote: toOptionalResolutionNote(updateRecord.resolutionNote) }
          : {}),
        ...(updateRecord.chatSessionId !== undefined
          ? { chatSessionId: chatSessionId ?? undefined }
          : {}),
        updatedAt: now,
      };
      if (
        updates.status !== undefined &&
        updates.status !== 'completed' &&
        updateRecord.resolution === undefined
      ) {
        delete nextRuntime.resolution;
        delete nextRuntime.resolutionNote;
      }
      if (updates.nextRunAt === null) {
        delete nextRuntime.nextRunAt;
      }
      if (updateRecord.priority === null || updateRecord.priority === '') {
        delete nextRuntime.priority;
      }
      if (updateRecord.resolution === null || updateRecord.resolution === '') {
        delete nextRuntime.resolution;
      }
      if (updateRecord.resolutionNote === null || updateRecord.resolutionNote === '') {
        delete nextRuntime.resolutionNote;
      }
      if (updateRecord.chatSessionId !== undefined && !chatSessionId) {
        delete nextRuntime.chatSessionId;
      }
      await this.putManagedTaskRuntimeState(canonicalTaskId, nextRuntime);
      this.clearTaskListCache();
      return this.applyManagedTaskRuntimeState(existing, nextRuntime);
    }

    const existing = await this.getTask(canonicalTaskId);

    if (!existing) {
      throw new Error(`Task not found: ${taskId}`);
    }

    const now = new Date().toISOString();
    const updateRecord = updates as Record<string, unknown>;
    const workspaceId =
      updateRecord.workspaceId === undefined
        ? toTrimmedString((existing as Record<string, unknown>).workspaceId)
        : toTrimmedString(updateRecord.workspaceId);
    const chatSessionId =
      updateRecord.chatSessionId === undefined
        ? toTrimmedString((existing as Record<string, unknown>).chatSessionId)
        : toTrimmedString(updateRecord.chatSessionId);
    const parentTaskId =
      updateRecord.parentTaskId === undefined
        ? toOptionalTaskId((existing as Record<string, unknown>).parentTaskId)
        : toOptionalTaskId(updateRecord.parentTaskId);
    const blockedByTaskIds =
      updateRecord.blockedByTaskIds === undefined
        ? toTaskIdList((existing as Record<string, unknown>).blockedByTaskIds)
        : toTaskIdList(updateRecord.blockedByTaskIds);
    const requestedByEmail =
      updateRecord.requestedByEmail === undefined
        ? toTrimmedString((existing as Record<string, unknown>).requestedByEmail)?.toLowerCase()
        : toTrimmedString(updateRecord.requestedByEmail)?.toLowerCase();
    const allowedNotificationRecipientEmails = resolveAllowedNotificationRecipientEmails({
      requestedByEmail,
      allowedNotificationRecipientEmails:
        updateRecord.allowedNotificationRecipientEmails === undefined
          ? (existing as Record<string, unknown>).allowedNotificationRecipientEmails
          : updateRecord.allowedNotificationRecipientEmails,
    });
    const priority =
      updateRecord.priority === undefined
        ? toOptionalTaskPriority((existing as Record<string, unknown>).priority)
        : toOptionalTaskPriority(updateRecord.priority);
    const clearsResolutionForReopen =
      updates.status !== undefined &&
      updates.status !== 'completed' &&
      updateRecord.resolution === undefined;
    const resolution =
      clearsResolutionForReopen
        ? undefined
        : updateRecord.resolution === undefined
        ? toOptionalTaskResolution((existing as Record<string, unknown>).resolution)
        : toOptionalTaskResolution(updateRecord.resolution);
    const resolutionNote =
      clearsResolutionForReopen
        ? undefined
        : updateRecord.resolutionNote === undefined
        ? toOptionalResolutionNote((existing as Record<string, unknown>).resolutionNote)
        : toOptionalResolutionNote(updateRecord.resolutionNote);

    const mergedWithoutTicket: Task = {
      ...existing,
      ...updates,
      // nextRunAt is allowed to be explicitly cleared with null
      nextRunAt:
        updates.nextRunAt === undefined ? existing.nextRunAt : (updates.nextRunAt ?? undefined),
      categories:
        updates.categories === undefined
          ? normalizeTaskCategories(existing.categories)
          : normalizeTaskCategories(updates.categories),
      source: updates.source === undefined ? existing.source : toOptionalTaskSource(updates.source),
      isSystemTask:
        updates.isSystemTask === undefined ? existing.isSystemTask : updates.isSystemTask === true,
      systemTaskKey:
        updates.systemTaskKey === undefined
          ? existing.systemTaskKey
          : toOptionalSystemTaskKey(updates.systemTaskKey),
      ...(workspaceId ? { workspaceId } : {}),
      ...(chatSessionId ? { chatSessionId } : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      ...(allowedNotificationRecipientEmails.length > 0
        ? { allowedNotificationRecipientEmails }
        : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds ? { blockedByTaskIds } : {}),
      priority,
      resolution,
      resolutionNote,
      trigger: normalizeTaskTriggers(updates.trigger ?? existing.trigger),
      sequence: updates.sequence
        ? withDefaultTaskExecutionMetadata(updates.sequence)
        : existing.sequence,
      status: (updates.status ?? existing.status) as TaskStatus,
      updatedAt: now,
    };
    if (!priority) {
      delete (mergedWithoutTicket as Record<string, unknown>).priority;
    }
    if (!resolution) {
      delete (mergedWithoutTicket as Record<string, unknown>).resolution;
    }
    if (!resolutionNote) {
      delete (mergedWithoutTicket as Record<string, unknown>).resolutionNote;
    }
    if (!requestedByEmail) {
      delete (mergedWithoutTicket as Record<string, unknown>).requestedByEmail;
    }
    if (allowedNotificationRecipientEmails.length === 0) {
      delete (mergedWithoutTicket as Record<string, unknown>).allowedNotificationRecipientEmails;
    }
    const merged = await this.assignTaskTicketFields(mergedWithoutTicket, {
      workspaceId: toTrimmedString(updateRecord.workspaceId) ?? getTaskWorkspaceId(existing),
      now,
    });

    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(canonicalTaskId), merged);
    this.clearTaskListCache();
    return merged;
  }

  async deleteTask(taskId: string): Promise<void> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const { primaryKey, legacyKeys } = await this.resolveEmailTriggerRuntimeKeys(canonicalTaskId);
    if (await isManagedTaskId(this.storageManager, canonicalTaskId)) {
      throw new Error(
        `Task "${taskId}" is managed by an Aglit pointer reference and cannot be deleted locally.`
      );
    }

    await this.storageManager.delete(TASK_DATABASE, this.getTaskKey(canonicalTaskId));

    const runsDb = this.getRunsDatabase(canonicalTaskId);
    const runKeys = await this.storageManager.list(runsDb, RUN_KEY_PREFIX);
    await Promise.all(runKeys.map(key => this.storageManager.delete(runsDb, key)));
    await Promise.all(
      [primaryKey, ...legacyKeys].map(key =>
        this.storageManager.delete(EMAIL_TRIGGER_RUNTIME_DATABASE, key)
      )
    );
    this.clearTaskListCache();
  }

  async getProcessedEmailMessageIds(taskId: string): Promise<string[]> {
    const { state: runtime } = await this.getResolvedEmailTriggerRuntimeState(taskId);
    if (!runtime || !Array.isArray(runtime.processedMessageIds)) {
      return [];
    }
    return runtime.processedMessageIds
      .filter((messageId): messageId is string => typeof messageId === 'string')
      .map(messageId => messageId.trim())
      .filter(Boolean);
  }

  async markEmailMessageProcessed(taskId: string, messageId: string): Promise<void> {
    const trimmedMessageId = messageId.trim();
    if (!trimmedMessageId) {
      return;
    }

    const { primaryKey, state } = await this.getResolvedEmailTriggerRuntimeState(taskId);
    const existing =
      state?.processedMessageIds
        ?.filter((id): id is string => typeof id === 'string')
        .map(id => id.trim())
        .filter(Boolean) ?? [];
    const next = [trimmedMessageId, ...existing.filter(id => id !== trimmedMessageId)].slice(
      0,
      MAX_PROCESSED_EMAIL_MESSAGE_IDS
    );

    await this.storageManager.put<EmailTriggerRuntimeState>(
      EMAIL_TRIGGER_RUNTIME_DATABASE,
      primaryKey,
      {
        processedMessageIds: next,
        updatedAt: new Date().toISOString(),
      }
    );
  }

  async getConsumedEmailMessageIds(mailboxIdentity: string): Promise<string[]> {
    const normalizedMailboxIdentity = normalizeOriginToken(mailboxIdentity);
    if (!normalizedMailboxIdentity) {
      return [];
    }
    const runtime = await this.storageManager.get<EmailTriggerRuntimeState>(
      EMAIL_TRIGGER_RUNTIME_DATABASE,
      this.getConsumedEmailMessageKey(normalizedMailboxIdentity)
    );
    if (!runtime || !Array.isArray(runtime.processedMessageIds)) {
      return [];
    }
    return runtime.processedMessageIds
      .filter((messageId): messageId is string => typeof messageId === 'string')
      .map(messageId => messageId.trim())
      .filter(Boolean);
  }

  async markEmailMessageConsumed(mailboxIdentity: string, messageId: string): Promise<void> {
    const normalizedMailboxIdentity = normalizeOriginToken(mailboxIdentity);
    const trimmedMessageId = messageId.trim();
    if (!normalizedMailboxIdentity || !trimmedMessageId) {
      return;
    }

    const key = this.getConsumedEmailMessageKey(normalizedMailboxIdentity);
    const runtime = await this.storageManager.get<EmailTriggerRuntimeState>(
      EMAIL_TRIGGER_RUNTIME_DATABASE,
      key
    );
    const existing =
      runtime?.processedMessageIds
        ?.filter((id): id is string => typeof id === 'string')
        .map(id => id.trim())
        .filter(Boolean) ?? [];
    const next = [trimmedMessageId, ...existing.filter(id => id !== trimmedMessageId)].slice(
      0,
      MAX_PROCESSED_EMAIL_MESSAGE_IDS
    );

    await this.storageManager.put<EmailTriggerRuntimeState>(EMAIL_TRIGGER_RUNTIME_DATABASE, key, {
      processedMessageIds: next,
      updatedAt: new Date().toISOString(),
    });
  }

  async listTaskRuns(taskId: string): Promise<TaskRun[]> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    return this.listTaskRunsForCanonicalTaskId(canonicalTaskId);
  }

  /**
   * Reads runs for a task id that has already been resolved by the task-list merge.
   * List enrichment can touch hundreds of tasks, so resolving the same ids again here
   * needlessly reloads managed resources and the task database for every task.
   */
  private async listTaskRunsForCanonicalTaskId(canonicalTaskId: string): Promise<TaskRun[]> {
    // FileStorageManager persists each task's run database as this exact JSON file. Reading the
    // bounded file directly avoids queueing list/get operations for every visible task. Those
    // queued reads outlive caller timeouts and can starve unrelated task storage operations.
    const runFilePath = this.getTaskRunFilePath(canonicalTaskId);
    if (runFilePath) {
      return fs.existsSync(runFilePath)
        ? this.sortRuns(this.readLegacyTaskRunArray(canonicalTaskId))
        : [];
    }

    const runsDb = this.getRunsDatabase(canonicalTaskId);
    const keys = await this.storageManager.list(runsDb, RUN_KEY_PREFIX);
    const runs: TaskRun[] = [];

    for (const key of keys) {
      const run = await this.storageManager.get<TaskRun>(runsDb, key);
      if (run) {
        runs.push(run);
      }
    }

    if (runs.length === 0) {
      runs.push(...this.readLegacyTaskRunArray(canonicalTaskId));
    }

    return this.sortRuns(runs);
  }

  private readLegacyTaskRunArray(taskId: string): TaskRun[] {
    const legacyPath = this.getTaskRunFilePath(taskId);
    if (!legacyPath) {
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(legacyPath, 'utf8')) as unknown;
      const candidates = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? Object.values(parsed as Record<string, unknown>)
          : [];
      if (!Array.isArray(candidates)) {
        return [];
      }
      return candidates.filter((run): run is TaskRun => {
        if (!run || typeof run !== 'object') {
          return false;
        }
        const record = run as Record<string, unknown>;
        return typeof record.id === 'string' && typeof record.status === 'string';
      });
    } catch {
      return [];
    }
  }

  private getTaskRunFilePath(taskId: string): string | null {
    const userDataPath = this.storageManager.userDataPath;
    return userDataPath ? path.join(userDataPath, 'task-runs', `${taskId}.json`) : null;
  }

  async getTaskRun(taskId: string, runId: string): Promise<TaskRunDetail | null> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const runsDb = this.getRunsDatabase(canonicalTaskId);
    const run = await this.storageManager.get<TaskRunDetail>(runsDb, this.getRunKey(runId));
    return run ?? null;
  }

  async recordTaskRun(
    taskId: string,
    partialRun: Partial<TaskRunDetail> & Pick<TaskRunDetail, 'status'> & { chatSessionId?: string }
  ): Promise<TaskRunDetail> {
    const directBundledTask = this.readBundledTaskForExecution(taskId);
    const canonicalTaskId = directBundledTask
      ? taskId
      : await this.resolveCanonicalTaskId(taskId);
    const task = await this.getTask(canonicalTaskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }

    const runId = partialRun.id ?? randomUUID();
    const now = new Date().toISOString();

    const partialRunRecord = partialRun as Record<string, unknown>;
    const partialRunChatSessionId = readNonEmptyString(partialRunRecord.chatSessionId);
    const runsDb = this.getRunsDatabase(canonicalTaskId);
    const existingRun = await this.storageManager.get<TaskRunDetail>(runsDb, this.getRunKey(runId));
    const candidateChatSessionIds = dedupeSessionIds([
      partialRunChatSessionId,
      getLatestRunSessionId(partialRun as TaskRunDetail),
      getLatestRunSessionId(existingRun),
      typeof runId === 'string' ? runId : undefined,
    ]);
    const resolvedChatSessionId =
      candidateChatSessionIds.find(sessionId =>
        fs.existsSync(resolveSessionPath(this.storageManager, { sessionId }))
      ) ?? candidateChatSessionIds[0];
    const canonicalTaskChatSessionId =
      toTrimmedString((task as Record<string, unknown>).chatSessionId) ?? resolvedChatSessionId;

    const run = {
      id: runId,
      taskId: ensureTaskId(canonicalTaskId),
      startedAt: partialRun.startedAt ?? now,
      finishedAt: partialRun.finishedAt,
      status: partialRun.status,
      summary: partialRun.summary,
      errorDetails: partialRun.errorDetails,
      triggerSnapshot: partialRun.triggerSnapshot,
      actionSnapshot: partialRun.actionSnapshot,
      logs: partialRun.logs ?? [],
      ...(resolvedChatSessionId ? { chatSessionId: resolvedChatSessionId } : {}),
    } as TaskRunDetail;

    await this.storageManager.put(runsDb, this.getRunKey(runId), run);

    const shouldRecordLastRunAt =
      run.status === 'running' ||
      run.status === 'succeeded' ||
      run.status === 'failed' ||
      run.status === 'cancelled';
    const recordedLastRunAt = shouldRecordLastRunAt
      ? (run.finishedAt ?? run.startedAt)
      : task.lastRunAt;
    const managedTask = await isManagedTaskId(this.storageManager, canonicalTaskId);
    let updatedTask: Task;
    if (!managedTask) {
      updatedTask = {
        ...task,
        lastRunAt: recordedLastRunAt,
        ...(canonicalTaskChatSessionId
          ? {
              chatSessionId: canonicalTaskChatSessionId,
              latestRunChatSessionId: resolvedChatSessionId ?? canonicalTaskChatSessionId,
            }
          : {}),
        updatedAt: now,
      };

      await this.storageManager.put(TASK_DATABASE, this.getTaskKey(canonicalTaskId), updatedTask);
      this.clearTaskListCache();
    } else {
      const runtime = (await this.getManagedTaskRuntimeState(canonicalTaskId)) ?? {
        updatedAt: now,
      };
      const nextRuntime: ManagedTaskRuntimeState = {
        ...runtime,
        lastRunAt: shouldRecordLastRunAt ? (run.finishedAt ?? run.startedAt) : runtime.lastRunAt,
        ...(canonicalTaskChatSessionId ? { chatSessionId: canonicalTaskChatSessionId } : {}),
        ...(resolvedChatSessionId
          ? { latestRunChatSessionId: resolvedChatSessionId }
          : canonicalTaskChatSessionId
            ? { latestRunChatSessionId: canonicalTaskChatSessionId }
            : {}),
        updatedAt: now,
      };
      await this.putManagedTaskRuntimeState(canonicalTaskId, nextRuntime);
      this.clearTaskListCache();
      updatedTask = this.applyManagedTaskRuntimeState(task, nextRuntime);
    }

    void this.emitTaskUpdate(updatedTask, run).catch(error => {
      console.warn('[TaskService] Failed to broadcast live task update:', error);
    });

    return run;
  }

  private async emitTaskUpdate(task: Task, run: TaskRunDetail): Promise<void> {
    const enrichedTask = await this.attachLatestRun(normalizeTask(task)).catch(() => task);
    const sessionId =
      getLatestRunSessionId(run) ??
      getTaskChatSessionId(enrichedTask) ??
      getTaskChatSessionId(task);
    if (!sessionId) {
      return;
    }

    broadcastSessionEventGlobally(sessionId, undefined, {
      type: 'task_update',
      taskId: task.id,
      task: enrichedTask,
      run,
      status: run.status,
      timestamp: new Date().toISOString(),
    });
  }

  async getTaskRunList(taskId: string): Promise<TaskRunListResponse> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const runs = await this.listTaskRuns(canonicalTaskId);
    return {
      success: true,
      taskId: ensureTaskId(canonicalTaskId),
      runs,
    };
  }

  async getIncompleteDependencyIds(task: Task): Promise<string[]> {
    const dependencyIds = readTaskDependencyIds(task);
    const incomplete: string[] = [];

    for (const dependencyId of dependencyIds) {
      if (!dependencyId || dependencyId === task.id) {
        continue;
      }
      const dependencyTask = await this.getTask(dependencyId).catch(() => null);
      if (!dependencyTask) {
        incomplete.push(dependencyId);
        continue;
      }
      const runs = await this.listTaskRuns(dependencyTask.id);
      const latestRun = runs[0];
      if (latestRun?.status !== 'succeeded') {
        incomplete.push(dependencyId);
      }
    }

    return incomplete;
  }

  async getTaskRunDetail(taskId: string, runId: string): Promise<TaskRunResponse | null> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const run = await this.getTaskRun(canonicalTaskId, runId);
    if (!run) {
      return null;
    }

    return {
      success: true,
      taskId: ensureTaskId(canonicalTaskId),
      run,
    };
  }
}
