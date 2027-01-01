import { agentChatPolicy, type AgentChatPolicy } from './agent-chat-policy';
import { createHash, randomUUID } from 'crypto';
import { isDeviceMaintenanceTask } from './default-device-tasks';
import { persistTaskLifecycleEvent } from '../chat/task-lifecycle-presentation';
import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';

import {
  CreateTaskRequest,
  Task,
  TaskId,
  TaskRun,
  TaskRunDetail,
  TaskRunListResponse,
  P1TaskListRunsOutput,
  TaskRunResponse,
  TaskStatus,
  UpdateTaskRequest,
  FirstPartyToolId,
  parseTaskCompletionArtifacts,
} from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import { fetchTeamEnergySummary } from '../provider/team-energy-service';
import { desktopTeamExtension } from '../../edition';
import { getConfiguredTeamId } from '../remote/configured-team';
import { childConcurrencyIds, configureTaskGroup, hasConcurrencyAssignment } from './task-slots';
import { teamTaskIds } from './team-task-ids';
import { broadcastSessionEventGlobally, emitEventToSession } from '../chat/chat-orchestrator-service';
import { ensureCanonicalStandupChat, stableStandupTitle } from '@aglit-ai/runtime-api/node/conversations/canonical-standup-chat';
import { readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { getAgentSessionPath, resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { ensureSessionTimeline } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { adoptEmployeeTaskSessionTicket } from '../devices/employee-task-session-ticket';
import {
  buildDelegatedRepairMonitorSnapshot,
  isDelegatedRepairTask,
  recordDelegatedRepairProviderQuota,
} from './delegated-repair-monitor';
import { isCanonicalTaskFinalMessageMetadata } from './task-final-message-metadata';
import { attachCanonicalProgress } from './canonical-work-progress';
import { recordAcceptanceEvidence } from './delegated-acceptance-evidence';
import {
  getTaskDefinitionEmployeeId,
  migrateAndValidatePersistedTaskDefinition,
  normalizeLegacyTaskKind,
  TASK_DEFINITION_SCHEMA_VERSION,
  validateTaskDefinition,
} from './task-definition-contract';
import {
  DurableTaskRuntimeStore,
  type DurableTaskExecutionEvidence,
  type DurableTaskRun,
} from '../../runtime/desktop-task-runtime';
import { projectTaskExecution } from './task-execution-projection';
import { taskTodoReviewUpdate, taskTodoItems } from './task-todo-completion';
import { createTaskParentResolver } from './task-parent-reference';

// Type-safe tool IDs to catch renames at compile time
const TOOL_IDS = {
  chat: 'p1_chat' as const satisfies FirstPartyToolId,
};
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const TASK_LIFECYCLE_METADATA_KEY = 'taskLifecycle';
type TaskExecutionMetadata = {
  autoApproveTools: boolean;
  /** The task owner approved this task's own high-risk actions in advance. */
  standingApproval?: boolean;
};
type TaskLifecycleMetadata = {
  ephemeral: boolean;
  expiresAt?: string;
};
const DEFAULT_TASK_EXECUTION_METADATA: TaskExecutionMetadata = {
  autoApproveTools: true,
};
const DEFAULT_TASK_LIFECYCLE_METADATA: TaskLifecycleMetadata = {
  ephemeral: false,
};
import { parseCompletionTask, type CompletionFields } from './task-completion';

type TaskChatProject = {
  binding: import('../devices/task-reassignment-project').ReassignmentProject;
  workingDirectory: string;
};

const SESSION_CONFIG_FILENAME = 'session-config.json';
const TASK_DATABASE = 'tasks';
const TASK_KEY_PREFIX = 'task:';
const taskWorkDay = (timestamp: string): string | undefined => {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return undefined;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const readTaskWorkDays = (task: Task): string[] => {
  const dates = (task as Task & { workDays?: string[] }).workDays;
  return Array.isArray(dates) ? dates.filter(date => typeof date === 'string') : [];
};
const TASK_COUNTER_KEY_PREFIX = 'counter:';
const TASK_COUNTER_LOCK_STALE_MS = 30_000;
const TASK_COUNTER_LOCK_RETRY_MS = 25;
const RUN_KEY_PREFIX = 'run:';
const EMAIL_TRIGGER_RUNTIME_DATABASE = 'task-email-runtime';
const EMAIL_TRIGGER_RUNTIME_KEY_PREFIX = 'email:';
const EMAIL_MESSAGE_CONSUMPTION_KEY_PREFIX = 'consumed:';
const MAX_PROCESSED_EMAIL_MESSAGE_IDS = 200;
// Writes invalidate the cache immediately. A longer TTL prevents the scheduler's
// ten-second poll from rebuilding the complete task catalog on every tick while
// preserving immediate task-page updates after mutations.
const TASK_LIST_CACHE_TTL_MS = 60_000;
const TASK_LIST_CACHE_STALE_MS = 60_000;
const TASK_LIST_CACHE_REFRESH_TIMEOUT_MS = 15_000;
// A miss against an older alias snapshot is rechecked against the store once.
const TASK_ALIAS_SNAPSHOT_FRESH_MS = 2_000;
const TASK_FAST_RUN_STATE_CONCURRENCY = 8;
const TASK_TRUTH_RECONCILIATION_VERSION = 7;
const TASK_TRUTH_RECONCILIATION_BATCH_SIZE = 10;
const TASK_MAINTENANCE_DATABASE = 'task-maintenance';
const TASK_TRUTH_RECONCILIATION_KEY = `truth-reconciliation:v${TASK_TRUTH_RECONCILIATION_VERSION}`;
const TASK_RUN_STORAGE_VERSION = 2;
const TASK_RUN_MAX_LOG_ENTRIES = 100;
const TASK_RUN_MAX_TEXT_BYTES = 8 * 1024;
const TASK_RUN_MAX_CONTENT_BLOCKS = 20;
const TASK_RUN_MAX_METADATA_KEYS = 64;
const TASK_DEBUG_LOG_BUFFER_LIMIT = 200;
const TASK_DEBUG_LOG_MAX_BYTES = 8 * 1024 * 1024;
const taskDebugLogBuffer: string[] = [];
let taskDebugLogFlushScheduled = false;

function scheduleTaskServiceDebugLogFlush(): void {
  if (taskDebugLogFlushScheduled) return;
  taskDebugLogFlushScheduled = true;
  queueMicrotask(() => {
    const userDataPath = process.env.AGLIT_USER_DATA_PATH;
    const batch = taskDebugLogBuffer.splice(0);
    if (!userDataPath || batch.length === 0) {
      taskDebugLogFlushScheduled = false;
      return;
    }
    const logsDir = path.join(userDataPath, 'logs');
    const logFilePath = path.join(logsDir, 'task-service-debug.jsonl');
    // Keep the newest complete diagnostic lines within one segment. An oversized
    // optional diagnostic must not bypass the disk bound (or split JSON/UTF-8).
    const lines: string[] = [];
    let batchBytes = 0;
    for (let index = batch.length - 1; index >= 0; index -= 1) {
      const lineBytes = Buffer.byteLength(batch[index]);
      if (lineBytes > TASK_DEBUG_LOG_MAX_BYTES) continue;
      if (batchBytes + lineBytes > TASK_DEBUG_LOG_MAX_BYTES) break;
      lines.unshift(batch[index]);
      batchBytes += lineBytes;
    }
    void fs.promises
      .mkdir(logsDir, { recursive: true })
      .then(async () => {
        if (batchBytes === 0) return;
        const currentBytes = await fs.promises
          .stat(logFilePath)
          .then(result => result.size)
          .catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
            throw error;
          });
        if (currentBytes + batchBytes > TASK_DEBUG_LOG_MAX_BYTES) {
          await fs.promises.rm(`${logFilePath}.1`, { force: true });
          await fs.promises.rename(logFilePath, `${logFilePath}.1`).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          });
        }
        await fs.promises.appendFile(logFilePath, lines.join(''), 'utf8');
      })
      .catch(() => {
        // Best-effort diagnostics only.
      })
      .finally(() => {
        taskDebugLogFlushScheduled = false;
        if (taskDebugLogBuffer.length > 0) scheduleTaskServiceDebugLogFlush();
      });
  });
}

function appendTaskServiceDebugLog(event: string, details: Record<string, unknown> = {}): void {
  // Disabled by default. When explicitly enabled, hot-path diagnostics are
  // bounded and flushed asynchronously so listTasks never performs sync disk I/O.
  if (process.env.AGLIT_TASK_SERVICE_DEBUG_LOG !== '1') return;
  taskDebugLogBuffer.push(
    `${JSON.stringify({
      ts: new Date().toISOString(),
      event,
      pid: process.pid,
      ...details,
    })}\n`
  );
  if (taskDebugLogBuffer.length > TASK_DEBUG_LOG_BUFFER_LIMIT) {
    taskDebugLogBuffer.splice(0, taskDebugLogBuffer.length - TASK_DEBUG_LOG_BUFFER_LIMIT);
  }
  scheduleTaskServiceDebugLogFlush();
}
function taskHeaderIcon(value: unknown): Task['icon'] {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !['folder', 'meeting', 'briefcase', 'rocket', 'code', 'chart', 'task'].includes(value)) {
    throw new Error('Invalid task icon');
  }
  return value as Task['icon'];
}

type EmailTriggerRuntimeState = {
  processedMessageIds: string[];
  updatedAt: string;
};

type ListTasksOptions = {
  includeLatestRuns?: boolean;
  includeFastRunState?: boolean;
  /**
   * Attach chat-session titles, timeline previews, and todo summaries.
   * Scheduler polling does not render these fields and must leave this disabled
   * to avoid opening hundreds of session files on every tick.
   */
  includeSessionMetadata?: boolean;
};

type CachedTaskList = {
  tasks: Task[];
  expiresAt: number;
  promise?: Promise<Task[]>;
};

type ChatSessionTaskMetadataUpdate = {
  renameChatTask?: boolean;
  title?: string | null;
  latestUpdate?: string | null;
  requestedByEmail?: string | null;
  status?: TaskStatus;
  resolution?: Task['resolution'] | null;
  resolutionNote?: string | null;
  waitingReason?: string | null;
};

export type ChatSessionTaskLifecycleEvent =
  | 'user_message'
  | 'session_resumed'
  | 'todo_added'
  | 'approval_requested'
  | 'request_clarification'
  | 'respond_to_user'
  | 'session_stopped';

type TodoFileItem = { id?: string; type?: string; status?: string; updatedAt?: string };

const readNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const cloneTaskDefinition = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(cloneTaskDefinition);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneTaskDefinition(entry)])
    );
  }
  return value;
};

const PLACEHOLDER_TASK_PROMPTS = new Set([
  'describe the task that should be performed.',
  'describe the task that should be performed',
]);

const isPlaceholderTaskPrompt = (value: unknown): boolean =>
  typeof value === 'string' && PLACEHOLDER_TASK_PROMPTS.has(value.trim().toLowerCase());

const isPlaceholderChatTaskSequence = (sequence: unknown): boolean => {
  const root = asRecord(sequence);
  const tool = asRecord(root?.tool);
  const config = asRecord(tool?.config);
  const args = asRecord(config?.arguments);
  return (
    tool?.type === 'call-tool' &&
    config?.toolId === TOOL_IDS.chat &&
    isPlaceholderTaskPrompt(args?.message)
  );
};

const synchronizeGeneratedChatTaskObjective = (task: Task): Task => {
  const root = asRecord(task.sequence);
  const tool = asRecord(root?.tool);
  const config = asRecord(tool?.config);
  const args = asRecord(config?.arguments);
  const execution = asRecord(asRecord(config?.metadata)?.taskExecution);
  if (
    execution?.objectiveSource === 'delegation' ||
    tool?.type !== 'call-tool' ||
    tool.label !== 'Continue task' ||
    tool.description !== 'Send the task objective to the owning agent.' ||
    config?.toolId !== TOOL_IDS.chat ||
    args?.action !== 'send_message'
  ) {
    return task;
  }

  const name = toTrimmedString(task.name) ?? 'Task';
  const description = toTrimmedString(task.description);
  const objective = description ? `${name}\n\n${description}` : name;
  if (args.message === objective) {
    return task;
  }

  const repaired = cloneTaskDefinition(task) as Task;
  const repairedRoot = asRecord(repaired.sequence);
  const repairedTool = asRecord(repairedRoot?.tool);
  const repairedConfig = asRecord(repairedTool?.config);
  const repairedArgs = asRecord(repairedConfig?.arguments);
  if (repairedArgs) {
    repairedArgs.message = objective;
  }
  return repaired;
};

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
): boolean => isCanonicalTaskFinalMessageMetadata(metadata);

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

const getTaskRunEmployeeId = (run: TaskRunDetail | null | undefined): string | undefined => {
  const metadata = getTaskRunResultMetadata(run);
  return readNonEmptyString(metadata?.employeeId ?? metadata?.employee_id);
};

const didTaskRunReceiveFinalResponse = (run: TaskRunDetail | null | undefined): boolean => {
  if (!run || run.status !== 'succeeded') {
    return false;
  }
  const metadata = getTaskRunResultMetadata(run);
  const lateTerminalHandoffAction = readNonEmptyString(
    metadata?.lateTerminalHandoffAction ?? metadata?.late_terminal_handoff_action
  )?.toLowerCase();
  // The scheduler can reconcile an initially timed-out chat node after the
  // same provider session later emits its canonical terminal handoff. The
  // original await/todo flags remain useful history, but must not override
  // that later respond_to_user evidence and reopen a genuinely completed task.
  if (lateTerminalHandoffAction === 'respond_to_user') {
    return true;
  }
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

const getFailedTerminalTaskRun = (
  run: TaskRunDetail | null | undefined
): { finishedAt: string; errorDetails: string } | null => {
  if (!run || run.status !== 'running') {
    return null;
  }
  const actionSnapshot = asRecord(run.actionSnapshot);
  const workflowContext = asRecord(actionSnapshot?.workflowContext);
  const nodes = asRecord(workflowContext?.nodes);
  if (!nodes) {
    return null;
  }
  const nodeRecords = Object.values(nodes)
    .map(asRecord)
    .filter((node): node is Record<string, unknown> => Boolean(node));
  if (nodeRecords.length === 0 || nodeRecords.some(node => node.status === 'pending')) {
    return null;
  }
  const failedNodes = nodeRecords.filter(node => node.status === 'failed');
  if (failedNodes.length === 0) {
    return null;
  }
  const finishedAtCandidates = failedNodes
    .map(node => readNonEmptyString(node.finishedAt))
    .filter((value): value is string => Boolean(value))
    .sort();
  const timedOut = failedNodes.some(node => {
    const metadata = asRecord(node.metadata);
    const resultMetadata = asRecord(asRecord(node.result)?._meta);
    return (
      metadata?.chatAwaitFinalMessageTimedOut === true ||
      resultMetadata?.awaitFinalMessageTimedOut === true
    );
  });
  return {
    finishedAt: finishedAtCandidates.at(-1) ?? new Date().toISOString(),
    errorDetails: timedOut
      ? 'Task run timed out waiting for its terminal provider handoff.'
      : 'Task run contains a failed terminal workflow node.',
  };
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
  if (directSessionId && directSessionId !== 'hidden') {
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

const getTaskAwareLatestRun = (task: Task, run: TaskRunDetail): TaskRunDetail => {
  if ((task.status !== 'completed' && task.status !== 'cancelled') || run.status !== 'running') {
    return run;
  }

  // The task is the canonical lifecycle record. A stale running projection must never reopen a
  // terminal task; only an explicit task transition back to active can make a run visible as
  // running again. Keep the original run identity and evidence while projecting its terminal
  // state from the exact typed task resolution.
  const terminalStatus =
    task.status === 'cancelled' || (task.resolution && task.resolution !== 'completed') ? 'cancelled' : 'succeeded';
  return {
    ...run,
    status: terminalStatus,
    finishedAt: run.finishedAt ?? task.lastRunAt ?? task.updatedAt,
  };
};

const corruptTodoSummaries = new Map<string, string>();
const todoSummaryFingerprint = (raw: string) => createHash('sha256').update(raw).digest('hex');

const readTodoSummaryForSessionPath = async (
  sessionPath: string
): Promise<Record<string, unknown> | null> => {
  const todoPath = path.join(sessionPath, 'todo-list.json');
  let raw: string | undefined;
  let fingerprint: string | undefined;
  try {
    raw = await fs.promises.readFile(todoPath, 'utf8');
    const previousCorruption = corruptTodoSummaries.get(todoPath);
    if (previousCorruption !== undefined) {
      fingerprint = todoSummaryFingerprint(raw);
      if (fingerprint === previousCorruption) return null;
    }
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
    corruptTodoSummaries.delete(todoPath);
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
    let latestTodoUpdate = 0;
    for (const item of todoItems) {
      latestTodoUpdate = Math.max(latestTodoUpdate, Date.parse(item.updatedAt ?? '') || 0);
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
      latestTodoUpdate,
      ...counts,
      allResolved: unresolvedIds.length === 0,
      unresolvedIds,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      corruptTodoSummaries.delete(todoPath);
    } else if (raw !== undefined) {
      const corruptFingerprint = fingerprint ?? todoSummaryFingerprint(raw);
      if (corruptTodoSummaries.get(todoPath) !== corruptFingerprint) {
        corruptTodoSummaries.delete(todoPath);
        if (corruptTodoSummaries.size >= 256) {
          const oldest = corruptTodoSummaries.keys().next().value;
          if (oldest !== undefined) corruptTodoSummaries.delete(oldest);
        }
        corruptTodoSummaries.set(todoPath, corruptFingerprint);
        console.warn('[TaskService] Skipping corrupt task session todo summary:', todoPath);
      }
    } else {
      console.warn('[TaskService] Failed to read task session todo summary:', error);
    }
    return null;
  }
};

export type EnsureTaskForChatSessionParams = {
  sessionId: string;
  employeeId: string;
  agentChatPolicy?: AgentChatPolicy;
  startedByUserTurn?: boolean;
  taskId?: string | null;
  agentName?: string | null;
  title?: string | null;
  requestedByEmail?: string | null;
  parentTaskId?: string | null;
  blockedByTaskIds?: string[] | null;
};

export type ChatSessionTaskMetadata = {
  taskId: string;
  ticketId: string;
  ticketNumber: number;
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

function truncateTaskRunText(value: string, maxBytes = TASK_RUN_MAX_TEXT_BYTES): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let end = Math.min(value.length, maxBytes);
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > maxBytes) end -= 256;
  return `${value.slice(0, Math.max(0, end))}\n…[truncated]`;
}

function compactTaskRunMetadata(value: unknown, depth = 0): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    if (/^data:/i.test(value)) return '[embedded data omitted]';
    return truncateTaskRunText(value, 4 * 1024);
  }
  if (depth >= 3) return '[nested data omitted]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map(item => compactTaskRunMetadata(item, depth + 1));
  }
  const record = asRecord(value);
  if (!record) return String(value);
  const compacted: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(record).slice(0, TASK_RUN_MAX_METADATA_KEYS)) {
    if (/(authorization|cookie|password|private.?key|secret|token)$/i.test(key)) continue;
    compacted[key] = compactTaskRunMetadata(entryValue, depth + 1);
  }
  return compacted;
}

