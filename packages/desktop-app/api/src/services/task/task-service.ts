import { randomUUID } from 'crypto';
import { isDeviceMaintenanceTask } from './default-device-tasks';
import { persistTaskLifecycleEvent } from '../chat/task-lifecycle-presentation';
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
  P1TaskListRunsOutput,
  TaskRunResponse,
  TaskStatus,
  UpdateTaskRequest,
  FirstPartyToolId,
  parseTaskCompletionArtifacts,
} from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { AideControllerService, aideTaskDefinitionSha256 } from './aide-controller-service';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import { fetchTeamEnergySummary } from '../provider/team-energy-service';
import { broadcastSessionEventGlobally, emitEventToSession } from '../chat/chat-orchestrator-service';
import { ensureCanonicalStandupChat, stableStandupTitle } from '../chat/canonical-standup-chat';
import { getAgentSessionPath, resolveSessionPath } from '../chat/session-path-resolver';
import {
  ensureSessionTimeline,
  readRecentSessionTimelineEntriesAsync,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { adoptEmployeeTaskSessionTicket } from '../devices/employee-task-session-ticket';
import {
  getManagedResourcesSnapshot,
  getManagedWorkspaceTeamTicketPrefix,
  isManagedTaskId,
} from '../workspace/workspace-service';
import { isTaskAccessibleForWorkspaceScope, resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import {
  findRetiredPackageTaskCopy,
  shouldInstallManagerTask,
} from '../workspace/manager-task-installation';
import {
  buildDelegatedRepairMonitorSnapshot,
  isDelegatedRepairTask,
  recordDelegatedRepairProviderQuota,
} from './delegated-repair-monitor';
import { isCanonicalTaskFinalMessageMetadata } from './task-final-message-metadata';
import { attachCanonicalProgress, captureOriginalAcceptanceScope } from './canonical-work-progress';
import { recordAcceptanceEvidence } from './delegated-acceptance-evidence';
import {
  getTaskDefinitionAgentId,
  migrateAndValidatePersistedTaskDefinition,
  TASK_DEFINITION_SCHEMA_VERSION,
  validateTaskDefinition,
} from './task-definition-contract';
import { planTaskProjectAssignment } from './task-project-assignment';
import {
  DurableTaskRuntimeStore,
  type DurableTaskExecutionEvidence,
} from '../../runtime/desktop-task-runtime';
import { projectTaskExecution } from './task-execution-projection';
import { completedTodoTaskUpdate } from './task-todo-completion';
import { createTaskProjectResolver } from './task-project-reference';

// Type-safe tool IDs to catch renames at compile time
const TOOL_IDS = {
  chat: 'p1_chat' as const satisfies FirstPartyToolId,
};
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const TASK_LIFECYCLE_METADATA_KEY = 'taskLifecycle';
type TaskExecutionMetadata = {
  autoApproveTools: boolean;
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
const SESSION_CONFIG_FILENAME = 'session-config.json';
const TASK_DATABASE = 'tasks';
const TASK_KEY_PREFIX = 'task:';
const normalizeCycleStartDate = (value: unknown): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('Cycle start must be a Monday ISO date');
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value ||
    date.getUTCDay() !== 1
  ) {
    throw new Error('Cycle start must be a Monday ISO date');
  }
  return value;
};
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
// Writes invalidate the cache immediately. A longer TTL prevents the scheduler's
// ten-second poll from rebuilding the complete task catalog on every tick while
// preserving immediate task-page updates after mutations.
const TASK_LIST_CACHE_TTL_MS = 60_000;
const TASK_LIST_CACHE_STALE_MS = 60_000;
const TASK_LIST_CACHE_REFRESH_TIMEOUT_MS = 15_000;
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

type ManagedTaskRuntimeState = {
  nextRunAt?: string;
  lastRunAt?: string;
  latestRunStatus?: TaskRunDetail['status'];
  latestRunStartedAt?: string;
  latestRunFinishedAt?: string;
  latestRunSummary?: string;
  chatSessionId?: string;
  latestRunChatSessionId?: string;
  status?: TaskStatus;
  priority?: Task['priority'];
  complexity?: Task['complexity'];
  resolution?: Task['resolution'];
  resolutionNote?: string;
  completionArtifacts?: Task['completionArtifacts'];
  attentionReason?: Task['attentionReason'];
  waitingReason?: Task['waitingReason'];
  waitingResourceKey?: Task['waitingResourceKey'];
  waitingCondition?: Task['waitingCondition'];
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

type CachedBundledTaskDefinitions = {
  identity: string;
  tasksById: Map<string, Task>;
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

type TodoFileItem = { id?: string; type?: string; status?: string };

const readNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const cloneBundledTaskDefinition = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(cloneBundledTaskDefinition);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneBundledTaskDefinition(entry)])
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
  if (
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

  const repaired = cloneBundledTaskDefinition(task) as Task;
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

const getTaskRunAgentId = (run: TaskRunDetail | null | undefined): string | undefined => {
  const metadata = getTaskRunResultMetadata(run);
  return readNonEmptyString(metadata?.agentId ?? metadata?.agent_id);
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
  if (task.status !== 'completed' || run.status !== 'running') {
    return run;
  }

  // The task is the canonical lifecycle record. A stale running projection must never reopen a
  // terminal task; only an explicit task transition back to active can make a run visible as
  // running again. Keep the original run identity and evidence while projecting its terminal
  // state from the exact typed task resolution.
  const terminalStatus =
    task.resolution && task.resolution !== 'completed' ? 'cancelled' : 'succeeded';
  return {
    ...run,
    status: terminalStatus,
    finishedAt: run.finishedAt ?? task.lastRunAt ?? task.updatedAt,
  };
};

const readTodoSummaryForSessionPath = async (
  sessionPath: string
): Promise<Record<string, unknown> | null> => {
  const todoPath = path.join(sessionPath, 'todo-list.json');
  try {
    const raw = await fs.promises.readFile(todoPath, 'utf8');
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

export type EnsureTaskForChatSessionParams = {
  sessionId: string;
  agentId: string;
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

function normalizeWorkspaceTicketPrefix(value: string | null | undefined): string | null {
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
  const { workspaceId: _retiredWorkspaceId, ...definition } = task;
  task = definition as Task;
  if (task.chatTarget) {
    const { sessionId, deviceId, agentId } = task.chatTarget;
    task = { ...task, chatTarget: { sessionId, deviceId, agentId } };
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
  private readonly projectChatComputations = new Map<string, Promise<Task>>();
  private taskListCacheRevision = 0;
  private bundledTaskExecutionCache: CachedBundledTaskDefinitions | null = null;
  private readonly computerMetricsService: ComputerMetricsService;
  private providerQuotaRefreshPromise: Promise<void> | null = null;
  private providerQuotaRefreshStartedAtMs = 0;
  private readonly storageSubscriptionReleases: Array<() => void> = [];
  private disposed = false;

  constructor(
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    computerMetricsService?: ComputerMetricsService
  ) {
    this.computerMetricsService = computerMetricsService ?? new ComputerMetricsService();
    if (typeof storageManager.subscribeNamespace === 'function') {
      for (const namespace of [TASK_DATABASE, MANAGED_TASK_RUNTIME_DATABASE]) {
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
  }

  private buildListTasksCacheKey(options?: ListTasksOptions): string {
    return JSON.stringify({
      workspaceId: toTrimmedString(options?.workspaceId) ?? null,
      defaultWorkspaceId: toTrimmedString(options?.defaultWorkspaceId) ?? null,
      includeLatestRuns: options?.includeLatestRuns !== false,
      includeFastRunState: options?.includeFastRunState === true,
      includeSessionMetadata: options?.includeSessionMetadata !== false,
    });
  }

  private clearTaskListCache(): void {
    this.taskListCacheRevision += 1;
    this.taskListCache.clear();
  }

  private setTaskListCacheEntry(cacheKey: string, entry: CachedTaskList): void {
    // Workspace-scoped Tasks pages can generate many distinct option keys. Each value may contain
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
    const entries = await this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX);
    return entries.map(([, task]) => normalizeTask(task));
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

  private async resolveConfiguredWorkspaceTicketPrefix(
    workspaceId: string | undefined,
    agentId?: string
  ): Promise<string | null> {
    const workspaceKey = normalizeWorkspaceCounterKey(workspaceId);
    if (workspaceKey !== 'default') {
      const teamPrefix = normalizeWorkspaceTicketPrefix(
        (await getManagedWorkspaceTeamTicketPrefix(this.storageManager, {
          workspaceId: workspaceKey,
          agentId,
          ...(!agentId && process.env.AGLIT_MANAGED_DEVICE_ID
            ? { deviceId: process.env.AGLIT_MANAGED_DEVICE_ID }
            : {}),
        })) ?? undefined
      );
      if (teamPrefix) return teamPrefix;
    }

    return null;
  }

  private async resolveWorkspaceTicketPrefix(
    workspaceId: string | undefined,
    agentId?: string
  ): Promise<string> {
    const configuredPrefix = await this.resolveConfiguredWorkspaceTicketPrefix(
      workspaceId,
      agentId
    );
    if (configuredPrefix) return configuredPrefix;

    return this.resolveAgentTicketPrefix(agentId);
  }

  private async resolveAgentTicketPrefix(agentId?: string): Promise<string> {
    if (!agentId) return 'TASK';
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const managedName = snapshot.agents.find(entry => entry.id === agentId)?.agent.name;
    if (managedName?.trim()) return deriveAgentTicketPrefix(managedName);
    const localAgents =
      (await this.storageManager.get<Array<{ id: string; name: string }>>('agents', 'list')) ?? [];
    return deriveAgentTicketPrefix(localAgents.find(agent => agent.id === agentId)?.name);
  }

  private async getNextTicketNumber(
    workspaceId: string | undefined,
    agentId?: string,
    ticketPrefixOverride?: string
  ): Promise<number> {
    return this.withTaskCounterLock(workspaceId, async () => {
      const counterKey = this.getTaskCounterKey(workspaceId);
      const counter = await this.storageManager.get<{ nextNumber?: number }>(
        TASK_DATABASE,
        counterKey
      );
      const storedNext = toPositiveInteger(counter?.nextNumber);
      const ticketPrefix =
        ticketPrefixOverride ?? (await this.resolveWorkspaceTicketPrefix(workspaceId, agentId));
      const existingTasks = await this.listLocalTasks();
      const snapshot = await getManagedResourcesSnapshot(this.storageManager);
      const taskPool = [...existingTasks, ...snapshot.tasks.map(entry => entry.task)];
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
      workspaceId?: string | null;
      now?: string;
    }
  ): Promise<Task> {
    const record = task as Record<string, unknown>;
    const existingTicketId = toTrimmedString(record.ticketId);
    const existingTicketNumber = toPositiveInteger(record.ticketNumber);
    const derivedExistingTicketNumber = getTaskTicketNumberFromId(existingTicketId);
    const resolvedExistingTicketNumber = existingTicketNumber ?? derivedExistingTicketNumber;
    task = normalizeTask(task);
    const workspaceId = (await resolveWorkspaceScope(this.storageManager, {})).workspaceId;
    const taskAgentId = getTaskDefinitionAgentId(task);
    // Ordinary manager/employee work belongs to the configured team too. Agent
    // names are only a fallback when the team namespace cannot be resolved.
    const configuredPrefix = await this.resolveConfiguredWorkspaceTicketPrefix(
      workspaceId,
      taskAgentId
    );

    if (existingTicketId && resolvedExistingTicketNumber) {
      if (configuredPrefix) {
        const expectedPrefix = configuredPrefix;
        const existingPrefix = getTaskTicketPrefix(existingTicketId);
        // Restore the team namespace after fallback or a legacy agent-local rewrite.
        // Preserve the number when free and retain old labels as aliases. Missing
        // team configuration must never rename an already-issued ticket to fallback.
        if (expectedPrefix && expectedPrefix !== existingPrefix) {
          const candidateTicketId = `${expectedPrefix}-${resolvedExistingTicketNumber}`;
          const alreadyClaimed = (await this.listLocalTasks()).some(
            candidate =>
              candidate.id !== task.id && getTaskTicketId(candidate) === candidateTicketId
          );
          const ticketNumber = alreadyClaimed
            ? await this.getNextTicketNumber(workspaceId, taskAgentId, configuredPrefix)
            : resolvedExistingTicketNumber;
          const previousTicketIds = Array.isArray(record.previousTicketIds)
            ? record.previousTicketIds.filter(
                (value): value is string => typeof value === 'string' && value.trim().length > 0
              )
            : [];
          return {
            ...task,
            previousTicketIds: Array.from(new Set([...previousTicketIds, existingTicketId])),
            ticketId: `${expectedPrefix}-${ticketNumber}`,
            ticketNumber,
            updatedAt: options?.now ?? task.updatedAt,
          } as Task;
        }
      }
      return {
        ...task,
        ticketNumber: resolvedExistingTicketNumber,
      } as Task;
    }

    const prefix = configuredPrefix ?? (await this.resolveAgentTicketPrefix(taskAgentId));
    const ticketNumber =
      resolvedExistingTicketNumber ??
      (await this.getNextTicketNumber(workspaceId, taskAgentId, prefix));
    const ticketId =
      existingTicketId && resolvedExistingTicketNumber
        ? existingTicketId
        : `${prefix}-${ticketNumber}`;
    return {
      ...task,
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
    // Notification and lifecycle callers must resolve the same task catalogue surfaced on the
    // Tasks page. Workspace-managed tasks keep their mutable chat/run binding in managed runtime
    // state, so a local-only lookup silently drops their ticket identity and suppresses todo
    // completion notifications even though the todo itself persists successfully.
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
    return (await this.resolveTaskAudience(task, cache)).participantEmails;
  }

  /** Resolve an exact, bounded ancestry; never use the viewing user as the requester. */
  async resolveTaskAudience(
    task: Task,
    cache = new Map<string, { task: Task; config: Record<string, unknown> | null }>()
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
    const agentId = getTaskDefinitionAgentId(task);
    if (!sessionId || !agentId) {
      return null;
    }
    try {
      const sessionPath = getAgentSessionPath(this.storageManager, agentId, sessionId, { ensureDirectory: false });
      const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
      const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf-8')) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private async readChatSessionPreviewForTask(task: Task): Promise<{
    firstUserMessage?: string;
    latestMessage?: string;
  }> {
    const sessionId = getTaskChatSessionId(task);
    if (!sessionId) {
      return {};
    }
    try {
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
      const entries = await readRecentSessionTimelineEntriesAsync(sessionPath, {
        limit: 80,
        newestFirst: false,
        predicate: entry => {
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
    const sessionConfig = await this.readChatSessionConfigForTask(task);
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
        ? await this.readChatSessionPreviewForTask(task)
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

    if (updates.status === 'completed' && updates.resolution !== 'cancelled') {
      const controller = await new AideControllerService(this.storageManager).active(task.id);
      if (controller) {
        const run = await this.storageManager.taskRuntime<{ state: string } | null>('run.get', { runId: controller.root.runId });
        if (!controller.terminal || run?.state !== 'succeeded') return task;
      }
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
      (task.source === 'chat-session' || task.source === 'aide-chat-request')) ? title : task.name;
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

    if (await isManagedTaskId(this.storageManager, task.id)) {
      // Managed definitions are immutable. Persist lifecycle state in the same
      // runtime overlay the dashboard reads, rather than a shadow local task.
      return this.updateTask(task.id, {
        status: nextStatus,
        waitingReason: nextWaitingReason ?? null,
        resolution: nextResolution ?? null,
        resolutionNote: nextResolutionNote ?? null,
      });
    }
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(task.id), nextTask);
    this.clearTaskListCache();
    this.recordTaskLifecycle(nextTask, task.status);
    return nextTask;
  }

  async reconcileChatSessionTaskTodos(sessionId: string, agentId: string): Promise<Task | null> {
    const task = await this.resolveTaskBySessionId(sessionId);
    if (!task || getTaskDefinitionAgentId(task) !== agentId) return null;
    try {
      const sessionPath = resolveSessionPath(this.storageManager, { sessionId, agentId });
      const todoList = JSON.parse(
        await fs.promises.readFile(path.join(sessionPath, 'todo-list.json'), 'utf8')
      );
      if (!Array.isArray(todoList?.items)) return null;
      const updates = completedTodoTaskUpdate(task, todoList.items);
      return updates ? this.updateTask(task.id, updates) : null;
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
        if (currentTask?.status === 'completed' || currentTask?.status === 'paused') {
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
        const task = await this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate, status: 'active', waitingReason: null, resolution: null, resolutionNote: null,
        });
        if (task) {
          const agentId = getTaskDefinitionAgentId(task);
          if (agentId) {
            await captureOriginalAcceptanceScope(this.storageManager, task, sessionId, agentId,
              resolveSessionPath(this.storageManager, { sessionId, agentId }));
          }
        }
        return task;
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
        const currentTask = await this.resolveTaskBySessionId(sessionId);
        if (
          currentTask?.trigger?.some(
            trigger =>
              trigger.type === 'email' || (trigger.type === 'time' && trigger.frequency !== 'once')
          )
        ) {
          // The scheduler owns repeat delivery for time and email triggers. A chat reply
          // finishes this run without terminating the task or undoing an explicit pause.
          return this.syncChatSessionTaskMetadata(sessionId, { latestUpdate });
        }
        return this.syncChatSessionTaskMetadata(sessionId, {
          latestUpdate,
          status: 'completed',
          resolution: 'completed',
          resolutionNote: latestUpdate ?? 'The agent delivered its final response.',
        });
      }
      case 'session_stopped': {
        const currentTask = await this.resolveTaskBySessionId(sessionId);
        // Stop suspends unfinished work; cancellation is an explicit task action.
        // Teardown must preserve both an existing pause and an audited terminal result.
        if (currentTask?.status === 'paused' || currentTask?.status === 'completed') {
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

  async resolveTaskByTicketId(ticketId: string, workspaceId?: string | null): Promise<Task | null> {
    const normalizedTicketId = toTrimmedString(ticketId);
    if (!normalizedTicketId) {
      return null;
    }
    void workspaceId;
    const localTasks = await this.listLocalTasks();
    return (
      localTasks.find(task => getTaskTicketId(task) === normalizedTicketId) ??
      localTasks.find(task => {
        const record = task as Record<string, unknown>;
        const previousTicketIds = Array.isArray(record.previousTicketIds)
          ? record.previousTicketIds
              .filter((value): value is string => typeof value === 'string')
              .map(value => value.trim())
          : [];
        if (
          getTaskTicketId(task) !== normalizedTicketId &&
          !previousTicketIds.includes(normalizedTicketId)
        ) {
          return false;
        }
        return true;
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

  private async getManagedTaskRuntimeStates(): Promise<Map<string, ManagedTaskRuntimeState>> {
    const entries = await this.storageManager.entries<ManagedTaskRuntimeState>(
      MANAGED_TASK_RUNTIME_DATABASE,
      MANAGED_TASK_RUNTIME_KEY_PREFIX
    );
    return new Map(
      entries.flatMap(([key, runtime]) => {
        const taskId = key.slice(MANAGED_TASK_RUNTIME_KEY_PREFIX.length).trim();
        return taskId && runtime && typeof runtime === 'object' ? [[taskId, runtime]] : [];
      })
    );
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
      ...(runtime.complexity !== undefined
        ? { complexity: taskComplexity(runtime.complexity) }
        : {}),
      ...(runtime.resolution !== undefined ? { resolution: runtime.resolution } : {}),
      ...(runtime.resolutionNote !== undefined ? { resolutionNote: runtime.resolutionNote } : {}),
      ...(runtime.completionArtifacts !== undefined ? { completionArtifacts: runtime.completionArtifacts } : {}),
      ...(runtime.status !== undefined && runtime.status !== 'completed'
        ? { resolution: undefined, resolutionNote: undefined } : {}),
      ...(runtime.waitingReason !== undefined ? { waitingReason: runtime.waitingReason } : {}),
      ...(runtime.attentionReason !== undefined ? { attentionReason: runtime.attentionReason } : {}),
      ...(runtime.waitingResourceKey !== undefined ? { waitingResourceKey: runtime.waitingResourceKey } : {}),
      ...(runtime.waitingCondition !== undefined ? { waitingCondition: runtime.waitingCondition } : {}),
      ...(runtime.nextRunAt !== undefined ? { nextRunAt: runtime.nextRunAt } : {}),
      ...(runtime.lastRunAt !== undefined ? { lastRunAt: runtime.lastRunAt } : {}),
      ...(runtime.latestRunStatus !== undefined
        ? { latestRunStatus: runtime.latestRunStatus }
        : {}),
      ...(runtime.latestRunStartedAt !== undefined
        ? { latestRunStartedAt: runtime.latestRunStartedAt }
        : {}),
      ...(runtime.latestRunFinishedAt !== undefined
        ? { latestRunFinishedAt: runtime.latestRunFinishedAt }
        : {}),
      ...(runtime.latestRunSummary !== undefined
        ? { latestRunSummary: runtime.latestRunSummary }
        : {}),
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
      getTaskRunAgentId(effectiveLatestRun)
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
      await this.attachSessionTodoSummary(attached, getTaskRunAgentId(effectiveLatestRun))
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

  private async attachSessionTodoSummary(task: Task, runAgentId?: string): Promise<Task> {
    const taskRecord = task as Record<string, unknown>;
    const sessionId =
      toTrimmedString(taskRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
    if (!sessionId) {
      return task;
    }
    const sessionPath = resolveSessionPath(this.storageManager, {
      sessionId,
      agentId: runAgentId ?? getTaskDefinitionAgentId(task),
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

  private async reopenBlockedSucceededTaskRun(
    task: Task,
    sessionUseCount: ReadonlyMap<string, number>
  ): Promise<number> {
    if (isTaskExpired(task) || task.status !== 'active') {
      return 0;
    }
    const hydrated = await this.attachLatestRun(task);
    const hydratedRecord = hydrated as Record<string, unknown>;
    const latestRun = asRecord(hydratedRecord.latestRun) as TaskRunDetail | null;
    const todoSummary = asRecord(hydratedRecord.todoSummary);
    const latestRunSessionId =
      toTrimmedString(hydratedRecord.latestRunChatSessionId) ?? getTaskChatSessionId(task);
    const resultMetadata = getTaskRunResultMetadata(latestRun);
    const hasTaskScopedSession = Boolean(latestRunSessionId?.startsWith(`task-${task.id}-`));
    const blockedByUnresolvedTodos = Boolean(
      resultMetadata?.awaitFinalMessageBlockedByUnresolvedTodos === true ||
      resultMetadata?.await_final_message_blocked_by_unresolved_todos === true
    );
    if (
      latestRun?.status !== 'succeeded' ||
      todoSummary?.allResolved !== false ||
      !blockedByUnresolvedTodos ||
      (latestRunSessionId &&
        !hasTaskScopedSession &&
        (sessionUseCount.get(latestRunSessionId) ?? 0) > 1)
    ) {
      return 0;
    }
    const { finishedAt: _discardedFinishedAt, ...runningRun } = latestRun;
    await this.recordTaskRun(task.id, {
      ...runningRun,
      status: 'running',
      summary: `Task "${task.name || task.id}" is recovering its unresolved todos.`,
    });
    return 1;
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
      if (process.env.AGLIT_MANAGED_DEVICE === '1') {
        checkpoint.legacyCompletedAt = new Date().toISOString();
        await persistCheckpoint({ legacyCompletedAt: checkpoint.legacyCompletedAt });
      } else {
        const legacyKeys = (await this.storageManager.list(TASK_DATABASE))
          .filter(
            key => !key.startsWith(TASK_KEY_PREFIX) && !key.startsWith(TASK_COUNTER_KEY_PREFIX)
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

    if (!checkpoint.runtimePrunedAt) {
      const managedSnapshot = await getManagedResourcesSnapshot(this.storageManager);
      const managedTaskIds = new Set(managedSnapshot.tasks.map(entry => entry.task.id));
      const runtimeKeys = (
        await this.storageManager.list(
          MANAGED_TASK_RUNTIME_DATABASE,
          MANAGED_TASK_RUNTIME_KEY_PREFIX
        )
      )
        .filter(key => key > (checkpoint.runtimeLastKey ?? ''))
        .sort();
      const runtimeBatch = runtimeKeys.slice(0, limit);
      for (let index = 0; index < runtimeBatch.length; index += 1) {
        const key = runtimeBatch[index];
        const taskId = key.slice(MANAGED_TASK_RUNTIME_KEY_PREFIX.length);
        const localTask = taskId
          ? await this.storageManager.get<Task>(TASK_DATABASE, this.getTaskKey(taskId))
          : null;
        if (!taskId || (!localTask && !managedTaskIds.has(taskId))) {
          await this.storageManager.delete(MANAGED_TASK_RUNTIME_DATABASE, key);
        }
        await persistCheckpoint({
          runtimeLastKey: key,
          runtimeProcessed: (checkpoint.runtimeProcessed ?? 0) + index + 1,
        });
      }
      const runtimeCompleted =
        runtimeBatch.length < limit || runtimeBatch.length === runtimeKeys.length;
      await persistCheckpoint({
        runtimeLastKey: runtimeBatch.at(-1) ?? checkpoint.runtimeLastKey,
        runtimeProcessed: (checkpoint.runtimeProcessed ?? 0) + runtimeBatch.length,
        ...(runtimeCompleted ? { runtimePrunedAt: new Date().toISOString() } : {}),
      });
      if (runtimeBatch.length > 0) {
        return { processed: 0, reconciled: 0, completed: false };
      }
      checkpoint.runtimePrunedAt = new Date().toISOString();
    }

    const entries = (await this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX)).sort(
      ([left], [right]) => left.localeCompare(right)
    );
    const managedSnapshot = await getManagedResourcesSnapshot(this.storageManager);
    const retainedLocalTaskIds = new Set(
      this.filterLegacyImportedTaskCopies(
        entries.map(([, task]) => normalizeTask(task)),
        managedSnapshot.tasks.map(entry => entry.task)
      ).map(task => task.id)
    );
    const dedupedSystemTaskIds = new Set(
      this.filterDuplicateSystemTasks(entries.map(([, task]) => normalizeTask(task))).map(
        task => task.id
      )
    );
    const managedRuntimeStates = await this.getManagedTaskRuntimeStates();
    const managedTasksForMaintenance = managedSnapshot.tasks.map(entry =>
      normalizeTask(
        this.applyManagedTaskRuntimeState(
          entry.task,
          managedRuntimeStates.get(entry.task.id) ?? null
        )
      )
    );
    const startAfter = checkpoint.lastTaskKey ?? '';
    const batch = entries.filter(([key]) => key > startAfter).slice(0, limit);
    const sessionUseCount = new Map<string, number>();
    for (const task of [
      ...entries.map(([, localTask]) => localTask),
      ...managedTasksForMaintenance,
    ]) {
      const sessionId = getTaskChatSessionId(task);
      if (sessionId) {
        sessionUseCount.set(sessionId, (sessionUseCount.get(sessionId) ?? 0) + 1);
      }
    }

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
        reconciled += await this.reopenBlockedSucceededTaskRun(task, sessionUseCount);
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

    // Code-backed workspace tasks are not duplicated into TASK_DATABASE. Reconcile their durable
    // runs as a separate bounded phase while keeping bundled task definitions immutable.
    const managedTasks = managedTasksForMaintenance.sort((left, right) =>
      left.id.localeCompare(right.id)
    );
    const managedBatch = managedTasks
      .filter(task => task.id > (checkpoint.managedLastTaskId ?? ''))
      .slice(0, limit);
    let managedReconciled = 0;
    for (const task of managedBatch) {
      managedReconciled += await this.reopenBlockedSucceededTaskRun(task, sessionUseCount);
    }
    reconciled += managedReconciled;
    const managedLastTaskId = managedBatch.at(-1)?.id ?? checkpoint.managedLastTaskId;
    const managedCompleted =
      managedBatch.length < limit || managedLastTaskId === managedTasks.at(-1)?.id;
    await this.storageManager.put(TASK_MAINTENANCE_DATABASE, TASK_TRUTH_RECONCILIATION_KEY, {
      version: TASK_TRUTH_RECONCILIATION_VERSION,
      lastTaskKey,
      processed: checkpoint.processed ?? 0,
      reconciled: (checkpoint.reconciled ?? 0) + managedReconciled,
      runtimePrunedAt: checkpoint.runtimePrunedAt,
      managedLastTaskId,
      managedProcessed: (checkpoint.managedProcessed ?? 0) + managedBatch.length,
      updatedAt: new Date().toISOString(),
      ...(managedCompleted ? { completedAt: new Date().toISOString() } : {}),
    });
    if (reconciled > 0) this.clearTaskListCache();
    return { processed: managedBatch.length, reconciled, completed: managedCompleted };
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

  private filterLegacyImportedTaskCopies(localTasks: Task[], managedTasks: Task[]): Task[] {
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
        continue;
      }

      keptLocalTasks.push(task);
    }

    return keptLocalTasks;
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

  /** Read-only board metadata. Maintenance/execution continue to own full definition migration. */
  async listTaskBoardCandidates(): Promise<Task[]> {
    const local = (await this.storageManager.readTaskBoard<Task>()).filter(task => !isTaskExpired(task));
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const runtimes = await this.getManagedTaskRuntimeStates();
    const managed = snapshot.tasks.map(entry => normalizeTask(
      this.applyManagedTaskRuntimeState(entry.task, runtimes.get(entry.task.id) ?? null)
    ));
    const retained = this.filterLegacyImportedTaskCopies(this.filterDuplicateSystemTasks(local.map(normalizeTask)), managed);
    const byId = new Map(retained.map(task => [task.id, task]));
    for (const task of managed) byId.set(task.id, task);
    return this.dedupeImportedTasks([...byId.values()]);
  }

  /** Hydrate at most one authorized page; never read run history or write during a board read. */
  async hydrateTaskBoardPage(page: Task[]): Promise<Task[]> {
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const managedIds = new Set(snapshot.tasks.map(entry => entry.task.id));
    const local = await this.storageManager.readTaskBoard<Task>(page.filter(task => !managedIds.has(task.id)).map(task => task.id));
    const byId = new Map(local.map(task => [task.id, task]));
    const hydrated = page.flatMap(candidate => {
      if (managedIds.has(candidate.id)) return [candidate];
      const stored = byId.get(candidate.id);
      if (!stored || isTaskExpired(stored)) return [];
      const admission = migrateAndValidatePersistedTaskDefinition(stored);
      return [normalizeTask(admission.accepted ? admission.task : {
        ...stored, status: 'paused', nextRunAt: null, taskDefinitionRejection: admission.rejection,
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
    const scopedWorkspaceId = toTrimmedString(options?.workspaceId) ?? undefined;
    const defaultWorkspaceId = toTrimmedString(options?.defaultWorkspaceId) ?? undefined;
    if (scopedWorkspaceId) {
      const { migrateCanonicalManagerTaskReceipts } =
        await import('../devices/canonical-employee-task');
      await migrateCanonicalManagerTaskReceipts(this, this.storageManager, scopedWorkspaceId);
    }
    appendTaskServiceDebugLog('list_tasks.compute.start', {
      scopedWorkspaceId: scopedWorkspaceId ?? null,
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
                getTaskDefinitionAgentId(task) === 'myra-personalization') {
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
    const scopedLocalTasks = scopedWorkspaceId
      ? tasks.filter(task =>
          isTaskAccessibleForWorkspaceScope(task, scopedWorkspaceId, defaultWorkspaceId)
        )
      : tasks;

    appendTaskServiceDebugLog('list_tasks.phase.start', { phase: 'prune_duplicate_system_tasks' });
    const dedupedSystemTasks = this.filterDuplicateSystemTasks(scopedLocalTasks);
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
    const reconciledLocalTasks: Task[] = [];
    for (const task of dedupedSystemTasks) {
      const retirement = findRetiredPackageTaskCopy(
        task as unknown as Record<string, unknown>,
        snapshot.retiredTasks ?? [],
        parsePackageSlugFromSourceUrl
      );
      if (!retirement || task.status !== 'active') {
        reconciledLocalTasks.push(task);
        continue;
      }
      const resolution = retirement.reason === 'retired' ? 'wont_do' : 'duplicate';
      try {
        const runs = await this.listTaskRunsForCanonicalTaskId(task.id);
        const hasInFlightRun = runs.some(
          run => run.status === 'pending' || run.status === 'running'
        );
        const updated = await this.updateTask(task.id, {
          // Disable future deliveries while an existing run drains; do not project it as completed.
          ...(hasInFlightRun
            ? {}
            : {
                status: 'completed' as const,
                resolution,
                resolutionNote: 'Retired manager cadence schedule; run history preserved.',
              }),
          trigger: [],
          nextRunAt: null,
        });
        reconciledLocalTasks.push(updated);
      } catch (error) {
        console.warn('[TaskService] Failed to retire package task copy:', task.id, error);
        // Do not offer the retired schedule to the scheduler during a storage failure.
        reconciledLocalTasks.push({ ...task, status: 'paused', trigger: [], nextRunAt: undefined });
      }
    }
    const managedTasks = scopedManagedEntries
      .filter(entry => getTaskDefinitionAgentId(entry.task) !== 'myra-personalization')
      .map(entry => entry.task);
    appendTaskServiceDebugLog('list_tasks.phase.start', {
      phase: 'prune_legacy_imported_task_copies',
      localTaskCount: dedupedSystemTasks.length,
      managedTaskCount: managedTasks.length,
    });
    const retainedLocalTasks = this.filterLegacyImportedTaskCopies(
      reconciledLocalTasks,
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
    const managedRuntimeStates = await this.getManagedTaskRuntimeStates();
    const managedTasksWithRuntime = scopedManagedEntries.map(entry =>
      normalizeTask(
        this.applyManagedTaskRuntimeState(
          entry.task,
          managedRuntimeStates.get(entry.task.id) ?? null
        )
      )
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
    return this.attachResolvedProjectReferences(
      this.sortTasks(this.omitAmbiguousSharedSessionTodoSummaries(enriched))
    );
  }

  private attachResolvedProjectReferences(tasks: Task[]): Task[] {
    // The resolver consumes one catalogue scope; unscoped service reads can contain
    // several workspaces, so keep historical parent references within their scope.
    const catalogues = new Map<string | undefined, Task[]>();
    for (const task of tasks) {
      const scope = toTrimmedString(task.workspaceId) ?? undefined;
      const catalogue = catalogues.get(scope) ?? [];
      catalogue.push(task);
      catalogues.set(scope, catalogue);
    }
    const resolvers = new Map(
      [...catalogues].map(([scope, catalogue]) => [scope, createTaskProjectResolver(catalogue)])
    );
    return tasks.map(task =>
      resolvers.get(toTrimmedString(task.workspaceId) ?? undefined)!.project(task)
    );
  }

  private async attachResolvedProjectReference(task: Task): Promise<Task> {
    const workspaceId = toTrimmedString(task.workspaceId) ?? undefined;
    const catalogue = await this.listTasks({
      includeLatestRuns: false,
      includeSessionMetadata: false,
      workspaceId,
    });
    const scopedCatalogue = catalogue.filter(
      candidate => (toTrimmedString(candidate.workspaceId) ?? undefined) === workspaceId
    );
    const resolver = createTaskProjectResolver(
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

  async attachCanonicalProgress(tasks: Task[], evidenceRun?: { id: string; chatSessionId?: string }): Promise<Task[]> {
    return attachCanonicalProgress(this.storageManager, tasks,
      (sessionId, agentId) => resolveSessionPath(this.storageManager, { sessionId, agentId }),
      async taskId => this.getTaskForLifecycle(taskId), undefined, evidenceRun);
  }

  /**
   * Resolve durable task state for lifecycle operations without requiring its historical tool
   * payload to satisfy the current execution schema. Old tasks must remain addressable for reads,
   * cancellation, run inspection, and terminal updates even when they are no longer safe to run.
   */
  async getTaskForLifecycle(taskId: string, workspaceId?: string): Promise<Task | null> {
    const managerReplica = await this.getCanonicalManagerReplica(taskId, workspaceId, false);
    if (managerReplica !== undefined) return managerReplica;
    const bundledTask = this.readBundledTaskForExecution(taskId, workspaceId);
    if (bundledTask) {
      const runtimeState = await this.getManagedTaskRuntimeState(bundledTask.id);
      return normalizeTask(
        synchronizeGeneratedChatTaskObjective(
          this.applyManagedTaskRuntimeState(bundledTask, runtimeState)
        )
      );
    }

    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const managed = snapshot.tasks.find(entry => entry.id === canonicalTaskId);
    if (managed) {
      const runtimeState = await this.getManagedTaskRuntimeState(canonicalTaskId);
      return normalizeTask(
        synchronizeGeneratedChatTaskObjective(
          this.applyManagedTaskRuntimeState(managed.task, runtimeState)
        )
      );
    }

    const local = await this.storageManager.get<Task>(
      TASK_DATABASE,
      this.getTaskKey(canonicalTaskId)
    );
    if (!local || isTaskExpired(local)) {
      return null;
    }
    return normalizeTask(synchronizeGeneratedChatTaskObjective(local));
  }

  /** Read-only definitions for a bounded active-run snapshot; never prepares task execution. */
  async getTasksForCapacity(taskIds: string[], workspaceId?: string): Promise<Map<string, Task>> {
    if (taskIds.length > 500 || taskIds.some(id => typeof id !== 'string' || !id || id.length > 1024))
      throw new Error('Invalid task capacity selectors');
    const ids = [...new Set(taskIds)];
    if (!ids.length) return new Map();
    const reader = this.storageManager.getCapacityReadView();
    const snapshot = await getManagedResourcesSnapshot(reader, { readOnly: true });
    const configuredWorkspaceId = workspaceId
      ? (await resolveWorkspaceScope(reader, {})).workspaceId
      : undefined;
    if (workspaceId && configuredWorkspaceId !== workspaceId) return new Map();
    const managedById = new Map(snapshot.tasks.map(entry => [entry.id, entry.task]));
    const managed = new Map(ids.map(id => [id, snapshot.tasks.find(entry =>
      entry.id === id || toTrimmedString(asRecord(entry.task.managedSource)?.resourceId) === id ||
      matchesLegacyImportedTaskId(entry.id, id))?.task]));
    const bundled = new Map(ids.map(id => [id, this.readBundledTaskForExecution(id, workspaceId)]));
    const runtimeTaskIds = [...new Set(ids.map(id => bundled.get(id)?.id ?? managed.get(id)?.id)
      .filter((id): id is string => typeof id === 'string'))];
    const page = await this.storageManager.queryTaskCapacity({ taskIds: ids, runtimeTaskIds });
    const runtime = new Map(page.runtime);
    const result = new Map<string, Task>();
    const parseTask = (value: string | null): Task | null => {
      if (value === null) return null;
      try {
        const task = JSON.parse(value);
        return task && typeof task === 'object' && !Array.isArray(task) ? task as Task : null;
      } catch { return null; }
    };
    for (const row of page.tasks) {
      const exact = parseTask(row.exact);
      if (row.exact !== null && !exact) continue;
      const execution = exact?.delegatedExecution;
      const tool = exact?.sequence?.tool?.config;
      const isManagerReplica = execution?.role === 'manager' || tool?.toolId === 'p1_employee';
      let task: Task | null;
      let codeOwned = false;
      if (isManagerReplica) {
        const args = tool?.arguments as Record<string, unknown> | undefined;
        if (execution?.role !== 'manager' || execution.taskId !== row.requestedId ||
            !execution.managerEmployeeId || !execution.managerDeviceId || !execution.managerAgentId ||
            !execution.employeeId || !execution.employeeDeviceId || !execution.employeeAgentId || !execution.originSessionId ||
            tool?.toolId !== 'p1_employee' || tool.agentId !== execution.managerAgentId ||
            args?.action !== 'run' || args.taskId !== row.requestedId || args.employee_id !== execution.employeeId)
          continue;
        task = exact;
      } else {
        // Preserve execution lookup precedence: exact manager, bundled, managed, exact local, alias.
        const source = bundled.get(row.requestedId) ?? managed.get(row.requestedId) ??
          (!exact && row.aliasId ? managedById.get(row.aliasId) : undefined);
        codeOwned = Boolean(source);
        task = source ?? exact ?? parseTask(row.alias);
      }
      if (!task || isTaskExpired(task)) continue;
      // Definitions and runtime values are copied before in-memory migration/normalization.
      let candidate = JSON.parse(JSON.stringify(task)) as Task;
      if (codeOwned) {
        const state = runtime.get(candidate.id);
        let runtimeState: ManagedTaskRuntimeState | null = null;
        if (state) {
          const parsed = JSON.parse(state);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) runtimeState = parsed;
        }
        candidate = this.applyManagedTaskRuntimeState(candidate, runtimeState);
      }
      const synchronized = synchronizeGeneratedChatTaskObjective(candidate);
      const admission = codeOwned ? validateTaskDefinition(synchronized, { persisted: false })
        : migrateAndValidatePersistedTaskDefinition(synchronized);
      if (admission.accepted) result.set(row.requestedId, normalizeTask(admission.task));
    }
    return result;
  }

  /**
   * Resolve the durable task definition without hydrating run timelines, todo summaries, or
   * lifecycle backfills. Launch/cancel paths use this bounded read so a stale or large prior
   * session cannot block execution of the task itself.
   */
  async getTaskForExecution(taskId: string, workspaceId?: string): Promise<Task | null> {
    const managerReplica = await this.getCanonicalManagerReplica(taskId, workspaceId, true);
    if (managerReplica !== undefined) return managerReplica;
    const bundledTask = this.readBundledTaskForExecution(taskId, workspaceId);
    if (bundledTask) {
      const runtimeState = await this.getManagedTaskRuntimeState(bundledTask.id);
      const admission = validateTaskDefinition(
        synchronizeGeneratedChatTaskObjective(
          this.applyManagedTaskRuntimeState(bundledTask, runtimeState)
        ),
        { persisted: false }
      );
      if (!admission.accepted) {
        throw new Error(`Bundled task definition rejected: ${JSON.stringify(admission.rejection)}`);
      }
      return normalizeTask(await this.provisionManagedHourlyReportChat(admission.task));
    }
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const managed = snapshot.tasks.find(entry => entry.id === canonicalTaskId);
    if (managed) {
      const runtimeState = await this.getManagedTaskRuntimeState(canonicalTaskId);
      const admission = validateTaskDefinition(
        synchronizeGeneratedChatTaskObjective(
          this.applyManagedTaskRuntimeState(managed.task, runtimeState)
        ),
        { persisted: false }
      );
      if (!admission.accepted) {
        throw new Error(
          `Managed source task definition rejected: ${JSON.stringify(admission.rejection)}`
        );
      }
      return normalizeTask(await this.provisionManagedHourlyReportChat(admission.task));
    }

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
      return normalizeTask(ready);
    }
    return null;
  }

  /**
   * Resolve an authenticated employee task by its immutable, preallocated identity.
   *
   * Employee tasks are runtime-local records and can never come from a bundled or
   * managed workspace definition. Keeping this lookup exact prevents an unrelated malformed or
   * slow managed task snapshot from blocking create, replay recovery, or lifecycle admission.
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

  private async getCanonicalManagerReplica(
    taskId: string,
    workspaceId: string | undefined,
    forExecution: boolean
  ): Promise<Task | null | undefined> {
    const stored = await this.storageManager.get<Task>(TASK_DATABASE, this.getTaskKey(taskId));
    if (workspaceId && (await resolveWorkspaceScope(this.storageManager, {})).workspaceId !== workspaceId)
      return null;
    if (!stored) return undefined;
    const execution = stored?.delegatedExecution;
    const tool = stored?.sequence?.tool?.config;
    // Employee replicas follow the existing scoped task read and validation path.
    // A manager dispatch with altered provenance must still be rejected below.
    if (execution?.role !== 'manager' && tool?.toolId !== 'p1_employee') return undefined;
    if (
      execution?.role !== 'manager' ||
      execution.taskId !== taskId ||
      !execution.managerEmployeeId ||
      !execution.managerDeviceId ||
      !execution.managerAgentId ||
      !execution.employeeId ||
      !execution.employeeDeviceId ||
      !execution.employeeAgentId ||
      !execution.originSessionId
    )
      return null;
    if (!forExecution) {
      return normalizeTask(synchronizeGeneratedChatTaskObjective(stored));
    }
    const argumentsRecord = tool?.arguments as Record<string, unknown> | undefined;
    const hasInvalidExecutionPath =
      tool?.toolId !== 'p1_employee' ||
      tool.agentId !== execution.managerAgentId ||
      argumentsRecord?.action !== 'run' ||
      argumentsRecord.taskId !== taskId ||
      argumentsRecord.employee_id !== execution.employeeId;
    if (hasInvalidExecutionPath) return null;
    const admission = migrateAndValidatePersistedTaskDefinition(JSON.parse(JSON.stringify(stored)));
    if (!admission.accepted) return null;
    return (await this.getDelegatedTaskForExecution(taskId)) ?? null;
  }

  private readBundledTaskForExecution(taskId: string, workspaceId?: string): Task | null {
    const normalizedTaskId = toTrimmedString(taskId);
    if (!normalizedTaskId) {
      return null;
    }
    const roots = Array.from(
      new Set(
        [
          toTrimmedString(process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT),
          typeof process.resourcesPath === 'string'
            ? path.join(process.resourcesPath, 'workspaces')
            : undefined,
          path.join(process.cwd(), 'resources', 'workspaces'),
        ].filter((value): value is string => Boolean(value))
      )
    );
    const cacheIdentity = JSON.stringify({
      generationId: toTrimmedString(process.env.AGLIT_DEPLOY_GENERATION_ID) ?? null,
      localDeviceId: toTrimmedString(process.env.AGLIT_MANAGED_DEVICE_ID) ?? null,
      resourcesPath:
        typeof process.resourcesPath === 'string' ? path.resolve(process.resourcesPath) : null,
      roots: roots.map(root => path.resolve(root)),
    });

    if (this.bundledTaskExecutionCache?.identity !== cacheIdentity) {
      this.bundledTaskExecutionCache = {
        identity: cacheIdentity,
        tasksById: this.readBundledTaskDefinitions(roots),
      };
    }

    const cachedTask = this.bundledTaskExecutionCache.tasksById.get(normalizedTaskId);
    if (!cachedTask) {
      return null;
    }

    return normalizeTask({
      ...(cloneBundledTaskDefinition(cachedTask) as Task),
      id: normalizedTaskId,
    });
  }

  private readBundledTaskDefinitions(roots: string[]): Map<string, Task> {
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
    const tasksById = new Map<string, Task>();
    for (const filePath of Array.from(new Set(candidateFiles))) {
      try {
        if (!fs.existsSync(filePath)) continue;
        const templates = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
        if (!Array.isArray(templates)) continue;
        let metadata: Record<string, unknown> = {};
        const metadataPath = path.join(path.dirname(path.dirname(filePath)), 'metadata.json');
        try {
          if (fs.existsSync(metadataPath)) {
            metadata = asRecord(JSON.parse(fs.readFileSync(metadataPath, 'utf8'))) ?? {};
          }
        } catch {
          // Missing or malformed roster metadata denies only manager-scoped templates.
        }
        const bundleTimestamp = fs.statSync(filePath).mtime.toISOString();
        for (const value of templates) {
          const record = asRecord(value);
          const bundledTaskId = record ? toTrimmedString(record.id) : undefined;
          const task = record ? asRecord(record.task) : null;
          if (!record || !bundledTaskId || !task || tasksById.has(bundledTaskId)) continue;
          if (
            Array.isArray(metadata.retiredTaskIds) &&
            metadata.retiredTaskIds.includes(bundledTaskId)
          )
            continue;
          if (
            !shouldInstallManagerTask({
              task: record,
              localDeviceId: process.env.AGLIT_MANAGED_DEVICE_ID,
              teams: Array.isArray(metadata.employeeTeams) ? metadata.employeeTeams : [],
              assignments: Array.isArray(metadata.deviceAssignments)
                ? metadata.deviceAssignments
                : [],
              selectedAgents: null,
            })
          )
            continue;
          tasksById.set(bundledTaskId, {
            ...task,
            id: bundledTaskId,
            createdAt: toTrimmedString(task.createdAt) ?? bundleTimestamp,
            updatedAt:
              toTrimmedString(task.updatedAt) ?? toTrimmedString(task.createdAt) ?? bundleTimestamp,
          } as Task);
        }
      } catch {
        // A malformed unrelated workspace bundle must not block exact task lookup.
      }
    }
    return tasksById;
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
        // Tasks created after the nominal default time must still execute once.
        // Without this flag, a task created after 09:00 remains active forever
        // with no run, progress, or completion/todo notification.
        runOnNextAvailability: true,
      },
    ];
  }

  private createDefaultSequence(options?: {
    agentId?: string | null;
    message?: string | null;
  }): CreateTaskRequest['sequence'] {
    const nodeId = randomUUID();
    const agentId = toTrimmedString(options?.agentId) ?? 'root-agent';
    const message =
      toTrimmedString(options?.message) ?? 'Describe the task that should be performed.';
    return {
      tool: {
        id: nodeId,
        type: 'call-tool',
        label: 'Create chat',
        description: 'Send a message to an agent',
        config: {
          toolId: TOOL_IDS.chat,
          agentId,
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
      ticketId?: string;
      ticketNumber?: number;
      delegatedExecution?: NonNullable<Task['delegatedExecution']>;
    },
    sourceParticipants?: { requesterEmail?: string; participantEmails: string[] }
  ): Promise<Task> {
    // Only authenticated employee-task admission supplies a preallocated identity.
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
    const workspaceId = (await resolveWorkspaceScope(this.storageManager, {})).workspaceId;
    if (
      payloadRecord.kind !== undefined &&
      !['task', 'project'].includes(String(payloadRecord.kind))
    ) {
      throw new Error('Invalid task kind');
    }
    const kind = payloadRecord.kind === 'project' ? 'project' : 'task';
    const cycleStartDate = normalizeCycleStartDate(payloadRecord.cycleStartDate);
    if (kind === 'project' && cycleStartDate) throw new Error('Projects cannot belong to a cycle');
    const requestedProjectColor = toTrimmedString(payloadRecord.projectColor);
    if (requestedProjectColor && !/^#[0-9A-Fa-f]{6}$/.test(requestedProjectColor)) {
      throw new Error('Invalid project color');
    }
    const projectColor = kind === 'project' ? (requestedProjectColor ?? '#6366F1') : undefined;
    const suppliedChatSessionId = toTrimmedString(payloadRecord.chatSessionId);
    const chatSessionId = suppliedChatSessionId ?? randomUUID();
    const parentTaskId = toOptionalTaskId(payloadRecord.parentTaskId);
    if (kind === 'project' && parentTaskId) {
      throw new Error('Projects cannot be child tasks');
    }
    let participantParent: Task | null = null;
    if (parentTaskId) {
      const parent = await this.getTaskForLifecycle(
        await this.resolveCanonicalTaskId(parentTaskId)
      );
      participantParent = parent;
      if (!parent && !trustedIdentity?.delegatedExecution) {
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

    const taskWithoutTicket: Task = {
      id: ensureTaskId(id),
      ...(trustedIdentity?.delegatedExecution
        ? { delegatedExecution: trustedIdentity.delegatedExecution }
        : {}),
      ...(trustedIdentity?.ticketId
        ? { ticketId: trustedIdentity.ticketId, ticketNumber: trustedIdentity.ticketNumber }
        : {}),
      name: payload.name || 'Untitled Task',
      kind,
      ...(icon ? { icon } : {}),
      ...(projectColor ? { projectColor } : {}),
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
      ...(cycleStartDate ? { cycleStartDate } : {}),
      ...(blockedByTaskIds ? { blockedByTaskIds } : {}),
      ...(priority ? { priority } : {}),
      complexity: taskComplexity(payload.complexity),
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
    await this.storageManager.put(TASK_DATABASE, this.getTaskKey(id), provisionedTask);
    if (!suppliedChatSessionId && provisionedTask.reportHandoffPolicy !== 'hourly_persistent_chat') {
      await this.ensureTaskChatSession(provisionedTask);
    }
    this.clearTaskListCache();
    this.recordTaskLifecycle(provisionedTask);
    return provisionedTask;
  }

  private recordTaskLifecycle(task: Task, previousStatus?: TaskStatus): void {
    try {
      const entry = persistTaskLifecycleEvent(task, previousStatus, (agentId, sessionId) =>
        getAgentSessionPath(this.storageManager, agentId, sessionId, { ensureDirectory: true })
      );
      const agentId = task.sequence?.tool?.config?.agentId;
      if (!entry || !agentId || !task.chatSessionId) return;
      emitEventToSession(task.chatSessionId, {
        type: 'message_added',
        message: {
          id: `${task.chatSessionId}:${agentId}:message:${entry.sequence}`,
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

  /**
   * Called only after native registered-device/employee admission. Routing IDs are
   * not authority: discover existing code-owned report tasks for that admitted owner.
   * Local task creation already provisions its chat; this covers fresh device discovery.
   */
  async provisionReportChatsForDiscovery(admittedAgentId: string, onCreated?: () => void): Promise<boolean> {
    const deviceId = toTrimmedString(process.env.AGLIT_MANAGED_DEVICE_ID);
    if (!deviceId || !admittedAgentId) return false;
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const candidates = snapshot.tasks.filter(entry =>
      entry.task.reportHandoffPolicy === 'hourly_persistent_chat' &&
      entry.task.status === 'active' &&
      getTaskDefinitionAgentId(entry.task) === admittedAgentId
    ).slice(0, 32);
    let created = false;
    for (const candidate of candidates) {
      // Re-read the canonical definition/runtime binding before any filesystem write.
      const current = await this.getTaskForLifecycle(candidate.id);
      if (!current || current.delegatedExecution || isTaskExpired(current) ||
          current.status !== 'active' ||
          current.reportHandoffPolicy !== 'hourly_persistent_chat' ||
          getTaskDefinitionAgentId(current) !== admittedAgentId) continue;
      const admission = validateTaskDefinition(current, { persisted: false });
      if (!admission.accepted) continue;
      await this.provisionManagedHourlyReportChat(admission.task, () => {
        created = true;
        onCreated?.();
      });
    }
    return created;
  }

  private async provisionHourlyReportChat(task: Task, onCreated?: () => void): Promise<Task> {
    if (task.reportHandoffPolicy !== 'hourly_persistent_chat') return task;
    const agentId = getTaskDefinitionAgentId(task);
    const deviceId = toTrimmedString(process.env.AGLIT_MANAGED_DEVICE_ID);
    if (!agentId || !deviceId) {
      throw new Error('Hourly report chat requires an owning agent and managed device');
    }
    const chat = await ensureCanonicalStandupChat({
      taskId: task.id,
      deviceId,
      agentId,
      title: task.name,
      ...(task.chatSessionId ? { canonicalSessionId: task.chatSessionId } : {}),
      resolveSessionPath: sessionId =>
        getAgentSessionPath(this.storageManager, agentId, sessionId, {
          ensureDirectory: true,
        }),
    });
    if (chat.created) onCreated?.();
    return { ...task, name: stableStandupTitle(task.name), chatSessionId: chat.sessionId };
  }

  private async provisionManagedHourlyReportChat(task: Task, onCreated?: () => void): Promise<Task> {
    const ready = await this.provisionHourlyReportChat(task, onCreated);
    if (ready.chatSessionId && ready.chatSessionId !== task.chatSessionId) {
      // Managed definitions remain immutable. Only their authorized runtime chat binding
      // is persisted, so the next timer sees the same target before launching a provider.
      await this.updateTask(task.id, { chatSessionId: ready.chatSessionId });
    }
    return ready;
  }

  private async ensureTaskChatSession(task: Task): Promise<void> {
    const agentId = getTaskDefinitionAgentId(task);
    if (!agentId || !task.chatSessionId) throw new Error('Task chat needs an owning agent');
    const sessionPath = getAgentSessionPath(this.storageManager, agentId, task.chatSessionId, {
      ensureDirectory: true,
    });
    await writeSessionConfigFile(path.join(sessionPath, SESSION_CONFIG_FILENAME), {
      agentId,
      sessionId: task.chatSessionId,
      taskId: task.id,
      ticketId: task.ticketId,
      ticketNumber: task.ticketNumber,
      title: task.name,
      titleSource: 'task',
      requestedByEmail: task.requestedByEmail,
      participantEmails: task.allowedNotificationRecipientEmails ?? [],
    });
    ensureSessionTimeline(sessionPath);
  }

  async openProjectChat(taskId: string): Promise<Task> {
    const pending = this.projectChatComputations.get(taskId);
    if (pending) return pending;
    const computation = (async () => {
      const task = await this.getTaskForLifecycle(taskId);
      if (!task || task.id !== taskId || task.kind !== 'project') {
        throw new Error('Project not found');
      }
      if (task.chatSessionId) return task;
      if (await isManagedTaskId(this.storageManager, taskId)) {
        const updated = await this.updateTask(taskId, { chatSessionId: randomUUID() });
        await this.ensureTaskChatSession(updated);
        return updated;
      }
      return this.updateTask(taskId, { kind: 'project' });
    })();
    this.projectChatComputations.set(taskId, computation);
    try {
      return await computation;
    } finally {
      this.projectChatComputations.delete(taskId);
    }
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
      'managerAgentId',
      'employeeId',
      'employeeDeviceId',
      'employeeAgentId',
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
        creation.agentId === execution.employeeAgentId &&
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
      broadcastSessionEventGlobally(sessionId, task.delegatedExecution!.employeeAgentId, {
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
    const agentId = toTrimmedString(params.agentId);
    if (!sessionId || !agentId) {
      return null;
    }

    const workspaceId = (await resolveWorkspaceScope(this.storageManager, {})).workspaceId;
    const requestedByEmail = toTrimmedString(params.requestedByEmail)?.toLowerCase();
    const parentTaskId = toOptionalTaskId(params.parentTaskId);
    const blockedByTaskIds = toTaskIdList(params.blockedByTaskIds);
    const now = new Date().toISOString();
    const monday = new Date();
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const currentCycle = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
    const shouldAssignCycle = (task: Task) =>
      params.startedByUserTurn === true &&
      task.kind !== 'project' &&
      (!task.cycleStartDate || !task.workedCycleStartDates?.includes(currentCycle));
    const cycleUpdates = (task: Task): Partial<Task> =>
      shouldAssignCycle(task)
        ? {
            ...(!task.cycleStartDate ? { cycleStartDate: currentCycle } : {}),
            workedCycleStartDates: [
              ...new Set([...(task.workedCycleStartDates ?? []), currentCycle]),
            ],
          }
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
        shouldAssignCycle(sourceTask) ||
        (requestedByEmail && toTrimmedString(sourceRecord.requestedByEmail) !== requestedByEmail) ||
        (parentTaskId && sourceRecord.parentTaskId !== parentTaskId) ||
        (blockedByTaskIds !== undefined &&
          JSON.stringify(sourceRecord.blockedByTaskIds ?? []) !== JSON.stringify(blockedByTaskIds));

      const patched = shouldPatch
        ? await this.assignTaskTicketFields(
            {
              ...sourceTask,
              ...cycleUpdates(sourceTask),
              chatSessionId: canonicalChatSessionId,
              ...(shouldRepairSequence
                ? {
                    sequence: this.createDefaultSequence({
                      agentId,
                      message: toTrimmedString(params.title) ?? 'Resume this chat session.',
                    }),
                  }
                : {}),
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
        shouldAssignCycle(existing) ||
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
              ...cycleUpdates(existing),
              ...(shouldRepairSequence
                ? {
                    sequence: this.createDefaultSequence({
                      agentId,
                      message: toTrimmedString(params.title) ?? 'Resume this chat session.',
                    }),
                  }
                : {}),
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
      name: title ?? `Chat with ${params.agentName ?? agentId}`,
      description: 'Chat session task',
      categories: [],
      status: 'active',
      source: 'chat-session',
      ...(params.startedByUserTurn
        ? { cycleStartDate: currentCycle, workedCycleStartDates: [currentCycle] }
        : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      chatSessionId: sessionId,
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds !== undefined ? { blockedByTaskIds } : {}),
      trigger: [],
      sequence: this.createDefaultSequence({
        agentId,
        message: title ?? 'Resume this chat session.',
      }),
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
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds?.length ? { blockedByTaskIds } : {}),
    };
  }

  /** Project-only metadata assignment after the caller has authorized task and project scope. */
  async assignTaskToProject(
    taskId: string,
    projectId: string,
    authorizedWorkspaceId: string
  ): Promise<Task> {
    const configuredTeam = await resolveWorkspaceScope(this.storageManager, {});
    if (!authorizedWorkspaceId || configuredTeam.workspaceId !== authorizedWorkspaceId)
      throw new Error('Project assignment requires the configured team');
    const canonicalTaskId = await this.resolveCanonicalTaskId(taskId);
    if (await isManagedTaskId(this.storageManager, canonicalTaskId)) {
      throw new Error('Managed pointer references cannot be assigned to projects locally');
    }
    // Keep persisted historical fields intact; lifecycle/list projections normalize old records.
    const records = await this.storageManager.entries<Task>(TASK_DATABASE, TASK_KEY_PREFIX);
    const tasks = records.map(([, task]) => task);
    const root = tasks.find(task => task.id === canonicalTaskId);
    const project = await this.getTaskForLifecycle(projectId);
    if (!root || !project) throw new Error('Local task or project not found');
    const updates = planTaskProjectAssignment(
      tasks,
      root,
      project,
      authorizedWorkspaceId,
      new Date().toISOString()
    );
    // Validate every reachable record before the first metadata write.
    for (const task of updates) {
      if (await isManagedTaskId(this.storageManager, task.id)) {
        throw new Error('Managed pointer references cannot be assigned to projects locally');
      }
    }
    for (const task of updates) {
      await this.storageManager.put(TASK_DATABASE, this.getTaskKey(task.id), task);
    }
    this.clearTaskListCache();
    return updates.find(task => task.id === root.id) ?? root;
  }

  /** Advance a consumed occurrence only while its persisted definition/runtime is unchanged. */
  async advanceTaskNextRunIfCurrent(task: Task, nextRunAt: string | null): Promise<boolean> {
    const taskId = await this.resolveCanonicalTaskId(task.id);
    const managed = await isManagedTaskId(this.storageManager, taskId);
    const namespace = managed ? MANAGED_TASK_RUNTIME_DATABASE : TASK_DATABASE;
    const key = managed ? this.getManagedTaskRuntimeKey(taskId) : this.getTaskKey(taskId);
    // This bounded read also imports a legacy namespace before the conditional SQLite write.
    const stored = await this.storageManager.get<Task>(namespace, key);
    if (!stored) return false;
    const current = managed ? this.applyManagedTaskRuntimeState(task, stored) : normalizeTask(stored);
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

  /** Accept only the exact reviewed controller, with one atomic task/runtime
   * write. A concurrent pause or edit changes the full-row comparison and wins. */
  async acceptAideControllerIfCurrent(task: Task, runId: string, ownerId: string,
    nextRunAt: string | null, status: 'active' | 'completed'): Promise<boolean> {
    const controller = await new AideControllerService(this.storageManager).active(task.id);
    if (!controller || controller.root.runId !== runId || controller.terminal !== 'accepted') return false;
    const managed = await isManagedTaskId(this.storageManager, task.id);
    const namespace = managed ? MANAGED_TASK_RUNTIME_DATABASE : TASK_DATABASE;
    const key = managed ? this.getManagedTaskRuntimeKey(task.id) : this.getTaskKey(task.id);
    const stored = await this.storageManager.get<Task>(namespace, key);
    if (!stored) return false;
    const current = managed ? this.applyManagedTaskRuntimeState(task, stored) : normalizeTask(stored);
    if (current.status !== 'active' || current.updatedAt !== task.updatedAt ||
        aideTaskDefinitionSha256(current) !== controller.definitionSha256) return false;
    const updated = { ...stored, status, nextRunAt: nextRunAt ?? undefined,
      ...(status === 'completed' ? { resolution: 'completed' as const } : {}),
      updatedAt: new Date().toISOString() };
    const accepted = await this.storageManager.taskRuntime<boolean>('task.accept-aide', {
      namespace, key, expectedValue: JSON.stringify(stored), value: JSON.stringify(updated),
      runId, ownerId, now: Date.now(),
    });
    if (accepted) {
      this.clearTaskListCache();
      this.recordTaskLifecycle({ ...current, ...updated }, current.status);
    }
    return accepted;
  }

  async updateTask(
    taskId: string,
    updates: UpdateTaskRequest,
    verifiedExternalProject?: { id: string }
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
    const managedTask = await isManagedTaskId(this.storageManager, canonicalTaskId);
    if (updates.status === 'completed' && updates.resolution !== 'cancelled') {
      const controller = await new AideControllerService(this.storageManager).active(canonicalTaskId);
      if (controller) {
        const run = await this.storageManager.taskRuntime<{ state: string } | null>('run.get', { runId: controller.root.runId });
        if (!controller.terminal || run?.state !== 'succeeded')
          throw new Error('Original AIDE goal awaits atomic independent acceptance; pause it to stop work');
      }
    }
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
          key !== 'complexity' &&
          key !== 'resolution' &&
          key !== 'resolutionNote' &&
          key !== 'completionArtifacts' &&
          key !== 'attentionReason' &&
          key !== 'waitingReason' &&
          key !== 'waitingResourceKey' &&
          key !== 'waitingCondition'
      );
      if (disallowed.length > 0) {
        throw new Error(
          `Task "${taskId}" is managed by an Aglit pointer reference and is read-only. Open the Aglits page to update the source reference.`
        );
      }

      for (const key of ['waitingReason', 'waitingResourceKey'] as const) {
        const value = updateRecord[key];
        if (value !== undefined && value !== null && typeof value !== 'string') {
          throw new Error(`Invalid task ${key}`);
        }
      }
      const waitingCondition = updateRecord.waitingCondition;
      if (waitingCondition !== undefined && waitingCondition !== null &&
          (typeof waitingCondition !== 'object' || Array.isArray(waitingCondition))) {
        throw new Error('Invalid task waitingCondition');
      }

      const existing = await this.getTaskForLifecycle(canonicalTaskId);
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
      const requestedResolution =
        updateRecord.resolution === undefined
          ? undefined
          : toOptionalTaskResolution(updateRecord.resolution);
      const nextStatus = (
        requestedResolution ? 'completed' : (updates.status ??
          (updates.attentionReason?.trim() && existing.status === 'completed'
            ? 'active' : runtime.status ?? existing.status))
      ) as TaskStatus;
      const nextRuntime: ManagedTaskRuntimeState = {
        ...runtime,
        ...(completionArtifacts !== undefined ? { completionArtifacts } : {}),
        status: nextStatus,
        ...(nextStatus === 'completed'
          ? { attentionReason: null }
          : updates.attentionReason !== undefined
            ? { attentionReason: updates.attentionReason?.trim() ?? null }
            : {}),
        ...(updates.nextRunAt !== undefined ? { nextRunAt: updates.nextRunAt ?? undefined } : {}),
        ...(updates.complexity !== undefined
          ? { complexity: taskComplexity(updates.complexity) }
          : {}),
        ...(updateRecord.priority !== undefined
          ? { priority: toOptionalTaskPriority(updateRecord.priority) }
          : {}),
        ...(updateRecord.resolution !== undefined ? { resolution: requestedResolution } : {}),
        ...(updateRecord.resolutionNote !== undefined
          ? { resolutionNote: toOptionalResolutionNote(updateRecord.resolutionNote) }
          : {}),
        ...(updateRecord.chatSessionId !== undefined
          ? { chatSessionId: chatSessionId ?? undefined }
          : {}),
        // Waiting state belongs to this device's run, not the immutable source task.
        // Keep explicit nulls so continuation clears any previously projected wait.
        ...(updates.waitingReason !== undefined ? { waitingReason: toTrimmedString(updates.waitingReason) ?? null } : {}),
        ...(updates.waitingResourceKey !== undefined ? { waitingResourceKey: toTrimmedString(updates.waitingResourceKey) ?? null } : {}),
        ...(updates.waitingCondition !== undefined ? { waitingCondition: waitingCondition as Task['waitingCondition'] } : {}),
        updatedAt: now,
      };
      if (nextStatus !== 'completed' && updateRecord.resolution === undefined) {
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
      if (!nextRuntime.resolution) {
        delete nextRuntime.resolutionNote;
      }
      if (updateRecord.resolutionNote === null || updateRecord.resolutionNote === '') {
        delete nextRuntime.resolutionNote;
      }
      if (updateRecord.chatSessionId !== undefined && !chatSessionId) {
        delete nextRuntime.chatSessionId;
      }
      await this.putManagedTaskRuntimeState(canonicalTaskId, nextRuntime);
      this.clearTaskListCache();
      const committedTask = this.applyManagedTaskRuntimeState(existing, nextRuntime);
      this.recordTaskLifecycle(committedTask, existing.status);
      return committedTask;
    }

    const existing = await this.getTaskForLifecycle(canonicalTaskId);

    if (!existing) {
      throw new Error(`Task not found: ${taskId}`);
    }

    const now = new Date().toISOString();
    const updateRecord = updates as Record<string, unknown>;
    const workspaceId = (await resolveWorkspaceScope(this.storageManager, {})).workspaceId;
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
    if (kind !== 'task' && kind !== 'project') throw new Error('Invalid task kind');
    const cycleStartDate = normalizeCycleStartDate(
      updateRecord.cycleStartDate === undefined
        ? existing.cycleStartDate
        : updateRecord.cycleStartDate
    );
    if (kind === 'project' && cycleStartDate) throw new Error('Projects cannot belong to a cycle');
    const requestedProjectColor = toTrimmedString(
      updateRecord.projectColor === undefined ? existing.projectColor : updateRecord.projectColor
    );
    if (requestedProjectColor && !/^#[0-9A-Fa-f]{6}$/.test(requestedProjectColor)) {
      throw new Error('Invalid project color');
    }
    if (kind === 'project' && !chatSessionId) chatSessionId = randomUUID();
    if (kind === 'project' && parentTaskId) {
      throw new Error('Projects cannot be child tasks');
    }
    if (parentTaskId) {
      if (parentTaskId === canonicalTaskId) throw new Error('A task cannot parent itself');
      const parent = await this.getTaskForLifecycle(
        await this.resolveCanonicalTaskId(parentTaskId)
      );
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
      if (verifiedExternalProject?.id === parentTaskId && parent && parent.kind !== 'project') {
        throw new Error('Signed project parent conflicts with a local task');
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
    const requestedResolution =
      updateRecord.resolution === undefined
        ? undefined
        : toOptionalTaskResolution(updateRecord.resolution);
    const resolvedStatus = (
      requestedResolution ? 'completed' : (updates.status ??
        (updates.attentionReason?.trim() && existing.status === 'completed' ? 'active' : existing.status))
    ) as TaskStatus;
    const clearsResolutionForReopen = resolvedStatus !== 'completed';
    const resolution = clearsResolutionForReopen
      ? undefined
      : updateRecord.resolution === undefined
        ? toOptionalTaskResolution((existing as Record<string, unknown>).resolution)
        : requestedResolution;
    const resolutionNote = !resolution
      ? undefined
      : updateRecord.resolutionNote === undefined
        ? toOptionalResolutionNote((existing as Record<string, unknown>).resolutionNote)
        : toOptionalResolutionNote(updateRecord.resolutionNote);

    const mergedWithoutTicket: Task = {
      ...existing,
      ...updates,
      kind,
      icon: updateRecord.icon === undefined ? existing.icon : taskHeaderIcon(updateRecord.icon),
      projectColor: kind === 'project' ? (requestedProjectColor ?? '#6366F1') : undefined,
      // nextRunAt is allowed to be explicitly cleared with null
      nextRunAt:
        updates.nextRunAt !== undefined
          ? (updates.nextRunAt ?? undefined)
          : updates.trigger !== undefined &&
              JSON.stringify(normalizeTaskTriggers(updates.trigger)) !==
                JSON.stringify(normalizeTaskTriggers(existing.trigger))
            ? undefined
            : existing.nextRunAt,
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
      cycleStartDate,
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
      attentionReason: resolvedStatus === 'completed'
        ? null
        : updates.attentionReason !== undefined
          ? updates.attentionReason?.trim() ?? null
          : existing.attentionReason,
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
      workspaceId,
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
    if (kind === 'project' && !existing.chatSessionId) {
      await this.ensureTaskChatSession(ready);
    }
    this.clearTaskListCache();
    this.recordTaskLifecycle(ready, existing.status);
    return ready;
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

    for (let index = 0; index < runs.length; index += 1)
      if (['pending', 'running'].includes(runs[index].status))
        runs[index] = await this.projectAideAcceptedRun(runs[index] as TaskRunDetail);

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
    return this.projectAideAcceptedRun(run);
  }

  private async projectAideAcceptedRun(run: TaskRunDetail): Promise<TaskRunDetail> {
    if (!['pending', 'running'].includes(run.status)) return run;
    const controller = await new AideControllerService(this.storageManager).read(run.id, run.taskId);
    if (controller?.root.runId !== run.id || controller.terminal !== 'accepted') return run;
    const durable = await new DurableTaskRuntimeStore(this.storageManager).get(run.id);
    if (durable?.state !== 'succeeded' || durable.finishedAt === null) return run;
    // The atomic transaction is authoritative even if the process exited before
    // writing its secondary TaskRun projection. No read side effects or rerun.
    return { ...run, status: 'succeeded', finishedAt: new Date(durable.finishedAt).toISOString(),
      summary: 'AIDE original goal accepted by independent artifact review.' };
  }

  async recordTaskRun(
    taskId: string,
    partialRun: Partial<TaskRunDetail> & Pick<TaskRunDetail, 'status'> & { chatSessionId?: string }
  ): Promise<TaskRunDetail> {
    const directBundledTask = this.readBundledTaskForExecution(taskId);
    const canonicalTaskId = directBundledTask ? taskId : await this.resolveCanonicalTaskId(taskId);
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
            agentId: getTaskDefinitionAgentId(task),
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

    await this.storageManager.put(runsDb, this.getRunKey(runId), run);

    if (run.status === 'succeeded') {
      // Keep the durable scheduler row aligned with the accepted task-run projection. This is a
      // narrow terminal correction: the storage action repairs only legacy failed/cancelled rows
      // and intentionally leaves waiting, running, and clarification-paused rows untouched.
      await this.storageManager.taskRuntime<boolean>('run.converge-success', { runId });
    }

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

      await this.storageManager.put(TASK_DATABASE, this.getTaskKey(canonicalTaskId), updatedTask);
      this.clearTaskListCache();
    } else {
      const runtime = (await this.getManagedTaskRuntimeState(canonicalTaskId)) ?? {
        updatedAt: now,
      };
      const nextRuntime: ManagedTaskRuntimeState = {
        ...runtime,
        lastRunAt: shouldRecordLastRunAt ? (run.finishedAt ?? run.startedAt) : runtime.lastRunAt,
        latestRunStatus: run.status,
        latestRunStartedAt: run.startedAt,
        latestRunFinishedAt: run.finishedAt,
        latestRunSummary: run.summary,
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