function compactTaskToolResult(value: unknown): unknown {
  const result = asRecord(value);
  if (!result) return compactTaskRunMetadata(value);
  const compacted: Record<string, unknown> = {};
  for (const key of ['success', 'status', 'isError', 'error']) {
    if (result[key] !== undefined) compacted[key] = compactTaskRunMetadata(result[key]);
  }
  if (result._meta !== undefined) compacted._meta = compactTaskRunMetadata(result._meta);
  if (Array.isArray(result.content)) {
    compacted.content = result.content.slice(0, TASK_RUN_MAX_CONTENT_BLOCKS).map(block => {
      const record = asRecord(block);
      if (!record) return compactTaskRunMetadata(block);
      const compactBlock: Record<string, unknown> = {};
      if (typeof record.type === 'string') compactBlock.type = record.type;
      if (typeof record.text === 'string') compactBlock.text = truncateTaskRunText(record.text);
      if (typeof record.image_url === 'string' && !/^data:/i.test(record.image_url)) {
        compactBlock.image_url = truncateTaskRunText(record.image_url, 2 * 1024);
      }
      return compactBlock;
    });
  }
  return compacted;
}

function compactTaskRunActionSnapshot(value: unknown): unknown {
  const snapshot = asRecord(value);
  const context = asRecord(snapshot?.workflowContext);
  if (!context) return compactTaskRunMetadata(value);
  const compactNodes: Record<string, unknown> = {};
  const nodes = asRecord(context.nodes);
  for (const [nodeId, nodeValue] of Object.entries(nodes ?? {}).slice(-8)) {
    const node = asRecord(nodeValue);
    if (!node) continue;
    compactNodes[nodeId] = {
      id: node.id,
      type: node.type,
      startedAt: node.startedAt,
      finishedAt: node.finishedAt,
      status: node.status,
      ...(typeof node.error === 'string' ? { error: truncateTaskRunText(node.error) } : {}),
      ...(node.metadata !== undefined ? { metadata: compactTaskRunMetadata(node.metadata) } : {}),
      ...(node.result !== undefined ? { result: compactTaskToolResult(node.result) } : {}),
    };
  }
  return {
    workflowContext: {
      taskId: context.taskId,
      taskName:
        typeof context.taskName === 'string'
          ? truncateTaskRunText(context.taskName, 1024)
          : undefined,
      runId: context.runId,
      sessionId: context.sessionId,
      triggeredAt: context.triggeredAt,
      triggerSource: context.triggerSource,
      trigger: compactTaskRunMetadata(context.trigger),
      nodes: compactNodes,
      // Results duplicate node.result and logs duplicate the top-level run logs. Neither belongs in
      // the persisted workflow snapshot.
      results: {},
      logs: [],
    },
  };
}

function compactTaskRunLogs(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-TASK_RUN_MAX_LOG_ENTRIES).map(logValue => {
    const log = asRecord(logValue);
    if (!log) return { message: truncateTaskRunText(String(logValue)) };
    return {
      timestamp: log.timestamp,
      level: log.level,
      message:
        typeof log.message === 'string'
          ? truncateTaskRunText(log.message)
          : String(log.message ?? ''),
      ...(log.metadata !== undefined ? { metadata: compactTaskRunMetadata(log.metadata) } : {}),
    };
  });
}

function compactTaskRunForPersistence(run: TaskRunDetail): TaskRunDetail {
  // Some older tool schemas allowed agents to write the task status `completed` into a run.
  // Runs use `succeeded`; normalize the legacy value at the storage boundary so task truth and
  // durable-runtime reconciliation cannot mistake a successful completion for cancellation.
  const persistedStatus = run.status as string;
  const status: TaskRunDetail['status'] =
    persistedStatus === 'completed' ? 'succeeded' : run.status;
  return {
    ...run,
    status,
    actionSnapshot: compactTaskRunActionSnapshot(
      run.actionSnapshot
    ) as TaskRunDetail['actionSnapshot'],
    logs: compactTaskRunLogs(run.logs) as TaskRunDetail['logs'],
    storageVersion: TASK_RUN_STORAGE_VERSION,
  } as TaskRunDetail;
}

function taskRunNeedsStorageCompaction(run: TaskRunDetail): boolean {
  return (
    (run as Record<string, unknown>).storageVersion !== TASK_RUN_STORAGE_VERSION ||
    (run as Record<string, unknown>).status === 'completed'
  );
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

function taskComplexity(value: unknown): Task['complexity'] {
  if (value === undefined) return undefined;
  if (value === 'low' || value === 'medium' || value === 'high') return value;
  throw new Error('Task complexity must be low, medium, or high');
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

function normalizeTaskTicketPrefix(value: string | null | undefined): string | null {
  const normalized =
    value
      ?.trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') ?? '';
  return normalized.length > 0 ? normalized.slice(0, 8) : null;
}

function deriveAgentTicketPrefix(agentName: string | undefined): string {
  const normalized = (agentName ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  return (normalized || 'TASK').slice(0, 4);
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

function hasPreviousTaskTicketId(task: Task, ticketId: string): boolean {
  const previousTicketIds = (task as Record<string, unknown>).previousTicketIds;
  return Array.isArray(previousTicketIds) &&
    previousTicketIds.some(value => toTrimmedString(value)?.toUpperCase() === ticketId);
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

function getTaskTicketPrefix(ticketId: string | null | undefined): string | null {
  const normalized = toTrimmedString(ticketId);
  if (!normalized) {
    return null;
  }
  const match = /^([A-Z0-9]+)-\d+$/i.exec(normalized);
  return normalizeTaskTicketPrefix(match?.[1]);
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
    autoApproveTools:
      typeof candidate['autoApproveTools'] === 'boolean'
        ? candidate['autoApproveTools']
        : DEFAULT_TASK_EXECUTION_METADATA.autoApproveTools,
    ...(candidate['standingApproval'] === true ? { standingApproval: true } : {}),
  };
}

/**
 * True when the task owner gave standing approval for the task's own high-risk actions,
 * so its chat runs them without asking each time (set in taskExecution.standingApproval).
 */
export function taskHasStandingApproval(task: Pick<Task, 'sequence'> | null | undefined): boolean {
  const metadata = asRecord(task?.sequence?.tool?.config?.metadata);
  return asRecord(metadata?.[TASK_EXECUTION_METADATA_KEY])?.['standingApproval'] === true;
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
  const { workspaceId: _retiredWorkspaceId, ...definition } = task;
  task = definition as Task;
  if (task.chatTarget) {
    const { sessionId, deviceId, employeeId } = task.chatTarget;
    task = { ...task, chatTarget: { sessionId, deviceId, employeeId } };
  }
  // Run detail belongs to the run store and is hydrated explicitly for detail
  // reads. Legacy task writes sometimes embedded an older hydrated projection.
  if ('latestRun' in task || 'latestRunExecution' in task || 'latestRunId' in task) {
    const {
      latestRun: _storedLatestRun,
      latestRunExecution: _execution,
      latestRunId: _runId,
      ...definition
    } = task;
    task = definition as Task;
  }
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
  private readonly computerMetricsService: ComputerMetricsService;
  private providerQuotaRefreshPromise: Promise<void> | null = null;
  private providerQuotaRefreshStartedAtMs = 0;
  private readonly storageSubscriptionReleases: Array<() => void> = [];
  private readonly immediateTaskListeners = new Set<() => void>();
  private disposed = false;

  constructor(
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    computerMetricsService?: ComputerMetricsService
  ) {
    this.computerMetricsService = computerMetricsService ?? new ComputerMetricsService();
    if (typeof storageManager.subscribeNamespace === 'function') {
      for (const namespace of [TASK_DATABASE]) {
        void storageManager
          .subscribeNamespace(namespace, () => this.clearTaskListCache())
          .then(release => {
            if (this.disposed) release();
            else this.storageSubscriptionReleases.push(release);
          })
          .catch(error => console.warn('[TaskService] Storage subscription failed:', error));
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.storageSubscriptionReleases.splice(0).forEach(release => release());
    this.immediateTaskListeners.clear();
  }

  onImmediateTaskCreated(listener: () => void): () => void {
    this.immediateTaskListeners.add(listener);
    return () => { this.immediateTaskListeners.delete(listener); };
  }

  private buildListTasksCacheKey(options?: ListTasksOptions): string {
    return JSON.stringify({
      includeLatestRuns: options?.includeLatestRuns !== false,
      includeFastRunState: options?.includeFastRunState === true,
      includeSessionMetadata: options?.includeSessionMetadata !== false,
    });
  }

  /** Bumps on every task store write, including other processes; the idle scheduler wakes on it. */
  get taskChangeRevision(): number {
    return this.taskListCacheRevision;
  }

  private clearTaskListCache(): void {
    this.taskListCacheRevision += 1;
    this.taskListCache.clear();
  }

  private setTaskListCacheEntry(cacheKey: string, entry: CachedTaskList): void {
    // Task pages use distinct enrichment options. Each cached value may contain
    // hundreds of task definitions and hydrated run summaries, so an unbounded map retains a
    // large duplicate object graph long after the requester disappears.
    this.taskListCache.delete(cacheKey);
    this.taskListCache.set(cacheKey, entry);
    const maxEntries = 6;
    while (this.taskListCache.size > maxEntries) {
      const oldestKey = this.taskListCache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.taskListCache.delete(oldestKey);
    }
  }

  private refreshDelegatedRepairProviderQuota(): void {
    const now = Date.now();
    if (
      this.providerQuotaRefreshPromise ||
      now - this.providerQuotaRefreshStartedAtMs < 5 * 60_000
    ) {
      return;
    }
    this.providerQuotaRefreshStartedAtMs = now;
    this.providerQuotaRefreshPromise = fetchTeamEnergySummary(this.storageManager)
      .then(summary => {
        if (!summary) return;
        recordDelegatedRepairProviderQuota('codex', [summary.fiveHour, summary.weekly]);
        this.clearTaskListCache();
      })
      .catch(error => {
        console.warn('[TaskService] Failed to refresh delegated repair provider quota:', error);
      })
      .finally(() => {
        this.providerQuotaRefreshPromise = null;
      });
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
          this.setTaskListCacheEntry(cacheKey, {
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

    const promise: Promise<Task[]> = this.withTaskListTimeout(computation, cacheKey).catch(
      error => {
        const current = this.taskListCache.get(cacheKey);
        if (current && current.promise === promise) {
          if (current.tasks.length > 0) {
            this.setTaskListCacheEntry(cacheKey, {
              tasks: current.tasks,
              expiresAt: Date.now() + Math.min(TASK_LIST_CACHE_TTL_MS, 2_000),
            });
            return current.tasks;
          } else {
            this.taskListCache.delete(cacheKey);
          }
        }
        throw error;
      }
    );

    this.setTaskListCacheEntry(cacheKey, {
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

  private async migrateLegacyBareTaskKey(key: string): Promise<boolean> {
    const task = await this.storageManager.get<Task>(TASK_DATABASE, key);
    const taskId = toTrimmedString((task as Record<string, unknown> | null)?.id);
    if (!task || !taskId || taskId !== key) {
      if (key === 'tasks') {
        await this.storageManager.delete(TASK_DATABASE, key);
        return true;
      }
      return false;
    }

    const canonicalKey = this.getTaskKey(taskId);
    const existing = await this.storageManager.get<Task>(TASK_DATABASE, canonicalKey);
    if (!existing || parseIsoTime(task.updatedAt) > parseIsoTime(existing.updatedAt)) {
      await this.storageManager.put(TASK_DATABASE, canonicalKey, normalizeTask(task));
    }
    await this.storageManager.delete(TASK_DATABASE, key);
    return true;
  }

  private getTaskCounterKey(): string {
    return `${TASK_COUNTER_KEY_PREFIX}device`;
  }

  private getTaskCounterLockPath(): string {
    return path.join(
      this.storageManager.userDataPath,
      'locks',
      'task-ticket-default.lock'
    );
  }

  private getRunsDatabase(taskId: string): string {
    return `task-runs/${taskId}`;
  }

  private getRunKey(runId: string): string {
    return `${RUN_KEY_PREFIX}${runId}`;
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
    const entries = await this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX);
    return entries.map(([, task]) => normalizeTask(task));
  }

  private async withTaskCounterLock<T>(
    callback: () => Promise<T>
  ): Promise<T> {
    const lockPath = this.getTaskCounterLockPath();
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
  private async resolveTaskTicketPrefix(employeeId?: string): Promise<string> {
    return this.resolveAgentTicketPrefix(employeeId);
  }

  private async resolveAgentTicketPrefix(employeeId?: string): Promise<string> {
    if (!employeeId) return 'TASK';
    const localAgents =
      (await this.storageManager.get<Array<{ id: string; name: string }>>('agents', 'list')) ?? [];
    return deriveAgentTicketPrefix(localAgents.find(agent => agent.id === employeeId)?.name);
  }

  private async getNextTicketNumber(
    employeeId?: string,
    ticketPrefixOverride?: string
  ): Promise<number> {
    return this.withTaskCounterLock(async () => {
      const counterKey = this.getTaskCounterKey();
      const counter = await this.storageManager.get<{ nextNumber?: number }>(
        TASK_DATABASE,
        counterKey
      );
      // Preserve previously reserved numbers without retaining their old partition authority.
      const previousCounters = counter ? [] : await this.storageManager.entries<{ nextNumber?: number }>(
        TASK_DATABASE, TASK_COUNTER_KEY_PREFIX);
      const storedNext = previousCounters.reduce((highest, [, value]) =>
        Math.max(highest, toPositiveInteger(value?.nextNumber) ?? 1),
        toPositiveInteger(counter?.nextNumber) ?? 1);
      const ticketPrefix =
        ticketPrefixOverride ?? (await this.resolveTaskTicketPrefix(employeeId));
      const existingTasks = await this.listLocalTasks();
      const taskPool = existingTasks;
      const highestExistingNumber = taskPool.reduce((highest, task) => {
        const taskTicketId = getTaskTicketId(task);
        const sharesTicketNamespace =
          (taskTicketId && getTaskTicketPrefix(taskTicketId) === ticketPrefix) ||
          !taskTicketId;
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
      now?: string;
    }
  ): Promise<Task> {
    const record = task as Record<string, unknown>;
    const existingTicketId = toTrimmedString(record.ticketId);
    const existingTicketNumber = toPositiveInteger(record.ticketNumber);
    const derivedExistingTicketNumber = getTaskTicketNumberFromId(existingTicketId);
    const resolvedExistingTicketNumber = existingTicketNumber ?? derivedExistingTicketNumber;
    task = normalizeTask(task);
    if (existingTicketId && resolvedExistingTicketNumber) return {...task,ticketNumber:resolvedExistingTicketNumber};

    try {
      const teamId = await getConfiguredTeamId(this.storageManager);
      if (!teamId) throw Error('Current enrolled team unavailable');
      const reserved = await teamTaskIds(this.storageManager, teamId, { action: 'reserve', taskId: task.id });
      const localTasks = await this.listLocalTasks();
      if (localTasks.some(candidate => candidate.id !== task.id &&
          (getTaskTicketId(candidate)?.toUpperCase() === reserved.ticketId!.toUpperCase() ||
           hasPreviousTaskTicketId(candidate, reserved.ticketId!.toUpperCase())))) {
        throw new Error('Reserved team ticket conflicts with an existing task');
      }
      return { ...task, ticketId: reserved.ticketId!, ticketNumber: reserved.ticketNumber!, updatedAt: options?.now ?? task.updatedAt };
    } catch {
      // Offline allocation uses the employee's name and local counter, never the
      // team prefix: only the team's atomic allocator may issue team ticket IDs.
      console.warn('[TaskService] Team ticket allocation unavailable; using employee ticket ID.');
      const employeeId = getTaskDefinitionEmployeeId(task);
      const prefix = await this.resolveAgentTicketPrefix(employeeId ?? undefined);
      const ticketNumber = await this.getNextTicketNumber(employeeId ?? undefined, prefix);
      return { ...task, ticketId: `${prefix}-${ticketNumber}`, ticketNumber, updatedAt: options?.now ?? task.updatedAt };
    }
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

    const localExact = await this.storageManager.get<Task>(
      TASK_DATABASE,
      this.getTaskKey(normalizedTaskId)
    );
    if (localExact) {
      return normalizedTaskId;
    }

    // Agents often pass a ticket (EFTO-123) or chat id. Read every task record in one
    // query: a get per key (588 on Agle) took 5-30 s per p1_task get under load.
    // Every open chat card also resolves its chat id this way on each task change, so
    // reuse one snapshot per task-store revision instead of parsing all tasks per call.
    const snapshot = await this.readTaskAliasSnapshot();
    const cached = this.matchTaskAliases(snapshot.entries, normalizedTaskId);
    const matchingTaskIds = cached.size > 0 || snapshot.fresh
      ? cached
      : this.matchTaskAliases((await this.readTaskAliasSnapshot(true)).entries, normalizedTaskId);

    if (matchingTaskIds.size > 1) {
      throw new Error(`Ambiguous task reference "${normalizedTaskId}". Use the exact task UUID: ${[...matchingTaskIds].sort().join(', ')}`);
    }
    return matchingTaskIds.values().next().value ?? normalizedTaskId;
  }

  private taskAliasSnapshot?: { revision: number; at: number; entries: Array<[string, Task]> };
  private taskAliasSnapshotRead?: { revision: number; read: Promise<Array<[string, Task]>> };

  /**
   * All task records for alias resolution. A snapshot is reused while the task
   * store revision is unchanged; `fresh` is false once it is old enough that a
   * write whose change notice has not arrived yet could be missing from it.
   */
  private async readTaskAliasSnapshot(
    reread = false
  ): Promise<{ entries: Array<[string, Task]>; fresh: boolean }> {
    const revision = this.taskListCacheRevision;
    const current = this.taskAliasSnapshot;
    if (!reread && current && current.revision === revision) {
      return { entries: current.entries, fresh: performance.now() - current.at < TASK_ALIAS_SNAPSHOT_FRESH_MS };
    }
    let pending = this.taskAliasSnapshotRead;
    // Concurrent callers, including rechecks, share one read.
    if (!pending || pending.revision !== revision) {
      const read = this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX);
      const own = { revision, read };
      pending = own;
      this.taskAliasSnapshotRead = own;
      void read.then(
        entries => {
          if (this.taskAliasSnapshotRead === own) this.taskAliasSnapshotRead = undefined;
          // A write during the read bumps the revision; the next call reads again.
          if (this.taskListCacheRevision === revision)
            this.taskAliasSnapshot = { revision, at: performance.now(), entries };
        },
        () => {
          if (this.taskAliasSnapshotRead === own) this.taskAliasSnapshotRead = undefined;
        }
      );
    }
    return { entries: await pending.read, fresh: true };
  }

  private matchTaskAliases(taskEntries: Array<[string, Task]>, normalizedTaskId: string): Set<string> {
    const normalizedTicketId = normalizedTaskId.toUpperCase();
    const matchingTaskIds = new Set<string>();
    for (const [, localTask] of taskEntries) {
      const localRecord = asRecord(localTask);
      if (!localTask || !localRecord) {
        continue;
      }
      const localTaskId = toTrimmedString(localRecord.id);
      if (
        localTaskId === normalizedTaskId ||
        matchesLegacyImportedTaskId(localTaskId, normalizedTaskId) ||
        getTaskTicketId(localTask)?.toUpperCase() === normalizedTicketId ||
        getTaskChatSessionId(localTask) === normalizedTaskId
      ) {
        if (localTaskId) matchingTaskIds.add(localTaskId);
      }
      const managedSource = asRecord(localRecord.managedSource);
      if (toTrimmedString(managedSource?.resourceId) === normalizedTaskId) {
        if (localTaskId) matchingTaskIds.add(localTaskId);
      }
      const importSource = asRecord(localRecord.importSource);
      if (toTrimmedString(importSource?.taskId) === normalizedTaskId) {
        if (localTaskId) matchingTaskIds.add(localTaskId);
      }
      // Current and historical labels share one ambiguity boundary. Renaming a
      // ticket must never make its old label silently route to another UUID.
      if (localTaskId && hasPreviousTaskTicketId(localTask, normalizedTicketId)) {
        matchingTaskIds.add(localTaskId);
      }
    }
    return matchingTaskIds;
  }

  async resolveTaskBySessionId(sessionId: string): Promise<Task | null> {
    const normalizedSessionId = toTrimmedString(sessionId);
    if (!normalizedSessionId) {
      return null;
    }
    // Notifications and lifecycle reads use the saved task and canonical chat binding
    // displayed on the Tasks page.
    const tasks = await this.listTasks({
      includeLatestRuns: false,
      includeSessionMetadata: false,
    });
    const matches = tasks.filter(task => getTaskChatSessionId(task) === normalizedSessionId);
    if (matches.length === 1) {
      return matches[0];
    }
    try {
      const sessionPath = resolveSessionPath(this.storageManager, {
        sessionId: normalizedSessionId,
      });
      const sessionConfig = JSON.parse(
        await fs.promises.readFile(path.join(sessionPath, SESSION_CONFIG_FILENAME), 'utf8')
      ) as Record<string, unknown>;
      const configuredTaskId = toTrimmedString(sessionConfig.taskId);
      if (configuredTaskId) {
        return tasks.find(task => task.id === configuredTaskId) ?? null;
      }
    } catch {
      // Historical sessions may not have a durable current-task binding.
    }
    // Session ids are not task ids. Long-lived native sessions may legitimately be reused by
    // several task objectives, so mutating the first match would make lifecycle events from one
    // task rename, pause, complete, or cancel another task. Only the session's explicit durable
    // taskId may disambiguate ownership; otherwise callers must provide a task-scoped path.
    return null;
  }

  async resolveTaskParticipantEmails(
    task: Task,
    cache?: Map<string, { task: Task; config: Record<string, unknown> | null }>
  ): Promise<string[]> {
    return (await this.resolveTaskAudience(task, cache, true)).participantEmails;
  }

  /** Resolve an exact, bounded ancestry; never use the viewing user as the requester. */
  async resolveTaskAudience(
    task: Task,
    cache = new Map<string, { task: Task; config: Record<string, unknown> | null }>(),
    // Only read projections include live subscriptions. Delegation persists the explicit audience.
    includeSquads = false
  ): Promise<{ requesterEmail?: string; participantEmails: string[] }> {
    const participants = new Set<string>();
    const visited = new Set<string>();
    let current: Task | null = task;
    for (let depth = 0; current && depth < 32; depth += 1) {
      if (visited.has(current.id)) return { participantEmails: [] };
      visited.add(current.id);
      let cached = cache.get(current.id);
      if (!cached) {
        cached = { task: current, config: await this.readChatSessionConfigForTask(current) };
        cache.set(current.id, cached);
      }
      const config = cached.config;
      if (includeSquads && config?.squadCreationScope) {
        const squad = await desktopTeamExtension()?.loadCurrentSquadRoster({
          userDataPath: this.storageManager.userDataPath,
          sessionId: getTaskChatSessionId(current) ?? '', sessionConfig: config,
        });
        for (const email of squad ?? []) participants.add(email);
      }
      for (const email of normalizeNotificationRecipientEmails(config?.participantEmails)) participants.add(email);
      if (!current.parentTaskId) {
        const requester = toTrimmedString(current.requestedByEmail)?.toLowerCase() ??
          toTrimmedString(config?.requestedByEmail)?.toLowerCase() ??
          toTrimmedString(asRecord(config?.remoteAuth)?.userEmail)?.toLowerCase();
        if (requester) participants.add(requester);
        return { requesterEmail: requester, participantEmails: [...participants] };
      }
      current = cache.get(current.parentTaskId)?.task ?? await this.getTaskForLifecycle(current.parentTaskId);
    }
    // Missing/cyclic ancestry cannot implicitly select the current viewer or device owner.
    return { participantEmails: [] };
  }

  private async readChatSessionConfigForTask(task: Task): Promise<Record<string, unknown> | null> {
    const sessionId = getTaskChatSessionId(task);
    const employeeId = getTaskDefinitionEmployeeId(task);
    if (!sessionId || !employeeId) {
      return null;
    }
    try {
      const sessionPath = getAgentSessionPath(this.storageManager, employeeId, sessionId, { ensureDirectory: false });
      const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
      const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf-8')) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private async enrichChatSessionTaskFromSessionConfig(task: Task): Promise<Task> {
    const sessionConfig = await this.readChatSessionConfigForTask(task);
    const remoteAuth = asRecord(sessionConfig?.remoteAuth);
    const title = toTrimmedString(sessionConfig?.title);
    const requestedByEmail = toTrimmedString(remoteAuth?.userEmail)?.toLowerCase();
    const taskRecord = task as Record<string, unknown>;
    const currentName = toTrimmedString(task.name);
    const currentRequestedByEmail =
      toTrimmedString(taskRecord.requestedByEmail)?.toLowerCase() ??
      toTrimmedString(taskRecord.requestedBy)?.toLowerCase();
    const isGenericChatTaskName =
      !currentName ||
      currentName.toLowerCase() === 'untitled task' ||
      currentName.toLowerCase().startsWith('chat with ');
    // Titles and message previews arrive through syncChatSessionTaskMetadata callbacks.
    // Listing legacy tasks must not reconstruct missing metadata from chat history.
    const nextName =
      title && isGenericChatTaskName && !title.toLowerCase().startsWith('chat with ')
        ? title
        : task.name;
    const nextDescription = task.description;
    const shouldSetRequester = requestedByEmail && !currentRequestedByEmail;

    if (nextName === task.name && nextDescription === task.description && !shouldSetRequester) {
      return task;
    }

    const nextTask = {
      ...task,
      name: nextName,
      description: nextDescription,
      ...(shouldSetRequester ? { requestedByEmail } : {}),
      updatedAt: new Date().toISOString(),
    } as Task;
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
    const resolutionNote = toTrimmedString(updates.resolutionNote);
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
    const nextName = title && (isGenericChatTaskName ||
      updates.renameChatTask === true &&
      task.source === 'chat-session') ? title : task.name;
    const nextDescription =
      latestUpdate && isGenericChatTaskDescription ? latestUpdate : task.description;
    const nextRequestedByEmail =
      requestedByEmail && !currentRequestedByEmail
        ? requestedByEmail
        : currentRequestedByEmail;
    const nextStatus = updates.status ?? task.status;
    const nextWaitingReason =
      nextStatus === 'paused'
        ? (toTrimmedString(updates.waitingReason) ?? toTrimmedString(task.waitingReason))
        : undefined;
    const nextResolution =
      nextStatus === 'completed'
        ? (updates.resolution ?? task.resolution ?? 'completed')
        : undefined;
    const nextResolutionNote =
      nextStatus === 'completed'
        ? (resolutionNote ?? toTrimmedString(task.resolutionNote))
        : undefined;
    if (
      nextName === task.name &&
      nextDescription === task.description &&
      nextRequestedByEmail === currentRequestedByEmail &&
      nextStatus === task.status &&
      nextWaitingReason === toTrimmedString(task.waitingReason) &&
      nextResolution === task.resolution &&
      nextResolutionNote === toTrimmedString(task.resolutionNote)
    ) {
      return task;
    }

    const nextTask: Task = {
      ...task,
      name: nextName,
      description: nextDescription,
      ...(nextRequestedByEmail ? { requestedByEmail: nextRequestedByEmail } : {}),
      status: nextStatus,
      waitingReason: nextWaitingReason,
      resolution: nextResolution,
      resolutionNote: nextResolutionNote,
      updatedAt: new Date().toISOString(),
    } as Task;
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(task.id), nextTask);
    this.clearTaskListCache();
    await this.recordTaskLifecycle(nextTask, task.status);
    return nextTask;
  }

  async reconcileChatSessionTaskTodos(
    sessionId: string,
    employeeId: string,
    run?: { taskId: string; finalReply: boolean }
  ): Promise<Task | null> {
    const task = await this.resolveTaskBySessionId(sessionId);
    if (!task || (run && task.id !== run.taskId) || getTaskDefinitionEmployeeId(task) !== employeeId) return null;
    return this.reconcileTaskTodos(task, sessionId, employeeId, run?.finalReply);
  }

  private async reconcileTaskTodos(task: Task, sessionId: string, employeeId: string, finalReply = false): Promise<Task | null> {
    try {
      // Re-read the definition to preserve the current task and chat ownership.
      const current = await this.getTaskForLifecycle(task.id);
      if (!current || getTaskDefinitionEmployeeId(current) !== employeeId ||
          getTaskChatSessionId(current) !== sessionId) return null;
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId, employeeId });
      const allowEmptyChecklist = current.delegatedExecution?.role === 'employee' &&
        (finalReply || current.status === 'ready_for_review');
      const raw = await fs.promises.readFile(path.join(sessionPath, 'todo-list.json'), 'utf8')
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT' && allowEmptyChecklist) return '[]';
          throw error;
        });
      const items = taskTodoItems(JSON.parse(raw));
      if (!items) return null;
      const updates = taskTodoReviewUpdate(current, items, allowEmptyChecklist);
      return updates ? await this.updateTask(current.id, updates, undefined, { preserveCompleted: true }) : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[TaskService] Failed to reconcile completed task todos:', error);
      }
      return null;
    }
  }

  async applyChatSessionTaskLifecycleEvent(
    sessionId: string,
    event: ChatSessionTaskLifecycleEvent,
    latestUpdate?: string | null
  ): Promise<Task | null> {
    switch (event) {
      case 'user_message': {
        const currentTask = await this.resolveTaskBySessionId(sessionId);
        if (currentTask?.status === 'completed' || currentTask?.status === 'ready_for_review' || currentTask?.status === 'paused') {
          // A chat follow-up is not a task lifecycle transition. Completed work must remain
          // terminal or paused until explicit continuation reopens it; otherwise queued
          // coordination messages revive quota-bearing task runs before their dependency clears.
          return this.syncChatSessionTaskMetadata(sessionId, { latestUpdate });
        }
        return this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate,
          status: 'active',
          resolution: null,
          resolutionNote: null,
        });
      }
      case 'session_resumed':
      case 'approval_requested':
        return this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate,
          status: 'active',
          waitingReason: null,
          resolution: null,
          resolutionNote: null,
        });
      case 'todo_added': {
        return this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate, status: 'active', waitingReason: null, resolution: null, resolutionNote: null,
        });
      }
      case 'request_clarification':
        return this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate,
          status: 'paused',
          waitingReason: latestUpdate ?? 'The agent needs user input before continuing.',
          resolution: null,
          resolutionNote: null,
        });
      case 'respond_to_user': {
        // A reply delivers text. Only the task's completed checklist closes its work.
        const task = await this.syncChatSessionTaskMetadata(sessionId, { latestUpdate });
        const employeeId = task && getTaskDefinitionEmployeeId(task);
        return task && employeeId
          ? (await this.reconcileTaskTodos(task, sessionId, employeeId)) ?? task
          : task;
      }
      case 'session_stopped': {
        const currentTask = await this.resolveTaskBySessionId(sessionId);
        // Stop suspends unfinished work; cancellation is an explicit task action.
        // Teardown must preserve both an existing pause and an audited terminal result.
        if (currentTask?.status === 'paused' || currentTask?.status === 'ready_for_review' || currentTask?.status === 'completed') {
          return currentTask;
        }
        return this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate,
          status: 'paused',
          waitingReason: latestUpdate ?? 'Session stopped by user before completion.',
          resolution: null,
          resolutionNote: null,
        });
      }
    }
  }

  async resolveTaskByTicketId(ticketId: string): Promise<Task | null> {
    const normalizedTicketId = toTrimmedString(ticketId)?.toUpperCase();
    if (!normalizedTicketId) {
      return null;
    }
    const localTasks = await this.listLocalTasks();
    const matches = localTasks.filter(task =>
      getTaskTicketId(task)?.toUpperCase() === normalizedTicketId ||
      hasPreviousTaskTicketId(task, normalizedTicketId));
    const matchingTaskIds = new Set(matches.map(task => task.id));
    if (matchingTaskIds.size > 1) {
      throw new Error(`Ambiguous task reference "${ticketId}". Use the exact task UUID: ${[...matchingTaskIds].sort().join(', ')}`);
    }
    return matches[0] ?? null;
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

  private attachDelegatedRepairMonitor(task: Task): Task {
    if (!isDelegatedRepairTask(task)) {
      return task;
    }
    const taskRecord = task as Record<string, unknown>;
    const sessionId =
      toTrimmedString(taskRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
    if (!sessionId) {
      return task;
    }
    const repairMonitor = buildDelegatedRepairMonitorSnapshot({
      task,
      sessionId,
      getMetrics: () => this.computerMetricsService.getMetrics(),
    });
    return {
      ...task,
      repairMonitor,
      repairMonitorSummary: repairMonitor.summary,
    } as Task;
  }
  private async attachLatestRun(task: Task, includeExecution = true): Promise<Task> {
    if (!this.shouldAttachLatestRun(task)) {
      return this.attachDelegatedRepairMonitor(await this.attachSessionTodoSummary(task));
    }
    const runs = await this.listTaskRunsForCanonicalTaskId(task.id).catch(() => []);
    const latestRun = runs[0];
    if (!latestRun) {
      return this.attachDelegatedRepairMonitor(await this.attachSessionTodoSummary(task));
    }
    // Task run records are the durable source of truth. Do not infer a new
    // running state by synchronously reopening the associated chat timeline:
    // task list requests are frequent and a long session can contain dozens of
    // chunks, which previously blocked the Electron main event loop.
    const effectiveLatestRun = getTaskAwareLatestRun(task, latestRun as TaskRunDetail);
    const latestRunRecord = effectiveLatestRun as Record<string, unknown>;
    const latestRunSessionId = getLatestRunSessionId(effectiveLatestRun);
    const latestRunFinalResponse = didTaskRunReceiveFinalResponse(effectiveLatestRun);
    const latestRunText = getTaskRunResultText(effectiveLatestRun);
    const attached = await this.attachSessionTodoSummary(
      {
        ...task,
        latestRun: effectiveLatestRun,
        latestRunId: effectiveLatestRun.id,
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
      } as Task,
      getTaskRunEmployeeId(effectiveLatestRun)
    );
    return includeExecution
      ? (await this.attachExecutionStates([this.attachDelegatedRepairMonitor(attached)]))[0]
      : this.attachDelegatedRepairMonitor(attached);
  }

  private async attachFastRunState(task: Task, includeExecution = true): Promise<Task> {
    if (!this.shouldAttachFastRunState(task)) {
      return task;
    }
    const runs = await this.listTaskRunsForCanonicalTaskId(task.id).catch(() => []);
    const latestRun = runs[0];
    if (!latestRun) {
      return this.attachDelegatedRepairMonitor(await this.attachSessionTodoSummary(task));
    }
    // Keep the fast list path independent of chat timeline hydration. Todo progress is a small,
    // task-visible session projection and must be refreshed while the durable run is active;
    // otherwise the Tasks page freezes forever at the launch-time todo count.
    const effectiveLatestRun = getTaskAwareLatestRun(task, latestRun as TaskRunDetail);
    const latestRunSessionId = getLatestRunSessionId(effectiveLatestRun);
    const latestRunFinalResponse = didTaskRunReceiveFinalResponse(effectiveLatestRun);
    const latestRunText = getTaskRunResultText(effectiveLatestRun);
    const latestRunRecord = effectiveLatestRun as Record<string, unknown>;
    const attached = {
      ...task,
      latestRunId: effectiveLatestRun.id,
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
    const hydrated = this.attachDelegatedRepairMonitor(
      await this.attachSessionTodoSummary(attached, getTaskRunEmployeeId(effectiveLatestRun))
    );
    return includeExecution ? (await this.attachExecutionStates([hydrated]))[0] : hydrated;
  }

  private async attachExecutionStates(tasks: Task[]): Promise<Task[]> {
    const runIds = Array.from(
      new Set(
        tasks
          .map(task => task.latestRunId)
          .filter((id): id is string => typeof id === 'string' && Boolean(id))
      )
    );
    const evidence = new Map<string, DurableTaskExecutionEvidence>();
    const runtime = new DurableTaskRuntimeStore(this.storageManager);
    for (let start = 0; start < runIds.length; start += 100) {
      const rows = await runtime.getExecutionRuns(runIds.slice(start, start + 100)).catch(() => []);
      for (const row of rows) evidence.set(row.run.id, row);
    }
    return tasks.map(task =>
      task.latestRunId
        ? { ...task, latestRunExecution: projectTaskExecution(task, evidence.get(task.latestRunId)) }
        : task
    );
  }

  /** Only an authorized output page: scalar run identity + execution, without detail hydration. */
  async projectTaskPageExecution(tasks: Task[]): Promise<Task[]> {
    const runtime = new DurableTaskRuntimeStore(this.storageManager);
    const runs = new Map<string, TaskRunDetail>();
    for (let start = 0; start < tasks.length; start += 100) {
      const rows = await runtime
        .getLatestRunSummaries(tasks.slice(start, start + 100).map(task => task.id))
        .catch(() => []);
      for (const run of rows) runs.set(run.taskId, run);
    }
    return this.attachExecutionStates(
      tasks.map(task => {
        const run = runs.get(task.id);
        if (!run) return task;
        const effectiveRun = getTaskAwareLatestRun(task, run);
        const sessionId = getLatestRunSessionId(effectiveRun);
        return {
          ...task,
          latestRunId: effectiveRun.id,
          latestRunStatus: effectiveRun.status,
          latestRunStartedAt: effectiveRun.startedAt,
          ...(sessionId ? { latestRunChatSessionId: sessionId } : {}),
        };
      })
    );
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
          results[index] = await this.attachFastRunState(tasks[index], false);
          if ((results[index] as Record<string, unknown>).latestRunStatus) {
            tasksWithRuns += 1;
          }
          const taskFinishedAt =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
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

  private async attachSessionTodoSummary(task: Task, runEmployeeId?: string): Promise<Task> {
    const taskRecord = task as Record<string, unknown>;
    const sessionId =
      toTrimmedString(taskRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
    if (!sessionId) {
      return task;
    }
    const sessionPath = resolveSessionPath(this.storageManager, {
      sessionId,
      employeeId: runEmployeeId ?? getTaskDefinitionEmployeeId(task),
    });
    const todoSummary = await readTodoSummaryForSessionPath(sessionPath);
    if (!todoSummary) {
      return task;
    }
    return {
      ...task,
      todoSummary,
    } as Task;
  }

  private async attachSessionTodoSummaries(tasks: Task[]): Promise<Task[]> {
    // Keep disk reads serial on the lightweight list path, while yielding the main event loop.
    const results: Task[] = [];
    for (const task of tasks) {
      results.push(this.attachDelegatedRepairMonitor(await this.attachSessionTodoSummary(task)));
    }
    return results;
  }

  private omitAmbiguousSharedSessionTodoSummaries(tasks: Task[]): Task[] {
    const sessionUseCount = new Map<string, number>();
    for (const task of tasks) {
      const taskRecord = task as Record<string, unknown>;
      const sessionId =
        toTrimmedString(taskRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
      if (!sessionId) continue;
      sessionUseCount.set(sessionId, (sessionUseCount.get(sessionId) ?? 0) + 1);
    }

    return tasks.map(task => {
      const taskRecord = task as Record<string, unknown>;
      const sessionId =
        toTrimmedString(taskRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
      if (!sessionId || (sessionUseCount.get(sessionId) ?? 0) <= 1 || !taskRecord.todoSummary) {
        return task;
      }

      // Todos are stored at session scope. When several tasks reuse one native
      // Codex/chat session, the file contains work accumulated across every
      // objective and cannot truthfully represent any individual task.
      const { todoSummary: _ambiguousTodoSummary, ...withoutTodoSummary } = taskRecord;
      return withoutTodoSummary as Task;
    });
  }

  async runTaskTruthReconciliationMaintenance(options?: { limit?: number }): Promise<{
    processed: number;
    reconciled: number;
    completed: boolean;
  }> {
    const limit = Math.max(
      1,
      Math.min(options?.limit ?? TASK_TRUTH_RECONCILIATION_BATCH_SIZE, 100)
    );
    const checkpoint =
      (await this.storageManager.get<{
        version?: number;
        legacyLastKey?: string;
        legacyProcessed?: number;
        legacyCompletedAt?: string;
        runtimeLastKey?: string;
        runtimeProcessed?: number;
        lastTaskKey?: string;
        managedLastTaskId?: string;
        managedProcessed?: number;
        processed?: number;
        reconciled?: number;
        runtimePrunedAt?: string;
        completedAt?: string;
      }>(TASK_MAINTENANCE_DATABASE, TASK_TRUTH_RECONCILIATION_KEY)) ?? {};
    if (checkpoint.version === TASK_TRUTH_RECONCILIATION_VERSION && checkpoint.completedAt) {
      return { processed: 0, reconciled: 0, completed: true };
    }

    const persistCheckpoint = async (updates: Record<string, unknown>): Promise<void> => {
      await this.storageManager.put(TASK_MAINTENANCE_DATABASE, TASK_TRUTH_RECONCILIATION_KEY, {
        ...checkpoint,
        version: TASK_TRUTH_RECONCILIATION_VERSION,
        ...updates,
        updatedAt: new Date().toISOString(),
      });
    };

    // Maintenance phases are deliberately advanced one bounded batch per invocation. Keeping
    // migration and pruning outside the task-reconciliation batch would otherwise let a single
    // minute-timer callback perform an unbounded number of storage mutations before yielding.
    if (!checkpoint.legacyCompletedAt) {
      {
        const legacyKeys = (await this.storageManager.list(TASK_DATABASE))
          .filter(
            key => !key.startsWith(TASK_KEY_PREFIX) && !key.startsWith('on-complete:') && !key.startsWith(TASK_COUNTER_KEY_PREFIX)
          )
          .filter(key => key > (checkpoint.legacyLastKey ?? ''))
          .sort();
        const legacyBatch = legacyKeys.slice(0, limit);
        let changed = false;
        for (let index = 0; index < legacyBatch.length; index += 1) {
          const key = legacyBatch[index];
          changed = (await this.migrateLegacyBareTaskKey(key)) || changed;
          await persistCheckpoint({
            legacyLastKey: key,
            legacyProcessed: (checkpoint.legacyProcessed ?? 0) + index + 1,
          });
        }
        const legacyCompleted =
          legacyBatch.length < limit || legacyBatch.length === legacyKeys.length;
        const legacyCompletedAt = legacyCompleted ? new Date().toISOString() : undefined;
        await persistCheckpoint({
          legacyLastKey: legacyBatch.at(-1) ?? checkpoint.legacyLastKey,
          legacyProcessed: (checkpoint.legacyProcessed ?? 0) + legacyBatch.length,
          ...(legacyCompletedAt ? { legacyCompletedAt } : {}),
        });
        if (changed) this.clearTaskListCache();
        if (legacyBatch.length > 0) {
          return { processed: 0, reconciled: 0, completed: false };
        }
        checkpoint.legacyCompletedAt = legacyCompletedAt;
      }
    }

    const entries = (await this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX)).sort(
      ([left], [right]) => left.localeCompare(right)
    );
    const retainedLocalTaskIds = new Set(entries.map(([, task]) => task.id));
    const dedupedSystemTaskIds = new Set(
      this.filterDuplicateSystemTasks(entries.map(([, task]) => normalizeTask(task))).map(
        task => task.id
      )
    );
    const startAfter = checkpoint.lastTaskKey ?? '';
    const batch = entries.filter(([key]) => key > startAfter).slice(0, limit);
    let reconciled = 0;
    let lastTaskKey = startAfter;
    for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
      const [key, rawTask] = batch[batchIndex];
      lastTaskKey = key;
      const task = normalizeTask(rawTask);
      if (
        isTaskExpired(task) ||
        !retainedLocalTaskIds.has(task.id) ||
        !dedupedSystemTaskIds.has(task.id)
      ) {
        await this.deleteLocalTaskAndRuns(task.id);
      } else if (task !== rawTask) {
        await this.storageManager.put(TASK_DATABASE, key, task);
      }
      if (
        !isTaskExpired(task) &&
        retainedLocalTaskIds.has(task.id) &&
        dedupedSystemTaskIds.has(task.id)
      ) {
        const runs = await this.listTaskRunsForCanonicalTaskId(task.id).catch(() => []);
        for (const candidate of runs) {
          const run = candidate as TaskRunDetail;
          const terminalFailure = getFailedTerminalTaskRun(run);
          if (!terminalFailure) {
            continue;
          }
          await this.recordTaskRun(task.id, {
            ...run,
            status: 'failed',
            finishedAt: terminalFailure.finishedAt,
            summary: `Task "${task.name || task.id}" ended with a failed workflow node.`,
            errorDetails: terminalFailure.errorDetails,
          });
          reconciled += 1;
        }
      }
      if (
        !isTaskExpired(task) &&
        retainedLocalTaskIds.has(task.id) &&
        dedupedSystemTaskIds.has(task.id) &&
        task.status === 'active'
      ) {
      }
      await this.storageManager.put(TASK_MAINTENANCE_DATABASE, TASK_TRUTH_RECONCILIATION_KEY, {
        version: TASK_TRUTH_RECONCILIATION_VERSION,
        lastTaskKey,
        processed: (checkpoint.processed ?? 0) + batchIndex + 1,
        reconciled: (checkpoint.reconciled ?? 0) + reconciled,
        runtimePrunedAt: checkpoint.runtimePrunedAt,
        updatedAt: new Date().toISOString(),
      });
    }

    const localCompleted = batch.length < limit || lastTaskKey === entries[entries.length - 1]?.[0];
    await this.storageManager.put(TASK_MAINTENANCE_DATABASE, TASK_TRUTH_RECONCILIATION_KEY, {
      version: TASK_TRUTH_RECONCILIATION_VERSION,
      lastTaskKey,
      processed: (checkpoint.processed ?? 0) + batch.length,
      reconciled: (checkpoint.reconciled ?? 0) + reconciled,
      runtimePrunedAt: checkpoint.runtimePrunedAt,
      updatedAt: new Date().toISOString(),
    });
    if (!localCompleted || batch.length > 0) {
      if (reconciled > 0) this.clearTaskListCache();
      return { processed: batch.length, reconciled, completed: false };
    }

    await persistCheckpoint({ completedAt: new Date().toISOString() });
    if (reconciled > 0) this.clearTaskListCache();
    return { processed: 0, reconciled, completed: true };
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

  private filterDuplicateSystemTasks(tasks: Task[]): Task[] {
    const byKey = new Map<string, Task>();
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
        byKey.set(systemTaskKey, task);
      }
    }

    return [...passthrough, ...Array.from(byKey.values())];
  }

  private async deleteLocalTaskAndRuns(taskId: string): Promise<void> {
    await this.storageManager.delete(TASK_DATABASE, this.getTaskKey(taskId));
    const runsDb = this.getRunsDatabase(taskId);
    const runKeys = await this.storageManager.list(runsDb, RUN_KEY_PREFIX);
    await Promise.all(runKeys.map(key => this.storageManager.delete(runsDb, key)));
  }
  async listTaskBoardCandidates(): Promise<Task[]> {
    const tasks = (await this.storageManager.readTaskBoard<Task>()).filter(task => !isTaskExpired(task));
    return this.filterDuplicateSystemTasks(tasks.map(task => normalizeTask(normalizeLegacyTaskKind(task))));
  }

  /** Hydrate at most one authorized page; never read run history or write during a board read. */
  async hydrateTaskBoardPage(page: Task[]): Promise<Task[]> {
    const local = await this.storageManager.readTaskBoard<Task>(page.map(task => task.id));
    const byId = new Map(local.map(task => [task.id, task]));
    const hydrated = page.flatMap(candidate => {
      const stored = byId.get(candidate.id);
      if (!stored || isTaskExpired(stored)) return [];
      const admission = migrateAndValidatePersistedTaskDefinition(stored);
      return [normalizeTask(admission.accepted ? admission.task : {
        ...stored, status: 'paused', nextRunAt: undefined, taskDefinitionRejection: admission.rejection,
      } as Task)];
    });
    const result: Task[] = [];
    const participantCache = new Map<string, { task: Task; config: Record<string, unknown> | null }>();
    for (const task of hydrated) {
      result.push({ ...task, participantEmails: await this.resolveTaskParticipantEmails(task, participantCache) });
    }
    return result;
  }

  async listTasks(options?: ListTasksOptions): Promise<Task[]> {
    const tasks = await this.listTasksWithRunState(options);
    // Lease/pause evidence is ephemeral. Refresh even when definition/run summaries are cached.
    return options?.includeLatestRuns !== false || options?.includeFastRunState === true
      ? this.attachExecutionStates(tasks)
      : tasks;
  }

  private async listTasksWithRunState(options?: ListTasksOptions): Promise<Task[]> {
    const cacheKey = this.buildListTasksCacheKey(options);
    const cached = this.taskListCache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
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
    appendTaskServiceDebugLog('list_tasks.compute.start', {
      includeLatestRuns: options?.includeLatestRuns !== false,
      includeFastRunState: options?.includeFastRunState === true,
    });
    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'list_local_task_keys' });
    const localTaskEntries = await this.storageManager.entries<Task>(
      TASK_DATABASE,
      TASK_KEY_PREFIX
    );
    const keys = localTaskEntries.map(([key]) => key);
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
    // Persist legacy upgrades gradually. Rewriting a large catalogue in one scheduler pass causes
    // an avoidable SQLite/KV write burst during startup; execution still migrates its exact task
    // synchronously before launch.
    let migrationWriteBudget = 10;
    const localTaskReads: Array<{ task: Task | null; expiredTaskId: string | null }> = [];
    for (let start = 0; start < localTaskEntries.length; start += 16) {
      localTaskReads.push(
        ...(await Promise.all(
          localTaskEntries.slice(start, start + 16).map(async ([key, task]) => {
            // Retire the removed built-in schedule while retaining its chat and run history.
            // Match the code-owned identity, never a user task's display name.
            if (isDeviceMaintenanceTask(task) ||
                getTaskDefinitionEmployeeId(task) === 'myra-personalization') {
              await this.storageManager.delete(TASK_DATABASE, key);
              return { task: null, expiredTaskId: null as string | null };
            }
            const admission = migrateAndValidatePersistedTaskDefinition(task);
            if (!admission.accepted) {
              appendTaskServiceDebugLog('task_definition.rejected', {
                key,
                rejection: admission.rejection,
              });
              const rejectedRecord = asRecord(task);
              const rejectedTaskId = toTrimmedString(rejectedRecord?.id);
              return {
                task: rejectedTaskId
                  ? ({
                      ...rejectedRecord,
                      id: rejectedTaskId,
                      status: 'paused',
                      nextRunAt: null,
                      taskDefinitionRejection: admission.rejection,
                    } as unknown as Task)
                  : null,
                expiredTaskId: null as string | null,
              };
            }
            const normalizedTask = admission.task;
            if (admission.migrated && migrationWriteBudget > 0) {
              migrationWriteBudget -= 1;
              await this.storageManager.put(TASK_DATABASE, key, normalizedTask);
            }
            if (isTaskExpired(normalizedTask, now)) {
              return { task: null, expiredTaskId: normalizedTask.id };
            }
            const enrichedTask =
              options?.includeSessionMetadata !== false &&
              getTaskChatSessionId(normalizedTask) &&
              asRecord(normalizedTask)?.source === 'chat-session'
                ? await this.enrichChatSessionTaskFromSessionConfig(normalizedTask)
                : normalizedTask;
            return { task: enrichedTask, expiredTaskId: null as string | null };
          })
        ))
      );
    }
    const localTasksLoadedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'load_local_tasks',
      elapsedMs: Math.round(localTasksLoadedAt - listedKeysAt),
    });
    const expiredTaskIds = localTaskReads
      .map(entry => entry.expiredTaskId)
      .filter((taskId): taskId is string => typeof taskId === 'string' && taskId.length > 0);
    const expiredTasksDeletedAt =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tasks = localTaskReads
      .map(entry => entry.task)
      .filter((task): task is Task => task !== null)
      .map(normalizeTask);
    const scopedLocalTasks = tasks;

    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'prune_duplicate_system_tasks' });
    const dedupedSystemTasks = this.filterDuplicateSystemTasks(scopedLocalTasks);
    const dedupedSystemTasksAt =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    appendTaskServiceDebugLog('list_tasks.phase.end', {
      phase: 'prune_duplicate_system_tasks',
      taskCount: dedupedSystemTasks.length,
      elapsedMs: Math.round(dedupedSystemTasksAt - expiredTasksDeletedAt),
    });
    const deduped = [...new Map(dedupedSystemTasks.map(task => [task.id, task])).values()];
    if (deduped.some(task => isDelegatedRepairTask(task))) {
      this.refreshDelegatedRepairProviderQuota();
    }
    const dedupedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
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
      ? await Promise.all(deduped.map(task => this.attachLatestRun(task, false)))
      : includeFastRunState
        ? await this.attachFastRunStates(deduped)
        : options?.includeSessionMetadata === false
          ? deduped
          : await this.attachSessionTodoSummaries(deduped);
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
        keyCount: keys.length,
        localTaskCount: tasks.length,
        scopedLocalTaskCount: scopedLocalTasks.length,
        expiredTaskCount: expiredTaskIds.length,
        finalTaskCount: deduped.length,
        totalMs: Math.round(completedAt - startedAt),
        listKeysMs: Math.round(listedKeysAt - startedAt),
        localReadsMs: Math.round(localTasksLoadedAt - listedKeysAt),
        expiredDeletesMs: Math.round(expiredTasksDeletedAt - localTasksLoadedAt),
        systemDedupMs: Math.round(dedupedSystemTasksAt - expiredTasksDeletedAt),
        orphanRuntimePruneMs: Math.round(enrichedAt - dedupedAt),
        latestRunMs: Math.round(completedAt - enrichedAt),
      });
    }
    const unambiguous = this.omitAmbiguousSharedSessionTodoSummaries(enriched);
    // Repair missed completion events for historical chats as their progress is loaded.
    // Keep scheduler-only reads free of session IO and bound writes per refresh.
    let reviewUpdateBudget = 10;
    for (let index = 0; index < unambiguous.length && reviewUpdateBudget > 0; index += 1) {
      const task = unambiguous[index];
      const summary = asRecord((task as Record<string, unknown>).todoSummary);
      const sessionId = getTaskChatSessionId(task);
      const employeeId = getTaskDefinitionEmployeeId(task);
      if (task.status === 'completed' || !sessionId || !employeeId || !summary ||
          !summary.total || (!summary.allResolved && summary.completed !== summary.total && task.status !== 'ready_for_review')) continue;
      const reconciled = await this.reconcileTaskTodos(task, sessionId, employeeId);
      if (reconciled) {
        reviewUpdateBudget -= 1;
        unambiguous[index] = { ...task, ...reconciled };
      }
    }
    return this.attachResolvedProjectReferences(this.sortTasks(unambiguous));
  }

  private attachResolvedProjectReferences(tasks: Task[]): Task[] {
    // Resolve parent references only among tasks owned by the same employee.
    const catalogues = new Map<string | undefined, Task[]>();
    for (const task of tasks) {
      const scope = getTaskDefinitionEmployeeId(task);
      const catalogue = catalogues.get(scope) ?? [];
      catalogue.push(task);
      catalogues.set(scope, catalogue);
    }
    const resolvers = new Map(
      [...catalogues].map(([scope, catalogue]) => [scope, createTaskParentResolver(catalogue)])
    );
    return tasks.map(task =>
      resolvers.get(getTaskDefinitionEmployeeId(task))!.project(task)
    );
  }

  private async attachResolvedProjectReference(task: Task): Promise<Task> {
    const employeeId = getTaskDefinitionEmployeeId(task);
    const catalogue = await this.listTasks({
      includeLatestRuns: false,
      includeSessionMetadata: false,
    });
    const scopedCatalogue = catalogue.filter(
      candidate => getTaskDefinitionEmployeeId(candidate) === employeeId
    );
    const resolver = createTaskParentResolver(
      scopedCatalogue.some(candidate => candidate.id === task.id)
        ? scopedCatalogue
        : [...scopedCatalogue, task]
    );
    return resolver.project(task);
  }

  async getTask(taskId: string): Promise<Task | null> {
    const task = await this.getTaskForExecution(taskId);
    if (!task) return null;

    const hydrated = await this.attachLatestRun(task);
    const resolved = await this.attachResolvedProjectReference(hydrated);
    if (!(resolved as Record<string, unknown>).todoSummary) {
      return resolved;
    }

    // A detail read must enforce the same provenance boundary as list reads. Session todos are
    // not task-owned when a native/chat session was reused for multiple objectives, so loading a
    // single task must not reintroduce the ambiguous aggregate that the board intentionally omits.
    const ownershipIndex = await this.listTasks({
      includeLatestRuns: false,
      includeSessionMetadata: false,
    });
    const currentSessionId =
      toTrimmedString((resolved as Record<string, unknown>).latestRunChatSessionId) ??
      getTaskChatSessionId(resolved);
    if (!currentSessionId) {
      return resolved;
    }
    const sharedCount = ownershipIndex.reduce((count, candidate) => {
      const candidateRecord = candidate as Record<string, unknown>;
      const candidateSessionId =
        toTrimmedString(candidateRecord.latestRunChatSessionId) ?? getTaskChatSessionId(candidate);
      return count + (candidateSessionId === currentSessionId ? 1 : 0);
    }, 0);
    if (sharedCount <= 1) {
      return resolved;
    }
    const { todoSummary: _ambiguousTodoSummary, ...withoutTodoSummary } = resolved as Record<
      string,
      unknown
    >;
    return withoutTodoSummary as Task;
  }

  async recordDelegatedAcceptanceEvidence(task: Task, evidence: unknown, runId?: string, sessionId?: string): Promise<void> {
    await recordAcceptanceEvidence(this.storageManager, task, evidence, runId, sessionId);
  }

  async attachCanonicalProgress(
    tasks: Task[],
    evidenceRun?: { id: string; chatSessionId?: string },
    boardCandidates?: readonly Task[]
  ): Promise<Task[]> {
    let boardTodoTaskIds: Set<string> | undefined;
    if (boardCandidates) {
      const owners = new Map<string, string | null>();
      for (const candidate of boardCandidates) {
        const sessionId = candidate.chatSessionId?.trim();
        if (!sessionId) continue;
        owners.set(sessionId, owners.has(sessionId) ? null : candidate.id);
      }
      boardTodoTaskIds = new Set(tasks.filter(task => {
        const sessionId = task.chatSessionId?.trim();
        if (!sessionId || owners.get(sessionId) !== task.id) return false;
        const target = task.chatTarget;
        return !target || (target.sessionId === sessionId && target.employeeId === getTaskDefinitionEmployeeId(task));
      }).map(task => task.id));
    }
    return attachCanonicalProgress(this.storageManager, tasks,
      (sessionId, employeeId) => resolveSessionPath(this.storageManager, { sessionId, employeeId }),
      taskId => this.readLifecycleTask(taskId, boardTodoTaskIds !== undefined && evidenceRun === undefined),
      undefined, evidenceRun, boardTodoTaskIds);
  }
  getTaskForLifecycle(taskId: string): Promise<Task | null> {
    return this.readLifecycleTask(taskId);
  }

  private async readLifecycleTask(taskId: string, forDisplay = false): Promise<Task | null> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const local = await this.storageManager.get<Task>(
      TASK_DATABASE,
      this.getTaskKey(canonicalTaskId)
    );
    if (!local || isTaskExpired(local)) {
      return null;
    }
    const normalized = normalizeTask(synchronizeGeneratedChatTaskObjective(local));
    const { readTaskReassignment, readTaskReassignmentForDisplay } = await import('../devices/task-reassignment-state');
    const readReassignment = forDisplay ? readTaskReassignmentForDisplay : readTaskReassignment;
    const reassignment = readReassignment(this.storageManager.userDataPath, normalized.id);
    return reassignment ? { ...normalized, reassignment: {
      requestId: reassignment.requestId, status: reassignment.status, destination: reassignment.destination,
    } } : normalized;
  }
  async getTasksForCapacity(taskIds: string[]): Promise<Map<string, Task>> {
    if (taskIds.length > 500 || taskIds.some(id => typeof id !== 'string' || !id || id.length > 1024))
      throw new Error('Invalid task capacity selectors');
    const ids = [...new Set(taskIds)];
    if (!ids.length) return new Map();
    const page = await this.storageManager.queryTaskCapacity({ taskIds: ids });
    const result = new Map<string, Task>();
    for (const row of page.tasks) {
      const value = row.exact ?? row.alias;
      if (value === null) continue;
      let task: Task;
      try { task = JSON.parse(value); } catch { continue; }
      if (!task || typeof task !== 'object' || Array.isArray(task) || isTaskExpired(task)) continue;
      const admission = migrateAndValidatePersistedTaskDefinition(synchronizeGeneratedChatTaskObjective(task));
      if (admission.accepted) result.set(row.requestedId, normalizeTask(admission.task));
    }
    return result;
  }
  async getTaskForExecution(taskId: string): Promise<Task | null> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const local = await this.storageManager.get<Task>(
      TASK_DATABASE,
      this.getTaskKey(canonicalTaskId)
    );
    if (local) {
      if (isTaskExpired(local)) {
        return null;
      }
      const objectiveSynchronized = synchronizeGeneratedChatTaskObjective(local);
      const admission = migrateAndValidatePersistedTaskDefinition(objectiveSynchronized);
      if (!admission.accepted) {
        appendTaskServiceDebugLog('task_definition.execution_rejected', {
          taskId: canonicalTaskId,
          rejection: admission.rejection,
        });
        return null;
      }
      const ready = await this.provisionHourlyReportChat(admission.task);
      if (admission.migrated || objectiveSynchronized !== local ||
          ready.name !== admission.task.name || ready.chatSessionId !== admission.task.chatSessionId) {
        await this.storageManager.put(
          TASK_DATABASE,
          this.getTaskKey(canonicalTaskId),
          ready
        );
        this.clearTaskListCache();
      }
      const normalized = normalizeTask(ready);
      const { readTaskReassignment } = await import('../devices/task-reassignment-state');
      const reassignment = readTaskReassignment(this.storageManager.userDataPath, normalized.id);
      return reassignment ? { ...normalized, reassignment: {
        requestId: reassignment.requestId, status: reassignment.status, destination: reassignment.destination,
      } } : normalized;
    }
    return null;
  }

  /** Internal reassignment projection. The transfer journal owns execution fences;
   * this record makes every task board/list expose the same current chat owner. */
  async recordTaskReassignment(taskId: string, reassignment: NonNullable<Task['reassignment']> | null): Promise<void> {
    const task = await this.storageManager.get<Task>(TASK_DATABASE, this.getTaskKey(taskId));
    if (!task) throw new Error('Original reassigned task is unavailable');
    if (JSON.stringify(task.reassignment ?? null) === JSON.stringify(reassignment)) return;
    const { reassignment: _previous, ...rest } = task;
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(taskId), reassignment ? { ...rest, reassignment } : rest);
    this.clearTaskListCache();
  }

  /**
   * Resolve an authenticated employee task by its immutable, preallocated identity.
   *
   * The authenticated receiver reads the exact preallocated task identity from
   * its original device store for create, replay recovery, and lifecycle admission.
   */
  async getDelegatedTaskForExecution(taskId: string): Promise<Task | null> {
    const local = await this.storageManager.get<Task>(TASK_DATABASE, this.getTaskKey(taskId));
    if (!local || isTaskExpired(local)) {
      return null;
    }
    const objectiveSynchronized = synchronizeGeneratedChatTaskObjective(local);
    const admission = migrateAndValidatePersistedTaskDefinition(objectiveSynchronized);
    if (!admission.accepted) {
      appendTaskServiceDebugLog('delegated_task_definition.execution_rejected', {
        taskId,
        rejection: admission.rejection,
      });
      return null;
    }
    if (admission.migrated || objectiveSynchronized !== local) {
      await this.storageManager.put(TASK_DATABASE, this.getTaskKey(taskId), admission.task);
    }
    return normalizeTask(admission.task);
  }

  private createDefaultTrigger(): CreateTaskRequest['trigger'] {
    const now = new Date().toISOString();

    return [
      {
        type: 'time',
        frequency: 'once',
        startDate: now.slice(0, 10),
        timeOfDay: now.slice(11, 16),
        timezone: 'UTC',
        runOnNextAvailability: true,
      },
    ];
  }

  private createDefaultSequence(options: {
    employeeId: string;
    message?: string | null;
  }): CreateTaskRequest['sequence'] {
    const employeeId = toTrimmedString(options.employeeId);
    if (!employeeId || employeeId === 'root-agent')
      throw new Error('A persisted employee is required for the task sequence.');
    const nodeId = randomUUID();
    const message =
      toTrimmedString(options.message) ?? 'Describe the task that should be performed.';
    return {
      tool: {
        id: nodeId,
        type: 'call-tool',
        label: 'Create chat',
        description: 'Send a message to an agent',
        config: {
          toolId: TOOL_IDS.chat,
          employeeId,
          arguments: {
            action: 'send_message',
            message,
            create_session_id: '{{workflow.sessionId}}',
          },
          metadata: {
            [TASK_EXECUTION_METADATA_KEY]: { ...DEFAULT_TASK_EXECUTION_METADATA },
          },
        },
      },
    };
  }

  async createTask(
    payload: CreateTaskRequest,
    trustedIdentity?: {
      taskId: string;
      completionOf?: string;
      ticketId?: string;
      ticketNumber?: number;
      delegatedExecution?: NonNullable<Task['delegatedExecution']>;
      reassignmentOrigin?: { deviceId: string; employeeId: string; taskId: string; sessionId: string };
    },
    sourceParticipants?: { requesterEmail?: string; participantEmails: string[] },
    chatProject?: TaskChatProject,
    creationOrigin?: { employeeId: string; sessionId: string },
    policy?: AgentChatPolicy
  ): Promise<Task> {
    // Delegation and durable completion delivery allocate identities internally.
    // Public task payloads cannot select or overwrite an existing task record.
    const id = trustedIdentity?.taskId ?? randomUUID();
    if (
      trustedIdentity &&
      (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id) ||
        (await this.storageManager.get<Task>(TASK_DATABASE, this.getTaskKey(id))) !== null)
    ) {
      throw new Error('Delegated task identity is invalid or already exists');
    }
    const now = new Date().toISOString();
    const payloadRecord = payload as Record<string, unknown>;
    const icon = taskHeaderIcon(payloadRecord.icon);
    if (
      payloadRecord.kind !== undefined &&
      payloadRecord.kind !== 'task'
    ) {
      throw new Error('Invalid task kind');
    }
    const suppliedChatSessionId = toTrimmedString(payloadRecord.chatSessionId);
    const deferScheduledChat =
      (!trustedIdentity || Boolean(trustedIdentity.completionOf)) &&
      !chatProject &&
      payload.reportHandoffPolicy !== 'hourly_persistent_chat' &&
      (payload.sequence?.tool?.config?.toolId ?? TOOL_IDS.chat) === TOOL_IDS.chat &&
      payload.trigger?.some(trigger => trigger.type === 'time');
    const chatSessionId = suppliedChatSessionId ?? (deferScheduledChat ? undefined : randomUUID());
    const parentTaskId = toOptionalTaskId(payloadRecord.parentTaskId);
    let participantParent: Task | null = null;
    if (parentTaskId) {
      const parent = await this.getTaskForLifecycle(
        await this.resolveCanonicalTaskId(parentTaskId)
      );
      participantParent = parent;
      if (parent?.kind === 'chat') throw new Error('A chat cannot be a parent task');
      if (!parent && !trustedIdentity?.delegatedExecution && !trustedIdentity?.reassignmentOrigin) {
        throw new Error(`Parent task not found: ${parentTaskId}`);
      }
    }
    const blockedByTaskIds = toTaskIdList(payloadRecord.blockedByTaskIds);
    const priority = toOptionalTaskPriority(payloadRecord.priority);
    const resolution = toOptionalTaskResolution(payloadRecord.resolution);
    const resolutionNote = toOptionalResolutionNote(payloadRecord.resolutionNote);
    const parentAudience = participantParent ? await this.resolveTaskAudience(participantParent) : undefined;
    const requestedByEmail = parentAudience?.requesterEmail ??
      toTrimmedString(sourceParticipants?.requesterEmail)?.toLowerCase() ??
      toTrimmedString(payloadRecord.requestedByEmail)?.toLowerCase();
    const inheritedParticipants = parentAudience?.participantEmails ??
      normalizeNotificationRecipientEmails(sourceParticipants?.participantEmails);
    const allowedNotificationRecipientEmails = participantParent || sourceParticipants
      ? [...new Set([...inheritedParticipants, ...normalizeNotificationRecipientEmails(payloadRecord.allowedNotificationRecipientEmails)])]
      : resolveAllowedNotificationRecipientEmails({
          requestedByEmail,
          allowedNotificationRecipientEmails: payloadRecord.allowedNotificationRecipientEmails,
        });
    const requestedStatus = payload.status ?? 'draft';
    const onComplete = parseCompletionTask(payloadRecord.onComplete);
    if (onComplete && (trustedIdentity?.completionOf || !['active','draft','paused'].includes(requestedStatus) ||
        payload.sequence && payload.sequence.tool?.config?.toolId !== TOOL_IDS.chat))
      throw Error('Completion follow-ups require a new, unfinished chat task.');
    const requestedResources = trustedIdentity?.reassignmentOrigin ? payload.requiredResources : undefined;
    const isResource = (value: unknown): value is NonNullable<Task['requiredResources']>[number] =>
      value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'physical_iphone' &&
      'id' in value && typeof value.id === 'string';
    let requiredResources: Task['requiredResources'];
    if (requestedResources) {
      if (!Array.isArray(requestedResources) || !requestedResources.every(isResource)) {
        throw Error('Invalid task reassignment resources');
      }
      requiredResources = requestedResources;
    }

    const taskWithoutTicket: Task = {
      id: ensureTaskId(id),
      ...(onComplete ? {onComplete, onCompleteTaskId:randomUUID(), completionProject:chatProject?.binding} : {}),
      ...(trustedIdentity?.completionOf ? {completionOf:trustedIdentity.completionOf} : {}),
      ...(trustedIdentity?.delegatedExecution
        ? { delegatedExecution: trustedIdentity.delegatedExecution }
        : {}),
      ...(trustedIdentity?.ticketId
        ? { ticketId: trustedIdentity.ticketId, ticketNumber: trustedIdentity.ticketNumber }
        : {}),
      ...(trustedIdentity?.reassignmentOrigin ? { reassignmentOrigin: trustedIdentity.reassignmentOrigin } : {}),
      ...(policy || trustedIdentity?.delegatedExecution
        ? { agentChatPolicy: policy ?? agentChatPolicy({}) } : {}),
      ...(creationOrigin ? { creationOrigin } : {}),
      ...(requiredResources ? { requiredResources } : {}),
      name: payload.name || 'Untitled Task',
      kind: 'task',
      ...(icon ? { icon } : {}),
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
      ...(chatSessionId ? { chatSessionId } : {}),
      ...(payload.reportHandoffPolicy
        ? { reportHandoffPolicy: payload.reportHandoffPolicy }
        : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      ...(allowedNotificationRecipientEmails.length > 0
        ? { allowedNotificationRecipientEmails }
        : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds ? { blockedByTaskIds } : {}),
      ...(priority ? { priority } : {}),
      complexity: taskComplexity(payload.complexity),
      ...(resolution ? { resolution } : {}),
      ...(resolutionNote ? { resolutionNote } : {}),
      trigger: normalizeTaskTriggers(payload.trigger ?? this.createDefaultTrigger()),
      sequence: payload.sequence
        ? withDefaultTaskExecutionMetadata(payload.sequence)
        : this.createDefaultSequence({
            employeeId: (await container.resolve<{
              getInstalledEmployee(): Promise<{ id: string }>;
            }>('EmployeeManagementService').getInstalledEmployee()).id,
          }),
      createdAt: now,
      updatedAt: now,
      lastRunAt: undefined,
      nextRunAt: undefined,
    };
    if (chatProject && (suppliedChatSessionId ||
        taskWithoutTicket.sequence.tool?.config?.toolId !== 'p1_chat' ||
        taskWithoutTicket.reportHandoffPolicy === 'hourly_persistent_chat'))
      throw new Error('A synced project must be attached to a newly provisioned task chat');

    if (trustedIdentity?.delegatedExecution?.role !== 'manager') {
      const assignment = participantParent && !trustedIdentity?.reassignmentOrigin &&
        !trustedIdentity?.completionOf && !hasConcurrencyAssignment(payload)
        ? childConcurrencyIds(participantParent)
        : payload;
      const group = await configureTaskGroup(this.storageManager, assignment, getTaskDefinitionEmployeeId(taskWithoutTicket));
      if (group) Object.assign(taskWithoutTicket, group);
    }
    const task = await this.assignTaskTicketFields(taskWithoutTicket, {
      now,
    });

    const versionedTask = {
      ...normalizeTask(task),
      schemaVersion: TASK_DEFINITION_SCHEMA_VERSION,
    } as Task;
    const admission = validateTaskDefinition(versionedTask, { persisted: true });
    if (!admission.accepted) {
      throw new Error(
        `Task definition rejected before persistence: ${JSON.stringify(admission.rejection)}`
      );
    }
    const provisionedTask = await this.provisionHourlyReportChat(admission.task);
    // Persist the verified destination cwd before the scheduler can see an
    // active delegated task. The existing chatSessionId is its durable link.
    if (chatProject) await this.ensureTaskChatSession(provisionedTask, chatProject);
    if (trustedIdentity?.completionOf) {
      await this.storageManager.putIfAbsent(TASK_DATABASE, this.getTaskKey(id), provisionedTask);
      const saved = await this.storageManager.get<Task>(TASK_DATABASE, this.getTaskKey(id));
      if (!saved || saved.createdAt !== provisionedTask.createdAt || saved.chatSessionId !== provisionedTask.chatSessionId)
        throw Error('Completion follow-up already claimed');
    } else {
      await this.storageManager.put(TASK_DATABASE, this.getTaskKey(id), provisionedTask);
    }
    if (!chatProject && !suppliedChatSessionId && !deferScheduledChat && provisionedTask.reportHandoffPolicy !== 'hourly_persistent_chat') {
      await this.ensureTaskChatSession(provisionedTask);
    }
    this.clearTaskListCache();
    await this.recordTaskLifecycle(provisionedTask);
    if (provisionedTask.status === 'active' && provisionedTask.trigger?.some(trigger =>
      trigger.type === 'time' && trigger.frequency === 'once' && trigger.runOnNextAvailability === true
    )) {
      for (const listener of this.immediateTaskListeners) listener();
    }
    return provisionedTask;
  }

  private readonly deliveringCompletions = new Set<string>();

  async drainTaskCompletions(parentId?: string): Promise<void> {
    const ids = parentId ? [parentId] : (await this.storageManager.list(TASK_DATABASE,'on-complete:'))
      .map(key => key.slice('on-complete:'.length));
    for (const id of ids) {
      if (this.disposed || this.deliveringCompletions.has(id)) continue;
      this.deliveringCompletions.add(id);
      try {
        const nextId = await this.storageManager.get<string>(TASK_DATABASE, 'on-complete:' + id);
        if (!nextId) continue;
        const task = await this.getTaskForLifecycle(id) as (Task & CompletionFields) | null;
        if (!task || task.onCompleteTaskId !== nextId || task.status !== 'completed' ||
            (task.resolution && task.resolution !== 'completed') || task.delegatedExecution?.role === 'manager' ||
            task.reassignment?.status === 'committed' || task.reassignment?.status === 'completed') continue;
        const next = parseCompletionTask(task.onComplete);
        const employeeId = getTaskDefinitionEmployeeId(task);
        if (!next || !employeeId) continue;
        const {resolveReassignmentProject, readReassignmentProject} = await import('../devices/task-reassignment-project');
        const binding = task.completionProject ?? (task.chatSessionId
          ? await readReassignmentProject(this.storageManager, employeeId,
              getAgentSessionPath(this.storageManager, employeeId, task.chatSessionId, {ensureParent:false}))
          : undefined);
        const project = binding ? {binding, workingDirectory:
          await resolveReassignmentProject(this.storageManager, employeeId, binding)} : undefined;
        const sequence = this.createDefaultSequence({employeeId, message:next.message});
        const config = sequence.tool!.config!;
        config.arguments = {...config.arguments, await_final_message:true};
        config.metadata = {taskExecution:{autoApproveTools:false}};
        const groups = task as Task & Parameters<typeof configureTaskGroup>[1];
        await this.createTask({
          name:next.name, description:next.message, status:next.status, kind:'task',
          sequence, trigger:next.status === 'active' ? this.createDefaultTrigger() : [],
          parentTaskId:task.parentTaskId, teamConcurrencyId:groups.teamConcurrencyId,
          employeeConcurrencyId:groups.employeeConcurrencyId,
        }, {taskId:nextId,completionOf:id}, await this.resolveTaskAudience(task), project);
      } catch (error) {
        console.warn('[TaskService] Pending completion follow-up', id, error instanceof Error ? error.message : 'Unavailable');
      } finally {
        this.deliveringCompletions.delete(id);
      }
    }
  }

  private async recordTaskLifecycle(task: Task, previousStatus?: TaskStatus): Promise<void> {
    if (previousStatus !== undefined && previousStatus !== 'completed' && task.status === 'completed' &&
        (task as Task & CompletionFields).onCompleteTaskId) {
      await this.drainTaskCompletions(task.id);
    }
    try {
      const employeeId = task.sequence?.tool?.config?.employeeId;
      let completingEmployeeName: string | undefined;
      if (employeeId && previousStatus !== undefined && previousStatus !== 'completed' && task.status === 'completed') {
        try {
          const { EmployeeManagementService } = await import('../agent/employee-management-service');
          completingEmployeeName = (await container.resolve(EmployeeManagementService).getAgent(employeeId))?.name;
        } catch (error) {
          console.warn('[TaskService] Failed to resolve completing employee:', error);
        }
      }
      const entry = persistTaskLifecycleEvent(task, previousStatus, (employeeId, sessionId) =>
        getAgentSessionPath(this.storageManager, employeeId, sessionId, { ensureDirectory: true }),
        completingEmployeeName
      );
      if (!entry || !employeeId || !task.chatSessionId) return;
      emitEventToSession(task.chatSessionId, {
        type: 'message_added',
        message: {
          id: `${task.chatSessionId}:${employeeId}:message:${entry.sequence}`,
          role: 'system',
          content: entry.content,
          timestamp: entry.timestamp,
          messageType: 'message',
          metadata: { ...entry.metadata, timelineSequence: entry.sequence },
        },
      });
    } catch (error) {
      // The canonical transition already committed; a receipt failure must not report it as rejected.
      console.warn('[TaskService] Failed to record task lifecycle receipt:', error);
    }
  }

  private async provisionHourlyReportChat(task: Task, onCreated?: () => void): Promise<Task> {
    if (task.reportHandoffPolicy !== 'hourly_persistent_chat') return task;
    const employeeId = getTaskDefinitionEmployeeId(task);
    const deviceId =
      toTrimmedString(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) ||
      toTrimmedString(readInstalledEmployeeIdentity(this.storageManager.userDataPath)?.deviceId);
    if (!employeeId || !deviceId) {
      throw new Error('Hourly report chat requires an owning agent and an enrolled device');
    }
    const chat = await ensureCanonicalStandupChat({
      taskId: task.id,
      deviceId,
      employeeId,
      title: task.name,
      ...(task.chatSessionId ? { canonicalSessionId: task.chatSessionId } : {}),
      resolveSessionPath: sessionId =>
        getAgentSessionPath(this.storageManager, employeeId, sessionId, {
          ensureDirectory: true,
        }),
    });
    if (chat.created) onCreated?.();
    return { ...task, name: stableStandupTitle(task.name), chatSessionId: chat.sessionId };
  }

  private async ensureTaskChatSession(task: Task, chatProject?: TaskChatProject): Promise<void> {
    const employeeId = getTaskDefinitionEmployeeId(task);
    if (!employeeId || !task.chatSessionId) throw new Error('Task chat needs an owning agent');
    const sessionPath = getAgentSessionPath(this.storageManager, employeeId, task.chatSessionId, {
      ensureDirectory: true,
    });
    await writeSessionConfigFile(path.join(sessionPath, SESSION_CONFIG_FILENAME), {
      employeeId,
      sessionId: task.chatSessionId,
      taskId: task.id,
      ticketId: task.ticketId,
      ticketNumber: task.ticketNumber,
      title: task.name,
      titleSource: 'task',
      requestedByEmail: task.requestedByEmail,
      participantEmails: task.allowedNotificationRecipientEmails ?? [],
      ...(chatProject ? {
        syncedProject: chatProject.binding,
        project: chatProject.workingDirectory,
        workingDirectory: chatProject.workingDirectory,
        workingDirectorySource: 'user',
      } : {}),
    });
    ensureSessionTimeline(sessionPath);
  }

  /** Internal authenticated delegation path only; public updates cannot change ownership. */
  async linkDelegatedTaskExecution(
    taskId: string,
    execution: NonNullable<Task['delegatedExecution']>,
    ticket?: { ticketId: string; ticketNumber: number }
  ): Promise<Task> {
    const task = await this.getTaskForExecution(taskId);
    if (!task || task.id !== execution.taskId) throw new Error('Delegated task linkage is missing');
    const existing = task.delegatedExecution;
    const ownershipKeys = [
      'role',
      'managerEmployeeId',
      'managerDeviceId',

      'employeeId',
      'employeeDeviceId',

      'taskId',
      'originSessionId',
    ] as const;
    if (existing && ownershipKeys.some(key => existing[key] !== execution[key])) {
      throw new Error('Delegated task ownership cannot change');
    }
    if (
      ticket &&
      (execution.role !== 'employee' ||
        !Number.isSafeInteger(ticket.ticketNumber) ||
        ticket.ticketNumber < 1 ||
        !/^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(ticket.ticketId) ||
        !ticket.ticketId.endsWith(`-${ticket.ticketNumber}`))
    )
      throw new Error('Invalid manager ticket linkage');
    if (existing?.role === 'employee' && ticket && task.ticketId !== ticket.ticketId) {
      // Older delegation creation allocated an employee-local label before the manager
      // reserved its canonical ticket. Admit that first adoption only when the saved
      // creation envelope proves the same authenticated relationship and never carried
      // a canonical ticket. A second adoption remains forbidden by legacyTicketId.
      const creation = (
        task.sequence?.tool?.config as
          | {
              metadata?: { employeeTaskDelegation?: Record<string, unknown> };
            }
          | undefined
      )?.metadata?.employeeTaskDelegation;
      const initialCanonicalAdoption = Boolean(
        creation &&
        creation.version === 1 &&
        Boolean(
          execution.managerDeviceId && execution.employeeDeviceId && execution.originSessionId
        ) &&
        !creation.canonicalTicketId &&
        !creation.canonicalTicketNumber &&
        creation.employeeTaskId === execution.taskId &&
        creation.managerEmployeeId === execution.managerEmployeeId &&
        creation.employeeId === execution.employeeId &&
        creation.sourceDeviceId === execution.managerDeviceId &&
        creation.targetDeviceId === execution.employeeDeviceId &&
        creation.employeeId === execution.employeeId &&
        creation.originSessionId === execution.originSessionId
      );
      const legacyPrefix = task.ticketId?.replace(/-[1-9][0-9]*$/, '');
      const managerPrefix = ticket.ticketId.replace(/-[1-9][0-9]*$/, '');
      if (
        existing.legacyTicketId ||
        !task.ticketId ||
        !task.ticketNumber ||
        (!initialCanonicalAdoption && ticket.ticketNumber !== task.ticketNumber) ||
        (!initialCanonicalAdoption && legacyPrefix === managerPrefix) ||
        task.ticketId !== `${legacyPrefix}-${task.ticketNumber}`
      ) {
        throw new Error('Canonical manager ticket cannot change');
      }
    }
    const linked: Task = {
      ...task,
      ...(ticket ?? {}),
      delegatedExecution: {
        ...existing,
        ...execution,
        ...(ticket && task.ticketId && task.ticketId !== ticket.ticketId
          ? { legacyTicketId: task.ticketId }
          : {}),
      },
      updatedAt: new Date().toISOString(),
    };
    if (
      JSON.stringify(linked.delegatedExecution) === JSON.stringify(task.delegatedExecution) &&
      linked.ticketId === task.ticketId &&
      linked.ticketNumber === task.ticketNumber
    ) {
      if (ticket) await this.adoptDelegatedSessionTicket(task);
      return task;
    }
    const admission = validateTaskDefinition(linked, { persisted: true });
    if (!admission.accepted) throw new Error('Delegated task linkage failed persisted validation');
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(taskId), admission.task);
    this.clearTaskListCache();
    if (ticket) await this.adoptDelegatedSessionTicket(admission.task);
    return admission.task;
  }

  private async adoptDelegatedSessionTicket(task: Task): Promise<void> {
    const runs = await this.listTaskRuns(task.id);
    const changedSessions = await adoptEmployeeTaskSessionTicket(
      this.storageManager.userDataPath,
      task,
      runs
    );
    for (const sessionId of changedSessions) {
      const run = runs.find(entry => entry.chatSessionId === sessionId);
      if (!run) continue;
      broadcastSessionEventGlobally(sessionId, task.delegatedExecution!.employeeId, {
        type: 'task_update',
        taskId: task.id,
        task,
        run,
        status: run.status,
        timestamp: new Date().toISOString(),
      });
    }
  }

  async ensureTaskForChatSession(
    params: EnsureTaskForChatSessionParams
  ): Promise<ChatSessionTaskMetadata | null> {
    const sessionId = toTrimmedString(params.sessionId);
    const employeeId = toTrimmedString(params.employeeId);
    if (!sessionId || !employeeId) {
      return null;
    }

    const requestedByEmail = toTrimmedString(params.requestedByEmail)?.toLowerCase();
    const parentTaskId = toOptionalTaskId(params.parentTaskId);
    const blockedByTaskIds = toTaskIdList(params.blockedByTaskIds);
    const now = new Date().toISOString();
    const workDay = taskWorkDay(now)!;
    const shouldRecordWork = (task: Task) =>
      params.startedByUserTurn === true &&
      task.kind !== 'project' && task.kind !== 'chat' &&
      !readTaskWorkDays(task).includes(workDay);
    const workUpdates = (task: Task) =>
      shouldRecordWork(task)
        ? { workDays: [...readTaskWorkDays(task), workDay] }
        : {};
    const sourceTaskId = toOptionalTaskId(params.taskId);
    const sourceTask = sourceTaskId ? await this.getTask(sourceTaskId) : null;
    if (sourceTask) {
      const sourceRecord = sourceTask as Record<string, unknown>;
      const existingSourceChatSessionId = getTaskChatSessionId(sourceTask);
      const canonicalChatSessionId = existingSourceChatSessionId ?? sessionId;
      const shouldRepairSequence = isPlaceholderChatTaskSequence(sourceTask.sequence);
      const shouldPatch =
        !existingSourceChatSessionId ||
        shouldRepairSequence ||
        shouldRecordWork(sourceTask) ||
        (requestedByEmail && toTrimmedString(sourceRecord.requestedByEmail) !== requestedByEmail) ||
        (parentTaskId && sourceRecord.parentTaskId !== parentTaskId) ||
        (blockedByTaskIds !== undefined &&
          JSON.stringify(sourceRecord.blockedByTaskIds ?? []) !== JSON.stringify(blockedByTaskIds));

      const patched = shouldPatch
        ? await this.assignTaskTicketFields(
            {
              ...sourceTask,
              ...workUpdates(sourceTask),
              chatSessionId: canonicalChatSessionId,
              ...(shouldRepairSequence
                ? {
                    sequence: this.createDefaultSequence({
                      employeeId,
                      message: toTrimmedString(params.title) ?? 'Resume this chat session.',
                    }),
                  }
                : {}),
              ...(requestedByEmail ? { requestedByEmail } : {}),
              ...(parentTaskId ? { parentTaskId } : {}),
              ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
              updatedAt: now,
            } as Task,
            { now }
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
      const shouldRepairSequence = isPlaceholderChatTaskSequence(existing.sequence);
      const shouldPatch =
        !getTaskTicketId(existing) ||
        !getTaskTicketNumber(existing) ||
        shouldRepairSequence ||
        shouldRecordWork(existing) ||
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
              ...workUpdates(existing),
              ...(shouldRepairSequence
                ? {
                    sequence: this.createDefaultSequence({
                      employeeId,
                      message: toTrimmedString(params.title) ?? 'Resume this chat session.',
                    }),
                  }
                : {}),
              ...(requestedByEmail ? { requestedByEmail } : {}),
              ...(parentTaskId ? { parentTaskId } : {}),
              ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
              updatedAt: now,
            } as Task,
            { now }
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



    const id = randomUUID();
    const title = toTrimmedString(params.title);
    const taskWithoutTicket: Task = {
      id: ensureTaskId(id),
      name: title ?? `Chat with ${params.agentName ?? employeeId}`,
      description: 'Chat session task',
      categories: [],
      status: 'active',
      source: 'chat-session',
      ...(params.agentChatPolicy ? { agentChatPolicy: params.agentChatPolicy } : {}),
      ...(params.startedByUserTurn
        ? { workDays: [workDay] }
        : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      chatSessionId: sessionId,
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
      trigger: [],
      sequence: this.createDefaultSequence({
        employeeId,
        message: title ?? 'Resume this chat session.',
      }),
      createdAt: now,
      updatedAt: now,
      lastRunAt: undefined,
      nextRunAt: undefined,
    } as Task;
    const task = await this.assignTaskTicketFields(taskWithoutTicket, {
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
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds?.length ? { blockedByTaskIds } : {}),
    };
  }

  /** Advance a consumed occurrence only while its persisted definition/runtime is unchanged. */
  async advanceTaskNextRunIfCurrent(task: Task, nextRunAt: string | null): Promise<boolean> {
    const taskId = await this.resolveCanonicalTaskId(task.id);
    const namespace = TASK_DATABASE;
    const key = this.getTaskKey(taskId);
    // This bounded read also imports a legacy namespace before the conditional SQLite write.
    const stored = await this.storageManager.get<Task>(namespace, key);
    if (!stored) return false;
    const current = normalizeTask(stored);
    if (
      current.nextRunAt !== task.nextRunAt ||
      current.status !== task.status ||
      current.delegatedExecution?.role === 'manager' ||
      ['paused', 'draft', 'completed', 'cancelled'].includes(current.status) ||
      JSON.stringify(current.trigger) !== JSON.stringify(task.trigger)
    ) {
      return false;
    }
    const updated = {
      ...stored,
      nextRunAt: nextRunAt ?? undefined,
      updatedAt: new Date().toISOString(),
    };
    const advanced = await this.storageManager.taskRuntime<boolean>('task.advance-next-run', {
      namespace,
      key,
      expectedValue: JSON.stringify(stored),
      value: JSON.stringify(updated),
      now: Date.now(),
    });
    if (advanced) this.clearTaskListCache();
    return advanced;
  }

  private readonly taskUpdateWrites = new Map<string, Promise<void>>();

  private async serializeTaskWrite<Result>(taskId: string, persist: () => Promise<Result>): Promise<Result> {
    const previousWrite = this.taskUpdateWrites.get(taskId) ?? Promise.resolve();
    const write = previousWrite.then(persist);
    const settled = write.then(() => undefined, () => undefined);
    this.taskUpdateWrites.set(taskId, settled);
    try {
      return await write;
    } finally {
      if (this.taskUpdateWrites.get(taskId) === settled) this.taskUpdateWrites.delete(taskId);
    }
  }

  async finishIdleChatReply(
    task: Task,
    run: DurableTaskRun,
    turn: { employee_id: string; turn_id: string; updated_at: number },
    stillIdle: () => boolean
  ): Promise<boolean> {
    return this.serializeTaskWrite(task.id, async () => {
      if (!stillIdle()) return false;
      const result = await this.storageManager.taskRuntime<{ task: Task; run: TaskRunDetail } | null>(
        'run.finish-idle-reply', {
          taskId: task.id, taskUpdatedAt: task.updatedAt, runId: run.id, sessionId: run.sessionId,
          state: run.state, attempt: run.attempt, updatedAt: run.updatedAt, ownerId: run.ownerId,
          providerPid: run.providerPid, leaseExpiresAt: run.leaseExpiresAt,
          employeeId: turn.employee_id, turnId: turn.turn_id, completedAt: turn.updated_at,
        }
      );
      if (!result?.task) return false;
      this.clearTaskListCache();
      void this.emitTaskUpdate(result.task, result.run).catch(error => {
        console.warn('[TaskService] Failed to broadcast completed chat reply:', error);
      });
      return true;
    });
  }

  /** Apply scheduler retry state only while the original active failure still owns it. */
  async updateTaskIfCurrentFailure(
    expectedTask: Task,
    expectedRunId: string,
    updates: { nextRunAt: string | null; status?: 'paused' }
  ): Promise<Task | null> {
    const taskId = await this.resolveCanonicalTaskId(expectedTask.id);
    return this.serializeTaskWrite(taskId, async () => {
      const current = await this.getTaskForLifecycle(taskId);
      if (!current || current.status !== 'active' ||
          typeof expectedTask.updatedAt !== 'string' ||
          current.updatedAt !== expectedTask.updatedAt) return null;
      const latestRun = (await this.listTaskRuns(taskId))[0];
      if (latestRun?.id !== expectedRunId || latestRun.status !== 'failed') return null;
      if (current.nextRunAt === updates.nextRunAt && updates.status === undefined) return current;
      return this.updateCanonicalTask(taskId, updates, undefined, undefined, { preserveCompleted: true });
    });
  }

  async pauseTaskForTodoReminder(
    task: Task,
    sessionId: string,
    reason: string,
    claim: () => Promise<boolean>
  ): Promise<boolean> {
    const taskId = await this.resolveCanonicalTaskId(task.id);
    return this.serializeTaskWrite(taskId, async () => {
      const current = await this.getTaskForLifecycle(taskId);
      if (!current || current.status !== 'active' || current.updatedAt !== task.updatedAt ||
          current.delegatedExecution?.role === 'manager' || !(await claim())) return false;
      await this.updateCanonicalTask(taskId, { status: 'paused', nextRunAt: null, waitingReason: reason },
        undefined, undefined, { todoReminderPauseSessionId: sessionId });
      return true;
    });
  }

  isTodoReminderPaused(task: Task | null, sessionId: string): boolean {
    return task?.status === 'paused' && !task.nextRunAt && task.delegatedExecution?.role !== 'manager' &&
      (task as Task & { todoReminderPauseSessionId?: string }).todoReminderPauseSessionId === sessionId;
  }

  async resumeTaskForTodoFollowUp(
    task: Task,
    sessionId: string,
    canResume: () => Promise<boolean>
  ): Promise<boolean> {
    const taskId = await this.resolveCanonicalTaskId(task.id);
    return this.serializeTaskWrite(taskId, async () => {
      const current = await this.getTaskForLifecycle(taskId);
      if (!this.isTodoReminderPaused(current, sessionId) || !(await canResume())) return false;
      await this.updateCanonicalTask(taskId, { status: 'active', waitingReason: null }, undefined);
      return true;
    });
  }

  async bindReturningTask(
    taskId: string,
    previousSessionId: string,
    sessionId: string,
    updates: UpdateTaskRequest
  ): Promise<Task> {
    return this.serializeTaskWrite(taskId, async () => {
      const existing = await this.getTaskForLifecycle(taskId);
      if (existing?.chatSessionId === sessionId) return existing;
      if (!existing || existing.chatSessionId !== previousSessionId) {
        throw new Error('Previous task session changed before the return handoff');
      }
      return this.updateCanonicalTask(taskId, {
        ...updates, status: 'paused', nextRunAt: null, waitingReason: null, chatSessionId: sessionId,
      }, undefined, undefined, { clearReassignment: true });
    });
  }

  async updateTask(
    taskId: string,
    updates: UpdateTaskRequest,
    verifiedExternalProject?: { id: string },
    options?: { preserveCompleted?: boolean; explicitCompletion?: boolean; expectedChatSessionId?: string }
  ): Promise<Task> {
    if (Object.prototype.hasOwnProperty.call(updates, 'delegatedExecution')) {
      throw new Error('Delegated execution ownership is read-only');
    }
    const completionArtifacts = updates.completionArtifacts === undefined
      ? undefined : parseTaskCompletionArtifacts(updates.completionArtifacts);
    if (updates.attentionReason !== undefined && updates.attentionReason !== null &&
        (typeof updates.attentionReason !== 'string' || !updates.attentionReason.trim() ||
         updates.attentionReason.length > 2000)) {
      throw new Error('Invalid task attentionReason');
    }
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    return this.serializeTaskWrite(canonicalTaskId, () =>
      this.updateCanonicalTask(canonicalTaskId, updates, completionArtifacts, verifiedExternalProject, options)
    );
  }

  private async updateCanonicalTask(
    canonicalTaskId: string,
    updates: UpdateTaskRequest,
    completionArtifacts: ReturnType<typeof parseTaskCompletionArtifacts> | undefined,
    verifiedExternalProject?: { id: string },
    options?: { preserveCompleted?: boolean; todoReminderPauseSessionId?: string; explicitCompletion?: boolean;
      expectedChatSessionId?: string; clearReassignment?: boolean }
  ): Promise<Task> {
    const existing = await this.getTaskForLifecycle(canonicalTaskId);

    if (!existing) {
      throw new Error(`Task not found: ${canonicalTaskId}`);
    }
    if (options?.expectedChatSessionId && existing.chatSessionId !== options.expectedChatSessionId) return existing;
    if (options?.preserveCompleted && (existing.status === 'completed' || existing.status === 'cancelled')) return existing;

    const now = new Date().toISOString();
    const updateRecord = updates as Record<string, unknown>;
    let chatSessionId =
      updateRecord.chatSessionId === undefined
        ? toTrimmedString((existing as Record<string, unknown>).chatSessionId)
        : toTrimmedString(updateRecord.chatSessionId);
    const parentTaskId =
      updateRecord.parentTaskId === undefined
        ? toOptionalTaskId((existing as Record<string, unknown>).parentTaskId)
        : toOptionalTaskId(updateRecord.parentTaskId);
    const kind = String(
      updateRecord.kind === undefined ? (existing.kind ?? 'task') : updateRecord.kind
    );
    if (kind !== 'chat' && kind !== 'task') throw new Error('Invalid task kind');
    if (kind === 'chat' && (updates.trigger ?? existing.trigger)?.length)
      throw new Error('Chats cannot have task schedules.');
    if (kind !== (existing.kind ?? 'task')) {
      if (existing.delegatedExecution || existing.managedSource || existing.importSource || existing.reportHandoffPolicy)
        throw new Error('Change the type of this managed task through its owning workflow.');
      if (existing.trigger?.length)
        throw new Error('Remove the task schedule before changing its type.');
      if (kind === 'chat') {
        const children = await this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX);
        if (children.some(([, task]) => task.parentTaskId === existing.id))
          throw new Error('Move child tasks before changing this item’s type.');
      }
    }
    const requestedProjectColor = toTrimmedString(
      updateRecord.projectColor === undefined ? existing.projectColor : updateRecord.projectColor
    );
    if (requestedProjectColor && !/^#[0-9A-Fa-f]{6}$/.test(requestedProjectColor)) {
      throw new Error('Invalid project color');
    }
    if (kind === 'chat' && parentTaskId) {
      throw new Error('Chats cannot be child tasks. Change the type to Task first.');
    }
    if (parentTaskId) {
      if (parentTaskId === canonicalTaskId) throw new Error('A task cannot parent itself');
      const parent = await this.getTaskForLifecycle(
        await this.resolveCanonicalTaskId(parentTaskId)
      );
      if (parent?.kind === 'chat') throw new Error('A chat cannot be a parent task');
      if (
        !parent &&
        parentTaskId !== existing.parentTaskId &&
        !(
          verifiedExternalProject?.id === parentTaskId &&
          existing.delegatedExecution?.role === 'employee'
        )
      ) {
        throw new Error(`Parent task not found: ${parentTaskId}`);
      }
      if (verifiedExternalProject?.id === parentTaskId && parent) {
        throw new Error('Signed external parent conflicts with a local task');
      }
      if (parent && parentTaskId !== existing.parentTaskId) {
        const seen = new Set([canonicalTaskId]);
        let ancestor: Task | null = parent;
        while (ancestor) {
          if (seen.has(ancestor.id)) throw new Error('Task parentage cannot be cyclic');
          if (seen.size >= 64) throw new Error('Task parentage exceeds the supported depth');
          seen.add(ancestor.id);
          ancestor = ancestor.parentTaskId
            ? await this.getTaskForLifecycle(await this.resolveCanonicalTaskId(ancestor.parentTaskId))
            : null;
        }
      }
    }
    // Parentage does not confer ownership of the parent's native chat. Independent child
    // tasks receive their session from the scheduler, including previously inherited mappings.
    if (chatSessionId && parentTaskId) {
      const parent = await this.getTaskForLifecycle(parentTaskId);
      if (
        parent &&
        toTrimmedString((parent as Record<string, unknown>).chatSessionId) === chatSessionId
      ) {
        chatSessionId = null;
      }
    }
    const blockedByTaskIds =
      updateRecord.blockedByTaskIds === undefined
        ? toTaskIdList((existing as Record<string, unknown>).blockedByTaskIds)
        : toTaskIdList(updateRecord.blockedByTaskIds);
    const requestedByEmail =
      updateRecord.requestedByEmail === undefined
        ? toTrimmedString((existing as Record<string, unknown>).requestedByEmail)?.toLowerCase()
        : toTrimmedString(updateRecord.requestedByEmail)?.toLowerCase();
    // Owner chats can pass on participants without a remote requester.
    // Preserve the stored audience on scheduling writes. Validate explicit edits.
    const storedRecipients = (existing as Record<string, unknown>).allowedNotificationRecipientEmails;
    const allowedNotificationRecipientEmails =
      !requestedByEmail && updateRecord.requestedByEmail === undefined &&
      updateRecord.allowedNotificationRecipientEmails === undefined
        ? normalizeNotificationRecipientEmails(storedRecipients)
        : resolveAllowedNotificationRecipientEmails({
            requestedByEmail,
            allowedNotificationRecipientEmails: updateRecord.allowedNotificationRecipientEmails === undefined
              ? storedRecipients
              : updateRecord.allowedNotificationRecipientEmails,
          });
    const priority =
      updateRecord.priority === undefined
        ? toOptionalTaskPriority((existing as Record<string, unknown>).priority)
        : toOptionalTaskPriority(updateRecord.priority);
    const requestedResolution =
      updateRecord.resolution === undefined
        ? undefined
        : toOptionalTaskResolution(updateRecord.resolution);
    const resolvedStatus = (
      requestedResolution === 'cancelled' ? 'cancelled' : requestedResolution ? 'completed' : (updates.status ??
        (updates.attentionReason?.trim() && existing.status === 'completed' ? 'active' : existing.status))
    ) as TaskStatus;
    const resolution = resolvedStatus === 'cancelled' ? 'cancelled' : resolvedStatus !== 'completed'
      ? undefined : updateRecord.resolution === undefined
        ? toOptionalTaskResolution((existing as Record<string, unknown>).resolution) : requestedResolution;
    const resolutionNote = !resolution
      ? undefined
      : updateRecord.resolutionNote === undefined
        ? toOptionalResolutionNote((existing as Record<string, unknown>).resolutionNote)
        : toOptionalResolutionNote(updateRecord.resolutionNote);

    const successfulCompletion = kind === 'task' && resolvedStatus === 'completed' &&
      (resolution === undefined || resolution === 'completed');
    const explicitCompletion = options?.explicitCompletion &&
      (updates.status === 'completed' || requestedResolution === 'completed');
    const previousCompletion = existing.status === 'completed' ? existing.humanCompletedAt : undefined;
    // Existing permits remain attached to the admitted run. Only future admissions use edits.
    const editable = {...updates} as Record<string, unknown>;
    for (const key of ['onComplete','onCompleteTaskId','completionOf','completionProject']) delete editable[key];
    for (const key of ['teamConcurrencyId','teamMaxConcurrency','employeeConcurrencyId','employeeMaxConcurrency','concurrencyTeamId','concurrencyEmployeeId'])
      delete editable[key];
    if (updateRecord.teamConcurrencyId !== undefined || updateRecord.employeeConcurrencyId !== undefined) {
      if (existing.delegatedExecution?.role === 'manager') throw Error('Edit the employee execution task');
      const current = existing as Task & Parameters<typeof configureTaskGroup>[1];
      const assignment = (key: 'teamConcurrencyId' | 'employeeConcurrencyId') => {
        const value = updateRecord[key];
        if (value === undefined) return current[key];
        if (value === null) return undefined;
        if (typeof value !== 'string') throw Error('Invalid concurrency ID');
        return value;
      };
      const next = await configureTaskGroup(this.storageManager, {
        teamConcurrencyId:assignment('teamConcurrencyId'), employeeConcurrencyId:assignment('employeeConcurrencyId')
      }, getTaskDefinitionEmployeeId(existing));
      Object.assign(editable, {teamConcurrencyId:undefined, employeeConcurrencyId:undefined,
        teamMaxConcurrency:undefined, employeeMaxConcurrency:undefined,
        concurrencyTeamId:undefined, concurrencyEmployeeId:undefined}, next);
    }
    const mergedWithoutTicket: Task = {
      ...existing,
      ...editable,
      humanCompletedAt: successfulCompletion ? previousCompletion ?? (explicitCompletion ? now : undefined) : undefined,
      creationOrigin: existing.creationOrigin,
      kind,
      icon: updateRecord.icon === undefined ? existing.icon : taskHeaderIcon(updateRecord.icon),
      projectColor: kind === 'task' ? requestedProjectColor ?? undefined : undefined,
      // nextRunAt is allowed to be explicitly cleared with null
      nextRunAt: resolvedStatus === 'cancelled' ? undefined :
        updates.nextRunAt !== undefined
          ? (updates.nextRunAt ?? undefined)
          : updates.trigger !== undefined &&
              JSON.stringify(normalizeTaskTriggers(updates.trigger)) !==
                JSON.stringify(normalizeTaskTriggers(existing.trigger))
            ? undefined
            : (existing.nextRunAt ?? undefined),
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
      chatSessionId: chatSessionId ?? undefined,
      ...(requestedByEmail ? { requestedByEmail } : {}),
      ...(allowedNotificationRecipientEmails.length > 0
        ? { allowedNotificationRecipientEmails }
        : {}),
      parentTaskId: parentTaskId ?? undefined,
      ...(blockedByTaskIds ? { blockedByTaskIds } : {}),
      priority,
      complexity: taskComplexity(updates.complexity ?? existing.complexity),
      resolution,
      resolutionNote,
      ...(completionArtifacts !== undefined ? { completionArtifacts } : {}),
      trigger: normalizeTaskTriggers(updates.trigger ?? existing.trigger),
      sequence: updates.sequence
        ? withDefaultTaskExecutionMetadata(updates.sequence)
        : existing.sequence,
      status: resolvedStatus,
      attentionReason: resolvedStatus === 'completed' || resolvedStatus === 'cancelled'
        ? null
        : updates.attentionReason !== undefined
          ? updates.attentionReason?.trim() ?? null
          : existing.attentionReason,
      updatedAt: now,
    };
    if (resolvedStatus === 'cancelled' || updates.status === 'cancelled' ||
        (resolvedStatus === 'completed' && (resolution === 'duplicate' || resolution === 'wont_do'))) {
      mergedWithoutTicket.trigger = [];
      delete mergedWithoutTicket.reportHandoffPolicy;
      delete mergedWithoutTicket.nextRunAt;
      delete mergedWithoutTicket.waitingCondition;
      delete mergedWithoutTicket.waitingResourceKey;
      delete mergedWithoutTicket.waitingReason;
    }
    if (options?.clearReassignment) delete (mergedWithoutTicket as Record<string,unknown>).reassignment;
    const internalTask = mergedWithoutTicket as Task & { todoReminderPauseSessionId?: string };
    internalTask.todoReminderPauseSessionId = options?.todoReminderPauseSessionId ?? (
      resolvedStatus === 'paused' && updates.status === undefined && updates.waitingReason === undefined &&
      updates.nextRunAt === undefined && updates.trigger === undefined && updateRecord.chatSessionId === undefined
        ? (existing as typeof internalTask).todoReminderPauseSessionId : undefined
    );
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
      now,
    });
    let ready = merged;
    if (merged.reportHandoffPolicy) {
      const admission = validateTaskDefinition(merged, { persisted: true });
      if (!admission.accepted) {
        throw new Error(`Task definition rejected before persistence: ${JSON.stringify(admission.rejection)}`);
      }
      if (!existing.chatSessionId || existing.chatSessionId !== merged.chatSessionId ||
          existing.reportHandoffPolicy !== merged.reportHandoffPolicy) {
        ready = await this.provisionHourlyReportChat(admission.task);
      }
    }

    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(canonicalTaskId), ready);
    this.clearTaskListCache();
    await this.recordTaskLifecycle(ready, existing.status);
    return ready;
  }

  async deleteTask(taskId: string): Promise<void> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const { primaryKey, legacyKeys } = await this.resolveEmailTriggerRuntimeKeys(canonicalTaskId);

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
    const runsDb = this.getRunsDatabase(canonicalTaskId);
    const entries = await this.storageManager.entries<TaskRunDetail>(runsDb, RUN_KEY_PREFIX);
    const runs: TaskRun[] = [];
    const compactionWrites: Promise<void>[] = [];
    for (const [key, storedRun] of entries) {
      const run = compactTaskRunForPersistence(storedRun);
      runs.push(run);
      if (taskRunNeedsStorageCompaction(storedRun)) {
        compactionWrites.push(this.storageManager.put(runsDb, key, run));
      }
    }
    if (compactionWrites.length > 0) await Promise.all(compactionWrites);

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
      return candidates
        .filter((run): run is TaskRunDetail => {
          if (!run || typeof run !== 'object') {
            return false;
          }
          const record = run as Record<string, unknown>;
          return typeof record.id === 'string' && typeof record.status === 'string';
        })
        .map(compactTaskRunForPersistence);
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
    const key = this.getRunKey(runId);
    const storedRun = await this.storageManager.get<TaskRunDetail>(runsDb, key);
    if (!storedRun) return null;
    const run = compactTaskRunForPersistence(storedRun);
    if (taskRunNeedsStorageCompaction(storedRun)) await this.storageManager.put(runsDb, key, run);
    return run;
  }

  async followTaskRunStatus(
    authorizedTaskId: string,
    runId: string,
    signal: AbortSignal,
    onStatus: (status: TaskRunDetail['status'] | null) => void | Promise<void>,
  ): Promise<void> {
    if (signal.aborted) return;
    const runsDb = this.getRunsDatabase(authorizedTaskId);
    const key = this.getRunKey(runId);
    let changed = true;
    let wake: (() => void) | undefined;
    const invalidate = () => {
      changed = true;
      wake?.();
    };
    signal.addEventListener('abort', invalidate, { once: true });
    let release: (() => void) | undefined;
    let lastStatus: TaskRunDetail['status'] | null | undefined;
    try {
      release = await this.storageManager.subscribeNamespace(runsDb, invalidate);
      while (!signal.aborted) {
        if (!changed) {
          await new Promise<void>(resolve => { wake = resolve; });
          wake = undefined;
          continue;
        }
        changed = false;
        const run = await this.storageManager.get<TaskRunDetail>(runsDb, key);
        if (signal.aborted || changed) continue;
        const status = run?.status ?? null;
        if (status !== lastStatus) {
          lastStatus = status;
          await onStatus(status);
        }
      }
    } finally {
      signal.removeEventListener('abort', invalidate);
      release?.();
    }
  }

  async recordTaskRun(
    taskId: string,
    partialRun: Partial<TaskRunDetail> & Pick<TaskRunDetail, 'status'> & { chatSessionId?: string }
  ): Promise<TaskRunDetail> {
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const task = await this.getTaskForLifecycle(canonicalTaskId);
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
        fs.existsSync(
          resolveSessionPath(this.storageManager, {
            sessionId,
            // Scope the lookup to the persisted task definition, never caller-supplied run metadata.
            employeeId: getTaskDefinitionEmployeeId(task),
          })
        )
      ) ?? candidateChatSessionIds[0];
    const canonicalTaskChatSessionId =
      toTrimmedString((task as Record<string, unknown>).chatSessionId) ??
      toTrimmedString((task as Record<string, unknown>).latestRunChatSessionId) ??
      resolvedChatSessionId;

    const run = compactTaskRunForPersistence({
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
    } as TaskRunDetail);

    const compactExistingRun = existingRun ? compactTaskRunForPersistence(existingRun) : null;
    if (compactExistingRun && JSON.stringify(compactExistingRun) === JSON.stringify(run)) {
      return compactExistingRun;
    }

    const shouldRecordLastRunAt =
      run.status === 'running' ||
      run.status === 'succeeded' ||
      run.status === 'failed' ||
      run.status === 'cancelled';
    const runWorkDays = shouldRecordLastRunAt && task.kind !== 'project' && task.kind !== 'chat'
      ? [run.startedAt, run.finishedAt].flatMap(timestamp => {
          const day = timestamp && taskWorkDay(timestamp);
          return day ? [day] : [];
        })
      : [];
    const updatedTask = await this.serializeTaskWrite(canonicalTaskId, async () => {
      // A retry hold must not interleave between the authoritative run row and its task projection.
      await this.storageManager.put(runsDb, this.getRunKey(runId), run);

      if (run.status === 'succeeded') {
        // Keep the durable scheduler row aligned with the accepted task-run projection. This is a
        // narrow terminal correction: the storage action repairs only legacy failed/cancelled rows
        // and intentionally leaves waiting, running, and clarification-paused rows untouched.
        await this.storageManager.taskRuntime<boolean>('run.converge-success', { runId });
      }

      const current = await this.getTaskForLifecycle(canonicalTaskId);
      if (!current) throw new Error(`Task not found: ${taskId}`);
      const nextTask: Task = {
        ...current,
        lastRunAt: shouldRecordLastRunAt ? (run.finishedAt ?? run.startedAt) : current.lastRunAt,
        ...(runWorkDays.length ? { workDays: [...new Set([...readTaskWorkDays(current), ...runWorkDays])] } : {}),
        latestRunStatus: run.status,
        latestRunStartedAt: run.startedAt,
        ...(run.finishedAt
          ? { latestRunFinishedAt: run.finishedAt }
          : { latestRunFinishedAt: undefined }),
        latestRunSummary: run.summary,
        ...(canonicalTaskChatSessionId
          ? {
              chatSessionId: canonicalTaskChatSessionId,
              latestRunChatSessionId: resolvedChatSessionId ?? canonicalTaskChatSessionId,
            }
          : {}),
        updatedAt: now,
      };

      await this.storageManager.put(TASK_DATABASE, this.getTaskKey(canonicalTaskId), nextTask);
      this.clearTaskListCache();
      return nextTask;
    });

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

  /** The caller has already authorized and resolved this canonical task. */
  async getTaskRunSummaryPageForCanonicalTaskId(
    taskId: string,
    options: { limit?: number; cursor?: string }
  ): Promise<Pick<P1TaskListRunsOutput, 'runs' | 'has_more' | 'next_cursor' | 'detail_read_required'>> {
    const { legacyImportMissing, ...page } = await new DurableTaskRuntimeStore(this.storageManager)
      .listRunSummaries({ taskId, ...options });
    const legacyPath = this.getTaskRunFilePath(taskId);
    if (legacyImportMissing && legacyPath) {
      let legacyExists = false;
      try { legacyExists = (await fs.promises.stat(legacyPath)).isFile(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (legacyExists)
        throw new Error('Run history is awaiting its existing storage import; use get_run for exact run details.');
    }
    return page;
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
      // The task's own resolution is authoritative: a prerequisite closed as done without a
      // succeeded run (completed by hand, or after a failed attempt) must not block forever.
      // A cancelled prerequisite never delivered its work, so it still blocks.
      if (dependencyTask.status === 'completed') {
        if (dependencyTask.resolution === 'cancelled') incomplete.push(dependencyId);
        continue;
      }
      const runs = await this.listTaskRuns(dependencyTask.id);
      if (runs[0]?.status !== 'succeeded') {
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
