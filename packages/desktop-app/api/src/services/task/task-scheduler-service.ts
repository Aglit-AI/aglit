import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { deliverEmployeeCompletions } from '../devices/employee-completion-delivery';
import { ChatAideAdmissionService } from './chat-aide-admission-service';
const computerUseSchedulerOwner = require('./computer-use-scheduler-owner.cjs');
import type { TaskContinuationSender } from '../chat/task-continuation-sender';
import { adaptNativeControl, unwrapNativeControlResult } from '@aglit-ai/sdk';
import { cancelOrphanedDurableTaskRun } from './orphaned-task-run-cancellation';
import { createHash, randomUUID } from 'crypto';
import { getLocalSdkAuthorizationHeaders } from '../sdk/local-sdk-authorization';
import { execFile } from 'child_process';
import { isDeepStrictEqual, promisify } from 'util';
import os from 'os';
import * as fs from 'fs';
import path from 'path';
import { container, inject, singleton } from 'tsyringe';

import {
  FirstPartyToolId,
  P1ChatInput,
  Task,
  TaskChatReadyData,
  TaskActionNode,
  TaskRunDetail,
  TaskRunLogEntry,
  TaskTrigger,
  TimeBasedTrigger,
} from '@aglit-ai/types';

import {
  clearUserCancelledFlag,
  clearReleasedProviderInvocationsForSession,
  coldStopPersistedProviderInvocationsForSession,
  broadcastSessionEventGlobally,
  readCodexNativeSessionId,
  getResidentProviderInvocations,
  invokeSession,
  isSessionProviderExplicitlyReleased,
  isResidentProviderCapacityBlocking,
  killProcessBySessionId,
  markSessionAsFinalized,
  recordSessionActivity,
  reserveAutomaticProviderStart,
  resumePausedSession,
  setSessionAutoApproveTools,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';
import {
  coldStopResidentProviderProcessesForSession,
  readProviderProcessRows,
} from '../chat/provider-process-tree-service';
import { updateSessionAgentMode } from '../chat/chat-history-service';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import {
  clearSessionTerminalState,
  isSessionPersistentlyTerminal,
  persistSessionTerminalState,
  readSessionTerminalReason,
} from '../../runtime/desktop-conversation-lifecycle';
import {
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import { withScheduledTaskDispatch } from '../chat/scheduled-task-dispatch';
import {
  withTaskContinuationAuthor,
  type TaskContinuationAuthor,
} from '../chat/task-continuation-author';
import { getDelegatedTaskAuthor } from '../chat/delegated-task-author';
import { FileStorageManager } from '../core/file-storage-manager';
import { SessionTodoService } from '../chat/session-todo-service';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { DesktopService } from '../core/desktop-automation-service';
import {
  TaskEmailRelayService,
  matchesInboundEmailTrigger,
  type EmailInboundAttachmentFile,
  type EmailInboundMessage,
} from './task-email-relay-service';
import { TaskSlackRelayService } from './task-slack-relay-service';
import { TaskService } from './task-service';
import { AideControllerService, isAideTaskCandidate, aideTaskDefinitionSha256 } from './aide-controller-service';
import { inspectAideReview } from './aide-review-evidence';
import { ChatHistoryService } from '../chat/chat-history-service';
import { isDeviceMaintenanceTask } from './default-device-tasks';
import { resolveDeviceMaintenanceOwner } from './device-maintenance-owner';
import { assertMaintenanceChatArguments } from './device-maintenance-chat-policy';
import {
  DurableTaskRuntimeStore,
  type DurableTaskPriority,
  type DurableTaskRun,
} from '../../runtime/desktop-task-runtime';
import { TaskRunEnqueueService } from './task-run-enqueue-service';
import { getTaskProgressIntervalMs } from './task-progress-update-contract';
import { resolveTaskChatFocusRequest } from './task-chat-focus-policy';
import { resolveNotificationRemoteDeviceId } from '../remote/push-notification-service';
import { SystemSettingsService } from '../system-settings-service';
import { isCanonicalTaskFinalMessageMetadata } from './task-final-message-metadata';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import { isSupportedPersistentReportTrigger } from './persistent-report-cadence';
import {
  readTaskProviderLimitCooldown,
  recordTaskProviderLimitCooldown,
} from './task-provider-limit-cooldown';
import { PathManager } from '../../utils/path-manager';
import { getFetch } from '../../utils/fetch';
import {
  isAppBundleExecutableDirectory,
  resolveAglitWorkspaceRoot,
} from '../../utils/workspace-root';

type WorkflowContext = {
  taskId: string;
  taskName: string;
  runId: string;
  sessionId: string;
  triggeredAt: string;
  trigger: TaskTrigger[];
  triggerSource: 'time' | 'webhook' | 'manual' | 'scenario';
  event?: WebhookEvent;
  runtime?: TaskExecutionRuntimeOptions;
  results: Record<string, unknown>;
  nodes: Record<
    string,
    {
      id: string;
      type: string;
      startedAt: string;
      finishedAt?: string;
      status: 'pending' | 'succeeded' | 'failed';
      result?: unknown;
      error?: string;
      metadata?: Record<string, unknown>;
    }
  >;
  logs: TaskRunLogEntry[];
};

type WebhookEvent = {
  eventType: string;
  payload: unknown;
  headers: Record<string, string>;
  receivedAt: string;
};

export type TaskExecutionRuntimeOptions = {
  admission?: TaskAdmissionDecision;
  runId?: string;
  sessionId?: string;
  parameters?: Record<string, unknown>;
  toolArguments?: Record<string, unknown>;
  taskExecution?: Partial<TaskExecutionMetadata>;
  toolExecutionContext?: {
    sessionId?: string;
    userHidden?: boolean;
    suppressDesktopFocus?: boolean;
    publicApiAccessToken?: string;
    requestedByEmail?: string;
    allowedNotificationRecipientEmails?: string[];
    remoteAuth?: {
      authMode: 'email';
      userEmail: string;
    };
    metadata?: Record<string, unknown>;
  };
};

type TaskAdmissionDecision = {
  outcome: 'accepted';
  priority: 'p0' | 'p1' | 'p2';
  reason: 'capacity_available';
};

const getTaskPriority = (task: Task): 'p0' | 'p1' | 'p2' => {
  const priority = (task as Task & { priority?: unknown }).priority;
  return priority === 'p0' || priority === 'p1' || priority === 'p2' ? priority : 'p2';
};

const getP0TaskIds = (tasks: readonly Task[]): string[] =>
  Array.from(
    new Set(
      tasks
        .filter(task => getTaskPriority(task) === 'p0')
        .flatMap(task => [task.id, task.ticketId])
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
    )
  );

const getTaskPriorityRank = (task: Task): number => {
  switch (getTaskPriority(task)) {
    case 'p0':
      return 0;
    case 'p1':
      return 1;
    default:
      return 2;
  }
};

type ConditionOutcome = 'true' | 'false' | 'default';

type PersistedChatDispatchEvidence = {
  sessionPresent: boolean;
  hasConversationHistory: boolean;
  hasUserTurn: boolean;
  hasAgentTurn: boolean;
  taskId?: string;
};

function readPersistedChatDispatchEvidence(
  employeeId: string | null | undefined,
  sessionId: string | null | undefined
): PersistedChatDispatchEvidence {
  if (!employeeId || !sessionId) {
    return {
      sessionPresent: false,
      hasConversationHistory: false,
      hasUserTurn: false,
      hasAgentTurn: false,
    };
  }
  const userDataPath = PathManager.getUserDataPath();
  const sessionPaths = [
    employeeStoragePath(userDataPath, employeeId, 'sessions', sessionId),
    path.join(userDataPath, 'sessions', sessionId),
  ];
  let taskId: string | undefined;
  let sessionPresent = false;
  let hasConversationHistory = false;
  let hasUserTurn = false;
  let hasAgentTurn = false;
  for (const sessionPath of sessionPaths) {
    if (!fs.existsSync(sessionPath)) {
      continue;
    }
    const hasSessionConfig = fs.existsSync(path.join(sessionPath, 'session-config.json'));
    if (hasSessionConfig && sessionPath === sessionPaths[0]) {
      try {
        const config = JSON.parse(
          fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8')
        );
        if (config.employeeId === employeeId && config.sessionId === sessionId) {
          taskId = typeof config.taskId === 'string' ? config.taskId : undefined;
        }
      } catch {
        // Malformed bookkeeping cannot establish a task's preallocated chat.
      }
    }
    const hasTimeline = hasSessionTimelineEntries(sessionPath);
    hasConversationHistory ||= hasTimeline;
    // A bare directory is not a chat session. Task/task-preview bookkeeping can leave an empty
    // agent-scoped shell behind before any provider session is created. Treating that shell as a
    // resumable chat causes manual runs to reuse a dead session id and remain "running" forever
    // without persisting a user turn or starting a provider invocation.
    if (!hasSessionConfig && !hasTimeline) {
      continue;
    }
    sessionPresent = true;
    if (!hasTimeline) {
      continue;
    }
    // Read only a bounded tail from each supported storage location. During the
    // canonical-session migration, an older task may have its user turn in the
    // agent-scoped timeline and its provider response in the canonical timeline.
    const entries = readRecentSessionTimelineEntries(sessionPath, { limit: 200 });
    hasUserTurn ||= entries.some(entry => entry?.role === 'user');
    hasAgentTurn ||= entries.some(entry => entry?.role === 'assistant' || entry?.role === 'tool');
    if (hasUserTurn && hasAgentTurn) {
      break;
    }
  }
  return {
    sessionPresent,
    hasConversationHistory,
    hasUserTurn,
    hasAgentTurn,
    taskId,
  };
}

interface NodeExecutionResult {
  status: 'succeeded' | 'failed';
  outcome?: ConditionOutcome;
  result?: unknown;
  error?: Error;
}

type SetAgentModeInput = Extract<P1ChatInput, { action: 'set_agent_mode' }>;
type SendMessageInput = Extract<P1ChatInput, { action: 'send_message' }>;

const TOOL_IDS = {
  chat: 'p1_chat' as const satisfies FirstPartyToolId,
};
const NATIVE_BROWSER_OPEN_URL_TOOL_ID = 'native_browser_open_url';
const MAPPED_EMAIL_FOLLOWUP_RUNTIME_TASK_ID = 'system:mapped-email-followups';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
type TaskExecutionMetadata = {
  autoApproveTools: boolean;
};
const DEFAULT_TASK_EXECUTION_METADATA: TaskExecutionMetadata = {
  autoApproveTools: true,
};

// Direct runs do not wait for this timer. This is only the durable schedule/trigger
// reconciliation fallback, so keep it infrequent enough that a large task catalog does not
// continuously consume a CPU core while providers already occupy all execution slots.
const DEFAULT_TASK_POLL_INTERVAL_MS = 30_000;
const DEFAULT_TASK_TRUTH_MAINTENANCE_INTERVAL_MS = 5 * 60_000;
const TASK_TRUTH_MAINTENANCE_MAX_BATCHES_PER_TICK = 100;
const LIVE_TASK_PROCESS_SCAN_TTL_MS = 30_000;
const DEFAULT_TASK_FAILURE_RETRY_DELAY_MS = 30 * 60_000;
const DEFAULT_TASK_ACTIVE_IDLE_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS = 2 * 60_000;
const DEFAULT_TASK_PROVIDER_RESTART_GRACE_MS = 60_000;
const TASK_PROGRESS_NOTIFICATION_FALLBACK_GRACE_MS = 2 * 60_000;
// Remove recovery turns written by older builds. Current recovery starts the provider directly
// and never places a synthetic "continue" message in the pending-user queue.
const LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX = 'The task provider was interrupted.';
const TASK_PROGRESS_MESSAGE_PREFIX = 'A scheduled task progress update is due.';
// Token resolution and provider bootstrap can exceed 20 seconds under deploy/build pressure.
// Keep the claimed owner long enough for a legitimately launched provider to attach, while
// remaining below the two-minute startup grace used to recover genuinely dead launches.
const DEFAULT_TASK_PROVIDER_REATTACH_WAIT_MS = 60_000;
const DURABLE_RECOVERY_STATE_RANK: Record<DurableTaskRun['state'], number> = {
  waiting: 0,
  running: 1,
  starting: 2,
  failed: 3,
  paused: 4,
  succeeded: 5,
  cancelled: 6,
};
const RUNNING_ONE_TIME_TASK_RECONCILE_INTERVAL_MS = 30_000;
const DEFAULT_TASK_SCHEDULER_SKIP_LOG_INTERVAL_MS = 60_000;
const TASK_SCHEDULER_DEBUG_LOG_MAX_BYTES = 8 * 1024 * 1024;
const TASK_SCHEDULER_DEBUG_LOG_SIZE_REFRESH_WRITES = 64;
const TASK_SCHEDULER_REPEATED_DEBUG_LOG_INTERVAL_MS = 60_000;

type TaskSchedulerDebugLogState = {
  bytes: number | null;
  writes: number;
  lines: string[];
  flushing: boolean;
};
const taskSchedulerDebugLogStates = new Map<string, TaskSchedulerDebugLogState>();
const taskSchedulerRepeatedDebugLogStates = new Map<
  string,
  { signature: string; loggedAt: number }
>();
const DEFAULT_TASK_LAUNCH_RESERVATION_TTL_MS = DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS;
const DEFAULT_TASK_TICK_STALE_TIMEOUT_MS = 2 * 60_000;
// Bound automatic scheduling by available provider capacity so restart recovery can fill
// the intended parallel task slots without oversubscribing the model proxy. Explicit
// environment overrides remain available for deliberate throttling/load tests.
const DEFAULT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES = 3;
const MS_PER_MINUTE = 60_000;
const CRON_FIELDS = 5;
const DEFAULT_EMAIL_ROUTER_STARTUP_REPLAY_GRACE_MS = 30_000;

export function extractLiveProviderSessionIds(processOutput: string): Set<string> {
  const sessionIds = new Set<string>();
  const sessionPattern = /--session-id\s+([^\s]+)/i;
  for (const line of processOutput.split('\n')) {
    if (!line.includes('--session-id')) {
      continue;
    }
    const isProviderProcess =
      line.includes('mcp-stdio-server') ||
      /\bcodex(\.js)?\s+exec\b/.test(line) ||
      line.includes('/codex-cli/bin/codex') ||
      line.includes('claude') ||
      line.includes('gemini');
    if (!isProviderProcess) {
      continue;
    }
    const sessionId = sessionPattern.exec(line)?.[1]?.trim();
    if (sessionId) {
      sessionIds.add(sessionId);
    }
  }
  return sessionIds;
}

class TaskCancelledError extends Error {
  constructor(taskId: string) {
    super(`Task ${taskId} was cancelled.`);
    this.name = 'TaskCancelledError';
  }
}

class InvalidTaskDefinitionError extends Error {
  constructor(taskId: string, taskName?: string, reason?: string) {
    super(
      reason ??
        `Task "${taskName || taskId}" has no executable tool sequence. Repair the task definition before running it.`
    );
    this.name = 'InvalidTaskDefinitionError';
  }
}

class TaskAgentUnavailableError extends Error {
  constructor(taskId: string, employeeId: string) {
    super(
      `Task ${taskId} cannot start because its configured agent ${employeeId} is not registered. The task remains queued until that durable agent binding is available.`
    );
    this.name = 'TaskAgentUnavailableError';
  }
}

function parseInteger(value: string): number | null {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function appendEmailApprovalDebugLog(event: string, payload: Record<string, unknown>): void {
  try {
    let logFilePath: string;
    try {
      logFilePath = path.join(PathManager.getUserDataPath(), 'logs', 'email-approval-debug.log');
    } catch {
      logFilePath = path.join('/tmp', 'aglit-email-approval-debug.log');
    }
    const logDir = path.dirname(logFilePath);
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(
      logFilePath,
      `${JSON.stringify({ ts: new Date().toISOString(), event, ...payload })}\n`,
      'utf8'
    );
  } catch {
    // Debug logging must never affect task execution.
  }
}

function appendTaskSchedulerDebugLog(event: string, payload: Record<string, unknown> = {}): void {
  let logFilePath: string;
  try {
    logFilePath = path.join(PathManager.getUserDataPath(), 'logs', 'task-scheduler-debug.jsonl');
  } catch {
    logFilePath = path.join('/tmp', 'aglit-task-scheduler-debug.jsonl');
  }
  const state = taskSchedulerDebugLogStates.get(logFilePath) ?? {
    bytes: null,
    writes: 0,
    lines: [],
    flushing: false,
  };
  state.lines.push(
    `${JSON.stringify({ ts: new Date().toISOString(), event, pid: process.pid, ...payload })}\n`
  );
  if (state.lines.length > 200) {
    state.lines.splice(0, state.lines.length - 200);
  }
  taskSchedulerDebugLogStates.set(logFilePath, state);
  scheduleTaskSchedulerDebugLogFlush(logFilePath, state);
}

function scheduleTaskSchedulerDebugLogFlush(
  logFilePath: string,
  state: TaskSchedulerDebugLogState
): void {
  if (state.flushing) return;
  state.flushing = true;
  queueMicrotask(() => {
    const lines = state.lines.splice(0);
    const batch = lines.join('');
    if (!batch) {
      state.flushing = false;
      return;
    }
    const refreshSize =
      state.bytes === null || state.writes >= TASK_SCHEDULER_DEBUG_LOG_SIZE_REFRESH_WRITES;
    const readSize = refreshSize
      ? fs.promises
          .stat(logFilePath)
          .then(result => result.size)
          .catch(() => 0)
      : Promise.resolve(state.bytes ?? 0);
    void fs.promises
      .mkdir(path.dirname(logFilePath), { recursive: true })
      .then(() => readSize)
      .then(async currentBytes => {
        const batchBytes = Buffer.byteLength(batch);
        if (currentBytes + batchBytes > TASK_SCHEDULER_DEBUG_LOG_MAX_BYTES) {
          await fs.promises.rm(`${logFilePath}.1`, { force: true }).catch(() => undefined);
          await fs.promises.rename(logFilePath, `${logFilePath}.1`).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          });
          currentBytes = 0;
          state.writes = 0;
        }
        await fs.promises.appendFile(logFilePath, batch, 'utf8');
        state.bytes = currentBytes + batchBytes;
        state.writes += lines.length;
      })
      .catch(() => {
        // Best-effort diagnostics only.
      })
      .finally(() => {
        state.flushing = false;
        if (state.lines.length > 0) scheduleTaskSchedulerDebugLogFlush(logFilePath, state);
      });
  });
}

function appendRepeatedTaskSchedulerDebugLog(
  event: string,
  payload: Record<string, unknown>
): void {
  const key = `${process.pid}:${event}`;
  const signature = JSON.stringify(payload);
  const now = Date.now();
  const previous = taskSchedulerRepeatedDebugLogStates.get(key);
  if (
    previous?.signature === signature &&
    now - previous.loggedAt < TASK_SCHEDULER_REPEATED_DEBUG_LOG_INTERVAL_MS
  ) {
    return;
  }
  taskSchedulerRepeatedDebugLogStates.set(key, { signature, loggedAt: now });
  appendTaskSchedulerDebugLog(event, payload);
}

interface ActiveRuntimeGenerationIdentity {
  generationId: string;
  pid: number | null;
}

interface ActiveRuntimeGenerationLookup {
  reachable: boolean;
  identity: ActiveRuntimeGenerationIdentity | null;
}

async function lookupActiveRuntimeGenerationIdentity(): Promise<ActiveRuntimeGenerationLookup> {
  const supervisorPort = Number.parseInt(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT ?? '', 10);
  if (!Number.isFinite(supervisorPort) || supervisorPort <= 0) {
    return { reachable: true, identity: null };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const fetchImpl = await getFetch();
    // The public health route may refresh generation health and is intentionally allowed to be
    // slower under load. Scheduler fencing must use the controller's local, read-only state route
    // so a busy health probe can never make a retired generation fail open and acquire the lease.
    const response = await fetchImpl(`http://127.0.0.1:${supervisorPort}/__aglit/deploy/status`, {
      signal: controller.signal,
      headers: getLocalSdkAuthorizationHeaders(),
    });
    if (!response.ok) {
      return { reachable: false, identity: null };
    }
    const parsed = (await response.json()) as {
      supervisor?: {
        activeGenerationId?: unknown;
        generations?: Record<string, { pid?: unknown }>;
      };
    };
    const activeGenerationId = parsed.supervisor?.activeGenerationId;
    if (typeof activeGenerationId !== 'string' || !activeGenerationId.trim()) {
      return { reachable: true, identity: null };
    }
    const generationId = activeGenerationId.trim();
    const generationPid = parsed.supervisor?.generations?.[generationId]?.pid;
    return {
      reachable: true,
      identity: {
        generationId,
        pid:
          typeof generationPid === 'number' && Number.isInteger(generationPid) && generationPid > 0
            ? generationPid
            : null,
      },
    };
  } catch {
    return { reachable: false, identity: null };
  } finally {
    clearTimeout(timer);
  }
}

type HeavyDeployLeaseOwner = {
  pid?: unknown;
  label?: unknown;
  startedAt?: unknown;
  heartbeatAt?: unknown;
};

export type ActiveHeavyDeployLease = {
  pid: number;
  label: string;
  heartbeatAt: string;
};

const HEAVY_DEPLOY_LEASE_MAX_HEARTBEAT_AGE_MS = 60_000;

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function readActiveHeavyDeployLease(options?: {
  ownerPath?: string;
  nowMs?: number;
  processAlive?: (pid: number) => boolean;
}): ActiveHeavyDeployLease | null {
  const ownerPath =
    options?.ownerPath ??
    path.join(
      process.env.AGLIT_DEPLOY_WORK_DIR?.trim() ||
        path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai'),
      '.deploy-locks',
      'heavy-deploy.lease',
      'owner.json'
    );
  try {
    const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as HeavyDeployLeaseOwner;
    const pid = Number(owner.pid);
    const heartbeatAt =
      typeof owner.heartbeatAt === 'string'
        ? owner.heartbeatAt
        : typeof owner.startedAt === 'string'
          ? owner.startedAt
          : '';
    const heartbeatMs = Date.parse(heartbeatAt);
    const nowMs = options?.nowMs ?? Date.now();
    const processAlive = options?.processAlive ?? isProcessAlive;
    if (
      !Number.isInteger(pid) ||
      pid <= 0 ||
      !Number.isFinite(heartbeatMs) ||
      nowMs - heartbeatMs > HEAVY_DEPLOY_LEASE_MAX_HEARTBEAT_AGE_MS ||
      !processAlive(pid)
    ) {
      return null;
    }
    return {
      pid,
      label:
        typeof owner.label === 'string' && owner.label.trim() ? owner.label.trim() : 'heavy-deploy',
      heartbeatAt,
    };
  } catch {
    return null;
  }
}

function extractEmailApprovalReplyText(message: string): string {
  const normalized = message.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const quoteMarkers = [
    /^\s*On .+ wrote:\s*$/im,
    /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/im,
    /^\s*From:\s.+$/im,
  ];
  let end = normalized.length;
  for (const marker of quoteMarkers) {
    const match = normalized.match(marker);
    if (match?.index !== undefined && match.index > 0) {
      end = Math.min(end, match.index);
    }
  }
  return normalized.slice(0, end).trim() || normalized;
}

function getTimezoneOffset(date: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = dtf.formatToParts(date);
  const data: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      data[part.type] = Number.parseInt(part.value, 10);
    }
  }
  const asUTC = Date.UTC(
    data.year,
    (data.month ?? 1) - 1,
    data.day ?? 1,
    data.hour ?? 0,
    data.minute ?? 0,
    data.second ?? 0
  );

  return asUTC - date.getTime();
}

function zonedDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const naiveUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
  const offset = getTimezoneOffset(naiveUtc, timeZone);
  return new Date(naiveUtc.getTime() - offset);
}

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

function getZonedDateParts(date: Date, timeZone: string): ZonedDateParts {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const parts = dtf.formatToParts(date);
  const data: Partial<Record<string, number | string>> = {};
  for (const part of parts) {
    if (part.type === 'literal') {
      continue;
    }
    data[part.type] = part.type === 'weekday' ? part.value : Number.parseInt(part.value, 10);
  }

  const weekdayLookup: Record<string, number> = {
    sun: 0,
    mon: 1,
    tue: 2,
    wed: 3,
    thu: 4,
    fri: 5,
    sat: 6,
  };

  const weekdayRaw = typeof data.weekday === 'string' ? data.weekday.toLowerCase().slice(0, 3) : '';
  const weekday = weekdayLookup[weekdayRaw] ?? 0;

  return {
    year: Number(data.year ?? date.getUTCFullYear()),
    month: Number(data.month ?? date.getUTCMonth() + 1),
    day: Number(data.day ?? date.getUTCDate()),
    hour: Number(data.hour ?? date.getUTCHours()),
    minute: Number(data.minute ?? date.getUTCMinutes()),
    second: Number(data.second ?? date.getUTCSeconds()),
    weekday,
  };
}

function normalizeCronField(field: string): string[] {
  return field
    .split(',')
    .map(token => token.trim())
    .filter(Boolean);
}

function getValueAtPath(source: unknown, path?: string | null): unknown {
  if (!path) {
    return source;
  }

  const segments = path
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  let current: any = source;
  for (const segment of segments) {
    if (current == null) {
      return undefined;
    }
    current = current[segment as keyof typeof current];
  }
  return current;
}

function resolveTemplateValue(path: string, context: WorkflowContext): unknown {
  const normalized = path.trim();
  if (normalized.length === 0) {
    return '';
  }

  if (normalized.startsWith('workflow.')) {
    const workflowContext = {
      taskId: context.taskId,
      taskName: context.taskName,
      runId: context.runId,
      sessionId: context.sessionId,
      triggeredAt: context.triggeredAt,
      trigger: context.trigger,
      triggerSource: context.triggerSource,
      event: context.event,
      runtime: context.runtime,
      results: context.results,
    };
    return getValueAtPath(workflowContext, normalized.slice('workflow.'.length));
  }

  if (normalized.startsWith('parameters.')) {
    return getValueAtPath(context.runtime?.parameters, normalized.slice('parameters.'.length));
  }

  if (normalized.startsWith('results.')) {
    return getValueAtPath(context.results, normalized.slice('results.'.length));
  }

  if (normalized.startsWith('webhook.')) {
    const webhook = context.results.webhook;
    return getValueAtPath(webhook, normalized.slice('webhook.'.length));
  }

  return getValueAtPath(context.results, normalized);
}

function resolveTemplateString(value: string, context: WorkflowContext): string {
  return value.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, raw) => {
    const resolved = resolveTemplateValue(String(raw), context);
    if (resolved === undefined || resolved === null) {
      return '';
    }
    if (typeof resolved === 'object') {
      return JSON.stringify(resolved);
    }
    return String(resolved);
  });
}

function resolveToolArguments(value: unknown, context: WorkflowContext): unknown {
  if (typeof value === 'string') {
    return resolveTemplateString(value, context);
  }

  if (Array.isArray(value)) {
    return value.map(item => resolveToolArguments(item, context));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.reduce<Record<string, unknown>>((acc, [key, entryValue]) => {
      acc[key] = resolveToolArguments(entryValue, context);
      return acc;
    }, {});
  }

  return value;
}

function matchesCronField(value: number, field: string): boolean {
  if (field === '*') {
    return true;
  }

  const tokens = normalizeCronField(field);
  for (const token of tokens) {
    if (token.includes('/')) {
      const [base, stepRaw] = token.split('/');
      const step = parseInteger(stepRaw);
      if (!step || step <= 0) {
        continue;
      }
      if (base === '*') {
        if (value % step === 0) {
          return true;
        }
        continue;
      }
      const baseValue = parseInteger(base);
      if (baseValue !== null && (value - baseValue) % step === 0 && value >= baseValue) {
        return true;
      }
      continue;
    }

    if (token.includes('-')) {
      const [startRaw, endRaw] = token.split('-');
      const start = parseInteger(startRaw);
      const end = parseInteger(endRaw);
      if (start !== null && end !== null && value >= start && value <= end) {
        return true;
      }
      continue;
    }

    const exact = parseInteger(token);
    if (exact !== null && exact === value) {
      return true;
    }
  }

  return false;
}

function matchesCronExpression(expression: string, parts: ZonedDateParts): boolean {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== CRON_FIELDS) {
    return false;
  }

  const [minuteField, hourField, domField, monthField, dowField] = fields;

  return (
    matchesCronField(parts.minute, minuteField) &&
    matchesCronField(parts.hour, hourField) &&
    matchesCronField(parts.day, domField) &&
    matchesCronField(parts.month, monthField) &&
    matchesCronField(parts.weekday, dowField === '7' ? '0' : dowField)
  );
}

function parseTimeOfDay(value: unknown): { hour: number; minute: number } | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

function computeEarliestTriggerTime(trigger: TimeBasedTrigger): Date | null {
  const time = parseTimeOfDay(trigger.timeOfDay);
  if (!time || typeof trigger.startDate !== 'string') {
    return null;
  }
  const [year, month, day] = trigger.startDate.split('-').map(part => Number.parseInt(part, 10));
  if (!year || !month || !day) {
    return null;
  }

  try {
    return zonedDateTimeToUtc(year, month, day, time.hour, time.minute, trigger.timezone);
  } catch (error) {
    console.warn('⚠️ [TaskScheduler] Failed to compute earliest trigger time:', error);
    return null;
  }
}

function getTimeTrigger(triggers: TaskTrigger[] | null | undefined): TimeBasedTrigger | null {
  if (!Array.isArray(triggers)) {
    return null;
  }
  const match = triggers.find(trigger => trigger.type === 'time');
  return (match as TimeBasedTrigger) ?? null;
}

function getEmailTriggers(
  triggers: TaskTrigger[] | null | undefined
): Array<Extract<TaskTrigger, { type: 'email' }>> {
  if (!Array.isArray(triggers)) {
    return [];
  }
  return triggers.filter(trigger => trigger.type === 'email') as Array<
    Extract<TaskTrigger, { type: 'email' }>
  >;
}

function getEmailReplyMailboxForInbound(
  emailRelayService: TaskEmailRelayService,
  triggers: TaskTrigger[] | null | undefined,
  inbound: EmailInboundMessage
): string | null {
  for (const trigger of getEmailTriggers(triggers)) {
    if (!matchesInboundEmailTrigger(inbound, trigger)) {
      continue;
    }
    const mailbox = emailRelayService.resolveReplyMailboxIdentity(trigger, inbound);
    return mailbox === 'default' ? null : mailbox;
  }
  return null;
}

function shouldProcessEmailTaskTriggers(task: Task): boolean {
  // Managed employee VMs can see workspace-wide task definitions. Never let the
  // launcher enable flag turn those other employees' email tasks into local pollers.
  if (
    process.env.AGLIT_MANAGED_DEVICE === '1' &&
    task.systemTaskKey?.startsWith('managed-employee-email:') !== true
  ) {
    return false;
  }
  const configured = process.env.AGLIT_EMAIL_TASK_TRIGGERS_ENABLED?.trim().toLowerCase();
  return !configured || ['1', 'true', 'yes', 'on'].includes(configured);
}

function getEmailTriggerDeniedAction(
  trigger: Extract<TaskTrigger, { type: 'email' }>
): 'ignore' | 'reply_and_stop' {
  return trigger.onDenied?.action === 'reply_and_stop' ? 'reply_and_stop' : 'ignore';
}

function matchesWebhookTrigger(
  triggers: TaskTrigger[] | null | undefined,
  event: WebhookEvent
): boolean {
  if (!Array.isArray(triggers)) {
    return false;
  }
  return triggers.some(trigger => {
    if (trigger.type !== 'webhook') {
      return false;
    }
    const webhookTrigger = trigger as { eventType?: string };
    if (!webhookTrigger.eventType || webhookTrigger.eventType !== event.eventType) {
      return false;
    }
    return true;
  });
}

function computeNextRunForDaily(trigger: TimeBasedTrigger, from: Date): Date | null {
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const parts = getZonedDateParts(from, trigger.timezone);
  let candidate = zonedDateTimeToUtc(
    parts.year,
    parts.month,
    parts.day,
    at.hour,
    at.minute,
    trigger.timezone
  );

  const earliest = computeEarliestTriggerTime(trigger);
  if (earliest && candidate < earliest) {
    candidate = earliest;
  }

  if (candidate > from) {
    return candidate;
  }

  // Move forward one day in the target timezone
  const nextDayBase = new Date(candidate.getTime() + 24 * 60 * 60 * 1000);
  const nextParts = getZonedDateParts(nextDayBase, trigger.timezone);
  return zonedDateTimeToUtc(
    nextParts.year,
    nextParts.month,
    nextParts.day,
    at.hour,
    at.minute,
    trigger.timezone
  );
}

function computeNextRunForHourly(trigger: TimeBasedTrigger, from: Date): Date | null {
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const parts = getZonedDateParts(from, trigger.timezone);
  let candidate = zonedDateTimeToUtc(
    parts.year,
    parts.month,
    parts.day,
    parts.hour,
    at.minute,
    trigger.timezone
  );

  const earliest = computeEarliestTriggerTime(trigger);
  if (earliest && candidate < earliest) {
    candidate = earliest;
  }

  if (candidate > from) {
    return candidate;
  }

  // Move forward one hour in the target timezone.
  const nextHourBase = new Date(candidate.getTime() + 60 * 60 * 1000);
  const nextParts = getZonedDateParts(nextHourBase, trigger.timezone);
  return zonedDateTimeToUtc(
    nextParts.year,
    nextParts.month,
    nextParts.day,
    nextParts.hour,
    at.minute,
    trigger.timezone
  );
}

function computeNextRunForWeekly(trigger: TimeBasedTrigger, from: Date): Date | null {
  if (!trigger.daysOfWeek || trigger.daysOfWeek.length === 0) {
    return null;
  }
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const uniqueDays = Array.from(new Set(trigger.daysOfWeek)).map(day => (day === 7 ? 0 : day));
  uniqueDays.sort((a, b) => a - b);

  const earliest = computeEarliestTriggerTime(trigger);
  let candidate = earliest && earliest > from ? earliest : from;

  for (let i = 0; i < 14; i += 1) {
    const parts = getZonedDateParts(candidate, trigger.timezone);
    for (const targetDay of uniqueDays) {
      if (parts.weekday > targetDay) {
        continue;
      }

      const dayDelta = targetDay - parts.weekday;
      const base = new Date(candidate.getTime() + dayDelta * 24 * 60 * 60 * 1000);
      const baseParts = getZonedDateParts(base, trigger.timezone);
      const potential = zonedDateTimeToUtc(
        baseParts.year,
        baseParts.month,
        baseParts.day,
        at.hour,
        at.minute,
        trigger.timezone
      );

      if (potential > from && (!earliest || potential >= earliest)) {
        return potential;
      }
    }

    candidate = new Date(candidate.getTime() + 7 * 24 * 60 * 60 * 1000);
  }

  return null;
}

function computeNextRunForMonthly(trigger: TimeBasedTrigger, from: Date): Date | null {
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const earliest = computeEarliestTriggerTime(trigger);
  if (earliest && earliest > from) {
    return earliest;
  }

  const startParts = trigger.startDate.split('-').map(token => Number.parseInt(token, 10));
  if (startParts.length !== 3) {
    return null;
  }
  const dayOfMonth = startParts[2];

  let candidate = from;
  for (let i = 0; i < 24; i += 1) {
    const parts = getZonedDateParts(candidate, trigger.timezone);
    const base = zonedDateTimeToUtc(
      parts.year,
      parts.month,
      dayOfMonth,
      at.hour,
      at.minute,
      trigger.timezone
    );

    if (base > from && (!earliest || base >= earliest)) {
      return base;
    }

    const nextMonth = new Date(candidate.getTime());
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    candidate = nextMonth;
  }

  return null;
}

function computeNextRunForCron(trigger: TimeBasedTrigger, from: Date): Date | null {
  if (!trigger.cronExpression) {
    return null;
  }

  const earliest = computeEarliestTriggerTime(trigger);
  let candidate = new Date(Math.max(from.getTime(), earliest?.getTime() ?? from.getTime()));
  candidate = new Date(candidate.getTime() - (candidate.getTime() % MS_PER_MINUTE) + MS_PER_MINUTE);

  for (let i = 0; i < 60 * 24 * 400; i += 1) {
    const parts = getZonedDateParts(candidate, trigger.timezone);
    if (matchesCronExpression(trigger.cronExpression, parts)) {
      if (!earliest || candidate >= earliest) {
        return candidate;
      }
    }
    candidate = new Date(candidate.getTime() + MS_PER_MINUTE);
  }

  return null;
}

function computeNextRunAt(trigger: TimeBasedTrigger, from: Date): Date | null {
  switch (trigger.frequency) {
    case 'once': {
      const earliest = computeEarliestTriggerTime(trigger);
      if (!earliest) {
        return null;
      }
      return earliest > from ? earliest : null;
    }
    case 'hourly':
      return computeNextRunForHourly(trigger, from);
    case 'daily':
      return computeNextRunForDaily(trigger, from);
    case 'weekly':
      return computeNextRunForWeekly(trigger, from);
    case 'monthly':
      return computeNextRunForMonthly(trigger, from);
    case 'custom':
      return computeNextRunForCron(trigger, from);
    default:
      return null;
  }
}

function cloneContext(context: WorkflowContext): Record<string, unknown> {
  return JSON.parse(JSON.stringify(context));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function coerceOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isSyntheticTaskSessionId(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith('task-');
}

function coerceNativeSessionId(value: unknown): string | undefined {
  const sessionId = coerceOptionalString(value);
  if (!sessionId || isSyntheticTaskSessionId(sessionId) || sessionId === 'hidden') {
    return undefined;
  }
  return sessionId;
}

export function getConfiguredTaskEmployeeId(task: Pick<Task, 'sequence'>): string | undefined {
  return getTaskDefinitionEmployeeId(task);
}

function toTaskExecutionMetadata(value: unknown): TaskExecutionMetadata {
  if (!isRecord(value)) {
    return { ...DEFAULT_TASK_EXECUTION_METADATA };
  }

  const autoApproveTools =
    typeof value['autoApproveTools'] === 'boolean'
      ? value['autoApproveTools']
      : DEFAULT_TASK_EXECUTION_METADATA.autoApproveTools;

  return {
    autoApproveTools,
  };
}

function getTaskExecutionMetadata(node: Extract<TaskActionNode, { type: 'call-tool' }>) {
  const metadata = isRecord(node.config.metadata) ? node.config.metadata : null;
  return toTaskExecutionMetadata(metadata?.[TASK_EXECUTION_METADATA_KEY]);
}

function mergeTaskExecutionMetadata(
  base: TaskExecutionMetadata,
  override: Partial<TaskExecutionMetadata> | undefined
): TaskExecutionMetadata {
  if (!override) {
    return base;
  }
  return {
    autoApproveTools:
      typeof override.autoApproveTools === 'boolean'
        ? override.autoApproveTools
        : base.autoApproveTools,
  };
}

function isToolError(result: unknown): boolean {
  if (!isRecord(result)) {
    return false;
  }
  return result['is_error'] === true || result['isError'] === true;
}

function isTaskSchedulingDisabled(task: Task): boolean {
  return (
    isDeviceMaintenanceTask(task) ||
    task.delegatedExecution?.role === 'manager' ||
    task.status === 'paused' ||
    task.status === 'draft'
  );
}

function isTaskTerminalForAutomaticScheduling(task: Task): boolean {
  const status =
    typeof (task as { status?: unknown }).status === 'string'
      ? (task as { status: string }).status
      : '';
  return status === 'completed' || status === 'cancelled';
}

export function isCompletedTaskRunOwnedBySession(
  task: { status: Task['status']; chatSessionId?: string },
  run: Pick<DurableTaskRun, 'sessionId'>,
  persistedRun: { status: TaskRunDetail['status']; chatSessionId?: string } | null,
  hasCompletedSessionHandoff = false
): boolean {
  return Boolean(
    task.status === 'completed' &&
    run.sessionId &&
    persistedRun &&
    (persistedRun.status === 'running' ||
      persistedRun.status === 'succeeded' ||
      (persistedRun.status === 'pending' && hasCompletedSessionHandoff)) &&
    persistedRun.chatSessionId === run.sessionId &&
    (!task.chatSessionId || task.chatSessionId === run.sessionId)
  );
}

function collectToolResultText(value: unknown, output: string[] = []): string[] {
  if (typeof value === 'string') {
    output.push(value);
    return output;
  }
  if (!value || typeof value !== 'object') {
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach(item => collectToolResultText(item, output));
    return output;
  }

  const record = value as Record<string, unknown>;
  const content = record.content;
  if (Array.isArray(content)) {
    content.forEach(item => collectToolResultText(item, output));
  }
  collectToolResultText(record.text, output);
  collectToolResultText(record.message, output);
  collectToolResultText(record.reason, output);
  collectToolResultText(record.error, output);

  const meta = isRecord(record._meta) ? record._meta : null;
  if (meta) {
    collectToolResultText(meta.reason, output);
    collectToolResultText(meta.error, output);
    collectToolResultText(meta.message, output);
  }

  return output;
}

function getNonzeroToolExitMessage(result: unknown): string | null {
  const pending = [result];
  const visited = new Set<object>();

  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || visited.has(value)) {
      continue;
    }
    visited.add(value);

    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }

    const record = value as Record<string, unknown>;
    const rawExitCode = record.exitCode ?? record.exit_code;
    const exitCode =
      typeof rawExitCode === 'number'
        ? rawExitCode
        : typeof rawExitCode === 'string' && rawExitCode.trim() !== ''
          ? Number(rawExitCode)
          : Number.NaN;
    if (Number.isFinite(exitCode) && exitCode !== 0) {
      return `Exited with code: ${exitCode}`;
    }

    pending.push(...Object.values(record));
  }

  for (const text of collectToolResultText(result)) {
    const match = text.match(/(?:^|\r?\n)\s*Exited with code:\s*(-?\d+)\s*(?:\r?\n|$)/i);
    if (match) {
      const exitCode = Number(match[1]);
      if (Number.isFinite(exitCode) && exitCode !== 0) {
        return `Exited with code: ${exitCode}`;
      }
    }
  }

  return null;
}

function getProviderLimitMessage(result: unknown): string | null {
  const text = collectToolResultText(result).join('\n').toLowerCase();
  if (!text) {
    return null;
  }
  if (text.includes('provider quota') || text.includes('quota or rate limit')) {
    return 'Provider quota or rate limit reached';
  }
  if (text.includes('rate limit') || text.includes('rate-limit') || text.includes('429')) {
    return 'Provider rate limit reached';
  }
  return null;
}

/**
 * Convert explicit process/runtime termination evidence into task failure. Keep
 * this deliberately narrower than arbitrary result prose: a successful tool
 * may legitimately discuss timeouts or signals in its business output.
 */
function getToolRuntimeFailureMessage(result: unknown): string | null {
  const pending = [result];
  const visited = new Set<object>();

  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || visited.has(value)) continue;
    visited.add(value);
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }

    const record = value as Record<string, unknown>;
    const timedOut = record.timedOut ?? record.timed_out;
    if (timedOut === true) return 'Tool execution timed out';

    const rawSignal = record.signal ?? record.signalCode ?? record.signal_code;
    if (typeof rawSignal === 'string' && rawSignal.trim()) {
      return `Tool process terminated by signal ${rawSignal.trim().toUpperCase()}`;
    }

    const processStatus = record.processStatus ?? record.process_status;
    if (
      typeof processStatus === 'string' &&
      ['failed', 'error', 'killed', 'terminated', 'timed_out', 'timeout'].includes(
        processStatus.trim().toLowerCase()
      )
    ) {
      return `Tool process ${processStatus.trim().toLowerCase()}`;
    }
    pending.push(...Object.values(record));
  }

  for (const text of collectToolResultText(result)) {
    if (
      /^\s*(?:process\s+)?(?:was\s+)?(?:killed|terminated)\s+(?:by|with)\s+SIGKILL\s*$/im.test(text)
    ) {
      return 'Tool process terminated by signal SIGKILL';
    }
    if (/^\s*timed out waiting for (?:a )?final response\.?\s*$/im.test(text)) {
      return 'Timed out waiting for final response';
    }
  }
  return null;
}

function getSessionIdFromToolResult(result: unknown): string | null {
  if (!isRecord(result)) {
    return null;
  }
  const rawMeta = result['_meta'];
  const meta = isRecord(rawMeta) ? rawMeta : null;
  const raw = meta?.['sessionId'] ?? meta?.['session_id'];
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getEmployeeIdFromToolResult(result: unknown): string | null {
  if (!isRecord(result)) {
    return null;
  }
  const rawMeta = result['_meta'];
  const meta = isRecord(rawMeta) ? rawMeta : null;
  const raw = meta?.['employeeId'] ?? meta?.['employee_id'];
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isAwaitFinalMessageTimedOut(result: unknown): boolean {
  if (!isRecord(result)) {
    return false;
  }
  const rawMeta = result['_meta'];
  const meta = isRecord(rawMeta) ? rawMeta : null;
  if (!meta) {
    return false;
  }
  return (
    meta['awaitFinalMessageTimedOut'] === true || meta['await_final_message_timed_out'] === true
  );
}

function hasFinalMessageCompletionEvidence(result: unknown): boolean {
  if (!isRecord(result)) {
    return false;
  }
  const rawMeta = result['_meta'];
  const meta = isRecord(rawMeta) ? rawMeta : null;
  if (!meta) {
    return false;
  }
  return isCanonicalTaskFinalMessageMetadata(meta);
}

function isTodoResolvedForTaskCompletion(item: Record<string, unknown>): boolean {
  const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
  if (status === 'completed') {
    return true;
  }
  if (status !== 'cancelled') {
    return false;
  }
  const cancelledType =
    typeof (item.cancelledType ?? item.cancelled_type) === 'string'
      ? String(item.cancelledType ?? item.cancelled_type)
          .trim()
          .toLowerCase()
      : '';
  return ['duplicate', 'superseded', 'no_longer_needed'].includes(cancelledType);
}

const PLACEHOLDER_TASK_PROMPTS = new Set([
  'describe the task that should be performed.',
  'describe the task that should be performed',
]);

function isPlaceholderTaskPrompt(value: unknown): boolean {
  return typeof value === 'string' && PLACEHOLDER_TASK_PROMPTS.has(value.trim().toLowerCase());
}

function isAwaitFinalMessageRequested(toolArgs: Record<string, unknown>): boolean {
  const completionMode =
    typeof toolArgs.completion_mode === 'string'
      ? toolArgs.completion_mode.trim().toLowerCase()
      : typeof toolArgs.completionMode === 'string'
        ? toolArgs.completionMode.trim().toLowerCase()
        : '';
  return (
    toolArgs.await_final_message === true ||
    toolArgs.awaitFinalMessage === true ||
    completionMode === 'finalized'
  );
}

function isAwaitFinalMessageBlockedByUnresolvedTodos(result: unknown): boolean {
  if (!isRecord(result)) {
    return false;
  }
  const rawMeta = result['_meta'];
  const meta = isRecord(rawMeta) ? rawMeta : null;
  if (!meta) {
    return false;
  }
  return (
    meta['awaitFinalMessageBlockedByUnresolvedTodos'] === true ||
    meta['await_final_message_blocked_by_unresolved_todos'] === true
  );
}

const TASK_CONTEXT_TEXT_LIMIT = 8_000;
const TASK_EVIDENCE_REFERENCE_KEYS = new Set([
  'executionId',
  'toolExecutionId',
  'sessionId',
  'screenshotPath',
  'outputPath',
  'framePath',
  'assetUrl',
  'url',
]);

function collectTaskEvidenceReferences(value: unknown, output: string[], depth = 0): void {
  if (depth > 4 || output.length >= 20 || !isRecord(value)) {
    return;
  }
  for (const [key, candidate] of Object.entries(value)) {
    if (
      TASK_EVIDENCE_REFERENCE_KEYS.has(key) &&
      typeof candidate === 'string' &&
      candidate.trim().length > 0
    ) {
      output.push(`${key}: ${candidate.trim().slice(0, 1_000)}`);
      if (output.length >= 20) return;
    } else if (isRecord(candidate)) {
      collectTaskEvidenceReferences(candidate, output, depth + 1);
    } else if (Array.isArray(candidate)) {
      for (const item of candidate.slice(0, 10)) {
        collectTaskEvidenceReferences(item, output, depth + 1);
        if (output.length >= 20) return;
      }
    }
  }
}

function buildScopedTaskSessionContext(task: Task, context: WorkflowContext): string {
  const taskRecord = task as Task & { objective?: unknown; description?: unknown };
  const objective =
    coerceOptionalString(taskRecord.objective) ??
    coerceOptionalString(taskRecord.description) ??
    task.name ??
    task.id;
  const nodeState = Object.values(context.nodes).map(node => `${node.id}: ${node.status}`);
  const evidenceReferences: string[] = [];
  collectTaskEvidenceReferences(context.results, evidenceReferences);
  return [
    'TASK-SCOPED CONTEXT (bounded; no parent/root conversation history is inherited)',
    'Execution policy: This is a scheduled/delegated task run, not a live voice turn. Do not call p1_system action=speak merely to acknowledge the task. Start the requested work directly and keep todos current.',
    'Proof policy: Validate the requested outcome in the real product surface. Try production first when it is the target. If proof tooling, auth restore, transport, deployment, or the production runtime fails, repair the repo-owned failure, validate through the real local product UI, deploy the validated fix, and retry production proof. Do not cancel todos or claim completion until these checks pass.',
    'Clarification policy: Request clarification only for genuinely unavailable input or a required user-only action. A CAPTCHA label alone is not a blocker: solve the visible challenge with supported browser or desktop input, inspect failed attempts, and retry with corrections. Ask for help only after multiple genuine attempts fail. Repair and retry recoverable runtime, authentication, tooling, development, deployment, and proof failures.',
    `Task ID: ${task.id}`,
    `Run ID: ${context.runId}`,
    `Objective: ${String(objective).slice(0, 6_000)}`,
    `Current run state: ${nodeState.length > 0 ? nodeState.join(', ') : 'starting'}`,
    evidenceReferences.length > 0
      ? `Existing evidence references:\n${evidenceReferences.map(item => `- ${item}`).join('\n')}`
      : 'Existing evidence references: none',
  ]
    .join('\n')
    .slice(0, TASK_CONTEXT_TEXT_LIMIT);
}

function isEmailRelayFinalResponseMissing(result: unknown): boolean {
  if (!isRecord(result)) {
    return false;
  }
  const rawMeta = result['_meta'];
  const meta = isRecord(rawMeta) ? rawMeta : null;
  if (!meta) {
    return false;
  }
  return (
    meta['emailRelayFinalResponseMissing'] === true ||
    meta['email_relay_final_response_missing'] === true ||
    (meta['emailRelayFinalResponseRequired'] === true &&
      meta['emailRelayFinalResponseDelivered'] !== true)
  );
}

function isTaskResumptionDisabled(): boolean {
  const raw = process.env.AGLIT_DISABLE_TASK_RESUMPTION?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function resumeTaskSession(
  sessionId: string,
  query?: string
): ReturnType<typeof resumePausedSession> {
  if (isTaskResumptionDisabled()) {
    console.warn(`⏸️ [TaskScheduler] Task resumption disabled; not resuming session ${sessionId}`);
    return { resumed: false, reason: 'disabled_by_env' } as ReturnType<typeof resumePausedSession>;
  }
  return resumePausedSession(sessionId, query);
}

@singleton()
export class TaskSchedulerService {
  private aideControllerInstance: AideControllerService | null = null;
  private get aideController(): AideControllerService {
    return this.aideControllerInstance ??= new AideControllerService(container.resolve(FileStorageManager));
  }

  /** Called only by the current durable scheduler generation. A controller owns
   * no provider and consumes no execution slot; its normal children do. */
  private async advanceAideController(run: DurableTaskRun): Promise<boolean> {
    const journal = await this.aideController.read(run.id, run.taskId);
    if (!journal) return false;
    if (journal.root.taskId !== run.taskId || journal.root.sessionId !== run.sessionId)
      throw new Error('AIDE root durable identity mismatch');
    if (!['waiting', 'starting', 'running'].includes(run.state)) return true;
    const rootTask = await this.taskService.getTaskForExecution(run.taskId);
    if (!rootTask || rootTask.status === 'paused' || rootTask.status === 'completed') return true;
    const leaseMs = Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000);
    if (run.state === 'waiting' || run.ownerId !== this.leaseOwnerId) {
      if (!(await this.claimDurableRun(run.id, this.leaseOwnerId, leaseMs))) return true;
    }
    if (run.state !== 'running' && !(await this.durableRuntime.markRunning(run.id, this.leaseOwnerId))) return true;
    if (!(await this.durableRuntime.heartbeat(run.id, this.leaseOwnerId, leaseMs))) return true;
    const incompleteDependencies = await this.taskService.getIncompleteDependencyIds(rootTask);
    if (incompleteDependencies.length || isTaskResumptionDisabled()) return true;
    const result = await this.aideController.step(run.id, run.taskId, {
      task: id => this.taskService.getTaskForExecution(id),
      run: (taskId, runId) => this.taskService.getTaskRun(taskId, runId),
      occurrence: async id => {
        const occurrence = await this.durableRuntime.get(id);
        return occurrence ? { taskId: occurrence.taskId, sessionId: occurrence.sessionId ?? null, state: occurrence.state } : null;
      },
      create: (payload, taskId) => this.taskService.createTask(payload, { taskId }),
      dispatch: occurrence => this.runTaskNow(occurrence.taskId, {
        triggerSource: 'scenario', runtime: { runId: occurrence.runId, sessionId: occurrence.sessionId },
      }),
      inspect: input => inspectAideReview({
        goalSha256: input.journal.goalSha256,
        criterionSha256: input.journal.criteria[0].descriptionSha256,
        producerTask: input.producerTask, producerRun: input.producerRun,
        reviewerTask: input.reviewerTask, reviewerRun: input.reviewerRun,
        history: container.resolve(ChatHistoryService),
      }),
    });
    if (!result) return true;
    const persisted = await this.taskService.getTaskRun(run.taskId, run.id);
    if (!persisted) throw new Error('AIDE original root receipt missing');
    const summary = result.terminal === 'accepted'
      ? 'Your request passed independent review.'
      : result.hold ? `Waiting: ${result.hold}`
      : result.reviewer ? 'Checking the result.' : 'Working on your request.';
    if (result.terminal === 'accepted') {
      const finishedAt = new Date();
      const currentTask = await this.taskService.getTaskForExecution(rootTask.id);
      if (!currentTask || aideTaskDefinitionSha256(currentTask) !== result.definitionSha256) return true;
      const timeTrigger = getTimeTrigger(currentTask.trigger);
      const recurring = Boolean(timeTrigger && timeTrigger.frequency !== 'once');
      const next = recurring && timeTrigger ? computeNextRunAt(timeTrigger, finishedAt) : null;
      if (!(await this.taskService.acceptAideControllerIfCurrent(currentTask, run.id, this.leaseOwnerId,
        next?.toISOString() ?? null, recurring || getEmailTriggers(currentTask.trigger).length > 0 ? 'active' : 'completed')))
        return true;
      await this.taskService.recordTaskRun(run.taskId, { ...persisted, status: 'succeeded', finishedAt: finishedAt.toISOString(), summary });
    } else if (persisted.summary !== summary) {
      await this.taskService.recordTaskRun(run.taskId, { ...persisted, status: 'running', summary });
    }
    const acceptedReview = result.records.find(record => record.review?.outcome === 'accepted')?.review;
    let artifacts: Array<{ path: string; sha256: string }> = [];
    if (acceptedReview?.inspectionReceipt) {
      const receipt = JSON.parse(acceptedReview.inspectionReceipt) as { proofs?: Array<{ artifactPath?: string; artifactSha256?: string }> };
      artifacts = (receipt.proofs ?? []).flatMap(proof => typeof proof.artifactPath === 'string' && typeof proof.artifactSha256 === 'string'
        ? [{ path: proof.artifactPath, sha256: proof.artifactSha256 }] : []);
    }
    await container.resolve(ChatAideAdmissionService).progress(run.taskId, run.id,
      acceptedReview ? `${summary}\n\n${acceptedReview.feedback}` : summary,
      result.terminal === 'accepted', artifacts);
    return true;
  }
  private readonly intervalMs: number;
  private readonly startupAtMs = Date.now();
  private readonly leaseKey = 'worker:scheduler';
  private readonly leaseOwnerId = `${process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || 'local'}:${process.pid}`;
  private readonly leaseStaleMs: number;
  private timer: NodeJS.Timeout | null = null;
  private taskProgressTimer: NodeJS.Timeout | null = null;
  private taskTruthMaintenanceTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private tickInFlight: Promise<void> | null = null;
  private tickInFlightStartedAt = 0;
  private leaseCheckInFlight: Promise<void> | null = null;
  private durableMaintenanceInFlight: Promise<void> | null = null;
  private emailTriggerTickInFlight: Promise<void> | null = null;
  private readonly runningTaskCounts = new Map<string, number>();
  private readonly runningTaskKeyCounts = new Map<string, number>();
  private readonly runningTaskStartedAt = new Map<string, number>();
  private readonly cancelRequested = new Set<string>();
  private readonly cancellationWaiters = new Map<string, Set<() => void>>();
  private readonly inFlightEmailMessageIds = new Set<string>();
  private readonly inspectedOneTimeTaskRunFingerprints = new Map<string, string>();
  private durableRecoveryTaskIds = new Set<string>();
  private durableRecoveryPriorityBarrier: DurableTaskPriority | null = null;
  private dependencyBlockedDurableRunIds = new Set<string>();
  private includeFailedDurableRecoveryCandidates = true;
  private readonly reconciledFailedDurableRunIds = new Set<string>();
  private inactiveGenerationLogAt = 0;
  private lastVerifiedActiveGeneration: ActiveRuntimeGenerationIdentity | null = null;
  private liveTaskProcessSessionIds = new Set<string>();
  private liveTaskProcessPidBySessionId = new Map<string, number>();
  private liveTaskProcessScanStartedAt = 0;
  private liveTaskProcessScanInFlight: Promise<void> | null = null;
  private scheduledTaskSnapshot: Task[] = [];
  private scheduledTaskSnapshotAt = 0;
  private taskTruthMaintenanceInFlight: Promise<void> | null = null;
  private taskProgressInFlight: Promise<void> | null = null;
  private readonly compactedLegacyTodoScaffoldSessions = new Set<string>();
  private readonly repairedRecoveredSessionScopes = new Set<string>();
  private backfillRequested = false;
  private backfillTimer: NodeJS.Timeout | null = null;

  constructor(
    @inject(TaskService) private readonly taskService: TaskService,
    @inject(ToolsProviderService) private readonly toolsProviderService: ToolsProviderService,
    @inject(DesktopService) private readonly desktopService: DesktopService,
    @inject(PendingUserMessageService)
    private readonly pendingUserMessageService: PendingUserMessageService,
    @inject(TaskSlackRelayService) private readonly slackRelayService: TaskSlackRelayService,
    @inject(TaskEmailRelayService) private readonly emailRelayService: TaskEmailRelayService,
    @inject(DurableTaskRuntimeStore)
    private readonly durableRuntime: DurableTaskRuntimeStore = container.resolve(
      DurableTaskRuntimeStore
    ),
    @inject(TaskRunEnqueueService)
    private readonly taskRunEnqueue: TaskRunEnqueueService = container.resolve(
      TaskRunEnqueueService
    ),
    @inject(SessionTodoService)
    private readonly sessionTodoService: SessionTodoService = container.resolve(SessionTodoService)
  ) {
    const intervalOverride = Number.parseInt(process.env.AGLIT_TASK_POLL_INTERVAL_MS ?? '', 10);
    // A scheduler tick currently evaluates the persisted task catalogue. Allowing a five-second
    // override turns that bounded scan into continuous background I/O on larger workspaces and can
    // starve the providers the scheduler is meant to supervise. Thirty seconds is already much
    // faster than the user-visible task/status cadence and keeps an accidental stale dev override
    // from becoming a permanent CPU and memory drain.
    this.intervalMs =
      Number.isFinite(intervalOverride) && intervalOverride >= DEFAULT_TASK_POLL_INTERVAL_MS
        ? intervalOverride
        : DEFAULT_TASK_POLL_INTERVAL_MS;
    this.leaseStaleMs = Math.max(this.intervalMs * 2, 120_000);
  }

  start(): void {
    if (this.timer || this.taskTruthMaintenanceTimer || this.disposed) {
      appendTaskSchedulerDebugLog('start.skipped', {
        hasTimer: Boolean(this.timer),
        disposed: this.disposed,
      });
      return;
    }
    appendTaskSchedulerDebugLog('start', {
      intervalMs: this.intervalMs,
      disabledEnv: process.env.AGLIT_DISABLE_TASK_SCHEDULER ?? null,
      supervisedGeneration: process.env.AGLIT_SUPERVISED_GENERATION ?? null,
      leaseKey: this.leaseKey,
    });
    this.runTickIfIdle('Initial');
    this.runTaskProgressCadenceIfIdle('Initial');
    this.timer = setInterval(() => {
      this.runTickIfIdle('Scheduled');
    }, this.intervalMs);
    const taskProgressScanIntervalMs = Math.min(
      this.intervalMs,
      Math.max(1_000, Math.floor(getTaskProgressIntervalMs() / 4))
    );
    this.taskProgressTimer = setInterval(() => {
      this.runTaskProgressCadenceIfIdle('Scheduled');
    }, taskProgressScanIntervalMs);
    this.taskTruthMaintenanceTimer = setInterval(() => {
      this.runTaskTruthMaintenanceIfIdle();
    }, DEFAULT_TASK_TRUTH_MAINTENANCE_INTERVAL_MS);
    console.log(
      `⏱️ [TaskScheduler] Started with poll interval ${Math.round(this.intervalMs / 1000)}s`
    );
  }

  private async claimDurableRun(runId: string, ownerId: string, leaseMs: number) {
    if (ownerId !== this.leaseOwnerId ||
        !(await this.tryOwnSchedulerLease('Claim', { runRecovery: false }))) return null;
    return this.durableRuntime.claim(runId, ownerId, leaseMs);
  }

  private async tryOwnSchedulerLease(
    source: string,
    options: { runRecovery?: boolean } = {}
  ): Promise<boolean> {
    const currentGenerationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || null;
    const activeGeneration = await this.resolveActiveRuntimeGenerationIdentity();
    const activeGenerationId = activeGeneration?.generationId ?? null;
    const configuredSupervisorPort = Number.parseInt(
      process.env.AGLIT_RUNTIME_SUPERVISOR_PORT ?? '',
      10
    );
    const hasConfiguredSupervisor =
      Number.isFinite(configuredSupervisorPort) && configuredSupervisorPort > 0;
    const ownsInstalledComputerUsePrimary = !currentGenerationId && !hasConfiguredSupervisor &&
      !activeGenerationId && computerUseSchedulerOwner.qualifies(PathManager.getUserDataPath());
    const ownsIsolatedLocalDevState =
      process.env.NODE_ENV !== 'production' &&
      path.basename(PathManager.getUserDataPath()) === 'Aglit AI (Dev)';
    // A bundled/HMR runtime can share the packaged app's production user-data directory while
    // still lacking a supervised generation identity. Treating that unnamed process as an
    // ordinary local scheduler lets it claim durable runs that the stable supervisor routes to
    // the active packaged generation; provider launch then fails forever on the owner mismatch.
    // Local development with its own user-data remains eligible when there is no active
    // supervised generation. Once a supervised generation is present, only that named process
    // may own the shared scheduler lease.
    if (
      !currentGenerationId &&
      !ownsIsolatedLocalDevState &&
      !ownsInstalledComputerUsePrimary &&
      (hasConfiguredSupervisor ||
        Boolean(activeGenerationId) ||
        process.env.AGLIT_RUNTIME_MODE?.trim().toLowerCase() === 'bundled')
    ) {
      await this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId);
      const nowMs = Date.now();
      if (nowMs - this.inactiveGenerationLogAt >= DEFAULT_TASK_SCHEDULER_SKIP_LOG_INTERVAL_MS) {
        this.inactiveGenerationLogAt = nowMs;
        appendTaskSchedulerDebugLog('tick.skip.unnamed_runtime', {
          source,
          currentPid: process.pid,
          activeGenerationId,
          activeGenerationPid: activeGeneration?.pid ?? null,
        });
      }
      return false;
    }
    if (currentGenerationId && currentGenerationId !== activeGenerationId) {
      await this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId);
      const nowMs = Date.now();
      if (nowMs - this.inactiveGenerationLogAt >= DEFAULT_TASK_SCHEDULER_SKIP_LOG_INTERVAL_MS) {
        this.inactiveGenerationLogAt = nowMs;
        appendTaskSchedulerDebugLog('tick.skip.inactive_generation', {
          source,
          currentGenerationId,
          activeGenerationId,
          supervisorStateAvailable: Boolean(activeGenerationId),
        });
      }
      return false;
    }
    // A dev server or terminal child can inherit the supervised generation environment. The
    // generation id alone is therefore not an ownership credential: require the supervisor's
    // canonical generation PID before this process can claim the scheduler lease. Without this
    // fence, an HMR API process can impersonate the active generation, adopt packaged providers,
    // and launch duplicate task work against the same durable database.
    if (
      currentGenerationId &&
      activeGenerationId === currentGenerationId &&
      activeGeneration?.pid !== null &&
      activeGeneration?.pid !== process.pid
    ) {
      await this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId);
      const nowMs = Date.now();
      if (nowMs - this.inactiveGenerationLogAt >= DEFAULT_TASK_SCHEDULER_SKIP_LOG_INTERVAL_MS) {
        this.inactiveGenerationLogAt = nowMs;
        appendTaskSchedulerDebugLog('tick.skip.noncanonical_generation_pid', {
          source,
          currentGenerationId,
          currentPid: process.pid,
          activeGenerationPid: activeGeneration?.pid ?? null,
        });
      }
      return false;
    }
    const acquired = await this.durableRuntime.acquireLease(
      this.leaseKey,
      this.leaseOwnerId,
      this.leaseStaleMs
    );
    if (acquired && ownsInstalledComputerUsePrimary &&
        !computerUseSchedulerOwner.qualifies(PathManager.getUserDataPath())) {
      await this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId);
      return false;
    }
    if (acquired && options.runRecovery !== false) {
      // Device maintenance is requested by Pipeline workflows. Do not recreate
      // deleted daily tasks when a runtime acquires the scheduler lease.
      // Existing schedules and paused maintenance tasks retain their saved policy.
      // Persisted provider activity is intentionally allowed to go quiet while Codex waits on a
      // long-running tool, approval, or model response. Refresh the exact session-scoped process
      // snapshot before lease renewal so a healthy provider is not mistaken for an expired one
      // merely because its activity timestamp crossed the idle threshold.
      await this.ensureLiveTaskProcessSessionIdsFresh();
      // A supervisor health timeout can outlive the scheduler lease while task providers keep
      // running through the stable supervisor. Renew those exact provider-owned runs before the
      // bulk expired-row recovery clears their provider PIDs. Recovering first creates a race in
      // which healthy work is moved to `waiting`, then has to be rediscovered from weaker session
      // evidence (and can be delayed behind unrelated backlog work).
      await this.renewOwnedProviderRunLeases(`${source}:pre-recovery`);
      const recovered = await this.durableRuntime.recoverExpired();
      if (recovered > 0) {
        appendTaskSchedulerDebugLog('durable_runtime.recovered_expired', { source, recovered });
      }
      // Establish the durable priority fence before normal scheduling can reserve a provider.
      // Resolve task ownership before projecting indexed recovery candidates so manager tracking
      // records cannot reserve recovery priority. A newly due task must not steal a slot between
      // expired-row recovery and recovery admission for an older interrupted run.
      this.updateDurableRecoveryProjection(
        await this.listLocalRecoveryCandidates({ includeFailed: false })
      );
      // Historical recovery may inspect hundreds of rows and wait for a provider to reattach.
      // Never serialize current task admission behind that maintenance pass. Atomic durable claims
      // remain the single-flight boundary if recovery and admission reach the same waiting row.
      this.runDurableMaintenanceIfIdle(source);
    }
    return acquired;
  }

  private async resolveActiveRuntimeGenerationIdentity(): Promise<ActiveRuntimeGenerationIdentity | null> {
    const lookup = await lookupActiveRuntimeGenerationIdentity();
    if (lookup.reachable) {
      this.lastVerifiedActiveGeneration = lookup.identity;
      return lookup.identity;
    }
    // A transient supervisor/control-plane stall must not stop the already-verified scheduler
    // owner. Every generation caches the same last verified identity, so retired generations stay
    // fenced while the canonical process keeps renewing the one durable scheduler lease. A
    // reachable supervisor response (including an explicit no-active-generation response) always
    // replaces this cache, and a cold process still fails closed until it verifies ownership.
    return this.lastVerifiedActiveGeneration;
  }

  private runDurableMaintenanceIfIdle(source: string): void {
    if (this.disposed || this.durableMaintenanceInFlight) return;
    const maintenance = (async () => {
      // Live provider leases were renewed synchronously before expired-row recovery. Keep the
      // slower orphan reconciliation off the admission path so historical backlog cannot stall
      // current task scheduling.
      await this.reconcileRecoveredDurableRuns();
    })()
      .catch(error => {
        appendTaskSchedulerDebugLog('durable_runtime.maintenance_error', {
          source,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (this.durableMaintenanceInFlight === maintenance) {
          this.durableMaintenanceInFlight = null;
        }
      });
    this.durableMaintenanceInFlight = maintenance;
  }

  private async renewOwnedProviderRunLeases(source: string): Promise<void> {
    const leaseMs = Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000);
    const runs = await this.durableRuntime.listOwnedProviderRuns(this.leaseOwnerId);
    const liveTaskProcessSessionIds = this.liveTaskProcessSessionIds;
    for (const run of runs) {
      const task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
      const attachedProviderAlive = Boolean(
        run.sessionId &&
        run.providerPid &&
        ((await this.isPersistedProviderInvocationAlive(
          run.sessionId,
          run.taskId,
          run.providerPid
        )) ||
          (liveTaskProcessSessionIds.has(run.sessionId) &&
            (await this.isManagedProviderProcessAlive(run.providerPid))))
      );
      if (task?.status === 'paused' && attachedProviderAlive) {
        // Pausing controls future scheduling. It must never kill an already-running provider:
        // deploy/auth/task-state races can transiently project an active task as paused, and the
        // provider remains the only owner capable of persisting its terminal handoff and todos.
        const renewed = await this.durableRuntime.heartbeat(run.id, this.leaseOwnerId, leaseMs);
        appendTaskSchedulerDebugLog('durable_runtime.paused_provider_preserved', {
          source,
          taskId: run.taskId,
          runId: run.id,
          sessionId: run.sessionId,
          providerPid: run.providerPid,
          renewed,
        });
        continue;
      }
      if (task && run.providerPid && attachedProviderAlive) {
        const incompleteDependencyIds = await this.taskService.getIncompleteDependencyIds(task);
        if (incompleteDependencyIds.length > 0) {
          // Dependencies gate admission before launch. Adding a dependency after launch must not
          // terminate Codex mid-turn; preserve the current owner and let it hand off normally.
          const renewed = await this.durableRuntime.heartbeat(run.id, this.leaseOwnerId, leaseMs);
          appendTaskSchedulerDebugLog('durable_runtime.blocked_provider_preserved', {
            source,
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
            providerPid: run.providerPid,
            incompleteDependencyIds,
            renewed,
          });
          continue;
        }
      }
      let providerPid = run.providerPid;
      let providerAlive = attachedProviderAlive;
      if (run.sessionId && !providerAlive) {
        // A surviving MCP helper is transport, not model-turn ownership. Only the persisted
        // invocation can supply a replacement provider PID; native resume retains its writer lock.
        const replacementPid = await this.readPersistedProviderInvocationPid(
          run.sessionId,
          run.taskId
        );
        const priorProviderIsDead =
          !providerPid || !(await this.isManagedProviderProcessAlive(providerPid));
        if (replacementPid && replacementPid !== providerPid && priorProviderIsDead) {
          const adopted = await this.durableRuntime.attachProviderForRun({
            runId: run.id,
            taskId: run.taskId,
            sessionId: run.sessionId,
            ownerId: this.leaseOwnerId,
            providerPid: replacementPid,
            expectedProviderPid: providerPid ?? null,
          });
          if (adopted) {
            appendTaskSchedulerDebugLog('durable_runtime.provider_replacement_adopted', {
              source,
              taskId: run.taskId,
              runId: run.id,
              sessionId: run.sessionId,
              priorProviderPid: providerPid,
              providerPid: replacementPid,
            });
            providerPid = replacementPid;
            providerAlive = true;
          }
        }
      }
      if (!run.sessionId || !providerPid || !providerAlive) {
        if (
          run.sessionId &&
          !providerAlive &&
          (await this.reconcileDurableRunTerminalHandoff(run, source))
        ) {
          continue;
        }
        if (
          providerPid &&
          !(await this.isManagedProviderProcessAlive(providerPid)) &&
          run.sessionId
        ) {
          const requeuedByOwner = await this.durableRuntime.requeueOwnedProviderRun({
            runId: run.id,
            ownerId: this.leaseOwnerId,
            providerPid,
          });
          const requeued =
            requeuedByOwner ||
            (await this.durableRuntime.requeueDeadProviderRun({
              runId: run.id,
              taskId: run.taskId,
              sessionId: run.sessionId,
              providerPid,
            }));
          if (requeued) {
            appendTaskSchedulerDebugLog('durable_runtime.dead_provider_requeued', {
              source,
              taskId: run.taskId,
              runId: run.id,
              sessionId: run.sessionId,
              providerPid,
              requeuedByOwner,
            });
            this.requestBackfillTick();
            continue;
          }
        }
        appendTaskSchedulerDebugLog('durable_runtime.provider_heartbeat_stopped', {
          source,
          taskId: run.taskId,
          runId: run.id,
          sessionId: run.sessionId,
          providerPid,
        });
        continue;
      }
      const renewed = await this.durableRuntime.heartbeat(run.id, this.leaseOwnerId, leaseMs);
      appendTaskSchedulerDebugLog('durable_runtime.provider_heartbeat', {
        source,
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        providerPid,
        renewed,
      });
      if (renewed) {
        void this.nudgeOverdueTaskProgress(run, source).catch(error => {
          appendTaskSchedulerDebugLog('task.progress_nudge.failed', {
            source,
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    }
  }

  private async nudgeOverdueTaskProgress(run: DurableTaskRun, source: string): Promise<void> {
    if (!run.sessionId || typeof run.startedAt !== 'number') return;

    const intervalMs = getTaskProgressIntervalMs();
    const interval = Math.floor((Date.now() - run.startedAt) / intervalMs);
    if (interval < 1) return;

    let task: Task | null = null;
    let employeeId: string | undefined;
    if (!this.compactedLegacyTodoScaffoldSessions.has(run.sessionId)) {
      task = await this.taskService.getTaskForExecution(run.taskId);
      employeeId = task ? getConfiguredTaskEmployeeId(task) : undefined;
      if (task && employeeId) {
        const discarded = await this.sessionTodoService.discardMessagesMatchingPrefixes(
          employeeId,
          run.sessionId,
          [LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX, TASK_PROGRESS_MESSAGE_PREFIX]
        );
        this.compactedLegacyTodoScaffoldSessions.add(run.sessionId);
        if (discarded > 0) {
          appendTaskSchedulerDebugLog('task.todo_scaffolds.compacted', {
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
            discarded,
          });
        }
      }
    }

    const progressEventKey = `task-progress:${run.taskId}:${run.id}:${interval}`;
    if (await this.durableRuntime.getEvent(progressEventKey)) return;

    const nudgeEventKey = `task-progress-nudge:${run.taskId}:${run.id}:${interval}`;
    task ??= await this.taskService.getTaskForExecution(run.taskId);
    employeeId ??= task ? getConfiguredTaskEmployeeId(task) : undefined;
    if (!task || !employeeId) return;

    const nudgeEvent = await this.durableRuntime.getEvent(nudgeEventKey);
    if (nudgeEvent) {
      if (Date.now() - nudgeEvent.createdAt < TASK_PROGRESS_NOTIFICATION_FALLBACK_GRACE_MS) {
        return;
      }

      // No authored checkpoint means there is no user-visible progress to report. A todo count or
      // an unchanged "still running" sentence is scheduler state, not progress, and sending it on
      // every interval created noisy notifications while tasks were actually stuck. Close this
      // interval durably without pushing; a later interval can still deliver a new checkpoint
      // authored by the live provider through p1_system action=speak.
      await this.durableRuntime.appendEvent({
        runId: run.id,
        type: 'task.progress_interval_suppressed',
        idempotencyKey: progressEventKey,
        payload: {
          taskId: run.taskId,
          interval,
          reason: 'no_authored_checkpoint',
        },
      });
      appendTaskSchedulerDebugLog('task.progress_notification.static_suppressed', {
        source,
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        interval,
      });
      return;
    }

    // Claim before dispatch so scheduler restarts or overlapping ticks cannot spam the session.
    // The actual notification remains independently claimed by p1_system action=speak after the agent supplies
    // a useful status sentence.
    await this.durableRuntime.appendEvent({
      runId: run.id,
      type: 'task.progress_nudge',
      idempotencyKey: nudgeEventKey,
      payload: { taskId: run.taskId, interval, sessionId: run.sessionId },
    });

    // Normal tool results already carry the durable progress hint. Do not launch a second provider
    // turn disguised as user input: that used quota, restarted otherwise healthy providers, and
    // persisted scheduler text as queue-message items. If the live provider misses the hint, the
    // bounded fallback above sends the checkpoint after the grace period.
    appendTaskSchedulerDebugLog('task.progress_nudge.awaiting_tool_hint', {
      source,
      taskId: run.taskId,
      runId: run.id,
      sessionId: run.sessionId,
      interval,
    });
  }

  private async readPersistedProviderInvocationPid(
    sessionId: string,
    expectedTaskId: string
  ): Promise<number | null> {
    try {
      const parsed = JSON.parse(
        await fs.promises.readFile(this.getPersistedProviderInvocationPath(sessionId), 'utf8')
      ) as {
        pid?: unknown;
        taskId?: unknown;
        sessionId?: unknown;
        status?: unknown;
      };
      if (parsed.status && parsed.status !== 'active') return null;
      if (parsed.sessionId !== undefined && parsed.sessionId !== sessionId) return null;
      const persistedTaskId =
        typeof parsed.taskId === 'string' && parsed.taskId.trim().length > 0
          ? parsed.taskId.trim()
          : null;
      const taskIdentityMatches =
        persistedTaskId === expectedTaskId ||
        (!persistedTaskId &&
          (await this.readActiveTaskSessionIdentityKeys(sessionId)).has(expectedTaskId));
      if (!taskIdentityMatches) return null;
      const pid = typeof parsed.pid === 'number' && Number.isFinite(parsed.pid) ? parsed.pid : null;
      return pid && (await this.isManagedProviderProcessAlive(pid)) ? pid : null;
    } catch {
      return null;
    }
  }

  private async restartRecoveredTaskProvider(
    task: Task,
    run: DurableTaskRun
  ): Promise<{ providerPid: number | null; dispatched: boolean }> {
    if (!run.sessionId || isTaskSchedulingDisabled(task)) {
      return { providerPid: null, dispatched: false };
    }
    const employeeId = getConfiguredTaskEmployeeId(task);
    if (!employeeId) return { providerPid: null, dispatched: false };

    // Preserve the same intentional release boundary as invokeSession. Requeueing a
    // provider-less released session makes every maintenance tick request a doomed restart.
    // Only a real continuation (resumeTaskRun) clears release/terminal ownership.
    if (
      isSessionProviderExplicitlyReleased(run.sessionId) ||
      isSessionPersistentlyTerminal(run.sessionId, employeeId)
    ) {
      await this.durableRuntime.pause(run.id, this.leaseOwnerId);
      appendTaskSchedulerDebugLog('durable_runtime.recovery_preserved_release', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
      });
      return { providerPid: null, dispatched: false };
    }
    await this.prepareRecoveredTaskProviderSession(task, run.sessionId, employeeId);

    const eventKey = this.getRecoveredTaskProviderRestartEventKey(task, run);
    if (await this.durableRuntime.getEvent(eventKey)) {
      return { providerPid: null, dispatched: false };
    }
    await this.durableRuntime.appendEvent({
      runId: run.id,
      type: 'run.provider_restart_requested',
      idempotencyKey: eventKey,
      payload: { taskId: run.taskId, sessionId: run.sessionId },
    });

    let dispatchFailure: string | null = null;
    try {
      this.pendingUserMessageService.discardMatching(run.sessionId, {
        messagePrefix: LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX,
      });
      const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', run.sessionId);
      const taskLabel = task.ticketId ? `${task.name} (${task.ticketId})` : task.name || task.id;
      // Start the provider through the canonical invocation path. queue_message is user-message
      // orchestration and may intentionally leave work pending when its session-resolution or
      // invocation-state checks do not admit an inactive resume. Durable recovery already owns
      // that decision; invokeSession owns launch, registration, PID attachment, and native Codex
      // resume directly.
      void invokeSession({
        employeeId,
        sessionId: run.sessionId,
        query: `Resume durable task ${JSON.stringify(taskLabel)} from its persisted timeline and todos. First reconcile the current task board and recent manager/employee updates: status, owner, unfinished acceptance criteria, blockers, and any work another agent already completed, merged, deployed, or proved. For coding, fetch and compare upstream Git state with the shared checkout before making changes; coordinate integration without overwriting dirty edits or rebasing shared history. Keep the check bounded and skip it on rapid repeated retries when nothing changed. Complete only the remaining acceptance criteria in this same task and session; do not create a replacement task or session.`,
        suppressUserMessageLog: true,
        recordUserMessage: false,
        isSubInvocation: true,
        isRecoverySession: true,
        taskRunIdentity: {
          taskId: run.taskId,
          runId: run.id,
          ownerId: this.leaseOwnerId,
        },
        codexResumeSessionId: readCodexNativeSessionId(sessionPath),
      })
        .then(started => {
          if (!started) {
            dispatchFailure = 'provider invocation did not start';
          }
        })
        .catch(error => {
          dispatchFailure = error instanceof Error ? error.message : String(error);
        });
    } catch (error) {
      appendTaskSchedulerDebugLog('durable_runtime.provider_restart_failed', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { providerPid: null, dispatched: false };
    }

    const deadline = Date.now() + DEFAULT_TASK_PROVIDER_REATTACH_WAIT_MS;
    let providerPid: number | null = null;
    while (Date.now() < deadline) {
      if (dispatchFailure) break;
      const currentRun = await this.durableRuntime.get(run.id);
      if (
        !currentRun ||
        currentRun.ownerId !== this.leaseOwnerId ||
        (currentRun.state !== 'starting' && currentRun.state !== 'running')
      ) {
        break;
      }
      const attachedPid = currentRun.providerPid;
      const persistedPid = await this.readPersistedProviderInvocationPid(run.sessionId, run.taskId);
      providerPid = attachedPid ?? persistedPid;
      if (providerPid && (await this.isManagedProviderProcessAlive(providerPid))) {
        break;
      }
      providerPid = null;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    appendTaskSchedulerDebugLog('durable_runtime.provider_restart_requested', {
      taskId: run.taskId,
      runId: run.id,
      sessionId: run.sessionId,
      providerPid,
      dispatchFailure,
    });
    if (dispatchFailure) {
      appendTaskSchedulerDebugLog('durable_runtime.provider_restart_failed', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        error: dispatchFailure,
      });
      return { providerPid: null, dispatched: false };
    }
    return { providerPid, dispatched: true };
  }

  private async prepareRecoveredTaskProviderSession(
    task: Task,
    sessionId: string,
    employeeId: string
  ): Promise<void> {
    const node = task.sequence?.tool as TaskActionNode | undefined;
    const taskExecution =
      node?.type === 'call-tool' ? getTaskExecutionMetadata(node) : DEFAULT_TASK_EXECUTION_METADATA;
    const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);

    clearUserCancelledFlag(sessionId);
    await clearSessionTerminalState(sessionId, employeeId).catch(() => false);
    let autoApproveTools = taskExecution.autoApproveTools;
    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    try {
      const parsed = JSON.parse(await fs.promises.readFile(sessionConfigPath, 'utf8')) as unknown;
      if (isRecord(parsed)) {
        // Recovery retains the session setting established by its run or user.
        if (typeof parsed.autoApproveTools === 'boolean') {
          autoApproveTools = parsed.autoApproveTools;
        }
        const configuredWorkingDirectory =
          coerceOptionalString(parsed.workingDirectory) ?? coerceOptionalString(parsed.project);
        const configuredPathIsUsable = Boolean(
          configuredWorkingDirectory &&
          !isAppBundleExecutableDirectory(configuredWorkingDirectory) &&
          fs.existsSync(configuredWorkingDirectory)
        );
        if (!configuredPathIsUsable) {
          const workspaceRoot = resolveAglitWorkspaceRoot();
          if (workspaceRoot) {
            await writeSessionConfigFile(sessionConfigPath, {
              ...parsed,
              project: workspaceRoot,
              workingDirectory: workspaceRoot,
              updatedAt: new Date().toISOString(),
            });
            appendTaskSchedulerDebugLog('durable_runtime.recovered_session_workspace_repaired', {
              taskId: task.id,
              sessionId,
              employeeId,
              priorWorkingDirectory: configuredWorkingDirectory ?? null,
              workingDirectory: workspaceRoot,
            });
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `[TaskSchedulerService] Failed to repair recovered task workspace ${sessionConfigPath}:`,
          error
        );
      }
    }
    setSessionAutoApproveTools(sessionId, autoApproveTools);
    await updateSessionAgentMode(sessionPath, { autoApproveTools });
    appendTaskSchedulerDebugLog('durable_runtime.recovered_session_mode_restored', {
      taskId: task.id,
      sessionId,
      employeeId,
      autoApproveTools,
    });
  }

  private getRecoveredTaskProviderRestartEventKey(_task: Task, run: DurableTaskRun): string {
    const generationKey = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || `pid-${process.pid}`;
    // Recovery is idempotent for one durable waiting-row version in one runtime generation.
    // `attempt` alone is insufficient: a restart request can fail to attach before claim, leaving
    // the row on the same attempt after lease recovery. A permanent event for that attempt then
    // makes every later maintenance tick skip the row forever. `updatedAt` changes when the durable
    // lease is recovered/requeued, so each real recovery transition gets exactly one new request
    // while overlapping ticks against the same row version still converge without continue spam.
    return `${run.id}:provider-restart-requested:${generationKey}:attempt-${run.attempt}:recovery-${run.updatedAt}`;
  }

  private async repairRecoveredTaskSessionScope(run: DurableTaskRun): Promise<boolean> {
    if (!run.sessionId || this.repairedRecoveredSessionScopes.has(run.sessionId)) return false;

    const task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
    const employeeId = task ? getConfiguredTaskEmployeeId(task) : undefined;
    if (!task || !employeeId) return false;
    const taskRecord = task as Task & {
      ticketId?: unknown;
      requestedByEmail?: unknown;
    };
    const ticketId = coerceOptionalString(taskRecord.ticketId);
    const requestedByEmail = coerceOptionalString(taskRecord.requestedByEmail)?.toLowerCase();

    const configPaths = [
      path.join(PathManager.getUserDataPath(), 'sessions', run.sessionId, 'session-config.json'),
      employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', run.sessionId, 'session-config.json'),
    ];
    let repairedFiles = 0;
    let inheritedStopBoundary = false;
    for (const configPath of configPaths) {
      let config: Record<string, unknown>;
      try {
        const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf8')) as unknown;
        if (!isRecord(parsed)) continue;
        config = parsed;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(
            `[TaskSchedulerService] Failed to inspect recovered session scope ${configPath}:`,
            error
          );
        }
        continue;
      }

      const missingSessionId = !coerceOptionalString(config.sessionId);
      const missingEmployeeId = !coerceOptionalString(config.employeeId);
      const hasRetiredRoutingField = 'workspaceId' in config;
      const missingTaskRunId = !coerceOptionalString(config.taskRunId);
      const missingTaskId = !coerceOptionalString(config.taskId);
      // A user can stop a chat before recovery backfills its task identity. That stop is still
      // authoritative: attaching the task later must not turn the stopped session into eligible
      // recovery work.
      if (missingTaskId && config.terminalReason === 'stopped') {
        inheritedStopBoundary = true;
      }
      const missingTicketId = Boolean(ticketId) && !coerceOptionalString(config.ticketId);
      const missingRequestedByEmail =
        Boolean(requestedByEmail) && !coerceOptionalString(config.requestedByEmail);
      if (
        !missingSessionId &&
        !missingEmployeeId &&
        !hasRetiredRoutingField &&
        !missingTaskRunId &&
        !missingTaskId &&
        !missingTicketId &&
        !missingRequestedByEmail
      ) {
        continue;
      }
      await writeSessionConfigFile(configPath, {
        ...config,
        ...(missingSessionId ? { sessionId: run.sessionId } : {}),
        ...(missingEmployeeId ? { employeeId } : {}),
        ...(missingTaskRunId ? { taskRunId: run.id } : {}),
        ...(missingTaskId ? { taskId: task.id } : {}),
        ...(missingTicketId ? { ticketId } : {}),
        ...(missingRequestedByEmail ? { requestedByEmail } : {}),
        updatedAt: new Date().toISOString(),
      });
      repairedFiles += 1;
    }

    this.repairedRecoveredSessionScopes.add(run.sessionId);
    if (inheritedStopBoundary) {
      await this.taskService.updateTask(task.id, { status: 'paused', nextRunAt: null });
      await this.durableRuntime.pauseTask(task.id);
      appendTaskSchedulerDebugLog('durable_runtime.late_task_binding_inherited_stop', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
      });
    }
    if (repairedFiles > 0) {
      appendTaskSchedulerDebugLog('durable_runtime.session_scope_repaired', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        employeeId,
        repairedFiles,
      });
    }
    return inheritedStopBoundary;
  }

  private async rebindRecoveredDelegatedChatSession(run: DurableTaskRun): Promise<DurableTaskRun> {
    if (!run.sessionId || run.providerPid) return run;

    const persistedRun = await this.taskService.getTaskRun(run.taskId, run.id).catch(() => null);
    const delegatedSessionId = this.getTaskRunNodeSessionId(persistedRun);
    if (!persistedRun || !delegatedSessionId || delegatedSessionId === run.sessionId) return run;

    const priorSessionId = run.sessionId;
    const rebound = await this.durableRuntime.rebindProviderlessSession({
      runId: run.id,
      taskId: run.taskId,
      priorSessionId,
      sessionId: delegatedSessionId,
    });
    if (!rebound) return run;

    const actionSnapshot = isRecord(persistedRun.actionSnapshot)
      ? { ...persistedRun.actionSnapshot }
      : {};
    const workflowContext = isRecord(actionSnapshot.workflowContext)
      ? { ...actionSnapshot.workflowContext, sessionId: delegatedSessionId }
      : actionSnapshot.workflowContext;
    await this.taskService.recordTaskRun(run.taskId, {
      ...persistedRun,
      chatSessionId: delegatedSessionId,
      actionSnapshot: {
        ...actionSnapshot,
        ...(workflowContext ? { workflowContext } : {}),
      },
    });
    await this.taskService.updateTask(run.taskId, { chatSessionId: delegatedSessionId });
    appendTaskSchedulerDebugLog('durable_runtime.delegated_session_rebound', {
      taskId: run.taskId,
      runId: run.id,
      priorSessionId,
      sessionId: delegatedSessionId,
    });
    return { ...run, sessionId: delegatedSessionId, updatedAt: Date.now() };
  }

  private async reconcileLiveProviderPersistedRun(run: DurableTaskRun): Promise<void> {
    const task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
    if (task?.status !== 'active') return;
    const persistedRun = await this.taskService.getTaskRun(run.taskId, run.id).catch(() => null);
    if (
      !persistedRun ||
      !(
        (run.state === 'running' &&
          persistedRun.status === 'pending' &&
          !persistedRun.finishedAt) ||
        (persistedRun.status === 'failed' && this.isRuntimeInterruptionFailure(persistedRun))
      )
    ) {
      return;
    }
    const { finishedAt: _finishedAt, errorDetails: _errorDetails, ...resumedRun } = persistedRun;
    await this.taskService.recordTaskRun(run.taskId, {
      ...resumedRun,
      status: 'running',
      summary:
        persistedRun.status === 'pending'
          ? `Task "${task.name || run.taskId}" is running with a verified provider.`
          : `Task "${task.name || run.taskId}" resumed after a provider interruption.`,
    });
    await this.taskService.updateTask(run.taskId, {
      status: 'active',
      nextRunAt: null,
    });
    appendTaskSchedulerDebugLog('durable_runtime.live_provider_persisted_run_reconciled', {
      taskId: run.taskId,
      runId: run.id,
      sessionId: run.sessionId,
      providerPid: run.providerPid,
      ownerId: this.leaseOwnerId,
    });
  }

  private async reconcileTerminalTaskDurableRun(
    run: DurableTaskRun,
    task: Task | null,
    persistedRun: TaskRunDetail | null
  ): Promise<boolean> {
    if (!task || !isTaskTerminalForAutomaticScheduling(task)) return false;

    const taskEmployeeId = getConfiguredTaskEmployeeId(task);
    const completedByOwningSession = isCompletedTaskRunOwnedBySession(
      task,
      run,
      persistedRun,
      Boolean(
        persistedRun &&
        persistedRun.status === 'pending' &&
        run.sessionId &&
        taskEmployeeId &&
        readSessionTerminalReason(run.sessionId, taskEmployeeId) === 'completed'
      )
    );
    if (completedByOwningSession && persistedRun) {
      if (persistedRun.status !== 'succeeded') {
        const finishedAt = new Date().toISOString();
        await this.taskService.recordTaskRun(task.id, {
          ...persistedRun,
          status: 'succeeded',
          finishedAt,
          summary: `Task "${task.name || task.id}" was completed by its owning session.`,
        });
      }
      await this.durableRuntime.finish({
        runId: run.id,
        state: 'succeeded',
        eventType: 'run.succeeded',
        eventKey: `${run.id}:task-completed-by-owning-session`,
        payload: {
          taskId: run.taskId,
          sessionId: run.sessionId,
          taskStatus: task.status,
        },
      });
      appendTaskSchedulerDebugLog('durable_runtime.completed_task_run_succeeded', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
      });
      return true;
    }

    await this.durableRuntime.finish({
      runId: run.id,
      state: 'cancelled',
      eventType: 'run.cancelled',
      eventKey: `${run.id}:task-terminal:${task.status}`,
      payload: {
        taskId: run.taskId,
        sessionId: run.sessionId,
        taskStatus: task.status,
      },
    });
    appendTaskSchedulerDebugLog('durable_runtime.terminal_task_run_cancelled', {
      taskId: run.taskId,
      runId: run.id,
      sessionId: run.sessionId,
      taskStatus: task.status,
    });
    return true;
  }

  private async reconcileRecoveredDurableRuns(): Promise<void> {
    const maintenanceStartedAt = Date.now();
    this.dependencyBlockedDurableRunIds.clear();
    // Failed projections need a bounded reconciliation once per scheduler generation. Active
    // runs remain in every pass; repeatedly scanning every historical failure amplified SQLite
    // reads and debug-log writes every 30 seconds on long-lived workspaces.
    const includeFailed = this.includeFailedDurableRecoveryCandidates;
    const runs = await this.listLocalRecoveryCandidates({ includeFailed });
    for (let index = 0; index < runs.length; index += 1) {
      runs[index] = await this.rebindRecoveredDelegatedChatSession(runs[index]);
    }
    appendTaskSchedulerDebugLog('durable_runtime.maintenance_started', {
      candidateCount: runs.length,
      waitingCount: runs.filter(run => run.state === 'waiting').length,
      includeFailed,
    });
    // Durable maintenance is authoritative for these rows. Remember them for the scheduling pass
    // so ensureNextRun does not resolve the same persisted task/run/session projections again.
    // On large recovered queues that duplicate work read giant historical sessions for every
    // stale `running` projection and stretched a nominal 30-second tick past a minute.
    this.updateDurableRecoveryProjection(runs);
    const liveRunsByTaskSession = new Map<string, (typeof runs)[number]>();
    const liveRunsByTask = new Map<string, (typeof runs)[number]>();
    const liveProviderRunIds = new Set<string>();
    for (const run of runs) {
      if (
        !run.sessionId ||
        !run.providerPid ||
        (run.state !== 'starting' && run.state !== 'running') ||
        !(await this.isPersistedProviderInvocationAlive(run.sessionId, run.taskId, run.providerPid))
      ) {
        continue;
      }
      const key = `${run.taskId}\u0000${run.sessionId}`;
      liveProviderRunIds.add(run.id);
      const current = liveRunsByTaskSession.get(key);
      if (!current || run.enqueuedAt > current.enqueuedAt) {
        liveRunsByTaskSession.set(key, run);
      }
      const currentForTask = liveRunsByTask.get(run.taskId);
      if (!currentForTask || run.enqueuedAt > currentForTask.enqueuedAt) {
        liveRunsByTask.set(run.taskId, run);
      }
      const discardedRecoveryMessages = this.pendingUserMessageService.discardMatching(
        run.sessionId,
        { messagePrefix: LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX }
      );
      const discardedProgressMessages = this.pendingUserMessageService.discardMatching(
        run.sessionId,
        { messagePrefix: TASK_PROGRESS_MESSAGE_PREFIX, keepNewest: true }
      );
      if (discardedRecoveryMessages > 0 || discardedProgressMessages > 0) {
        appendTaskSchedulerDebugLog('durable_runtime.pending_scaffolds_compacted', {
          taskId: run.taskId,
          runId: run.id,
          sessionId: run.sessionId,
          discardedRecoveryMessages,
          discardedProgressMessages,
        });
      }
      if (await this.repairRecoveredTaskSessionScope(run)) {
        continue;
      }
      if (run.ownerId && run.ownerId !== this.leaseOwnerId) {
        const adopted = await this.durableRuntime.adoptProviderOwner({
          runId: run.id,
          taskId: run.taskId,
          sessionId: run.sessionId,
          providerPid: run.providerPid,
          priorOwnerId: run.ownerId,
          ownerId: this.leaseOwnerId,
          leaseMs: Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000),
        });
        if (adopted) {
          appendTaskSchedulerDebugLog('durable_runtime.provider_owner_adopted', {
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
            providerPid: run.providerPid,
            priorOwnerId: run.ownerId,
            ownerId: this.leaseOwnerId,
          });
        }
      }
      await this.reconcileLiveProviderPersistedRun(run);
    }
    // Admission is the latency-sensitive half of recovery. Process launchable waiting rows before
    // historical running/failed projections: those projections may require bounded timeline reads
    // or a provider reattach wait, and one slow old session must never strand a free execution
    // slot. Durable claim remains the atomic boundary, so this ordering cannot duplicate a run.
    // A prior generation can leave a run in `starting`/`running` after its provider has died.
    // Treat that projection like `waiting` for admission ordering; otherwise a lower-priority
    // waiting run starts first and the stale higher-priority owner can sit behind the entire
    // historical recovery scan. Live providers were identified above without another process
    // or filesystem scan and remain behind launchable work because their leases are already
    // renewed synchronously before this detached maintenance pass.
    const recoveryRank = (run: DurableTaskRun): number =>
      run.state === 'waiting' ||
      ((run.state === 'starting' || run.state === 'running') && !liveProviderRunIds.has(run.id))
        ? 0
        : DURABLE_RECOVERY_STATE_RANK[run.state] + 1;
    const maintenanceRuns = [...runs].sort((left, right) => {
      const stateDelta = recoveryRank(left) - recoveryRank(right);
      if (stateDelta !== 0) return stateDelta;
      if (left.priority !== right.priority) {
        const priorityRank = { p0: 0, p1: 1, p2: 2 } as const;
        return priorityRank[left.priority] - priorityRank[right.priority];
      }
      return right.updatedAt - left.updatedAt || right.enqueuedAt - left.enqueuedAt;
    });
    for (const run of maintenanceRuns) {
      if (this.disposed) return;
      const currentGenerationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
      if (currentGenerationId) {
        const activeGeneration = await this.resolveActiveRuntimeGenerationIdentity();
        if (
          activeGeneration?.generationId !== currentGenerationId ||
          (activeGeneration.pid !== null && activeGeneration.pid !== process.pid)
        ) {
          appendTaskSchedulerDebugLog('durable_runtime.maintenance_retired', {
            currentGenerationId,
            activeGenerationId: activeGeneration?.generationId ?? null,
          });
          return;
        }
      }
      const runStartedAt = Date.now();
      const logRunTiming = run.state === 'waiting' || run.state === 'failed';
      if (logRunTiming) {
        appendTaskSchedulerDebugLog('durable_runtime.maintenance_run_started', {
          taskId: run.taskId,
          runId: run.id,
          state: run.state,
          priority: run.priority,
          attempt: run.attempt,
        });
      }
      try {
        if (await this.advanceAideController(run)) continue;
        if (run.attempt === 0) continue;
        let task: Task | null = null;
        if (run.state === 'starting' || run.state === 'running') {
          task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
          if (await this.reconcileDurableRunTerminalHandoff(run, 'durable-maintenance-live')) {
            continue;
          }
          const persistedRun = await this.taskService
            .getTaskRun(run.taskId, run.id)
            .catch(() => null);
          if (await this.reconcileTerminalTaskDurableRun(run, task, persistedRun)) {
            continue;
          }
        }
        if (
          run.sessionId &&
          run.ownerId &&
          run.ownerId !== this.leaseOwnerId &&
          (run.state === 'starting' || run.state === 'running')
        ) {
          const persistedProviderPid = await this.readPersistedProviderInvocationPid(
            run.sessionId,
            run.taskId
          );
          const durableProviderAlive = Boolean(
            run.providerPid &&
            (await this.isPersistedProviderInvocationAlive(
              run.sessionId,
              run.taskId,
              run.providerPid
            ))
          );
          const persistedProviderAlive = Boolean(
            persistedProviderPid && (await this.isManagedProviderProcessAlive(persistedProviderPid))
          );
          const priorOwnerPid = Number.parseInt(
            run.ownerId.slice(run.ownerId.lastIndexOf(':') + 1),
            10
          );
          const localGenerationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || 'local';
          const priorOwnerGenerationId = run.ownerId.slice(0, run.ownerId.lastIndexOf(':'));
          const priorOwnerStillEligible =
            priorOwnerGenerationId === localGenerationId &&
            Number.isFinite(priorOwnerPid) &&
            (await this.isManagedProviderProcessAlive(priorOwnerPid));
          if (!durableProviderAlive && !persistedProviderAlive && !priorOwnerStillEligible) {
            task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
            const persistedRun = await this.taskService
              .getTaskRun(run.taskId, run.id)
              .catch(() => null);
            const recoverableProjection =
              persistedRun?.status === 'running' ||
              (persistedRun?.status === 'failed' &&
                this.isRuntimeInterruptionFailure(persistedRun));
            if (task?.status === 'active' && persistedRun && recoverableProjection) {
              if (persistedRun.status === 'failed') {
                const retryAt = await this.getAutomaticFailureRetryAt(
                  task,
                  persistedRun,
                  new Date()
                );
                if (!retryAt || retryAt.getTime() > Date.now()) continue;
              }
              if ((await readTaskProviderLimitCooldown()).active) continue;
              const recoveryAdmission = reserveAutomaticProviderStart({
                source: 'stale-recovery',
                reservationId: `task-scheduler:${run.id}:generation-recovery:${run.attempt + 1}`,
                sessionIds: [run.sessionId],
                taskIds: [run.taskId, task.ticketId].filter(
                  (value): value is string => typeof value === 'string' && value.length > 0
                ),
                priority: getTaskPriority(task),
              });
              if (!recoveryAdmission.accepted) continue;
              const takenOver = await this.durableRuntime.takeoverStaleProviderOwner({
                runId: run.id,
                taskId: run.taskId,
                sessionId: run.sessionId,
                priorOwnerId: run.ownerId,
                priorProviderPid: run.providerPid,
                ownerId: this.leaseOwnerId,
                leaseMs: Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000),
              });
              if (!takenOver) {
                recoveryAdmission.reservation.release();
                continue;
              }
              try {
                const claimed = await this.durableRuntime.get(run.id);
                appendTaskSchedulerDebugLog('durable_runtime.stale_generation_owner_taken_over', {
                  taskId: run.taskId,
                  runId: run.id,
                  sessionId: run.sessionId,
                  priorOwnerId: run.ownerId,
                  ownerId: this.leaseOwnerId,
                  priorProviderPid: run.providerPid,
                });
                if (claimed) {
                  await this.preserveDurableProviderRecovery(
                    task,
                    persistedRun,
                    claimed,
                    'stale_generation_takeover'
                  );
                  const restart = await this.restartRecoveredTaskProvider(task, claimed);
                  if (!restart.providerPid) {
                    if (restart.dispatched) {
                      appendTaskSchedulerDebugLog(
                        'durable_runtime.provider_restart_awaiting_attach',
                        {
                          taskId: run.taskId,
                          runId: run.id,
                          sessionId: run.sessionId,
                          ownerId: this.leaseOwnerId,
                          takeover: true,
                        }
                      );
                    } else {
                      await this.durableRuntime.requeueOwnedStartup(run.id, this.leaseOwnerId);
                    }
                  }
                }
              } finally {
                recoveryAdmission.reservation.release();
              }
            }
          }
          continue;
        }
        if (run.state === 'failed' && run.sessionId) {
          task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
          const latestRun = task ? await this.getLatestTaskRun(run.taskId) : null;
          if (
            task?.status === 'active' &&
            latestRun?.id === run.id &&
            (latestRun.status === 'running' ||
              (latestRun.status === 'failed' && this.isRuntimeInterruptionFailure(latestRun)))
          ) {
            if (latestRun.status === 'failed') {
              const retryAt = await this.getAutomaticFailureRetryAt(task, latestRun, new Date());
              if (!retryAt || retryAt.getTime() > Date.now()) continue;
            }
            if ((await readTaskProviderLimitCooldown()).active) continue;
            const resumed = await this.durableRuntime.resume(run.id);
            appendTaskSchedulerDebugLog('durable_runtime.interrupted_run_requeued', {
              taskId: run.taskId,
              runId: run.id,
              sessionId: run.sessionId,
              resumed,
            });
            if (resumed) this.requestBackfillTick();
          }
          continue;
        }
        if (run.state !== 'waiting') continue;
        // Do not resolve persisted task/session projections for capacity-blocked work. Those reads
        // can traverse large historical sessions and previously stretched a 30-second maintenance
        // pass into minutes even though admission had no chance of launching the run. A matching
        // live provider returns `already_active` and still proceeds so its durable PID can be
        // reattached; only unrelated max-concurrency rejection takes the cheap path.
        const admissionProbe = reserveAutomaticProviderStart({
          source: 'stale-recovery',
          reservationId: `task-scheduler:${run.id}:maintenance-probe`,
          sessionIds: run.sessionId ? [run.sessionId] : [],
          taskIds: [run.taskId],
          priority: run.priority,
          suppressRejectionLog: true,
        });
        if (!admissionProbe.accepted && admissionProbe.reason === 'max_concurrency') {
          continue;
        }
        if (admissionProbe.accepted) {
          admissionProbe.reservation.release();
        }
        task ??= await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
        if (await this.reconcileDurableRunTerminalHandoff(run, 'durable-maintenance')) {
          continue;
        }
        if (task) {
          const taskPriority = getTaskPriority(task);
          if (run.priority !== taskPriority) {
            const updated = await this.durableRuntime.setPriority(run.id, taskPriority);
            appendTaskSchedulerDebugLog('durable_runtime.priority_reconciled', {
              taskId: run.taskId,
              runId: run.id,
              priorPriority: run.priority,
              priority: taskPriority,
              updated,
            });
          }
        }
        if (task?.status === 'paused') {
          // The task may be reactivated while this asynchronous maintenance pass is inspecting a
          // stale snapshot. Re-read immediately before changing durable state so resume cannot be
          // undone after it has atomically reopened the same run/session.
          const currentTask = await this.taskService
            .getTaskForExecution(run.taskId)
            .catch(() => null);
          if (currentTask?.status !== 'paused') continue;
          await this.durableRuntime.setState(run.id, 'paused');
          appendTaskSchedulerDebugLog('durable_runtime.paused_task_run_reconciled', {
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
          });
          continue;
        }
        const persistedRun = await this.taskService
          .getTaskRun(run.taskId, run.id)
          .catch(() => null);
        if (await this.reconcileTerminalTaskDurableRun(run, task, persistedRun)) {
          continue;
        }
        if (task) {
          const incompleteDependencyIds = await this.taskService.getIncompleteDependencyIds(task);
          if (incompleteDependencyIds.length > 0) {
            // Durable recovery must honor the same dependency boundary as fresh scheduling. A
            // waiting row may predate a newly-added blocker or survive a deploy; restarting it
            // here bypasses the normal due-task gate and lets dependent mobile tasks contend for
            // the same device before their prerequisite has completed.
            appendTaskSchedulerDebugLog('durable_runtime.dependency_blocked', {
              taskId: run.taskId,
              runId: run.id,
              sessionId: run.sessionId,
              incompleteDependencyIds,
            });
            this.dependencyBlockedDurableRunIds.add(run.id);
            continue;
          }
        }
        const liveRun = run.sessionId
          ? liveRunsByTaskSession.get(`${run.taskId}\u0000${run.sessionId}`)
          : null;
        const newerLiveRun = liveRun ?? liveRunsByTask.get(run.taskId);
        if (
          newerLiveRun &&
          newerLiveRun.id !== run.id &&
          newerLiveRun.enqueuedAt > run.enqueuedAt
        ) {
          await this.durableRuntime.finish({
            runId: run.id,
            state: 'cancelled',
            eventType: 'run.superseded',
            eventKey: `${run.id}:superseded:${newerLiveRun.id}`,
            payload: {
              taskId: run.taskId,
              sessionId: run.sessionId,
              supersededByRunId: newerLiveRun.id,
            },
          });
          appendTaskSchedulerDebugLog('durable_runtime.superseded_waiting_cancelled', {
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
            supersededByRunId: newerLiveRun.id,
          });
          continue;
        }
        const recoverableProviderFailure = Boolean(
          task?.status === 'active' &&
          persistedRun?.status === 'failed' &&
          this.isRuntimeInterruptionFailure(persistedRun)
        );
        if (
          persistedRun?.status === 'succeeded' ||
          (persistedRun?.status === 'failed' && !recoverableProviderFailure) ||
          persistedRun?.status === 'cancelled'
        ) {
          await this.durableRuntime.setState(run.id, persistedRun.status);
          continue;
        }
        if (!run.sessionId) {
          continue;
        }
        // A session can temporarily appear on more than one task record during continuation or
        // task-definition reconciliation. A live provider is authoritative ownership evidence;
        // retiring its durable row here leaves the task marked failed while Codex and MCP continue
        // running, and all later continuation attempts are then rejected as duplicates.
        let recoveredProviderPid = await this.readPersistedProviderInvocationPid(
          run.sessionId,
          run.taskId
        );
        if (!recoveredProviderPid && task && recoverableProviderFailure && persistedRun) {
          const retryAt = await this.getAutomaticFailureRetryAt(task, persistedRun, new Date());
          if (!retryAt || retryAt.getTime() > Date.now()) continue;
        }
        if (
          task &&
          !recoveredProviderPid &&
          (await this.isTaskSessionShared(task.id, run.sessionId))
        ) {
          await this.durableRuntime.finish({
            runId: run.id,
            state: 'failed',
            eventType: 'run.shared_session_retired',
            eventKey: `${run.id}:shared-session-retired`,
            payload: {
              taskId: run.taskId,
              sessionId: run.sessionId,
              reason: 'shared_task_session',
            },
          });
          await this.taskService.updateTask(task.id, {
            status: 'active',
            nextRunAt: new Date().toISOString(),
            chatSessionId: undefined,
          });
          appendTaskSchedulerDebugLog('durable_runtime.shared_session_retired', {
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
          });
          continue;
        }
        // A recovered provider may still be alive even though lease recovery cleared the durable
        // PID. Adopt that exact process without consuming a new admission slot. When no provider is
        // alive, reserve capacity before claiming the row: otherwise every scheduler tick claims and
        // requeues capacity-blocked P1/P2 work, incrementing attempts and amplifying SQLite writes
        // without any chance of launching. P0 recovery remains unblocked because the shared
        // admission controller explicitly bypasses ordinary concurrency for P0.
        if (!recoveredProviderPid && !task) {
          await this.durableRuntime.finish({
            runId: run.id,
            state: 'cancelled',
            eventType: 'run.cancelled',
            eventKey: `${run.id}:task-missing`,
            payload: {
              taskId: run.taskId,
              sessionId: run.sessionId,
              reason: 'task_missing',
            },
          });
          appendTaskSchedulerDebugLog('durable_runtime.missing_task_run_cancelled', {
            taskId: run.taskId,
            runId: run.id,
            sessionId: run.sessionId,
          });
          continue;
        }
        if (
          !recoveredProviderPid &&
          task &&
          (await this.durableRuntime.getEvent(
            this.getRecoveredTaskProviderRestartEventKey(task, run)
          ))
        ) {
          // The restart request for this bounded retry window was already dispatched. Leave the
          // durable row untouched until that provider attaches or the next window opens instead of
          // claiming/requeueing it on every scheduler tick.
          continue;
        }
        // Re-read after awaited recovery checks; adopting a live owner needs no new start.
        if (!recoveredProviderPid && (await readTaskProviderLimitCooldown()).active) continue;
        const recoveryAdmission = recoveredProviderPid
          ? null
          : reserveAutomaticProviderStart({
              source: 'stale-recovery',
              reservationId: `task-scheduler:${run.id}:recovery:${run.attempt + 1}`,
              sessionIds: [run.sessionId],
              taskIds: [run.taskId, task?.ticketId].filter(
                (value): value is string => typeof value === 'string' && value.length > 0
              ),
              priority: task ? getTaskPriority(task) : 'p2',
            });
        if (recoveryAdmission && !recoveryAdmission.accepted) {
          continue;
        }
        // Claim before launching a replacement. The provider startup path attaches its PID to this
        // exact run and owner; launching while the row is still waiting makes that attach fail and
        // immediately terminates the replacement process.
        const claimed = await this.claimDurableRun(
          run.id,
          this.leaseOwnerId,
          Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000)
        );
        if (!claimed) {
          recoveryAdmission?.reservation.release();
          continue;
        }
        // recoverExpired() deliberately clears provider_pid when it relinquishes an expired lease.
        // The provider process itself may still be alive and connected through the stable supervisor,
        // so recover its exact task/session identity before launching a replacement.
        let providerRestartDispatched = false;
        try {
          if (!recoveredProviderPid && task) {
            const restart = await this.restartRecoveredTaskProvider(task, claimed);
            recoveredProviderPid = restart.providerPid;
            providerRestartDispatched = restart.dispatched;
          }
        } finally {
          recoveryAdmission?.reservation.release();
        }
        if (!recoveredProviderPid) {
          if (providerRestartDispatched) {
            // Provider creation is asynchronous and can legitimately outlive the short PID polling
            // window under load. Keep the exact durable owner/lease established above so the late
            // provider can attach to this run. Requeueing here clears owner_id before attachment,
            // causing the provider to be rejected and relaunched in a tight loop. If attachment
            // never arrives, ordinary lease expiry makes the run recoverable without duplicates.
            appendTaskSchedulerDebugLog('durable_runtime.provider_restart_awaiting_attach', {
              taskId: run.taskId,
              runId: run.id,
              sessionId: run.sessionId,
              ownerId: this.leaseOwnerId,
            });
            continue;
          }
          await this.durableRuntime.requeueOwnedStartup(run.id, this.leaseOwnerId);
          continue;
        }
        const attached = await this.durableRuntime.attachProviderForRun({
          runId: run.id,
          taskId: run.taskId,
          sessionId: run.sessionId,
          ownerId: this.leaseOwnerId,
          providerPid: recoveredProviderPid,
          expectedProviderPid: claimed.providerPid,
        });
        if (!attached) {
          await this.durableRuntime.requeueOwnedStartup(run.id, this.leaseOwnerId);
          continue;
        }
        await this.durableRuntime.heartbeat(
          run.id,
          this.leaseOwnerId,
          Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000)
        );
        await this.durableRuntime.appendEvent({
          runId: run.id,
          type: 'run.recovered',
          idempotencyKey: `${run.id}:recovered:${claimed.attempt}`,
          payload: { sessionId: run.sessionId, providerPid: recoveredProviderPid },
        });
        appendTaskSchedulerDebugLog('durable_runtime.expired_provider_adopted', {
          taskId: run.taskId,
          runId: run.id,
          sessionId: run.sessionId,
          providerPid: recoveredProviderPid,
          ownerId: this.leaseOwnerId,
        });
        if (recoverableProviderFailure && persistedRun) {
          const {
            finishedAt: _finishedAt,
            errorDetails: _errorDetails,
            ...resumedRun
          } = persistedRun;
          await this.taskService.recordTaskRun(run.taskId, {
            ...resumedRun,
            status: 'running',
            summary: `Task "${task?.name || run.taskId}" resumed after a provider interruption.`,
          });
          await this.taskService.updateTask(run.taskId, {
            status: 'active',
            nextRunAt: null,
          });
        }
      } finally {
        if (run.state === 'failed') this.reconciledFailedDurableRunIds.add(run.id);
        const durationMs = Date.now() - runStartedAt;
        if (logRunTiming || durationMs >= 100) {
          appendTaskSchedulerDebugLog('durable_runtime.maintenance_run_finished', {
            taskId: run.taskId,
            runId: run.id,
            state: run.state,
            durationMs,
          });
        }
      }
    }
    // Refresh the cheap SQLite projection after claims/cancellations. Scheduled work consults the
    // priority barrier below so a newly due task cannot take the slot that an older durable run is
    // waiting to recover into. Without this fence, detached maintenance and normal scheduling race:
    // the new task can reserve capacity while recovery is resolving its persisted projection,
    // leaving the interrupted run waiting indefinitely despite an observed free slot.
    const remainingRuns = await this.listLocalRecoveryCandidates();
    this.updateDurableRecoveryProjection(remainingRuns);
    appendTaskSchedulerDebugLog('durable_runtime.maintenance_finished', {
      candidateCount: runs.length,
      durationMs: Date.now() - maintenanceStartedAt,
    });
  }

  private async listLocalRecoveryCandidates(
    options: { includeFailed?: boolean } = {}
  ): Promise<DurableTaskRun[]> {
    const candidates = await this.durableRuntime.listRecoveryCandidates(500, options);
    if (
      options.includeFailed &&
      !candidates.some(
        run => run.state === 'failed' && !this.reconciledFailedDurableRunIds.has(run.id)
      )
    ) {
      this.includeFailedDurableRecoveryCandidates = false;
    }
    const runs: DurableTaskRun[] = [];
    let inspectedFailedRun = false;
    for (const run of candidates) {
      // Historical reconciliation may read a large session. Inspect at most one
      // failure per pass, before any expensive task/session projection reads, so
      // work resumed during this pass can enter the next live recovery snapshot.
      if (run.state === 'failed') {
        if (inspectedFailedRun || this.reconciledFailedDurableRunIds.has(run.id)) continue;
        inspectedFailedRun = true;
      }
      const task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
      if (task?.delegatedExecution?.role === 'manager') {
        if (run.state === 'failed') this.reconciledFailedDurableRunIds.add(run.id);
        continue;
      }
      runs.push(run);
    }
    return runs;
  }

  private updateDurableRecoveryProjection(runs: readonly DurableTaskRun[]): void {
    const liveRuns = runs.filter(
      run => run.state === 'waiting' || run.state === 'starting' || run.state === 'running'
    );
    this.durableRecoveryTaskIds = new Set(liveRuns.map(run => run.taskId));
    const priorityRank: Record<DurableTaskPriority, number> = { p0: 0, p1: 1, p2: 2 };
    this.durableRecoveryPriorityBarrier =
      liveRuns
        .filter(run => run.state === 'waiting' && !this.dependencyBlockedDurableRunIds.has(run.id))
        .map(run => run.priority)
        .sort((left, right) => priorityRank[left] - priorityRank[right])[0] ?? null;
  }

  private async resolveEmailApprovalReply(
    sessionId: string,
    inbound: EmailInboundMessage,
    source: 'email_webhook' | 'email_trigger'
  ): Promise<boolean> {
    const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const rawMessage = typeof inbound.text === 'string' ? inbound.text.trim() : '';
    const message = extractEmailApprovalReplyText(rawMessage);
    if (!trimmedSessionId || !message) {
      return false;
    }

    let employeeManagementService: {
      resolvePendingApprovalFromUserMessage(args: {
        sessionId: string;
        message: string;
        unknownIntentBehavior?: 'reject' | 'ignore';
        skipBiometricApproval?: boolean;
      }): Promise<{
        handled: boolean;
        success: boolean;
        action?: 'approve' | 'reject' | 'reply';
        toolExecutionId?: string;
        reason?: string;
        intentSource?: string;
        error?: string;
      }>;
    };
    try {
      const { EmployeeManagementService } = await import('../agent/employee-management-service');
      employeeManagementService = container.resolve(EmployeeManagementService);
    } catch {
      return false;
    }

    try {
      appendEmailApprovalDebugLog('resolveEmailApprovalReply.attempt', {
        source,
        sessionId: trimmedSessionId,
        messageId: inbound.messageId,
        subject: inbound.subject,
        rawLength: rawMessage.length,
        approvalMessagePreview: message.slice(0, 160),
      });
      const resolution = await employeeManagementService.resolvePendingApprovalFromUserMessage({
        sessionId: trimmedSessionId,
        message,
        unknownIntentBehavior: 'reject',
        skipBiometricApproval: true,
      });
      if (!resolution.handled) {
        appendEmailApprovalDebugLog('resolveEmailApprovalReply.unhandled', {
          source,
          sessionId: trimmedSessionId,
          messageId: inbound.messageId,
        });
        return false;
      }
      this.emailRelayService.bindInboundToSession(inbound, trimmedSessionId);
      appendEmailApprovalDebugLog('resolveEmailApprovalReply.resolved', {
        source,
        sessionId: trimmedSessionId,
        messageId: inbound.messageId,
        action: resolution.action,
        success: resolution.success,
        intentSource: resolution.intentSource,
        toolExecutionId: resolution.toolExecutionId,
        error: resolution.error,
      });
      console.log(`📨 [TaskScheduler] Resolved inbound email approval reply`, {
        source,
        sessionId: trimmedSessionId,
        messageId: inbound.messageId,
        action: resolution.action,
        success: resolution.success,
        intentSource: resolution.intentSource,
        toolExecutionId: resolution.toolExecutionId,
        error: resolution.error,
      });
      resumeTaskSession(trimmedSessionId);
      return true;
    } catch (error) {
      appendEmailApprovalDebugLog('resolveEmailApprovalReply.error', {
        source,
        sessionId: trimmedSessionId,
        messageId: inbound.messageId,
        error: error instanceof Error ? error.message : String(error),
      });
      console.warn(`⚠️ [TaskScheduler] Failed to resolve inbound email approval reply`, {
        source,
        sessionId: trimmedSessionId,
        messageId: inbound.messageId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  stop(reason = 'shutdown'): void {
    appendTaskSchedulerDebugLog('stop', {
      reason,
      hadTimer: Boolean(this.timer),
      leaseCheckInFlight: Boolean(this.leaseCheckInFlight),
      taskTruthMaintenanceInFlight: Boolean(this.taskTruthMaintenanceInFlight),
    });
    this.disposed = true;
    void this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId).catch(error => {
      appendTaskSchedulerDebugLog('stop.durable_lease_release_error', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.taskProgressTimer) {
      clearInterval(this.taskProgressTimer);
      this.taskProgressTimer = null;
    }
    if (this.taskTruthMaintenanceTimer) {
      clearInterval(this.taskTruthMaintenanceTimer);
      this.taskTruthMaintenanceTimer = null;
    }
    if (this.backfillTimer) {
      clearTimeout(this.backfillTimer);
      this.backfillTimer = null;
    }
    console.log('🛑 [TaskScheduler] Stopped');
  }

  private runTickIfIdle(source: 'Initial' | 'Scheduled' | 'Backfill'): void {
    if (this.leaseCheckInFlight) {
      appendTaskSchedulerDebugLog('tick.skip.lease_check_in_flight', { source });
      return;
    }
    const leaseCheck = this.runTickIfIdleAfterLeaseCheck(source).finally(() => {
      if (this.leaseCheckInFlight === leaseCheck) {
        this.leaseCheckInFlight = null;
      }
      if (this.backfillRequested) {
        this.scheduleBackfillTick();
      }
    });
    this.leaseCheckInFlight = leaseCheck;
  }

  private runTaskProgressCadenceIfIdle(source: 'Initial' | 'Scheduled'): void {
    if (
      this.disposed ||
      this.taskProgressInFlight ||
      this.leaseCheckInFlight ||
      this.tickInFlight ||
      this.durableMaintenanceInFlight
    ) {
      return;
    }
    const progress = this.runTaskProgressCadence(source)
      .catch(error => {
        appendTaskSchedulerDebugLog('task.progress_cadence.failed', {
          source,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (this.taskProgressInFlight === progress) {
          this.taskProgressInFlight = null;
        }
      });
    this.taskProgressInFlight = progress;
  }

  private async runTaskProgressCadence(source: 'Initial' | 'Scheduled'): Promise<void> {
    const currentGenerationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || null;
    if (currentGenerationId) {
      const activeGeneration = await this.resolveActiveRuntimeGenerationIdentity();
      if (
        activeGeneration?.generationId !== currentGenerationId ||
        (activeGeneration.pid !== null && activeGeneration.pid !== process.pid)
      ) {
        return;
      }
    }

    const runs = await this.durableRuntime.listActive(500);
    appendTaskSchedulerDebugLog('task.progress_cadence.scan', {
      source,
      activeRuns: runs.length,
    });
    for (const run of runs) {
      if (
        !run.sessionId ||
        !run.providerPid ||
        !(await this.isPersistedProviderInvocationAlive(run.sessionId, run.taskId, run.providerPid))
      ) {
        continue;
      }
      await this.nudgeOverdueTaskProgress(run, `progress-cadence:${source}`);
    }
  }

  private requestBackfillTick(): void {
    if (this.disposed) return;
    this.backfillRequested = true;
    this.scheduleBackfillTick();
  }

  private scheduleBackfillTick(): void {
    if (this.disposed || this.backfillTimer) return;
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = null;
      if (!this.backfillRequested) return;
      if (this.leaseCheckInFlight || this.tickInFlight) {
        return;
      }
      this.backfillRequested = false;
      this.runTickIfIdle('Backfill');
    }, 25);
    this.backfillTimer.unref?.();
  }

  private runTaskTruthMaintenanceIfIdle(): void {
    if (
      this.disposed ||
      this.taskTruthMaintenanceInFlight ||
      this.leaseCheckInFlight ||
      this.tickInFlight
    ) {
      return;
    }
    const reconciliation = (
      this.taskService as TaskService & {
        runTaskTruthReconciliationMaintenance?: () => Promise<{
          processed: number;
          reconciled: number;
          completed: boolean;
        }>;
      }
    ).runTaskTruthReconciliationMaintenance;
    if (typeof reconciliation !== 'function') {
      return;
    }

    this.taskTruthMaintenanceInFlight = this.tryOwnSchedulerLease('Scheduled', {
      runRecovery: false,
    })
      .then(async ownsLease => {
        if (!ownsLease || this.disposed) {
          return null;
        }
        let processed = 0;
        let reconciled = 0;
        let completed = false;
        let batches = 0;
        while (
          !completed &&
          !this.disposed &&
          batches < TASK_TRUTH_MAINTENANCE_MAX_BATCHES_PER_TICK
        ) {
          const result = await reconciliation.call(this.taskService);
          processed += result.processed;
          reconciled += result.reconciled;
          completed = result.completed;
          batches += 1;
          if (!completed) {
            await new Promise<void>(resolve => setImmediate(resolve));
          }
        }
        return { processed, reconciled, completed, batches };
      })
      .then(result => {
        if (result && (result.processed > 0 || result.reconciled > 0)) {
          appendTaskSchedulerDebugLog('task_truth_reconciliation.batch', result);
        }
      })
      .catch(error => {
        appendTaskSchedulerDebugLog('task_truth_reconciliation.error', {
          error: error instanceof Error ? error.message : String(error),
        });
        console.warn('[TaskScheduler] Task truth reconciliation batch failed:', error);
      })
      .finally(() => {
        this.taskTruthMaintenanceInFlight = null;
      });
  }

  private async canContinueAutomaticScheduling(): Promise<boolean> {
    if (this.disposed) return false;
    const currentGenerationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
    if (!currentGenerationId) return true;
    const activeGeneration = await this.resolveActiveRuntimeGenerationIdentity();
    return (
      activeGeneration?.generationId === currentGenerationId &&
      (activeGeneration.pid === null || activeGeneration.pid === process.pid)
    );
  }

  private async runTickIfIdleAfterLeaseCheck(
    source: 'Initial' | 'Scheduled' | 'Backfill'
  ): Promise<void> {
    if (this.tickInFlight) {
      const elapsedMs =
        this.tickInFlightStartedAt > 0 ? Date.now() - this.tickInFlightStartedAt : 0;
      // A timeout cannot cancel the existing promise. Keep its ownership until finally
      // settles it; clearing the flag admits overlapping scans and provider launches.
      appendTaskSchedulerDebugLog('tick.skip.in_flight', {
        source,
        elapsedMs,
        stale: elapsedMs >= DEFAULT_TASK_TICK_STALE_TIMEOUT_MS,
      });
      return;
    }
    if (!(await this.tryOwnSchedulerLease(source))) {
      return;
    }
    appendTaskSchedulerDebugLog('tick.schedule', { source });
    this.tickInFlightStartedAt = Date.now();
    const tickPromise = this.tick()
      .catch(error => {
        appendTaskSchedulerDebugLog('tick.error', {
          source,
          error: error instanceof Error ? error.message : String(error),
        });
        console.error(`❌ [TaskScheduler] ${source} tick failed:`, error);
      })
      .finally(() => {
        if (this.tickInFlight === tickPromise) {
          this.tickInFlight = null;
          this.tickInFlightStartedAt = 0;
        }
        if (this.backfillRequested) {
          this.scheduleBackfillTick();
        }
      });
    this.tickInFlight = tickPromise;
  }

  private runEmailTriggersIfIdle(tasks: Task[]): void {
    if (isTaskResumptionDisabled()) {
      appendTaskSchedulerDebugLog('email_triggers.skipped', {
        reason: 'task_resumption_disabled',
        taskCount: tasks.length,
      });
      return;
    }
    if (this.emailTriggerTickInFlight) {
      return;
    }
    const emailTriggerPromise = this.processEmailTriggers(tasks)
      .catch(error => {
        console.error('❌ [TaskScheduler] Email trigger tick failed:', error);
      })
      .finally(() => {
        if (this.emailTriggerTickInFlight === emailTriggerPromise) {
          this.emailTriggerTickInFlight = null;
        }
      });
    this.emailTriggerTickInFlight = emailTriggerPromise;
  }

  private incrementActiveRun(taskId: string): void {
    this.runningTaskCounts.set(taskId, (this.runningTaskCounts.get(taskId) ?? 0) + 1);
    this.runningTaskStartedAt.set(taskId, Date.now());
    const singleFlightKey = this.getTaskSingleFlightKey(taskId);
    this.runningTaskKeyCounts.set(
      singleFlightKey,
      (this.runningTaskKeyCounts.get(singleFlightKey) ?? 0) + 1
    );
  }

  private decrementActiveRun(taskId: string): void {
    const nextTaskCount = (this.runningTaskCounts.get(taskId) ?? 0) - 1;
    if (nextTaskCount > 0) {
      this.runningTaskCounts.set(taskId, nextTaskCount);
    } else {
      this.runningTaskCounts.delete(taskId);
      this.runningTaskStartedAt.delete(taskId);
      this.cancelRequested.delete(taskId);
    }

    const singleFlightKey = this.getTaskSingleFlightKey(taskId);
    const nextKeyCount = (this.runningTaskKeyCounts.get(singleFlightKey) ?? 0) - 1;
    if (nextKeyCount > 0) {
      this.runningTaskKeyCounts.set(singleFlightKey, nextKeyCount);
    } else {
      this.runningTaskKeyCounts.delete(singleFlightKey);
    }
    this.requestBackfillTick();
  }

  private shouldSeedDefaultEmailRouterStartupBaseline(
    task: Task,
    processedMessageIds: readonly string[]
  ): boolean {
    return (
      task.isSystemTask === true &&
      task.systemTaskKey === 'default-email-router' &&
      processedMessageIds.length === 0
    );
  }

  private splitStartupBacklogMessages(
    inboundMessages: Awaited<ReturnType<TaskEmailRelayService['listInboundMessages']>>
  ): {
    backlogMessages: Awaited<ReturnType<TaskEmailRelayService['listInboundMessages']>>;
    liveMessages: Awaited<ReturnType<TaskEmailRelayService['listInboundMessages']>>;
  } {
    const cutoffMs = this.startupAtMs - DEFAULT_EMAIL_ROUTER_STARTUP_REPLAY_GRACE_MS;
    const backlogMessages: Awaited<ReturnType<TaskEmailRelayService['listInboundMessages']>> = [];
    const liveMessages: Awaited<ReturnType<TaskEmailRelayService['listInboundMessages']>> = [];

    for (const inbound of inboundMessages) {
      const receivedAtMs = Date.parse(inbound.receivedAt);
      if (Number.isFinite(receivedAtMs) && receivedAtMs < cutoffMs) {
        backlogMessages.push(inbound);
        continue;
      }
      liveMessages.push(inbound);
    }

    return { backlogMessages, liveMessages };
  }

  private hasActiveRun(taskId: string): boolean {
    return (this.runningTaskCounts.get(taskId) ?? 0) > 0;
  }

  private hasActiveRunForKey(singleFlightKey: string): boolean {
    return (this.runningTaskKeyCounts.get(singleFlightKey) ?? 0) > 0;
  }

  private getTaskIdentityKeys(task: Task): Set<string> {
    const taskRecord = task as Record<string, unknown>;
    const values = [
      task.id,
      this.getTaskSingleFlightKey(task.id),
      typeof taskRecord.ticketId === 'string' ? taskRecord.ticketId : null,
    ];
    return new Set(
      values
        .map(value => (typeof value === 'string' ? value.trim() : ''))
        .filter(value => value.length > 0)
    );
  }

  private async *getTaskSessionConfigPaths(sessionId: string): AsyncGenerator<string> {
    const userDataPath = PathManager.getUserDataPath();
    yield path.join(userDataPath, 'sessions', sessionId, 'session-config.json');
    const agentsPath = path.join(userDataPath, 'agents');
    try {
      for (const entry of await fs.promises.readdir(agentsPath, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        yield path.join(agentsPath, entry.name, 'sessions', sessionId, 'session-config.json');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[TaskSchedulerService] Failed to enumerate agent session roots:', error);
      }
    }
  }

  private async readActiveTaskSessionIdentityKeys(sessionId: string): Promise<Set<string>> {
    const keys = new Set<string>();
    const sessionConfigPaths = this.getTaskSessionConfigPaths(sessionId);

    for await (const configPath of sessionConfigPaths) {
      try {
        const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          continue;
        }
        const config = parsed as Record<string, unknown>;
        for (const value of [config.taskId, config.ticketId]) {
          if (typeof value === 'string' && value.trim().length > 0) {
            keys.add(value.trim());
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(
            `[TaskSchedulerService] Failed to read active task session config ${configPath}:`,
            error
          );
        }
      }
    }

    return keys;
  }

  private getLiveTaskProcessSessionIds(): Set<string> {
    const scanAgeMs = Date.now() - this.liveTaskProcessScanStartedAt;
    if (!this.liveTaskProcessScanInFlight && scanAgeMs >= LIVE_TASK_PROCESS_SCAN_TTL_MS) {
      this.liveTaskProcessScanStartedAt = Date.now();
      this.liveTaskProcessScanInFlight = this.refreshLiveTaskProcessSessionIds().finally(() => {
        this.liveTaskProcessScanInFlight = null;
      });
    }
    return new Set(this.liveTaskProcessSessionIds);
  }

  private async ensureLiveTaskProcessSessionIdsFresh(): Promise<void> {
    const scanAgeMs = Date.now() - this.liveTaskProcessScanStartedAt;
    if (!this.liveTaskProcessScanInFlight && scanAgeMs >= LIVE_TASK_PROCESS_SCAN_TTL_MS) {
      this.liveTaskProcessScanStartedAt = Date.now();
      this.liveTaskProcessScanInFlight = this.refreshLiveTaskProcessSessionIds().finally(() => {
        this.liveTaskProcessScanInFlight = null;
      });
    }
    await this.liveTaskProcessScanInFlight;
  }

  private async refreshLiveTaskProcessSessionIds(): Promise<void> {
    const output = await readProviderProcessRows();
    if (!output) {
      return;
    }

    const residentCapacityBySessionId = new Map<string, boolean>();
    for (const invocation of getResidentProviderInvocations()) {
      for (const value of [invocation.sessionId, invocation.streamId]) {
        const sessionId = typeof value === 'string' ? value.trim() : '';
        if (sessionId) {
          residentCapacityBySessionId.set(
            sessionId,
            isResidentProviderCapacityBlocking(invocation)
          );
        }
      }
    }
    const sessionIds = new Set<string>();
    const processPidBySessionId = new Map<string, number>();
    const sessionPattern = /--session-id\s+([^\s]+)/i;
    for (const line of output.split('\n')) {
      if (!line.includes('mcp-stdio-server') || !line.includes('--session-id')) continue;
      const match = /^\s*(\d+)\s+\d+\s+\d+\s+([\s\S]+)$/.exec(line);
      const pid = match ? Number.parseInt(match[1], 10) : Number.NaN;
      const sessionId = sessionPattern.exec(match?.[2] ?? '')?.[1]?.trim();
      if (!sessionId || !Number.isFinite(pid) || pid <= 0) continue;
      if (residentCapacityBySessionId.get(sessionId) === false) {
        continue;
      }
      // The MCP stdio process command contains the exact task session ID and exits with its Codex
      // provider. It is stronger evidence of a live cross-generation provider than a persisted
      // lastActivity timestamp, which legitimately goes quiet during long tools and model waits.
      if (await this.isScheduledTaskSession(sessionId)) {
        sessionIds.add(sessionId);
        processPidBySessionId.set(sessionId, pid);
      }
    }
    this.liveTaskProcessSessionIds = sessionIds;
    this.liveTaskProcessPidBySessionId = processPidBySessionId;
  }

  private async hasActiveProviderForTask(task: Task): Promise<boolean> {
    const taskKeys = this.getTaskIdentityKeys(task);
    if (taskKeys.size === 0) {
      return false;
    }
    const linkedChatSessionId = coerceOptionalString(
      (task as Task & { chatSessionId?: string }).chatSessionId
    );

    await this.ensureLiveTaskProcessSessionIdsFresh();
    for (const invocation of getResidentProviderInvocations()) {
      // Retained context from a released turn is not an execution owner. A pending
      // approval still owns its occurrence, and the persisted/process guards below remain.
      if (invocation.status === 'released' && invocation.hasPendingApproval !== true) {
        continue;
      }
      if (
        typeof invocation.pid === 'number' &&
        Number.isFinite(invocation.pid) &&
        !(await this.isManagedProviderProcessAlive(invocation.pid))
      ) {
        continue;
      }
      const invocationTaskId =
        typeof invocation.taskId === 'string' ? invocation.taskId.trim() : '';
      if (invocationTaskId) {
        if (taskKeys.has(invocationTaskId)) {
          return true;
        }
        // A persisted provider task id is authoritative. Do not let a reused session id or a
        // subsequently rewritten session config make this provider block a different task.
        continue;
      }
      const sessionIds = [invocation.sessionId, invocation.streamId]
        .map(value => (typeof value === 'string' ? value.trim() : ''))
        .filter(value => value.length > 0);
      if (linkedChatSessionId && sessionIds.includes(linkedChatSessionId)) {
        return true;
      }
      for (const sessionId of sessionIds) {
        const sessionKeys = await this.readActiveTaskSessionIdentityKeys(sessionId);
        for (const key of sessionKeys) {
          if (taskKeys.has(key)) {
            return true;
          }
        }
      }
    }

    // The persisted invocation registry is shared across supervised generations. A newly
    // promoted scheduler can briefly have a cold/incomplete resident cache. Consult the exact
    // canonical task session on disk before launching another run so deploy handoff cannot
    // create duplicate durable rows.
    if (
      linkedChatSessionId &&
      (await this.isPersistedProviderInvocationAlive(linkedChatSessionId))
    ) {
      return true;
    }

    for (const sessionId of this.getLiveTaskProcessSessionIds()) {
      const sessionKeys = await this.readActiveTaskSessionIdentityKeys(sessionId);
      for (const key of sessionKeys) {
        if (taskKeys.has(key)) {
          return true;
        }
      }
    }

    return false;
  }

  private getMaxScheduledTaskRuns(): number {
    return Number.POSITIVE_INFINITY;
  }

  private getMaxScheduledTaskStartsPerTick(): number {
    const fallback = Math.max(1, this.getMaxScheduledTaskRuns());
    const raw = process.env.AGLIT_MAX_SCHEDULED_TASK_STARTS_PER_TICK;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return fallback;
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return fallback;
    }
    return parsed;
  }

  public async getActiveRunCount(): Promise<number> {
    let count = 0;
    const now = Date.now();
    for (const [taskId, value] of this.runningTaskCounts.entries()) {
      const startedAt = this.runningTaskStartedAt.get(taskId) ?? 0;
      if (startedAt > 0 && now - startedAt <= DEFAULT_TASK_LAUNCH_RESERVATION_TTL_MS) {
        count += Math.max(0, value);
      }
    }
    const activeProviderSessionIds: string[] = [];
    for (const invocation of getResidentProviderInvocations()) {
      if (!isResidentProviderCapacityBlocking(invocation)) {
        continue;
      }
      if (
        typeof invocation.pid === 'number' &&
        Number.isFinite(invocation.pid) &&
        !(await this.isManagedProviderProcessAlive(invocation.pid))
      ) {
        continue;
      }
      const sessionId =
        typeof invocation.sessionId === 'string' && invocation.sessionId.trim().length > 0
          ? invocation.sessionId.trim()
          : typeof invocation.streamId === 'string' && invocation.streamId.trim().length > 0
            ? invocation.streamId.trim()
            : null;
      if (sessionId && (await this.isScheduledTaskSession(sessionId))) {
        activeProviderSessionIds.push(sessionId);
      }
    }
    for (const sessionId of this.getLiveTaskProcessSessionIds()) {
      if (!activeProviderSessionIds.includes(sessionId)) {
        activeProviderSessionIds.push(sessionId);
      }
    }
    const activeRunCount = Math.max(count, activeProviderSessionIds.length);
    if (activeRunCount > 0) {
      appendRepeatedTaskSchedulerDebugLog('active_runs.inspect', {
        inMemoryCount: count,
        activeProviderSessionIds: activeProviderSessionIds.slice(0, 10),
        runningTaskCounts: Array.from(this.runningTaskCounts.entries()).slice(0, 10),
      });
    }
    return activeRunCount;
  }

  private async isScheduledTaskSession(sessionId: string): Promise<boolean> {
    return (await this.readActiveTaskSessionIdentityKeys(sessionId)).size > 0;
  }

  public requestCancel(taskId: string): boolean {
    if (!this.hasActiveRun(taskId)) {
      return false;
    }
    this.cancelRequested.add(taskId);
    for (const cancel of this.cancellationWaiters?.get(taskId) ?? []) {
      cancel();
    }
    return true;
  }

  /**
   * Reopen the exact durable owner for an explicitly continued task.
   *
   * A user pause is persisted in three places: the task record, the durable run row, and the
   * chat/provider stop gates. Re-activating only the task leaves the other two gates closed, so
   * runTaskNow deduplicates onto a paused row while every provider launch is rejected as a
   * non-user resume. Clear those gates together before claiming the existing run; do not create a
   * replacement run or session.
   */
  public async prepareTaskForContinuation(
    task: Task,
    options: { sessionId?: string | null } = {}
  ): Promise<{ resumedRunId: string | null; clearedSessionIds: string[] }> {
    const configuredEmployeeId = getConfiguredTaskEmployeeId(task);
    const latestRun = (await this.taskService.listTaskRuns(task.id))[0] as
      | TaskRunDetail
      | undefined;
    const taskRecord = task as Task & {
      chatSessionId?: string;
      latestRunChatSessionId?: string;
    };
    const sessionIds = new Set(
      [
        coerceNativeSessionId(options.sessionId),
        coerceNativeSessionId(taskRecord.chatSessionId),
        coerceNativeSessionId(taskRecord.latestRunChatSessionId),
        ...(latestRun ? this.getTaskRunProviderSessionIds(latestRun) : []),
      ].filter((value): value is string => Boolean(value))
    );

    for (const sessionId of sessionIds) {
      this.pendingUserMessageService.discardMatching(sessionId, {
        messagePrefix: LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX,
      });
      await clearReleasedProviderInvocationsForSession(sessionId);
      clearUserCancelledFlag(sessionId);
      resumePausedSession(sessionId);
      await clearSessionTerminalState(sessionId, configuredEmployeeId);
    }

    const durableRuns = await this.durableRuntime.list(500);
    const pausedRun = durableRuns
      .filter(
        run =>
          run.taskId === task.id &&
          run.state === 'paused' &&
          (sessionIds.size === 0 || !run.sessionId || sessionIds.has(run.sessionId))
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const resumed = pausedRun
      ? Boolean(await this.resumeTaskRun(task, pausedRun.id, { deferTick: true }))
      : false;
    appendTaskSchedulerDebugLog('task.continuation.prepared', {
      taskId: task.id,
      ticketId: task.ticketId,
      sessionIds: [...sessionIds],
      pausedRunId: pausedRun?.id ?? null,
      resumed,
    });
    return {
      resumedRunId: resumed && pausedRun ? pausedRun.id : null,
      clearedSessionIds: [...sessionIds],
    };
  }

  /** Deliver only to a positively bound live owner; never reopen a paused lease. */
  private async canQueuePausedTaskContinuation(
    task: Task,
    run: DurableTaskRun,
    employeeId: string,
    sessionId: string
  ): Promise<boolean> {
    const eligible = (currentTask: Task, currentRun: DurableTaskRun) =>
      currentTask.id === task.id && currentTask.status === 'active' &&
      getConfiguredTaskEmployeeId(currentTask) === employeeId &&
      !currentTask.waitingReason && !currentTask.waitingCondition && !currentTask.waitingResourceKey &&
      currentRun.id === run.id && currentRun.taskId === task.id &&
      currentRun.sessionId === sessionId && currentRun.state === 'paused' &&
      currentRun.waitReason === null && currentRun.waitCondition === null;
    if (!eligible(task, run)) return false;
    const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
    const activeOwner = () => {
      const owners = getResidentProviderInvocations().filter(owner => owner.sessionId === sessionId);
      if (owners.length !== 1) return null;
      const owner = owners[0];
      return typeof owner.streamId === 'string' && owner.streamId.length > 0 &&
        owner.taskId === task.id && owner.sessionPath === sessionPath &&
        owner.status === 'active' && owner.pausedByUser === false &&
        owner.finalized === false && owner.hasPendingApproval === false &&
        owner.prewarm !== true && owner.hiddenUntilUserMessage !== true &&
        owner.awaitingUserMessage !== true ? owner : null;
    };
    const owner = activeOwner();
    if (!owner || wasSessionUserCancelled(sessionId) ||
        isSessionProviderExplicitlyReleased(sessionId) ||
        isSessionPersistentlyTerminal(sessionId, employeeId)) return false;
    const readBoundConfig = async () => {
      const config = JSON.parse(await fs.promises.readFile(path.join(sessionPath, 'session-config.json'), 'utf8'));
      return config.employeeId === employeeId && config.taskId === task.id && config.taskRunId === run.id &&
        config.terminalReason == null && config.pausedAction == null &&
        (config.pausedByUser == null || config.pausedByUser === false) &&
        (config.pauseReason == null || config.pauseReason === '') &&
        (config.pendingApprovals == null ||
          (Array.isArray(config.pendingApprovals) && config.pendingApprovals.length === 0));
    };
    try {
      if (!(await readBoundConfig())) return false;
      // This probe must not retire records while deciding whether delivery is allowed.
      const persistedOwner = JSON.parse(await fs.promises.readFile(
        path.join(PathManager.getActiveProviderInvocationsDir(),
          `${owner.streamId.replace(/[^a-zA-Z0-9_-]+/g, '_')}.json`), 'utf8'
      ));
      if (persistedOwner.streamId !== owner.streamId ||
          persistedOwner.pid !== owner.pid || persistedOwner.taskId !== task.id ||
          persistedOwner.sessionId !== sessionId || persistedOwner.employeeId !== employeeId ||
          persistedOwner.sessionPath !== sessionPath || persistedOwner.status !== 'active' ||
          persistedOwner.pausedByUser !== false || persistedOwner.finalized !== false ||
          persistedOwner.hasPendingApproval !== false ||
          !Number.isSafeInteger(persistedOwner.ownerProcessPid) || persistedOwner.ownerProcessPid <= 0 ||
          !(await this.isManagedProviderProcessAlive(owner.pid)) ||
          !(await this.isNonZombieProcessAlive(persistedOwner.ownerProcessPid))) return false;
      const [currentTask, currentRun] = await Promise.all([
        this.taskService.getTaskForLifecycle(task.id), this.durableRuntime.get(run.id),
      ]);
      if (!(await readBoundConfig())) return false;
      const currentOwner = activeOwner();
      return Boolean(currentTask && currentRun && eligible(currentTask, currentRun) &&
        currentOwner?.pid === owner.pid && currentOwner.streamId === owner.streamId &&
        !wasSessionUserCancelled(sessionId) &&
        !isSessionProviderExplicitlyReleased(sessionId) &&
        !isSessionPersistentlyTerminal(sessionId, employeeId));
    } catch {
      // Missing/malformed identity or unavailable authority cannot authorize delivery.
      return false;
    }
  }

  /**
   * Continue the exact durable task run and chat session selected by the user.
   *
   * A continuation is another turn in an existing run, not a new manual execution. Creating a
   * new run here loses the original durable identity and can also launch a fresh provider thread.
   * Deliver to a verified live owner, or reopen the selected row before routing the follow-up.
   */
  public async continueTaskRun(
    task: Task,
    input: {
      sessionId: string;
      message: string;
      runId?: string;
      focus?: boolean;
      author?: TaskContinuationAuthor;
      userMetadata?: TaskContinuationSender['userMetadata'];
    }
  ): Promise<{ runId: string; sessionId: string; employeeId: string } | null> {
    const sessionId = input.sessionId.trim();
    const employeeId = getConfiguredTaskEmployeeId(task);
    if (!sessionId || !employeeId) return null;

    const persistedRuns = await this.taskService.listTaskRuns(task.id);
    const persistedRun = persistedRuns.find(
      candidate =>
        (!input.runId || candidate.id === input.runId) &&
        (candidate.chatSessionId === sessionId ||
          this.getTaskRunProviderSessionIds(candidate).includes(sessionId))
    );
    const selectedRunId = input.runId || persistedRun?.id || randomUUID();
    let directlySelectedRun = await this.durableRuntime.get(selectedRunId);
    const eligiblePersistentReport =
      task.status === 'active' &&
      task.reportHandoffPolicy === 'hourly_persistent_chat' &&
      isSupportedPersistentReportTrigger(getTimeTrigger(task.trigger));
    const historicalCanonicalRun =
      eligiblePersistentReport &&
      persistedRuns.find(
        candidate =>
          candidate.id !== selectedRunId &&
          candidate.chatSessionId === sessionId &&
          this.getTaskRunNodeSessionId(candidate) === sessionId
      );
    const canonicalChatCorroborated =
      eligiblePersistentReport &&
      ((persistedRun?.id === selectedRunId &&
        persistedRun.chatSessionId === sessionId &&
        task.chatSessionId === sessionId) ||
        (Boolean(input.runId && historicalCanonicalRun) &&
          coerceNativeSessionId(
            (task as unknown as Record<string, unknown>).latestRunChatSessionId
          ) === sessionId &&
          readPersistedChatDispatchEvidence(employeeId, sessionId).sessionPresent));
    // A scheduled persistent report can deliver into its canonical chat after the durable
    // placeholder was created. Rebind only the selected providerless row with corroborating
    // persisted chat evidence; the store performs the final compare-and-swap.
    if (
      canonicalChatCorroborated &&
      directlySelectedRun?.taskId === task.id &&
      directlySelectedRun.sessionId &&
      directlySelectedRun.sessionId !== sessionId &&
      !directlySelectedRun.providerPid
    ) {
      const rebound = await this.durableRuntime.rebindProviderlessSession({
        runId: selectedRunId,
        taskId: task.id,
        priorSessionId: directlySelectedRun.sessionId,
        sessionId,
      });
      if (rebound) {
        directlySelectedRun = await this.durableRuntime.get(selectedRunId);
        if (directlySelectedRun?.sessionId === sessionId) {
          const selectedProjection = persistedRuns.find(
            candidate => candidate.id === selectedRunId
          );
          if (selectedProjection) {
            await this.taskService.recordTaskRun(task.id, {
              ...selectedProjection,
              chatSessionId: sessionId,
            });
          }
          await this.taskService.updateTask(task.id, { chatSessionId: sessionId });
        }
      }
    }
    if (!directlySelectedRun) {
      const startedAt = new Date().toISOString();
      const {
        finishedAt: _finishedAt,
        errorDetails: _errorDetails,
        ...reopenedProjection
      } = persistedRun ?? {};
      await this.taskService.recordTaskRun(task.id, {
        ...reopenedProjection,
        id: selectedRunId,
        status: 'running',
        chatSessionId: sessionId,
        startedAt: persistedRun?.startedAt ?? startedAt,
        summary: `Task "${task.name || task.id}" continued in its existing session.`,
      });
      const restored = await this.taskRunEnqueue.enqueue({
        taskId: task.id,
        runId: selectedRunId,
        sessionId,
        priority: task.priority === 'p0' || task.priority === 'p1' ? task.priority : 'p2',
        trigger: {
          kind: 'manual',
          key: `restored-continuation:${selectedRunId}`,
          occurredAt: Date.parse(persistedRun?.startedAt ?? startedAt),
          payload: { recoveredFromPersistedProjection: Boolean(persistedRun) },
        },
      });
      if (restored.run.id !== selectedRunId) return null;
      directlySelectedRun = await this.durableRuntime.get(selectedRunId);
      appendTaskSchedulerDebugLog('durable_runtime.missing_continuation_restored', {
        taskId: task.id,
        runId: selectedRunId,
        sessionId,
        persistedRunFound: Boolean(persistedRun),
      });
    }
    const run =
      directlySelectedRun?.taskId === task.id && directlySelectedRun.sessionId === sessionId
        ? directlySelectedRun
        : null;
    if (!run) return null;

    let activeRun: DurableTaskRun | null = run;
    let providerAlive = false;
    let livePausedDelivery = false;
    if (run.state === 'waiting') {
      // The continuation owns this exact queued row below.
    } else if (run.state === 'starting' || run.state === 'running') {
      const persistedProviderPid = await this.readPersistedProviderInvocationPid(
        sessionId,
        task.id
      );
      providerAlive = Boolean(
        (run.providerPid &&
          (await this.isPersistedProviderInvocationAlive(sessionId, task.id, run.providerPid))) ||
        (persistedProviderPid && (await this.isManagedProviderProcessAlive(persistedProviderPid)))
      );
      if (!providerAlive) {
        const requeued = run.providerPid
          ? (await this.durableRuntime.requeueDeadProviderRun({
              runId: run.id,
              taskId: task.id,
              sessionId,
              providerPid: run.providerPid,
            })) ||
            (await this.durableRuntime.requeueProviderlessActiveRun({
              runId: run.id,
              taskId: task.id,
              sessionId,
            }))
          : await this.durableRuntime.requeueProviderlessActiveRun({
              runId: run.id,
              taskId: task.id,
              sessionId,
            });
        if (requeued) {
          activeRun = await this.durableRuntime.get(run.id);
          appendTaskSchedulerDebugLog('durable_runtime.inactive_continuation_requeued', {
            taskId: task.id,
            runId: run.id,
            sessionId,
            priorState: run.state,
            priorProviderPid: run.providerPid,
          });
        }
      }
    } else if (run.state === 'paused' &&
      await this.canQueuePausedTaskContinuation(task, run, employeeId, sessionId)) {
      // A reply can pause the durable row while its healthy provider continues a turn.
      // Message delivery does not reopen that row or acquire another provider lease.
      providerAlive = true;
      livePausedDelivery = true;
    } else {
      activeRun = await this.resumeTaskRun(task, run.id, {
        deferTick: true,
      });
    }
    if (!activeRun) return null;

    let continuationReservation: { release(): void } | undefined;
    let queuedForCapacity = false;
    // A failed requeue may mean another owner won the lease. Never launch through its identity.
    if (!providerAlive && activeRun.state !== 'waiting') return null;
    if (!providerAlive && activeRun.state === 'waiting') {
      const admission = reserveAutomaticProviderStart({
        source: 'task-scheduler',
        reservationId: `task-scheduler:${activeRun.id}:continuation:${randomUUID()}`,
        sessionIds: [sessionId],
        taskIds: [task.id],
        priority: getTaskPriority(task),
        reservationTtlMs: Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000),
        releaseWhenActive: true,
      });
      if (!admission.accepted) {
        queuedForCapacity = true;
      } else {
        continuationReservation = admission.reservation;
        try {
          activeRun = await this.claimDurableRun(
            activeRun.id,
            this.leaseOwnerId,
            Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000)
          );
          if (!activeRun || activeRun.ownerId !== this.leaseOwnerId) {
            continuationReservation.release();
            return null;
          }
        } catch (error) {
          continuationReservation.release();
          throw error;
        }
      }
    }
    if (!activeRun || (!livePausedDelivery && !queuedForCapacity && !activeRun.ownerId)) return null;

    const continuationId = randomUUID();
    let result: Awaited<ReturnType<ToolsProviderService['executeTool']>>;
    try {
      result = await this.toolsProviderService.executeTool(
        TOOL_IDS.chat,
        {
          action: 'queue_message',
          employee_id: employeeId,
          session_id: sessionId,
          message: input.message,
          // Persist the follow-up even when saturated, without claiming or launching a provider.
          resume_inactive_session: !queuedForCapacity && !livePausedDelivery,
          focus: input.focus === true,
        },
        withTaskContinuationAuthor(
          {
            id: `task-continuation:${task.id}:${activeRun.id}:${continuationId}`,
            employeeId,
            sessionId,
            metadata: {
              taskId: task.id,
              taskRunId: activeRun.id,
              ...(queuedForCapacity || livePausedDelivery ? {} : { taskRunOwnerId: activeRun.ownerId }),
              explicitTaskContinuation: true,
              ...(input.userMetadata ?? {}),
            },
          },
          input.author
        )
      );
    } catch (error) {
      continuationReservation?.release();
      if (!livePausedDelivery) this.requestBackfillTick();
      throw error;
    }
    if (result.isError) {
      continuationReservation?.release();
      if (!livePausedDelivery) void this.tick();
      throw new Error(`Task ${task.id} continuation chat dispatch failed.`);
    }

    if (!livePausedDelivery) {
      await this.emitTaskChatReady(
        task,
        { runId: activeRun.id, sessionId, logs: [] },
        employeeId,
        sessionId,
        continuationId
      );
      void this.tick();
    }
    appendTaskSchedulerDebugLog(
      queuedForCapacity ? 'task.continuation.queued' : 'task.continuation.dispatched',
      {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: activeRun.id,
        sessionId,
      }
    );
    return { runId: activeRun.id, sessionId, employeeId };
  }

  /** Persist dormancy before provider release so recovery cannot mistake it for a crash. */
  public async pauseTaskRunForProviderRelease(
    sessionId: string,
    reason: string
  ): Promise<DurableTaskRun | null> {
    const run = (await this.durableRuntime.list(500))
      .filter(
        candidate =>
          candidate.sessionId === sessionId &&
          ['waiting', 'starting', 'running', 'paused'].includes(candidate.state)
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!run) return null;
    const task = await this.taskService.getTask(run.taskId);
    if (!task) throw new Error(`Cannot release provider: task ${run.taskId} is missing.`);
    if (run.state !== 'paused') {
      // The existing empty condition represents an explicit-resume wait. A previously
      // registered dependency remains authoritative; release must not erase it.
      const paused = await this.durableRuntime.pauseUntil({
        runId: run.id,
        ownerId: run.ownerId,
        reason: run.waitReason || reason,
        condition: run.waitCondition ?? {},
      });
      if (!paused) throw new Error(`Durable run ${run.id} changed before provider release.`);
    }
    await this.taskService.updateTask(task.id, {
      status: 'paused',
      nextRunAt: null,
      waitingReason: run.waitReason || reason,
      waitingResourceKey: run.resourceKey,
      waitingCondition: run.waitCondition,
    });
    await this.durableRuntime.appendEvent({
      runId: run.id,
      type: 'run.provider_released',
      idempotencyKey: `${run.id}:provider-released:${run.updatedAt}`,
      payload: { sessionId, reason },
    });
    return this.durableRuntime.get(run.id);
  }

  public async pauseTaskUntil(input: {
    task: Task;
    runId?: string;
    sessionId?: string;
    callerSessionId?: string;
    reason: string;
    condition: Record<string, unknown>;
    resourceKey?: string;
  }): Promise<DurableTaskRun> {
    const runs = await this.durableRuntime.list(500);
    const run = runs
      .filter(
        candidate =>
          candidate.taskId === input.task.id &&
          ['starting', 'running', 'paused'].includes(candidate.state) &&
          (!input.runId || candidate.id === input.runId) &&
          (!input.sessionId || candidate.sessionId === input.sessionId)
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!run) throw new Error('No active durable run matches this task/session.');
    if (
      input.condition.type === 'resource_available' &&
      (!run.resourceKey || input.condition.resource_key !== run.resourceKey)
    ) {
      throw new Error(
        "resource_available must match this run's declared exclusive resource. " +
          'For credentials, broken tools, or external readiness, update the task to paused and resume explicitly after recovery.'
      );
    }
    const resourceKey = input.resourceKey ?? run.resourceKey ?? undefined;
    if (
      run.state === 'paused' &&
      (run.waitReason !== input.reason ||
        !isDeepStrictEqual(run.waitCondition, input.condition) ||
        (run.resourceKey ?? undefined) !== resourceKey)
    ) {
      throw new Error(
        'Task is already paused with a different condition. Resume it before replacing that condition.'
      );
    }
    const paused =
      run.state === 'paused' ||
      (await this.durableRuntime.pauseUntil({
        runId: run.id,
        ownerId: run.ownerId,
        reason: input.reason,
        condition: input.condition,
        resourceKey,
      }));
    if (!paused) throw new Error(`Durable run ${run.id} could not be paused atomically.`);
    await this.taskService.updateTask(input.task.id, {
      status: 'paused',
      nextRunAt: null,
      waitingReason: input.reason,
      waitingResourceKey: resourceKey ?? null,
      waitingCondition: input.condition,
    });
    if (run.sessionId) {
      const externalPause = input.callerSessionId !== run.sessionId;
      if (externalPause) {
        const { EmployeeManagementService } = await import('../agent/employee-management-service');
        container
          .resolve(EmployeeManagementService)
          .cancelActiveToolExecutions(run.sessionId, `Task paused: ${input.reason}`);
      }
      const { releaseProviderInvocationsForSession } =
        await import('../chat/chat-orchestrator-service');
      const release = await releaseProviderInvocationsForSession(run.sessionId, {
        reason: input.reason,
        // A manager/user preemption must free capacity before reporting success.
        // Self-pauses must first let the native tool call record its response.
        pausedByUser: externalPause,
      });
      if (!release.success || (externalPause && release.remainingPids.length > 0)) {
        throw new Error(
          `Task pause recorded, but provider release is incomplete: ${release.errors.join('; ') || 'provider still running'}`
        );
      }
    }
    return (await this.durableRuntime.get(run.id))!;
  }

  public async getActiveTaskForSession(sessionId: string): Promise<Task | null> {
    const run = (await this.durableRuntime.list(500))
      .filter(
        candidate =>
          candidate.sessionId === sessionId &&
          (candidate.state === 'starting' || candidate.state === 'running')
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return run ? this.taskService.getTask(run.taskId) : null;
  }

  /**
   * Resume unfinished task work before a direct chat follow-up launches its provider.
   * A conversation after successful task completion does not reopen task execution;
   * explicitly running/resuming the task owns that separate lifecycle transition.
   * Publish unfinished work's durable owner before provider attachment.
   */
  public async resumePausedTaskRunForSession(sessionId: string): Promise<{
    taskId: string;
    runId: string;
    ownerId: string;
  } | null> {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) return null;
    const activeRun = await this.durableRuntime.getActiveBySessionId(normalizedSessionId);
    if (activeRun && await this.aideController.read(activeRun.id, activeRun.taskId)) return null;
    if (activeRun && (activeRun.state === 'starting' || activeRun.state === 'running')) {
      // The scheduler may claim the queued continuation before the direct chat path
      // reaches this lookup. Returning null would launch an unowned provider even
      // though this exact session already has a durable lease.
      if (
        activeRun.ownerId === this.leaseOwnerId &&
        activeRun.leaseExpiresAt !== null &&
        activeRun.leaseExpiresAt > Date.now() &&
        activeRun.providerPid === null
      ) {
        return { taskId: activeRun.taskId, runId: activeRun.id, ownerId: activeRun.ownerId };
      }
      throw new Error(
        'The task continuation is already owned by another provider or expired lease.'
      );
    }
    // A chat can outlive hundreds of newer task runs. Resolve its durable row
    // directly instead of scanning a bounded global run list.
    const run = await this.durableRuntime.getResumableBySessionId(normalizedSessionId);
    if (!run) return null;
    if (await this.aideController.read(run.id, run.taskId)) return null;
    // A completed task may still receive ordinary conversation in its existing chat.
    // Reopening it here makes a clean assistant reply without a task handoff look like
    // a dead task provider, causing recovery to relaunch it on every scheduler tick.
    // Explicit task run/resume continues through resumeTaskRun instead.
    if (run.state === 'succeeded' || run.state === 'cancelled') return null;
    const task = await this.taskService.getTask(run.taskId);
    if (!task) return null;
    const resumedRun =
      run.state === 'waiting'
        ? run
        : await this.resumeTaskRun(task, run.id, {
            deferTick: true,
          });
    if (!resumedRun) return null;
    if (run.state === 'waiting' && task.status === 'paused') {
      // A user reply is an explicit continuation. Repair a lagging paused task
      // projection before maintenance can put its waiting run back on hold.
      await this.taskService.updateTask(task.id, {
        status: 'active',
        nextRunAt: null,
        waitingReason: null,
        waitingResourceKey: null,
        waitingCondition: null,
      });
    }
    const admission = reserveAutomaticProviderStart({
      source: 'task-scheduler',
      reservationId: `task-scheduler:${resumedRun.id}:direct-continuation:${randomUUID()}`,
      sessionIds: [normalizedSessionId],
      taskIds: [task.id],
      priority: getTaskPriority(task),
      // Direct chat launch happens after this method returns. Keep its slot until the
      // resident provider is observable; expiry follows the same durable startup lease.
      reservationTtlMs: Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000),
      releaseWhenActive: true,
      // This path is reached only because a person explicitly sent a chat message. Interactive
      // messages must start the selected session even when background employee slots are full.
      interactiveUserMessage: true,
    });
    if (!admission.accepted) {
      this.requestBackfillTick();
      throw new Error(
        `Task continuation remains queued because provider capacity is unavailable (${admission.reason}).`
      );
    }
    try {
      // Reopening only puts the row back in queued state. Acquire the actual lease before
      // handing an identity to native resume; an invented owner is rejected at launch.
      const claimed = await this.claimDurableRun(
        resumedRun.id,
        this.leaseOwnerId,
        Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000)
      );
      if (!claimed || claimed.ownerId !== this.leaseOwnerId) {
        throw new Error(
          'The task continuation is queued behind its current owner or required resource.'
        );
      }
      return { taskId: task.id, runId: claimed.id, ownerId: claimed.ownerId };
    } catch (error) {
      admission.reservation.release();
      throw error;
    }
  }

  public async resumeTaskRun(
    task: Task,
    runId?: string,
    options: { deferTick?: boolean } = {}
  ): Promise<DurableTaskRun | null> {
    const directRun = runId ? await this.durableRuntime.get(runId) : null;
    const runs = directRun ? [directRun] : await this.durableRuntime.list(500);
    const run = runs
      .filter(
        candidate =>
          candidate.taskId === task.id &&
          (candidate.state === 'paused' ||
            (Boolean(runId) &&
              (candidate.state === 'failed' ||
                candidate.state === 'succeeded' ||
                candidate.state === 'cancelled'))) &&
          (!runId || candidate.id === runId)
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!run) return null;
    if (
      run.state === 'paused' &&
      run.sessionId &&
      getResidentProviderInvocations().some(invocation => invocation.sessionId === run.sessionId)
    ) {
      throw new Error(
        'The paused task provider is still exiting; retry resume after it releases capacity.'
      );
    }
    if (run.sessionId) {
      this.pendingUserMessageService.discardMatching(run.sessionId, {
        messagePrefix: LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX,
      });
      await clearReleasedProviderInvocationsForSession(run.sessionId);
      clearUserCancelledFlag(run.sessionId);
      resumePausedSession(run.sessionId);
      await clearSessionTerminalState(run.sessionId, getConfiguredTaskEmployeeId(task));
    }
    let persistedRun: TaskRunDetail | null;
    try {
      persistedRun = await this.taskService.getTaskRun(task.id, run.id);
    } catch (error) {
      appendTaskSchedulerDebugLog('durable_runtime.resume_projection_read_failed', {
        taskId: task.id,
        runId: run.id,
        sessionId: run.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    appendTaskSchedulerDebugLog('durable_runtime.resume_projection_loaded', {
      taskId: task.id,
      runId: run.id,
      sessionId: run.sessionId,
      persistedRunFound: Boolean(persistedRun),
      persistedRunStatus: persistedRun?.status ?? null,
    });
    if (!persistedRun) {
      throw new Error(
        `Cannot resume durable run ${run.id}: its persisted task-run projection is missing.`
      );
    }
    // Resuming is itself a continuation request. Reopen the existing projection
    // consistently, whether the previous turn paused, replied, failed, or was cancelled.
    // Automatic recovery calls this method only for paused durable runs.
    const reopenProjection =
      persistedRun.status === 'succeeded' ||
      persistedRun.status === 'failed' ||
      persistedRun.status === 'cancelled';
    const resumeSucceededRun = run.state === 'succeeded';
    if (reopenProjection) {
      const {
        finishedAt: _finishedAt,
        errorDetails: _errorDetails,
        ...reopenedPersistedRun
      } = persistedRun;
      const reopenedRun = await this.taskService.recordTaskRun(task.id, {
        ...reopenedPersistedRun,
        status: 'running',
        summary: `Task "${task.name || task.id}" resumed in its existing run and session.`,
      });
      if (reopenedRun.status !== 'running') {
        throw new Error(
          `Cannot resume durable run ${run.id}: persisted projection remained ${reopenedRun.status}.`
        );
      }
      appendTaskSchedulerDebugLog('durable_runtime.resume_projection_reopened', {
        taskId: task.id,
        runId: run.id,
        sessionId: run.sessionId,
      });
    }
    // Publish the active task state before reopening the durable row. Recovery maintenance uses
    // this record as the pause authority, so the reverse order leaves a window where a stale
    // maintenance pass can immediately put the just-resumed run back into `paused`.
    await this.taskService.updateTask(task.id, {
      status: 'active',
      nextRunAt: null,
      waitingReason: null,
      waitingResourceKey: null,
      waitingCondition: null,
    });
    const durableReopened = resumeSucceededRun
      ? await this.durableRuntime.reopenSucceededContinuation(run.id)
      : await this.durableRuntime.resume(run.id);
    if (!durableReopened) {
      if (reopenProjection) {
        await this.taskService.recordTaskRun(task.id, persistedRun);
      }
      await this.taskService.updateTask(task.id, {
        status: task.status,
        nextRunAt: null,
      });
      return null;
    }
    appendTaskSchedulerDebugLog('durable_runtime.resume_committed', {
      taskId: task.id,
      runId: run.id,
      sessionId: run.sessionId,
      priorState: run.state,
    });
    if (!options.deferTick) {
      void this.tick();
    }
    return (await this.durableRuntime.get(run.id))!;
  }

  public async stopTaskForTerminalStatus(
    task: Task,
    options: { callerSessionId?: string } = {}
  ): Promise<{
    cancelRequested: boolean;
    providerTerminated: boolean;
    runReconciled: boolean;
  }> {
    const controller = await this.aideController.active(task.id);
    if (controller && !controller.terminal) {
      const pending = controller.records.find(record => !record.review && !record.generationError);
      const child = controller.intent ?? controller.reviewer ?? (pending?.taskId ? {
        taskId: pending.taskId, runId: pending.runId, sessionId: pending.sessionId,
      } : null);
      if (child?.taskId) {
        const originalChild = await this.taskService.getTaskForExecution(child.taskId);
        const occurrence = child.runId ? await this.durableRuntime.get(child.runId) : null;
        if (originalChild && occurrence && ['waiting', 'starting', 'running'].includes(occurrence.state)) {
          const reason = `AIDE parent stopped:${controller.root.runId}`;
          if (occurrence.state === 'waiting') {
            if (!(await this.durableRuntime.pauseUntil({ runId: occurrence.id,
              ownerId: occurrence.ownerId, reason, condition: {} })))
              throw new Error('Queued AIDE child changed while stopping its parent');
            await this.taskService.updateTask(originalChild.id, { status: 'paused', nextRunAt: null, waitingReason: reason });
          } else {
            await this.pauseTaskUntil({ task: originalChild, runId: occurrence.id,
              sessionId: occurrence.sessionId ?? undefined, callerSessionId: controller.root.sessionId,
              reason, condition: {} });
          }
          const stopped = await this.taskService.getTaskForExecution(originalChild.id);
          if (stopped?.status === 'paused') await this.aideController.recordControllerStop(controller.root.runId, task.id, {
            taskId: originalChild.id, runId: occurrence.id, pausedUpdatedAt: stopped.updatedAt,
          });
        }
      }
    }
    const callerSessionId = options.callerSessionId?.trim();
    if (callerSessionId && task.status === 'completed') {
      const taskKeys = this.getTaskIdentityKeys(task);
      const callerTaskKeys = await this.readActiveTaskSessionIdentityKeys(callerSessionId);
      if ([...callerTaskKeys].some(key => taskKeys.has(key))) {
        // A task agent commonly persists its final status before emitting its terminal reply.
        // Let the owning run finish normally instead of killing the provider from inside its
        // own p1_task call. External task updates still stop detached/cross-generation owners.
        return { cancelRequested: false, providerTerminated: false, runReconciled: false };
      }
    }
    // Manager operations execute in the employee's original session. That routing must
    // not turn an explicit pause into the self-completion exception above. Persist the
    // entire task's queue pause before stopping providers, even without a legacy run row.
    if (task.status === 'paused') {
      await this.durableRuntime.pauseTask(task.id);
    }
    const latestRun = (await this.taskService.listTaskRuns(task.id))[0] as
      | TaskRunDetail
      | undefined;
    const taskRecord = task as Task & {
      chatSessionId?: string;
      latestRunChatSessionId?: string;
    };
    const linkedSessionIds = new Set(
      [
        // Legacy task-prefixed sessions can still own real provider processes.
        // Launch routing excludes synthetic IDs, but stopping existing linked
        // work must retain its exact persisted identity.
        coerceOptionalString(taskRecord.chatSessionId),
        coerceOptionalString(taskRecord.latestRunChatSessionId),
        ...(latestRun ? this.getTaskRunProviderSessionIds(latestRun) : []),
      ].filter((value): value is string => Boolean(value) && value !== 'hidden')
    );
    const configuredEmployeeId = getConfiguredTaskEmployeeId(task);
    const terminalReason = task.status === 'completed' ? 'completed' : 'cancelled';
    const durableTerminalResults = await Promise.all(
      [...linkedSessionIds].map(sessionId =>
        persistSessionTerminalState(sessionId, terminalReason, { employeeId: configuredEmployeeId })
      )
    );
    const durablyTerminalSessionCount = durableTerminalResults.filter(Boolean).length;
    const cancelRequested = this.requestCancel(task.id);
    let providerTerminated = false;
    let cancelledToolExecutions = 0;
    let employeeManagementService: {
      cancelActiveToolExecutions(sessionId: string, reason?: string): number;
    } | null = null;
    try {
      const { EmployeeManagementService } = await import('../agent/employee-management-service');
      employeeManagementService = container.isRegistered(EmployeeManagementService)
        ? container.resolve(EmployeeManagementService)
        : null;
    } catch {
      employeeManagementService = null;
    }
    for (const sessionId of linkedSessionIds) {
      markSessionAsFinalized(sessionId);
      cancelledToolExecutions +=
        employeeManagementService?.cancelActiveToolExecutions(
          sessionId,
          `Tool execution cancelled because task ${task.id} became terminal`
        ) ?? 0;
      providerTerminated =
        killProcessBySessionId(sessionId, 'SIGTERM', {
          markUserCancelled: task.status !== 'completed',
        }) || providerTerminated;
      // The stable supervisor can route this update to a newer generation than
      // the provider owner. Use the same durable/session-scoped stop path as
      // the chat stop action; the current process's registry is insufficient.
      const coldStoppedProviders = coldStopPersistedProviderInvocationsForSession(sessionId, {
        markSessionCancelled: task.status !== 'completed',
      });
      const coldStoppedResidentTrees = await coldStopResidentProviderProcessesForSession(sessionId);
      providerTerminated =
        coldStoppedProviders > 0 || coldStoppedResidentTrees > 0 || providerTerminated;
    }
    appendTaskSchedulerDebugLog('task.terminal_status.sessions_finalized', {
      taskId: task.id,
      ticketId: task.ticketId,
      status: task.status,
      linkedSessionCount: linkedSessionIds.size,
      durablyTerminalSessionCount,
      cancelledToolExecutions,
      providerTerminated,
    });
    if (
      latestRun?.status === 'cancelled' &&
      task.status === 'completed' &&
      task.resolution === 'completed'
    ) {
      const handoff = this.readTaskRunUserHandoff(latestRun);
      if (handoff?.action === 'respond_to_user') {
        // A pause can terminalize the run projection before a recovered provider delivers its
        // audited reply. The completed task resolution plus that persisted handoff is enough to
        // converge this same attempt to success without weakening explicit cancellation.
        await this.recordUserHandoffRunningTaskRun(
          task,
          latestRun,
          { type: 'handoff', ...handoff },
          new Date()
        );
        return { cancelRequested, providerTerminated, runReconciled: true };
      }
    }
    if (!latestRun || (latestRun.status !== 'running' && latestRun.status !== 'pending')) {
      return { cancelRequested, providerTerminated, runReconciled: false };
    }
    const finishedAt = new Date().toISOString();
    const runStatus =
      task.status === 'completed' && task.resolution === 'completed' ? 'succeeded' : 'cancelled';
    await this.taskService.recordTaskRun(task.id, {
      ...latestRun,
      status: runStatus,
      finishedAt,
      summary: `Task "${task.name || task.id}" finalized as ${task.status}.`,
      ...(runStatus === 'cancelled'
        ? {
            errorDetails:
              'The task entered a terminal status; its durable provider owner and running task record were stopped together.',
          }
        : { errorDetails: undefined }),
    });
    appendTaskSchedulerDebugLog('task.run.terminal_status_reconciled', {
      taskId: task.id,
      ticketId: task.ticketId,
      runId: latestRun.id,
      status: task.status,
      providerTerminated,
      finishedAt,
    });
    return { cancelRequested, providerTerminated, runReconciled: true };
  }

  public async reconcileOrphanedRunningRunCancellation(task: Task): Promise<boolean> {
    const singleFlightKey = this.getTaskSingleFlightKey(task.id);
    const hasActiveRun = this.hasActiveRun(task.id);
    const hasActiveKey = this.hasActiveRunForKey(singleFlightKey);
    if (hasActiveRun || hasActiveKey) {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        ticketId: task.ticketId,
        reason: hasActiveRun ? 'active_scheduler_run' : 'active_scheduler_key',
      });
      return false;
    }

    const latestRun = (await this.taskService.listTaskRuns(task.id))[0] as
      | TaskRunDetail
      | undefined;
    if (!latestRun || latestRun.status !== 'running') {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        ticketId: task.ticketId,
        reason: latestRun ? `latest_run_${latestRun.status}` : 'missing_durable_run',
      });
      return false;
    }

    const startedAtMs = Date.parse(latestRun.startedAt);
    if (
      !Number.isFinite(startedAtMs) ||
      Date.now() - startedAtMs < DEFAULT_TASK_TICK_STALE_TIMEOUT_MS
    ) {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: latestRun.id,
        reason: 'run_not_stale',
        startedAt: latestRun.startedAt,
      });
      return false;
    }

    if (await this.isTaskRunProviderActive(latestRun)) {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: latestRun.id,
        reason: 'active_run_provider_preserved',
        sessionIds: this.getTaskRunProviderSessionIds(latestRun).slice(0, 10),
      });
      return false;
    } else if (await this.hasActiveProviderForTask(task)) {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: latestRun.id,
        reason: 'active_task_provider_for_other_session',
      });
      return false;
    }

    if (!(await cancelOrphanedDurableTaskRun(this.durableRuntime, task.id, latestRun.id))) {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        runId: latestRun.id,
        reason: 'durable_run_not_cancelled',
      });
      return false;
    }
    const finishedAt = new Date().toISOString();
    const auditReason =
      'Cancellation reconciled an orphaned durable run after no active scheduler execution, provider invocation, or provider process was found.';
    await this.taskService.recordTaskRun(task.id, {
      ...latestRun,
      status: 'cancelled',
      finishedAt,
      summary: `Task "${task.name || task.id}" orphaned run cancelled.`,
      errorDetails: auditReason,
    });
    await this.taskService.updateTask(task.id, { status: 'active' });
    appendTaskSchedulerDebugLog('task.run.orphan_cancelled', {
      taskId: task.id,
      ticketId: task.ticketId,
      runId: latestRun.id,
      startedAt: latestRun.startedAt,
      finishedAt,
      reason: auditReason,
    });
    return true;
  }

  private raceWithTaskCancellation<T>(taskId: string, operation: Promise<T>): Promise<T> {
    this.ensureNotCancelled(taskId);
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cancellationWaiters = this.cancellationWaiters ?? new Map<string, Set<() => void>>();
      const waiters = cancellationWaiters.get(taskId) ?? new Set<() => void>();
      const cleanup = () => {
        waiters.delete(cancel);
        if (waiters.size === 0) {
          cancellationWaiters.delete(taskId);
        }
      };
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        callback();
      };
      const cancel = () => finish(() => reject(new TaskCancelledError(taskId)));
      waiters.add(cancel);
      cancellationWaiters.set(taskId, waiters);
      operation.then(
        value => finish(() => resolve(value)),
        error => finish(() => reject(error))
      );
      if (this.cancelRequested.has(taskId)) {
        cancel();
      }
    });
  }

  private getTaskSingleFlightKey(taskId: string): string {
    const normalized = taskId.startsWith('task:') ? taskId.slice(5) : taskId;
    const importedTaskMatch = normalized.match(/^import[a-f0-9]+_(.+)$/i);
    if (importedTaskMatch && importedTaskMatch[1]) {
      return importedTaskMatch[1];
    }
    return normalized;
  }

  public async runTaskNow(
    taskId: string,
    options?: {
      triggerSource?: WorkflowContext['triggerSource'];
      triggerEvent?: Partial<WebhookEvent> & { eventType?: string; payload?: unknown };
      runtime?: TaskExecutionRuntimeOptions;
    }
  ): Promise<{ runId: string; sessionId: string; employeeId?: string }> {
    const task = await this.taskService.getTaskForExecution(taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }
    const controller = await this.aideController.active(task.id);
    const controllerRun = controller ? await this.durableRuntime.get(controller.root.runId) : null;
    if (controller && (!controller.terminal || controllerRun?.state !== 'succeeded')) {
      // Manual task tools pass execution options without selecting an occurrence.
      // Only an explicitly supplied identity can conflict with the durable owner.
      if ((options?.runtime?.runId !== undefined && options.runtime.runId !== controller.root.runId) ||
          (options?.runtime?.sessionId !== undefined && options.runtime.sessionId !== controller.root.sessionId))
        throw new Error('Native continuation must preserve the original controller occurrence');
      if ((options?.triggerSource ?? 'manual') !== 'manual')
        return { runId: controller.root.runId, sessionId: controller.root.sessionId, employeeId: controller.root.employeeId };
      await this.assertTaskAgentAvailable(task);
      if (controllerRun && ['paused', 'failed', 'cancelled'].includes(controllerRun.state))
        await this.resumeTaskRun(task, controller.root.runId, { deferTick: true });
      await this.prepareTaskForContinuation(task);
      await this.aideController.authorizeContinuation(controller.root.runId, task.id);
      await this.taskService.updateTask(task.id, { status: 'active', nextRunAt: null });
      // A user resumes this exact controller, not a duplicate root provider. Any
      // branch paused by the goal stop retains its original run/session as well.
      const pending = controller.records.find(record => !record.review && !record.generationError);
      const child = controller.intent ?? controller.reviewer ?? (pending?.taskId ? {
        taskId: pending.taskId, runId: pending.runId,
      } : null);
      if (child?.runId) {
        const childTask = await this.taskService.getTaskForExecution(child.taskId);
        const occurrence = await this.durableRuntime.get(child.runId);
        if (childTask && occurrence?.state === 'paused' && !occurrence.waitCondition?.type &&
            controller.stoppedChild?.taskId === childTask.id && controller.stoppedChild.runId === child.runId &&
            controller.stoppedChild.pausedUpdatedAt === childTask.updatedAt &&
            occurrence.waitReason === `AIDE parent stopped:${controller.root.runId}`)
          await this.resumeTaskRun(childTask, child.runId, { deferTick: true });
        else if (childTask && occurrence?.state === 'failed' &&
            controller.failedChild?.taskId === childTask.id && controller.failedChild.runId === child.runId &&
            controller.failedChild.observedUpdatedAt === childTask.updatedAt)
          await this.resumeTaskRun(childTask, child.runId, { deferTick: true });
      }
      void this.tick();
      return { runId: controller.root.runId, sessionId: controller.root.sessionId, employeeId: controller.root.employeeId };
    }
    const incompleteDependencyIds = await this.taskService.getIncompleteDependencyIds(task);
    if (incompleteDependencyIds.length > 0) {
      throw new Error(
        `Task "${task.name || task.id}" is blocked by incomplete task(s): ${incompleteDependencyIds.join(', ')}`
      );
    }
    if (task.delegatedExecution?.role === 'manager') {
      // A manager tracking record never launches a local task provider or a shadow run.
      const execution = task.delegatedExecution;
      const { executeEmployeeTaskOperation } = await import('../devices/employee-task-dispatch');
      const result = await executeEmployeeTaskOperation(
        { action: 'run', employee_id: execution.employeeId, taskId: task.id },
        {
          id: `canonical-run-${randomUUID()}`,
          employeeId: execution.managerEmployeeId,
          sessionId: execution.originSessionId,
        }
      );
      const outcome = result._meta?.result as Record<string, unknown> | undefined;
      if (
        result.isError ||
        typeof outcome?.runId !== 'string' ||
        typeof outcome?.sessionId !== 'string'
      ) {
        throw new Error(
          'Employee run was not confirmed; inspect the existing delegated task before retrying'
        );
      }
      return {
        runId: outcome.runId,
        sessionId: outcome.sessionId,
        employeeId: execution.employeeId,
      };
    }
    await this.assertTaskAgentAvailable(task);
    const singleFlightKey = this.getTaskSingleFlightKey(task.id);
    const assertNoActiveOwner = async (phase: 'before_prepare' | 'after_prepare'): Promise<void> => {
      const hasActiveProvider = await this.hasActiveProviderForTask(task);
      const hasActiveRun = this.hasActiveRun(task.id);
      const hasActiveKey = this.hasActiveRunForKey(singleFlightKey);
      if (hasActiveRun || hasActiveKey || hasActiveProvider) {
        appendTaskSchedulerDebugLog('task.manual_run.single_flight_rejected', {
          taskId: task.id,
          ticketId: task.ticketId,
          phase,
          hasActiveRun,
          hasActiveKey,
          hasActiveProvider,
        });
        throw new Error(`Task ${taskId} is already running`);
      }
    };
    await assertNoActiveOwner('before_prepare');
    if ((options?.triggerSource ?? 'manual') === 'manual') {
      // Reject an existing owner before reopening an occurrence or clearing its stop gates.
      await this.prepareTaskForContinuation(task);
    }
    // Preparation yields; recheck ownership before reserving capacity and admission.
    await assertNoActiveOwner('after_prepare');

    const triggerEvent = options?.triggerEvent
      ? {
          eventType: coerceOptionalString(options.triggerEvent.eventType) || 'task.manual_run',
          payload: options.triggerEvent.payload,
          headers: options.triggerEvent.headers ?? {},
          receivedAt:
            coerceOptionalString(options.triggerEvent.receivedAt) || new Date().toISOString(),
        }
      : undefined;

    const reservationId = `task-scheduler:${task.id}:manual:${randomUUID()}`;
    const p0TaskIds = getP0TaskIds(
      await this.taskService.listTasks({
        includeLatestRuns: false,
        includeFastRunState: false,
        includeSessionMetadata: false,
      })
    );
    const admission = reserveAutomaticProviderStart({
      source: 'task-scheduler',
      reservationId,
      sessionIds: [this.getExistingTaskSessionId(task)].filter(
        (value): value is string => typeof value === 'string' && value.length > 0
      ),
      taskIds: [task.id, task.ticketId].filter(
        (value): value is string => typeof value === 'string' && value.length > 0
      ),
      priority: getTaskPriority(task),
      p0TaskIds,
    });
    const admissionDecision: TaskAdmissionDecision = {
      outcome: 'accepted',
      priority: getTaskPriority(task),
      reason: 'capacity_available',
    };
    if (!admission.accepted) {
      throw new Error(`Task ${taskId} cannot start: ${admission.reason}`);
    }

    this.incrementActiveRun(task.id);
    let execution: Awaited<ReturnType<TaskSchedulerService['startTaskExecution']>>;
    try {
      execution = await this.startTaskExecution(task, {
        triggerSource: options?.triggerSource ?? 'manual',
        triggerEvent,
        runtime:
          getTaskPriority(task) === 'p0'
            ? { ...options?.runtime, admission: admissionDecision }
            : options?.runtime,
      });
    } catch (error) {
      admission.reservation.release();
      this.decrementActiveRun(task.id);
      throw error;
    }
    if (execution.waitingForResource) {
      admission.reservation.release();
      this.decrementActiveRun(task.id);
      return {
        runId: execution.runId,
        sessionId: execution.sessionId,
      };
    }
    void execution.completion.finally(async () => {
      await this.waitForProviderStartupOrTerminalRun(task, execution.runId);
      admission.reservation.release();
      this.decrementActiveRun(task.id);
    });
    return {
      runId: execution.runId,
      sessionId: execution.sessionId,
      ...(execution.employeeId ? { employeeId: execution.employeeId } : {}),
    };
  }

  private ensureNotCancelled(taskId: string): void {
    if (this.cancelRequested.has(taskId)) {
      throw new TaskCancelledError(taskId);
    }
  }

  private async assertTaskAgentAvailable(task: Task): Promise<void> {
    const configuredEmployeeId = getConfiguredTaskEmployeeId(task);
    if (!configuredEmployeeId || configuredEmployeeId === 'root-agent') {
      throw new TaskAgentUnavailableError(task.id, configuredEmployeeId || 'unassigned');
    }
    const { EmployeeManagementService } = await import('../agent/employee-management-service');
    const employeeManagementService = container.resolve(EmployeeManagementService);
    let registeredAgent = await employeeManagementService.getAgent(configuredEmployeeId, {
      skipProviderHydration: true,
    });
    if (!registeredAgent) {
      const { resolveWorkspaceScope } = await import('../tool/first-party-providers/system/tools/workspace-scope');
      const team = await resolveWorkspaceScope(container.resolve(FileStorageManager), {});
      if (team.workspaceId) {
        registeredAgent = await employeeManagementService.getManagedAgentForWorkspace(
          team.workspaceId, configuredEmployeeId, { skipProviderHydration: true }
        );
      }
    }
    if (!registeredAgent) {
      throw new TaskAgentUnavailableError(task.id, configuredEmployeeId);
    }
  }

  private async routeMappedEmailFollowUp(
    mappedSessionId: string,
    inbound: EmailInboundMessage,
    source: 'email_webhook' | 'email_trigger',
    options?: {
      task?: Task;
      replyMailboxEmail?: string | null;
    }
  ): Promise<boolean> {
    const taskEmployeeId = options?.task ? getConfiguredTaskEmployeeId(options.task) : undefined;
    const sessionEmployeeId = this.emailRelayService.resolveEmployeeIdForSession(mappedSessionId);

    if (taskEmployeeId && sessionEmployeeId && taskEmployeeId !== sessionEmployeeId) {
      console.log(
        `📨 [TaskScheduler] Skipping mapped email ${inbound.messageId} for task ${options?.task?.id ?? '(unknown)'}; session ${mappedSessionId} belongs to agent ${sessionEmployeeId}, not ${taskEmployeeId}`
      );
      return false;
    }

    this.emailRelayService.bindInboundToSession(
      inbound,
      mappedSessionId,
      options?.replyMailboxEmail
    );

    if (this.pendingUserMessageService.hasWaiter(mappedSessionId)) {
      this.pendingUserMessageService.queue(mappedSessionId, inbound.text, { source });
      resumeTaskSession(mappedSessionId);
      return true;
    }

    const employeeId = sessionEmployeeId ?? taskEmployeeId;
    if (!employeeId) {
      this.pendingUserMessageService.queue(mappedSessionId, inbound.text, { source });
      resumeTaskSession(mappedSessionId);
      console.warn(
        `⚠️ [TaskScheduler] Routed mapped email ${inbound.messageId} to pending queue for ${mappedSessionId}; session agent could not be resolved`
      );
      return true;
    }

    if (isTaskResumptionDisabled()) {
      this.pendingUserMessageService.queue(mappedSessionId, inbound.text, { source });
      console.warn(
        `⏸️ [TaskScheduler] Task resumption disabled; queued mapped email ${inbound.messageId} for ${mappedSessionId} without resuming`
      );
      return true;
    }

    try {
      await this.toolsProviderService.executeTool(
        TOOL_IDS.chat,
        {
          action: 'queue_message',
          employee_id: employeeId,
          session_id: mappedSessionId,
          message: inbound.text,
          resume_inactive_session: true,
        } as Record<string, unknown>,
        {
          id: `email_followup:${source}:${mappedSessionId}:${inbound.messageId}`,
          employeeId,
          sessionId: mappedSessionId,
        }
      );
      console.log(
        `📨 [TaskScheduler] Routed mapped email ${inbound.messageId} to existing session ${mappedSessionId} agent=${employeeId}`
      );
    } catch (error) {
      this.pendingUserMessageService.queue(mappedSessionId, inbound.text, { source });
      resumeTaskSession(mappedSessionId);
      console.warn(
        `⚠️ [TaskScheduler] Failed p1_chat follow-up for mapped email ${inbound.messageId}; queued pending message for ${mappedSessionId}:`,
        error
      );
    }

    return true;
  }

  private resolveEmailReplyMailboxForAgent(
    tasks: readonly Task[],
    employeeId: string | null | undefined
  ): string | null {
    const trimmedEmployeeId = typeof employeeId === 'string' ? employeeId.trim() : '';
    if (!trimmedEmployeeId) {
      return null;
    }

    for (const task of tasks) {
      if (isTaskSchedulingDisabled(task) || getConfiguredTaskEmployeeId(task) !== trimmedEmployeeId) {
        continue;
      }
      for (const trigger of getEmailTriggers(task.trigger)) {
        const replyIdentity = this.emailRelayService.resolveReplyMailboxIdentity(trigger);
        if (replyIdentity !== 'default') {
          return replyIdentity;
        }
      }
    }

    return null;
  }

  public async triggerWebhookEvent(event: WebhookEvent): Promise<{ matchedTaskIds: string[] }> {
    const slackInbound = this.slackRelayService.parseInboundMessage(event);
    if (slackInbound) {
      const mappedSessionId = this.slackRelayService.resolveSessionForInbound(slackInbound);
      if (mappedSessionId) {
        const hasWaiter = this.pendingUserMessageService.hasWaiter(mappedSessionId);
        if (hasWaiter) {
          this.pendingUserMessageService.queue(mappedSessionId, slackInbound.text, {
            source: 'slack_webhook',
          });
          resumeTaskSession(mappedSessionId);
          return { matchedTaskIds: [] };
        }

        const resumeResult = resumeTaskSession(mappedSessionId);
        if (resumeResult.resumed) {
          this.pendingUserMessageService.queue(mappedSessionId, slackInbound.text, {
            source: 'slack_webhook',
          });
          return { matchedTaskIds: [] };
        }
      }
    }

    const emailInbound = this.emailRelayService.parseInboundMessage(event);
    if (emailInbound) {
      if (this.inFlightEmailMessageIds.has(emailInbound.messageId)) {
        console.log(
          `📨 [TaskScheduler] Skipping webhook email ${emailInbound.messageId}; message is already being handled`
        );
        return { matchedTaskIds: [] };
      }

      const mappedSessionId = await this.emailRelayService.resolveSessionForInbound(emailInbound);
      if (mappedSessionId) {
        if (await this.resolveEmailApprovalReply(mappedSessionId, emailInbound, 'email_webhook')) {
          return { matchedTaskIds: [] };
        }

        if (await this.routeMappedEmailFollowUp(mappedSessionId, emailInbound, 'email_webhook')) {
          return { matchedTaskIds: [] };
        }
      }
    }

    let tasks: Task[] = [];
    try {
      tasks = await this.taskService.listTasks({
        includeLatestRuns: false,
        includeFastRunState: false,
        includeSessionMetadata: false,
      });
    } catch (error) {
      console.error('❌ [TaskScheduler] Failed to list tasks for webhook:', error);
      return { matchedTaskIds: [] };
    }

    const matchingTasks = tasks.filter(
      task => !isTaskSchedulingDisabled(task) && matchesWebhookTrigger(task.trigger, event)
    );
    const p0TaskIds = getP0TaskIds(tasks);
    if (isTaskResumptionDisabled() && matchingTasks.length > 0) {
      appendTaskSchedulerDebugLog('webhook_tasks.skipped', {
        reason: 'task_resumption_disabled',
        eventType: event.eventType,
        matchedTaskIds: matchingTasks.map(task => task.id),
      });
      return { matchedTaskIds: [] };
    }

    const matchedTaskIds: string[] = [];
    let startedEmailRunCount = 0;
    const claimedEmailMessageId =
      emailInbound && matchingTasks.length > 0 ? emailInbound.messageId : null;
    if (claimedEmailMessageId) {
      this.inFlightEmailMessageIds.add(claimedEmailMessageId);
    }

    for (const task of matchingTasks) {
      const singleFlightKey = this.getTaskSingleFlightKey(task.id);
      const incompleteDependencyIds = await this.taskService.getIncompleteDependencyIds(task);
      if (incompleteDependencyIds.length > 0) {
        continue;
      }
      const activeDurableRun = await this.durableRuntime.getActiveByTaskId(task.id);
      if (
        this.hasActiveRun(task.id) ||
        this.hasActiveRunForKey(singleFlightKey) ||
        (await this.hasActiveProviderForTask(task)) ||
        activeDurableRun?.taskId === task.id
      ) {
        continue;
      }
      const admission = reserveAutomaticProviderStart({
        source: 'task-scheduler',
        reservationId: `task-scheduler:${task.id}:webhook:${Date.now()}`,
        sessionIds: [this.getExistingTaskSessionId(task)].filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        ),
        taskIds: [task.id, task.ticketId].filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        ),
        priority: getTaskPriority(task),
        p0TaskIds,
      });
      if (!admission.accepted) {
        continue;
      }
      this.incrementActiveRun(task.id);
      if (claimedEmailMessageId) {
        startedEmailRunCount += 1;
      }
      matchedTaskIds.push(task.id);
      let execution: Awaited<ReturnType<TaskSchedulerService['startTaskExecution']>>;
      try {
        execution = await this.startTaskExecution(task, {
          triggerSource: 'webhook',
          triggerEvent: event,
          slackInbound: slackInbound ?? undefined,
          emailInbound: emailInbound ?? undefined,
          emailReplyMailbox: emailInbound
            ? getEmailReplyMailboxForInbound(this.emailRelayService, task.trigger, emailInbound)
            : null,
        });
      } catch (error) {
        admission.reservation.release();
        this.decrementActiveRun(task.id);
        if (claimedEmailMessageId && --startedEmailRunCount <= 0) {
          this.inFlightEmailMessageIds.delete(claimedEmailMessageId);
        }
        throw error;
      }
      if (execution.waitingForResource) {
        admission.reservation.release();
        this.decrementActiveRun(task.id);
        if (claimedEmailMessageId && --startedEmailRunCount <= 0) {
          this.inFlightEmailMessageIds.delete(claimedEmailMessageId);
        }
        continue;
      }
      void execution.completion.finally(async () => {
        await this.waitForProviderStartupOrTerminalRun(task, execution.runId);
        if (emailInbound) {
          try {
            await this.markWebhookEmailEventProcessed(task, emailInbound);
          } catch (error) {
            console.warn(
              `⚠️ [TaskScheduler] Failed to mark completed webhook email task ${task.id} messageId=${emailInbound.messageId}:`,
              error
            );
          }
        }
        admission.reservation.release();
        this.decrementActiveRun(task.id);
        if (claimedEmailMessageId && --startedEmailRunCount <= 0) {
          this.inFlightEmailMessageIds.delete(claimedEmailMessageId);
        }
      });
    }

    if (claimedEmailMessageId && startedEmailRunCount === 0) {
      this.inFlightEmailMessageIds.delete(claimedEmailMessageId);
    }

    return { matchedTaskIds };
  }

  private async markWebhookEmailEventProcessed(
    task: Task,
    inbound: EmailInboundMessage
  ): Promise<void> {
    await this.taskService.markEmailMessageProcessed(task.id, inbound.messageId);
    for (const trigger of getEmailTriggers(task.trigger)) {
      const mailboxIdentity = this.emailRelayService.resolveMailboxIdentity(trigger, inbound);
      if (trigger.consumeMessage && mailboxIdentity !== 'default') {
        await this.taskService.markEmailMessageConsumed(mailboxIdentity, inbound.messageId);
      }
    }
  }

  private async processEmailTriggers(tasks: Task[]): Promise<void> {
    const eligibleTasks = tasks.filter(
      task =>
        shouldProcessEmailTaskTriggers(task) &&
        !isTaskSchedulingDisabled(task) &&
        task.systemTaskKey !== 'default-email-router' &&
        getEmailTriggers(task.trigger).length > 0
    );
    const p0TaskIds = getP0TaskIds(tasks);
    const processedMappedEmailMessageIds = new Set(
      await this.taskService.getProcessedEmailMessageIds(MAPPED_EMAIL_FOLLOWUP_RUNTIME_TASK_ID)
    );

    for (const task of eligibleTasks) {
      if (!(await this.canContinueAutomaticScheduling())) return;
      const processedMessageIds = await this.taskService.getProcessedEmailMessageIds(task.id);
      const seenThisTick = new Set<string>();

      for (const trigger of getEmailTriggers(task.trigger)) {
        const mailboxIdentity = this.emailRelayService.resolveMailboxIdentity(trigger);
        const replyIdentity = this.emailRelayService.resolveReplyMailboxIdentity(trigger);
        const replyMailboxEmail = replyIdentity === 'default' ? null : replyIdentity;
        const consumedMessageIds =
          mailboxIdentity !== 'default'
            ? await this.taskService.getConsumedEmailMessageIds(mailboxIdentity)
            : [];
        const pollStartedAt = Date.now();
        let inboundMessages = [] as Awaited<
          ReturnType<TaskEmailRelayService['listInboundMessages']>
        >;
        try {
          inboundMessages = await this.emailRelayService.listInboundMessages(
            trigger,
            Array.from(
              new Set([
                ...processedMessageIds,
                ...processedMappedEmailMessageIds,
                ...consumedMessageIds,
                ...this.inFlightEmailMessageIds,
                ...seenThisTick,
              ])
            )
          );
        } catch (error) {
          console.warn(
            `⚠️ [TaskScheduler] Failed to poll email trigger for task ${task.id}:`,
            error
          );
          continue;
        }
        console.log(
          `📬 [TaskScheduler] Polled email trigger for task ${task.id} in ${Date.now() - pollStartedAt}ms; received ${inboundMessages.length} candidate message(s)`
        );

        if (this.shouldSeedDefaultEmailRouterStartupBaseline(task, processedMessageIds)) {
          const { backlogMessages, liveMessages } =
            this.splitStartupBacklogMessages(inboundMessages);
          if (backlogMessages.length > 0) {
            for (const backlog of backlogMessages) {
              await this.taskService.markEmailMessageProcessed(task.id, backlog.messageId);
              if (mailboxIdentity !== 'default') {
                await this.taskService.markEmailMessageConsumed(mailboxIdentity, backlog.messageId);
              }
              seenThisTick.add(backlog.messageId);
            }
            console.log(
              `📬 [TaskScheduler] Seeded startup email baseline for ${task.id}; skipped ${backlogMessages.length} stale message(s)`
            );
          }
          inboundMessages = liveMessages;
        }

        for (const inbound of inboundMessages) {
          if (
            seenThisTick.has(inbound.messageId) ||
            this.inFlightEmailMessageIds.has(inbound.messageId)
          ) {
            continue;
          }
          const receivedAtMs = Date.parse(inbound.receivedAt);
          const pickupLatencyMs = Number.isFinite(receivedAtMs) ? Date.now() - receivedAtMs : null;
          console.log(
            `📨 [TaskScheduler] Processing inbound email for task ${task.id}: messageId=${inbound.messageId} threadId=${inbound.threadId} from=${inbound.fromEmail} subject=${JSON.stringify(inbound.subject)} pickupLatencyMs=${pickupLatencyMs ?? 'unknown'}`
          );

          const mappedSessionId = await this.emailRelayService.resolveSessionForInbound(inbound);
          if (mappedSessionId) {
            const mappedReplyMailboxEmail = this.resolveEmailReplyMailboxForAgent(
              eligibleTasks,
              this.emailRelayService.resolveEmployeeIdForSession(mappedSessionId)
            );

            if (processedMappedEmailMessageIds.has(inbound.messageId)) {
              seenThisTick.add(inbound.messageId);
              continue;
            }

            if (await this.resolveEmailApprovalReply(mappedSessionId, inbound, 'email_trigger')) {
              await this.taskService.markEmailMessageProcessed(
                MAPPED_EMAIL_FOLLOWUP_RUNTIME_TASK_ID,
                inbound.messageId
              );
              await this.taskService.markEmailMessageProcessed(task.id, inbound.messageId);
              processedMappedEmailMessageIds.add(inbound.messageId);
              if (trigger.consumeMessage && mailboxIdentity !== 'default') {
                await this.taskService.markEmailMessageConsumed(mailboxIdentity, inbound.messageId);
              }
              seenThisTick.add(inbound.messageId);
              continue;
            }

            const routedMappedEmail = await this.routeMappedEmailFollowUp(
              mappedSessionId,
              inbound,
              'email_trigger',
              {
                task,
                ...(mappedReplyMailboxEmail ? { replyMailboxEmail: mappedReplyMailboxEmail } : {}),
              }
            );
            if (routedMappedEmail) {
              await this.taskService.markEmailMessageProcessed(
                MAPPED_EMAIL_FOLLOWUP_RUNTIME_TASK_ID,
                inbound.messageId
              );
              await this.taskService.markEmailMessageProcessed(task.id, inbound.messageId);
              processedMappedEmailMessageIds.add(inbound.messageId);
              if (trigger.consumeMessage && mailboxIdentity !== 'default') {
                await this.taskService.markEmailMessageConsumed(mailboxIdentity, inbound.messageId);
              }
              seenThisTick.add(inbound.messageId);
              console.log(
                `📨 [TaskScheduler] Routed inbound mapped email ${inbound.messageId} to existing session ${mappedSessionId}`
              );
              continue;
            }
            continue;
          }

          try {
            const accessPolicy = await this.emailRelayService.evaluateAccessPolicyForInbound(
              inbound,
              trigger
            );
            if (!accessPolicy.allowed) {
              const deniedAction = getEmailTriggerDeniedAction(trigger);
              if (deniedAction === 'reply_and_stop') {
                await this.emailRelayService.postDeniedAccessReply(
                  inbound,
                  trigger.onDenied?.templateId
                );
              }
              await this.taskService.markEmailMessageProcessed(task.id, inbound.messageId);
              if (mailboxIdentity !== 'default') {
                await this.taskService.markEmailMessageConsumed(mailboxIdentity, inbound.messageId);
              }
              seenThisTick.add(inbound.messageId);
              console.log(
                `📨 [TaskScheduler] Denied inbound email ${inbound.messageId} for task ${task.id}; action=${deniedAction} reason=${accessPolicy.reason}`
              );
              continue;
            }
          } catch (error) {
            console.warn(
              `⚠️ [TaskScheduler] Failed access-policy evaluation for task ${task.id} message ${inbound.messageId}:`,
              error
            );
            continue;
          }

          const admission = reserveAutomaticProviderStart({
            source: 'task-scheduler',
            reservationId: `task-scheduler:${task.id}:email:${inbound.messageId}`,
            sessionIds: [this.getExistingTaskSessionId(task)].filter(
              (value): value is string => typeof value === 'string' && value.length > 0
            ),
            taskIds: [task.id, task.ticketId].filter(
              (value): value is string => typeof value === 'string' && value.length > 0
            ),
            priority: getTaskPriority(task),
            p0TaskIds,
          });
          if (!admission.accepted) {
            continue;
          }

          this.incrementActiveRun(task.id);
          this.inFlightEmailMessageIds.add(inbound.messageId);
          seenThisTick.add(inbound.messageId);
          const executionStartedAt = Date.now();
          let execution: Awaited<ReturnType<TaskSchedulerService['startTaskExecution']>>;
          try {
            execution = await this.startTaskExecution(task, {
              triggerSource: 'webhook',
              triggerEvent: this.emailRelayService.toWebhookEvent(inbound),
              emailInbound: inbound,
              emailReplyMailbox: replyMailboxEmail,
            });
            console.log(
              `🚀 [TaskScheduler] Started email-triggered task ${task.id} runId=${execution.runId} sessionId=${execution.sessionId} for messageId=${inbound.messageId} launchMs=${Date.now() - executionStartedAt}`
            );
          } catch (error) {
            admission.reservation.release();
            this.inFlightEmailMessageIds.delete(inbound.messageId);
            this.decrementActiveRun(task.id);
            throw error;
          }
          if (execution.waitingForResource) {
            admission.reservation.release();
            this.inFlightEmailMessageIds.delete(inbound.messageId);
            this.decrementActiveRun(task.id);
            continue;
          }
          void execution.completion.finally(async () => {
            await this.waitForProviderStartupOrTerminalRun(task, execution.runId);
            try {
              await this.taskService.markEmailMessageProcessed(task.id, inbound.messageId);
              if (trigger.consumeMessage && mailboxIdentity !== 'default') {
                await this.taskService.markEmailMessageConsumed(mailboxIdentity, inbound.messageId);
              }
              console.log(
                `✅ [TaskScheduler] Email-triggered task ${task.id} runId=${execution.runId} completed for messageId=${inbound.messageId}`
              );
            } catch (error) {
              console.warn(
                `⚠️ [TaskScheduler] Failed to mark completed email-triggered task ${task.id} messageId=${inbound.messageId}:`,
                error
              );
            } finally {
              admission.reservation.release();
              this.inFlightEmailMessageIds.delete(inbound.messageId);
              this.decrementActiveRun(task.id);
            }
          });
        }
      }
    }
  }

  private async resumeSatisfiedWaits(): Promise<void> {
    const pausedRuns = (await this.durableRuntime.list(500)).filter(
      run => run.state === 'paused' && run.waitCondition
    );
    const residentSessions = new Set(
      getResidentProviderInvocations().map(invocation => invocation.sessionId)
    );
    for (const run of pausedRuns) {
      if (!(await this.canContinueAutomaticScheduling())) return;
      try {
        // Pausing is durable before native shutdown. Do not satisfy its wait while
        // the old provider is still recording its final tool response or exiting.
        if (run.sessionId && residentSessions.has(run.sessionId)) continue;
        const condition = run.waitCondition!;
        const type = condition.type;
        let satisfied = false;
        if (type === 'resource_available') {
          const resourceKey =
            typeof condition.resource_key === 'string' ? condition.resource_key : run.resourceKey;
          satisfied = Boolean(
            resourceKey &&
            resourceKey === run.resourceKey &&
            (await this.durableRuntime.isLeaseAvailable(resourceKey))
          );
        } else if (type === 'task_completed' && typeof condition.task_id === 'string') {
          const prerequisite = await this.taskService.getTaskForLifecycle(condition.task_id);
          satisfied = prerequisite?.status === 'completed';
        } else if (
          type === 'action_completed' &&
          typeof condition.task_id === 'string' &&
          typeof condition.action_id === 'string'
        ) {
          const prerequisiteRuns = await this.taskService.listTaskRuns(condition.task_id);
          const matchingRun = prerequisiteRuns.find(
            candidate => !condition.run_id || candidate.id === condition.run_id
          );
          const workflowContext = (
            matchingRun?.actionSnapshot as
              | { workflowContext?: { nodes?: Record<string, { status?: string }> } }
              | undefined
          )?.workflowContext;
          satisfied = workflowContext?.nodes?.[condition.action_id]?.status === 'succeeded';
        }
        if (!satisfied) continue;
        const task = await this.taskService.getTaskForExecution(run.taskId);
        if (!task || !(await this.resumeTaskRun(task, run.id, { deferTick: true }))) continue;
        await this.durableRuntime.appendEvent({
          runId: run.id,
          type: 'run.resumed',
          idempotencyKey: `${run.id}:resumed:${run.updatedAt}`,
          payload: { condition },
        });
        if (task) {
          void this.runTaskNow(task.id, {
            triggerSource: 'manual',
            runtime: {
              runId: run.id,
              ...(run.sessionId ? { sessionId: run.sessionId } : {}),
            },
          }).catch(error => {
            appendTaskSchedulerDebugLog('run.resume.launch_failed', {
              taskId: task.id,
              runId: run.id,
              sessionId: run.sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        }
      } catch (error) {
        appendTaskSchedulerDebugLog('run.wait_condition_failed', {
          taskId: run.taskId,
          runId: run.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async tick(): Promise<void> {
    if (!(await this.canContinueAutomaticScheduling())) return;
    await container.resolve(ChatAideAdmissionService).reconcile().catch(error => {
      console.warn('[TaskScheduler] Preserved chat controller admission needs recovery:', error);
    });
    await this.resumeSatisfiedWaits();
    if (this.disposed) {
      appendTaskSchedulerDebugLog('tick.disposed');
      return;
    }

    let tasks = this.scheduledTaskSnapshot;
    const snapshotAgeMs = Date.now() - this.scheduledTaskSnapshotAt;
    if (tasks.length === 0 || snapshotAgeMs >= 60_000) {
      try {
        appendTaskSchedulerDebugLog('tick.list_tasks.start', {
          cachedTaskCount: tasks.length,
          snapshotAgeMs,
        });
        const refreshedTasks = await this.taskService.listTasks({
          includeLatestRuns: false,
          includeFastRunState: false,
          includeSessionMetadata: false,
        });
        tasks = refreshedTasks;
        this.scheduledTaskSnapshot = refreshedTasks;
        this.scheduledTaskSnapshotAt = Date.now();
        appendTaskSchedulerDebugLog('tick.list_tasks.end', { taskCount: tasks.length });
      } catch (error) {
        appendTaskSchedulerDebugLog('tick.list_tasks.error', {
          error: error instanceof Error ? error.message : String(error),
          fallbackTaskCount: tasks.length,
          snapshotAgeMs,
        });
        if (tasks.length === 0) {
          console.error('❌ [TaskScheduler] Failed to list tasks:', error);
          return;
        }
        // A transient storage/cache timeout must not stop lease renewal, progress checkpoints, or
        // admission for the already-known schedule. Exact create/run/continue actions still use
        // their direct task path and do not wait for this bounded background refresh.
      }
    }

    if (!(await this.canContinueAutomaticScheduling())) return;
    void deliverEmployeeCompletions(tasks);
    this.runEmailTriggersIfIdle(tasks);

    const now = new Date();
    const providerLimitCooldownActive = (await readTaskProviderLimitCooldown()).active;
    let scheduledStartsReservedThisTick = 0;
    const maxStartsThisTick = this.getMaxScheduledTaskStartsPerTick();
    const dueCandidates: Array<{
      taskId: string;
      ticketId?: string;
      name?: string;
      status?: string;
      nextRunAt?: string | null;
      reason: string;
    }> = [];
    const p0TaskIds = getP0TaskIds(tasks);
    // Capacity discovery walks the cross-generation provider registry and the bounded live-process
    // cache. It is a snapshot for this scheduler pass, so compute it once rather than repeating the
    // same filesystem/process work for every due task. Global admission still performs the
    // authoritative reservation immediately before each launch.
    const activeScheduledRunsAtTickStart = await this.getActiveRunCount();

    for (const task of this.sortTasksForScheduling(tasks, now)) {
      if (!(await this.canContinueAutomaticScheduling())) return;
      if (task.delegatedExecution?.role === 'manager') continue;
      if (isTaskTerminalForAutomaticScheduling(task)) {
        if (task.nextRunAt) {
          await this.taskService.updateTask(task.id, { nextRunAt: null });
        }
        // Polling is observation-only for terminal tasks. Provider ownership is released by the
        // explicit task terminal transition or the provider's finalization event. Re-running that
        // side effect from a scheduler refresh can race the owning task's final reply and kill a
        // legitimate provider after it has persisted completion.
        if (task.nextRunAt && Date.parse(task.nextRunAt) <= now.getTime()) {
          dueCandidates.push({
            taskId: task.id,
            ticketId: task.ticketId,
            name: task.name,
            status: task.status,
            nextRunAt: task.nextRunAt,
            reason: 'terminal_status',
          });
        }
        continue;
      }

      if (isTaskSchedulingDisabled(task)) {
        if (task.latestRunStatus === 'running' && task.lastRunAt) {
          // A manually launched paused task still owns a durable run. Reconcile that run without
          // enabling its schedule so provider completion cannot leave it permanently "running".
          await this.ensureNextRun(task, now);
        }
        if (task.nextRunAt && Date.parse(task.nextRunAt) <= now.getTime()) {
          dueCandidates.push({
            taskId: task.id,
            ticketId: task.ticketId,
            name: task.name,
            status: task.status,
            nextRunAt: task.nextRunAt,
            reason: 'scheduling_disabled',
          });
        }
        continue;
      }

      let nextRun: Date | null = null;
      if (!task.trigger || task.trigger.length === 0) {
        const explicitNextRunAt = task.nextRunAt ? new Date(task.nextRunAt) : null;
        if (explicitNextRunAt && Number.isFinite(explicitNextRunAt.getTime())) {
          dueCandidates.push({
            taskId: task.id,
            ticketId: task.ticketId,
            name: task.name,
            status: task.status,
            nextRunAt: task.nextRunAt,
            reason: 'manual_continuation_due',
          });
          nextRun = explicitNextRunAt;
        } else if (task.nextRunAt && Date.parse(task.nextRunAt) <= now.getTime()) {
          dueCandidates.push({
            taskId: task.id,
            ticketId: task.ticketId,
            name: task.name,
            status: task.status,
            nextRunAt: task.nextRunAt,
            reason: 'invalid_manual_continuation',
          });
          await this.taskService.updateTask(task.id, { nextRunAt: null });
          continue;
        } else if (getTaskPriority(task) === 'p0') {
          // P0 is itself an explicit admission request. Requiring a time trigger or a separately
          // persisted nextRunAt leaves triggerless recovery work invisible after a clean restart,
          // even though the canonical task is active and no durable/provider owner exists.
          nextRun = now;
        } else {
          continue;
        }
      } else {
        nextRun = await this.ensureNextRun(task, now);
        if (!nextRun) {
          if (task.nextRunAt && Date.parse(task.nextRunAt) <= now.getTime()) {
            dueCandidates.push({
              taskId: task.id,
              ticketId: task.ticketId,
              name: task.name,
              status: task.status,
              nextRunAt: task.nextRunAt,
              reason: 'ensure_next_run_returned_null',
            });
          }
          continue;
        }
      }

      if (nextRun > now) {
        continue;
      }

      dueCandidates.push({
        taskId: task.id,
        ticketId: task.ticketId,
        name: task.name,
        status: task.status,
        nextRunAt: nextRun.toISOString(),
        reason: 'due',
      });

      const isP0 = getTaskPriority(task) === 'p0';

      const recoveryBarrier = this.durableRecoveryPriorityBarrier;
      if (
        !isP0 &&
        recoveryBarrier &&
        getTaskPriorityRank(task) >=
          (recoveryBarrier === 'p1' ? 1 : recoveryBarrier === 'p2' ? 2 : 0)
      ) {
        dueCandidates[dueCandidates.length - 1].reason = 'durable_recovery_pending';
        continue;
      }

      if (isTaskResumptionDisabled() && !isP0) {
        dueCandidates[dueCandidates.length - 1].reason = 'task_resumption_disabled';
        continue;
      }

      if (providerLimitCooldownActive) {
        dueCandidates[dueCandidates.length - 1].reason = 'provider_limit_cooldown';
        continue;
      }

      const activeScheduledRunCount =
        activeScheduledRunsAtTickStart + scheduledStartsReservedThisTick;
      if (
        !isP0 &&
        (activeScheduledRunCount >= this.getMaxScheduledTaskRuns() ||
          scheduledStartsReservedThisTick >= maxStartsThisTick)
      ) {
        dueCandidates[dueCandidates.length - 1].reason = 'max_concurrency';
        continue;
      }

      const singleFlightKey = this.getTaskSingleFlightKey(task.id);
      // The durable row is the cross-generation single-flight authority. Resolve it by task ID at
      // the launch boundary instead of relying on a bounded tick-wide snapshot or session metadata:
      // new/recovered tasks may not have persisted chatSessionId yet, and large histories can push
      // their active row beyond the snapshot, producing a launch storm.
      const activeDurableRun = await this.durableRuntime.getActiveByTaskId(task.id);
      if (
        this.hasActiveRun(task.id) ||
        this.hasActiveRunForKey(singleFlightKey) ||
        (await this.hasActiveProviderForTask(task)) ||
        activeDurableRun?.taskId === task.id
      ) {
        dueCandidates[dueCandidates.length - 1].reason = 'already_active';
        // A persistent hourly report is one chat with serialized occurrences. Keep its due
        // instant pending while the prior durable run drains, so the next tick can deliver
        // one catch-up into that chat instead of silently skipping every occupied hour.
        if (task.reportHandoffPolicy === 'hourly_persistent_chat') continue;
        const timeTrigger = getTimeTrigger(task.trigger);
        const isDueTriggerlessContinuation =
          !timeTrigger &&
          typeof task.nextRunAt === 'string' &&
          Date.parse(task.nextRunAt) <= now.getTime();
        const next = isDueTriggerlessContinuation
          ? task.nextRunAt
          : timeTrigger?.frequency === 'once' && timeTrigger.runOnNextAvailability === true
            ? now.toISOString()
            : timeTrigger
              ? (computeNextRunAt(timeTrigger, now)?.toISOString() ?? null)
              : null;
        await this.taskService.updateTask(task.id, { nextRunAt: next });
        continue;
      }

      // Dependency-blocked tasks are waiting, not failed launches. Check after the cheap
      // single-flight/capacity gates but before reserving provider capacity so an overdue
      // dependent does not throw and append the same launch error every scheduler tick. The task
      // remains due and is reconsidered automatically after its prerequisite run succeeds.
      const incompleteDependencyIds = await this.taskService.getIncompleteDependencyIds(task);
      if (incompleteDependencyIds.length > 0) {
        dueCandidates[dueCandidates.length - 1].reason = 'dependency_blocked';
        continue;
      }

      // The tick-wide task list is intentionally cached, but a manual run may finish and mark the
      // task terminal while this scheduler pass is still waiting on other candidates. Re-read the
      // canonical task at the launch boundary so a stale P0 snapshot cannot start a second run
      // immediately after the durable single-flight owner is released.
      let launchTask: Task | null;
      try {
        launchTask = await this.taskService.getTaskForExecution(task.id);
      } catch (error) {
        dueCandidates[dueCandidates.length - 1].reason = 'task_lookup_failed';
        appendTaskSchedulerDebugLog('task.launch.lookup_failed', {
          taskId: task.id,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      if (!launchTask || isTaskTerminalForAutomaticScheduling(launchTask)) {
        dueCandidates[dueCandidates.length - 1].reason = 'terminal_status_refresh';
        if (launchTask?.nextRunAt) {
          await this.taskService.updateTask(launchTask.id, { nextRunAt: null });
        }
        continue;
      }
      if (isTaskSchedulingDisabled(launchTask)) {
        dueCandidates[dueCandidates.length - 1].reason = 'scheduling_disabled_refresh';
        continue;
      }
      // A completed occurrence may advance the canonical schedule while the cached task is
      // still overdue. Do not admit the refreshed future occurrence using that stale due decision.
      if (launchTask.nextRunAt && Date.parse(launchTask.nextRunAt) > now.getTime()) {
        dueCandidates[dueCandidates.length - 1].reason = 'not_due_refresh';
        continue;
      }

      // Triggerless P0 admission is an initial scheduling request, not permission to replay a
      // failed prompt every tick. Inspect the canonical failure after live-owner/terminal gates.
      // Explicit runTaskNow requests remain on their separate manual admission path.
      if (!launchTask.trigger?.length) {
        const latestRun = await this.getLatestTaskRun(launchTask.id);
        if (latestRun?.status === 'failed') {
          const retryAt = await this.getAutomaticFailureRetryAt(launchTask, latestRun, now);
          if (!retryAt || retryAt > now) {
            dueCandidates[dueCandidates.length - 1].reason = 'automatic_failure_retry_held';
            continue;
          }
        }
      }

      try {
        await this.assertTaskAgentAvailable(launchTask);
      } catch (error) {
        dueCandidates[dueCandidates.length - 1].reason = 'agent_unavailable';
        appendTaskSchedulerDebugLog('task.launch.agent_unavailable', {
          taskId: launchTask.id,
          ticketId: launchTask.ticketId,
          employeeId: getConfiguredTaskEmployeeId(launchTask) ?? null,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      // Failure classification earlier in this tick (or during an awaited launch check)
      // can establish a cooldown after the candidate-loop snapshot was read.
      if ((await readTaskProviderLimitCooldown()).active) {
        dueCandidates[dueCandidates.length - 1].reason = 'provider_limit_cooldown';
        continue;
      }

      const reservationId = `task-scheduler:${launchTask.id}:time:${now.getTime()}`;
      const admission = reserveAutomaticProviderStart({
        source: 'task-scheduler',
        reservationId,
        sessionIds: [this.getExistingTaskSessionId(launchTask)].filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        ),
        taskIds: [launchTask.id, launchTask.ticketId].filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        ),
        priority: getTaskPriority(launchTask),
        p0TaskIds,
      });
      const admissionDecision: TaskAdmissionDecision = {
        outcome: 'accepted',
        priority: getTaskPriority(launchTask),
        reason: 'capacity_available',
      };
      if (!admission.accepted) {
        dueCandidates[dueCandidates.length - 1].reason = admission.reason;
        continue;
      }
      this.incrementActiveRun(launchTask.id);
      scheduledStartsReservedThisTick += 1;
      dueCandidates[dueCandidates.length - 1].reason = 'launching';
      let execution: Awaited<ReturnType<TaskSchedulerService['startTaskExecution']>>;
      try {
        execution = await this.startTaskExecution(launchTask, {
          triggerSource: 'time',
          ...(getTaskPriority(launchTask) === 'p0'
            ? {
                runtime: { admission: admissionDecision },
              }
            : {}),
        });
      } catch (error) {
        admission.reservation.release();
        const invalidDefinition = error instanceof InvalidTaskDefinitionError;
        const agentUnavailable = error instanceof TaskAgentUnavailableError;
        dueCandidates[dueCandidates.length - 1].reason = invalidDefinition
          ? 'invalid_definition_paused'
          : agentUnavailable
            ? 'agent_unavailable'
            : 'launch_error';
        if (invalidDefinition) {
          await this.taskService.updateTask(task.id, {
            status: 'paused',
            nextRunAt: null,
          });
        }
        appendTaskSchedulerDebugLog('task.launch.error', {
          taskId: task.id,
          ticketId: task.ticketId,
          name: task.name,
          paused: invalidDefinition,
          agentUnavailable,
          error: error instanceof Error ? error.message : String(error),
        });
        this.decrementActiveRun(task.id);
        scheduledStartsReservedThisTick = Math.max(0, scheduledStartsReservedThisTick - 1);
        console.error(`❌ [TaskScheduler] Failed to start scheduled task ${task.id}:`, error);
        continue;
      }
      if (execution.waitingForResource || execution.reusedRunState) {
        dueCandidates[dueCandidates.length - 1].reason = execution.reusedRunState
          ? `durable_${execution.reusedRunState}`
          : 'waiting_for_resource';
        admission.reservation.release();
        this.decrementActiveRun(task.id);
        scheduledStartsReservedThisTick = Math.max(0, scheduledStartsReservedThisTick - 1);
        continue;
      }
      appendTaskSchedulerDebugLog('task.launch.started', {
        taskId: task.id,
        ticketId: task.ticketId,
        name: task.name,
        runId: execution.runId,
        sessionId: execution.sessionId,
        employeeId: execution.employeeId ?? null,
      });
      execution.completion
        .finally(async () => {
          await this.waitForProviderStartupOrTerminalRun(task, execution.runId);
          admission.reservation.release();
          this.decrementActiveRun(task.id);
        })
        .catch(error => {
          console.error(`❌ [TaskScheduler] Scheduled task ${task.id} failed:`, error);
        });
      if (!isP0 && scheduledStartsReservedThisTick >= maxStartsThisTick) {
        break;
      }
    }
    appendRepeatedTaskSchedulerDebugLog('tick.complete', {
      taskCount: tasks.length,
      dueCount: dueCandidates.length,
      due: dueCandidates.slice(0, 25),
      activeRuns: activeScheduledRunsAtTickStart + scheduledStartsReservedThisTick,
      reserved: scheduledStartsReservedThisTick,
      maxRuns: this.getMaxScheduledTaskRuns(),
      maxStartsThisTick,
    });
  }

  private sortTasksForScheduling(tasks: Task[], now: Date): Task[] {
    return [...tasks].sort((a, b) => {
      const priorityDelta = getTaskPriorityRank(a) - getTaskPriorityRank(b);
      if (priorityDelta !== 0) {
        return priorityDelta;
      }
      const aNext = this.getSchedulingSortTime(a, now);
      const bNext = this.getSchedulingSortTime(b, now);
      if (aNext !== bNext) {
        return aNext - bNext;
      }

      const aCreatedAt = Date.parse(a.createdAt ?? '');
      const bCreatedAt = Date.parse(b.createdAt ?? '');
      if (Number.isFinite(aCreatedAt) && Number.isFinite(bCreatedAt) && aCreatedAt !== bCreatedAt) {
        return aCreatedAt - bCreatedAt;
      }

      return a.id.localeCompare(b.id);
    });
  }

  private getSchedulingSortTime(task: Task, now: Date): number {
    if (isTaskTerminalForAutomaticScheduling(task)) {
      return Number.POSITIVE_INFINITY;
    }

    const existing = task.nextRunAt ? Date.parse(task.nextRunAt) : NaN;
    if (Number.isFinite(existing)) {
      return existing;
    }

    const timeTrigger = getTimeTrigger(task.trigger);
    if (!timeTrigger) {
      return Number.POSITIVE_INFINITY;
    }

    if (timeTrigger.frequency === 'once' && timeTrigger.runOnNextAvailability === true) {
      const earliest = computeEarliestTriggerTime(timeTrigger);
      if (!earliest || earliest <= now) {
        return now.getTime();
      }
      return earliest.getTime();
    }

    const next = computeNextRunAt(timeTrigger, now);
    return next?.getTime() ?? Number.POSITIVE_INFINITY;
  }

  private getExistingTaskSessionId(task: Task): string | null {
    const record = task as Record<string, unknown>;
    // Persistent reports and maintenance can have a real task-prefixed chat.
    // Preserve the explicit binding; admission separately checks the actual task config.
    if (task.reportHandoffPolicy === 'hourly_persistent_chat' || isDeviceMaintenanceTask(task)) {
      const sessionId = coerceOptionalString(record.chatSessionId);
      return sessionId && sessionId !== 'hidden' ? sessionId : null;
    }
    return (
      coerceNativeSessionId(record.chatSessionId) ??
      coerceNativeSessionId(record.latestRunChatSessionId) ??
      null
    );
  }

  private async isTaskSessionShared(taskId: string, sessionId: string | null): Promise<boolean> {
    if (!sessionId) return false;
    const tasks = await this.taskService.listTasks({
      includeLatestRuns: false,
      includeFastRunState: false,
      includeSessionMetadata: false,
    });
    return tasks.some(
      candidate => candidate.id !== taskId && this.getExistingTaskSessionId(candidate) === sessionId
    );
  }

  private getTaskRunNodeSessionId(run: TaskRunDetail | null | undefined): string | null {
    if (!run) {
      return null;
    }
    const actionSnapshot = isRecord(run.actionSnapshot) ? run.actionSnapshot : null;
    const workflowContext = isRecord(actionSnapshot?.workflowContext)
      ? actionSnapshot.workflowContext
      : null;
    const nodes = isRecord(workflowContext?.nodes) ? Object.values(workflowContext.nodes) : [];
    for (const node of nodes) {
      if (!isRecord(node)) {
        continue;
      }
      const metadata = isRecord(node.metadata) ? node.metadata : null;
      const result = isRecord(node.result) ? node.result : null;
      const resultMeta = isRecord(result?._meta) ? result._meta : null;
      const sessionId =
        coerceNativeSessionId(metadata?.chatSessionId) ??
        coerceNativeSessionId(resultMeta?.sessionId) ??
        coerceNativeSessionId(resultMeta?.session_id) ??
        coerceNativeSessionId(metadata?.taskSessionId);
      if (sessionId) {
        return sessionId;
      }
    }
    return null;
  }

  private getTaskRunResumeSessionId(run: TaskRunDetail | null | undefined): string | null {
    if (!run) {
      return null;
    }
    const runRecord = run as Record<string, unknown>;
    const actionSnapshot = isRecord(run.actionSnapshot) ? run.actionSnapshot : null;
    const workflowContext = isRecord(actionSnapshot?.workflowContext)
      ? actionSnapshot.workflowContext
      : null;
    return (
      this.getTaskRunNodeSessionId(run) ??
      coerceNativeSessionId(runRecord.chatSessionId) ??
      coerceNativeSessionId(workflowContext?.sessionId) ??
      coerceNativeSessionId(run.id) ??
      null
    );
  }

  private async startTaskExecution(
    task: Task,
    options?: {
      triggerSource?: WorkflowContext['triggerSource'];
      triggerEvent?: WebhookEvent;
      runtime?: TaskExecutionRuntimeOptions;
      slackInbound?: Parameters<TaskSlackRelayService['bindInboundToSession']>[0];
      emailInbound?: Parameters<TaskEmailRelayService['bindInboundToSession']>[0];
      emailReplyMailbox?: string | null;
    }
  ): Promise<{
    runId: string;
    sessionId: string;
    employeeId?: string;
    completion: Promise<void>;
    waitingForResource?: string;
    reusedRunState?: DurableTaskRun['state'];
  }> {
    if (task.delegatedExecution?.role === 'manager') {
      throw new Error(`Manager tracking task ${task.id} cannot execute locally`);
    }
    const executableNode = task.sequence?.tool as TaskActionNode | undefined;
    if (!executableNode || executableNode.type !== 'call-tool' || !executableNode.config?.toolId) {
      throw new InvalidTaskDefinitionError(task.id, task.name);
    }
    const incompleteDependencyIds = await this.taskService.getIncompleteDependencyIds(task);
    if (incompleteDependencyIds.length > 0) {
      throw new Error(
        `Task "${task.name || task.id}" is blocked by incomplete task(s): ${incompleteDependencyIds.join(', ')}`
      );
    }
    const startedAt = new Date();
    let runId: string = options?.runtime?.runId ?? randomUUID();
    const triggerSource = options?.triggerSource ?? 'time';
    if (
      isTaskResumptionDisabled() &&
      getTaskPriority(task) !== 'p0' &&
      triggerSource !== 'manual' &&
      triggerSource !== 'scenario'
    ) {
      throw new Error(
        `Automatic task execution is disabled by AGLIT_DISABLE_TASK_RESUMPTION for task ${task.id}`
      );
    }
    const persistedTask =
      (await this.taskService.getTaskForExecution(task.id).catch(() => null)) ?? task;
    const configuredEmployeeId = getConfiguredTaskEmployeeId(task);
    if (!configuredEmployeeId || configuredEmployeeId === 'root-agent')
      throw new TaskAgentUnavailableError(task.id, configuredEmployeeId || 'unassigned');
    const persistentReport = persistedTask.reportHandoffPolicy === 'hourly_persistent_chat';
    const aideRootCandidate = isAideTaskCandidate(persistedTask) && !(await this.aideController.isLeaf(persistedTask));
    const persistentMaintenance = isDeviceMaintenanceTask(persistedTask);
    if (persistentMaintenance) {
      const deviceId =
        resolveNotificationRemoteDeviceId() ??
        coerceOptionalString(
          await container.resolve(SystemSettingsService).getSetting<string>('remoteAccessDeviceId')
        );
      if (!deviceId) throw new Error('Maintenance device identity unavailable');
      const owner = await resolveDeviceMaintenanceOwner(
        container.resolve(FileStorageManager),
        deviceId
      );
      const { requireConfiguredTeamId } = await import(
        '../tool/first-party-providers/system/tools/workspace-scope'
      );
      // Task definitions strip retired workspace selectors. Maintenance ownership
      // must agree with the runtime's canonical team, never caller/task metadata.
      const configuredTeamId = await requireConfiguredTeamId(container.resolve(FileStorageManager));
      if (
        owner.deviceId !== deviceId ||
        persistedTask.systemTaskKey !== `daily-device-maintenance:${owner.deviceId}` ||
        configuredTeamId !== owner.workspaceId ||
        configuredEmployeeId !== owner.employeeId
      ) {
        throw new InvalidTaskDefinitionError(
          task.id,
          task.name,
          'Maintenance task does not belong to the enrolled device owner'
        );
      }
    }
    const persistentChat = persistentReport || persistentMaintenance;
    const canonicalReportSessionId = persistentChat
      ? this.getExistingTaskSessionId(persistedTask)
      : null;
    if (persistentChat && !canonicalReportSessionId) {
      throw new Error(`Persistent task ${task.id} has no persisted canonical chat`);
    }
    const existingTaskSessionId =
      canonicalReportSessionId ??
      this.getExistingTaskSessionId(persistedTask) ??
      this.getExistingTaskSessionId(task);
    const sharedTaskSession = await this.isTaskSessionShared(task.id, existingTaskSessionId);
    if (persistentChat && sharedTaskSession) {
      throw new Error(`Persistent task ${task.id} has a chat shared with another task`);
    }
    const existingTaskSessionPresent = Boolean(
      existingTaskSessionId &&
      configuredEmployeeId &&
      readPersistedChatDispatchEvidence(configuredEmployeeId, existingTaskSessionId).sessionPresent
    );
    // Resolve explicit creation before durable admission. workflow.sessionId keeps a
    // valid canonical chat, while workflow.runId (or a different literal) selects
    // the requested fresh chat even when the previous task chat still exists.
    const freshCreateSessionContext: WorkflowContext = {
      taskId: task.id,
      taskName: task.name,
      runId,
      sessionId:
        existingTaskSessionId && existingTaskSessionPresent && !sharedTaskSession
          ? existingTaskSessionId
          : runId,
      triggeredAt: startedAt.toISOString(),
      trigger: task.trigger,
      triggerSource,
      event: options?.triggerEvent,
      runtime: options?.runtime,
      results: {},
      nodes: {},
      logs: [],
    };
    const freshResolvedArguments = isRecord(executableNode.config.arguments)
      ? resolveToolArguments(executableNode.config.arguments, freshCreateSessionContext)
      : null;
    const freshConfiguredChatSessionId = isRecord(freshResolvedArguments)
      ? coerceNativeSessionId(
          freshResolvedArguments.create_session_id ?? freshResolvedArguments.createSessionId
        )
      : null;
    const shouldUseFreshRunSession =
      (!persistentChat && sharedTaskSession) ||
      (!persistentChat &&
        (triggerSource === 'manual' || triggerSource === 'scenario') &&
        this.isCreateChatTaskWithExplicitSession(task) &&
        (!existingTaskSessionPresent || freshConfiguredChatSessionId !== existingTaskSessionId));
    const latestRun = shouldUseFreshRunSession ? null : await this.getLatestTaskRun(task.id);
    const persistedTaskNextRunAt =
      typeof persistedTask.nextRunAt === 'string' ? Date.parse(persistedTask.nextRunAt) : NaN;
    const taskNextRunAt = typeof task.nextRunAt === 'string' ? Date.parse(task.nextRunAt) : NaN;
    const shouldPreferLatestRunSession =
      !shouldUseFreshRunSession &&
      !persistentChat &&
      triggerSource === 'time' &&
      !getTimeTrigger(persistedTask.trigger) &&
      ((Number.isFinite(persistedTaskNextRunAt) && persistedTaskNextRunAt <= startedAt.getTime()) ||
        (Number.isFinite(taskNextRunAt) && taskNextRunAt <= startedAt.getTime()));
    const latestRunNodeSessionId = this.getTaskRunNodeSessionId(latestRun);
    const latestRunSessionIsShared = await this.isTaskSessionShared(
      task.id,
      latestRunNodeSessionId
    );
    const latestRunChatIsPersisted = Boolean(
      latestRunNodeSessionId &&
      configuredEmployeeId &&
      readPersistedChatDispatchEvidence(configuredEmployeeId, latestRunNodeSessionId).sessionPresent
    );
    const newTaskSessionId = `task-${task.id}-${runId}`;
    const reusableTaskSessionId =
      canonicalReportSessionId ??
      (shouldPreferLatestRunSession && !latestRunSessionIsShared ? latestRunNodeSessionId : null) ??
      (triggerSource === 'time' &&
      task.sequence?.tool?.config?.toolId === TOOL_IDS.chat &&
      !shouldUseFreshRunSession &&
      !latestRunSessionIsShared &&
      latestRunChatIsPersisted
        ? latestRunNodeSessionId
        : null) ??
      (shouldUseFreshRunSession ? null : this.getExistingTaskSessionId(persistedTask)) ??
      (shouldUseFreshRunSession ? null : this.getExistingTaskSessionId(task)) ??
      (shouldUseFreshRunSession || shouldPreferLatestRunSession
        ? null
        : latestRunSessionIsShared
          ? null
          : this.getTaskRunResumeSessionId(latestRun));
    const isChatTask = task.sequence?.tool?.config?.toolId === TOOL_IDS.chat;
    const reusableChatSessionEvidence =
      reusableTaskSessionId && isChatTask && configuredEmployeeId
        ? readPersistedChatDispatchEvidence(configuredEmployeeId, reusableTaskSessionId)
        : null;
    // Creation writes a real task-bound config before the first provider turn.
    const isPreallocatedTaskChat =
      !latestRun &&
      !persistedTask.lastRunAt &&
      reusableTaskSessionId === persistedTask.chatSessionId &&
      reusableChatSessionEvidence?.taskId === task.id;
    const reusableChatSessionExists =
      isPreallocatedTaskChat ||
      (persistentChat && reusableChatSessionEvidence?.sessionPresent === true) ||
      !reusableTaskSessionId ||
      !isChatTask ||
      !configuredEmployeeId ||
      (reusableChatSessionEvidence?.sessionPresent === true &&
        reusableChatSessionEvidence.hasUserTurn &&
        reusableChatSessionEvidence.hasAgentTurn);
    let taskSessionId =
      options?.runtime?.sessionId ??
      (reusableChatSessionExists ? reusableTaskSessionId : null) ??
      (shouldUseFreshRunSession ? freshConfiguredChatSessionId : null) ??
      (shouldUseFreshRunSession && !sharedTaskSession ? runId : newTaskSessionId);
    if (persistentChat && taskSessionId !== canonicalReportSessionId) {
      throw new Error(`Persistent task ${task.id} cannot launch outside its canonical chat`);
    }
    if (
      persistentMaintenance &&
      (!reusableChatSessionEvidence?.sessionPresent ||
        reusableChatSessionEvidence.taskId !== task.id)
    ) {
      throw new Error(
        `Maintenance task ${task.id} canonical chat is unavailable or belongs to another task`
      );
    }
    const scheduledTimeTrigger = getTimeTrigger(task.trigger);
    const onceTriggerIdentity =
      scheduledTimeTrigger?.frequency === 'once'
        ? (computeEarliestTriggerTime(scheduledTimeTrigger)?.toISOString() ??
          [
            scheduledTimeTrigger.startDate,
            scheduledTimeTrigger.timeOfDay,
            scheduledTimeTrigger.timezone,
          ].join(':'))
        : null;
    const triggerIdentity = options?.emailInbound?.messageId
      ? `email:${options.emailInbound.messageId}`
      : options?.triggerEvent
        ? `webhook:${createHash('sha256')
            .update(
              `${options.triggerEvent.eventType}\n${JSON.stringify(options.triggerEvent.payload)}`
            )
            .digest('hex')}`
        : triggerSource === 'time'
          ? onceTriggerIdentity
            ? `time:once:${onceTriggerIdentity}`
            : `time:${task.nextRunAt ?? startedAt.toISOString()}`
          : `${triggerSource}:${runId}`;
    const enqueueRequest: Parameters<TaskRunEnqueueService['enqueue']>[0] = {
      taskId: task.id,
      runId,
      sessionId: taskSessionId,
      resourceKey: (() => {
        // The execution leaf acquires the actual resource. The controller never
        // touches it and must not hold it while waiting for its own child.
        if (aideRootCandidate) return undefined;
        const resources =
          (
            task as Task & {
              requiredResources?: Array<{ kind?: string; id?: string }>;
              required_resources?: Array<{ kind?: string; id?: string }>;
            }
          ).requiredResources ??
          (
            task as Task & {
              required_resources?: Array<{ kind?: string; id?: string }>;
            }
          ).required_resources;
        const resource = resources?.find(
          candidate => candidate.kind === 'physical_iphone' && candidate.id?.trim()
        );
        return resource ? `physical_iphone:${resource.id!.trim()}` : undefined;
      })(),
      priority: ((task as Record<string, unknown>).priority === 'p0' ||
      (task as Record<string, unknown>).priority === 'p1'
        ? (task as Record<string, unknown>).priority
        : 'p2') as 'p0' | 'p1' | 'p2',
      trigger: {
        kind: triggerSource,
        key: triggerIdentity,
        occurredAt: startedAt.getTime(),
        payload: { event: options?.triggerEvent ?? null },
      },
    };
    let { run: durableRun, deduplicated } = await this.taskRunEnqueue.enqueue(enqueueRequest);
    // Older enqueued rows may contain a replaced/foreign chat. Check the durable
    // identity before any reuse, schedule write, claim or run persistence.
    if (
      persistentChat &&
      durableRun.taskId === task.id &&
      durableRun.sessionId !== canonicalReportSessionId
    ) {
      const priorRun = await this.taskService.getTaskRun(task.id, durableRun.id);
      // Old cancellation wrote only the history projection, leaving a paused queue row
      // that wins every enqueue. Repair only an already-cancelled, providerless occurrence.
      if (
        priorRun?.status === 'cancelled' &&
        !(await this.isTaskRunProviderActive(priorRun)) &&
        (await cancelOrphanedDurableTaskRun(this.durableRuntime, task.id, durableRun.id))
      ) {
        ({ run: durableRun, deduplicated } = await this.taskRunEnqueue.enqueue(enqueueRequest));
      }
    }
    if (
      persistentChat &&
      (durableRun.taskId !== task.id || durableRun.sessionId !== canonicalReportSessionId)
    ) {
      throw new Error(`Persistent task ${task.id} durable run does not own its canonical chat`);
    }
    if (deduplicated) {
      // A repeated trigger is not readiness or explicit input. Paused rows must only be
      // reopened by continuation/resume or by a satisfied persisted wait condition.
      if (durableRun.state !== 'waiting') {
        if (triggerSource === 'time' && durableRun.state === 'cancelled') {
          // A cancelled durable run still owns this trigger identity. Without clearing the
          // due task, every backfill tick tries to launch it again and immediately reuses
          // the cancelled row. Preserve recurring schedules; stop one-time and explicit
          // continuation tasks until someone resumes them.
          const timeTrigger = getTimeTrigger(task.trigger);
          if (timeTrigger && timeTrigger.frequency !== 'once') {
            const nextRunAt = computeNextRunAt(timeTrigger, new Date())?.toISOString() ?? null;
            await this.taskService.updateTask(task.id, { nextRunAt });
          } else {
            await this.taskService.updateTask(task.id, { status: 'paused', nextRunAt: null });
          }
        } else if (triggerSource === 'time' && durableRun.state === 'succeeded') {
          // The completed row has already consumed this recurring occurrence. Advance the
          // still-overdue canonical cursor without replaying it or overwriting a new hold/schedule.
          const currentTask = await this.taskService.getTaskForLifecycle(task.id);
          const timeTrigger = currentTask && getTimeTrigger(currentTask.trigger);
          const now = new Date();
          if (
            currentTask &&
            !isTaskSchedulingDisabled(currentTask) &&
            !isTaskTerminalForAutomaticScheduling(currentTask) &&
            timeTrigger &&
            timeTrigger.frequency !== 'once' &&
            currentTask.nextRunAt === task.nextRunAt &&
            Date.parse(currentTask.nextRunAt ?? '') <= now.getTime()
          ) {
            const nextRunAt = computeNextRunAt(timeTrigger, now)?.toISOString() ?? null;
            await this.taskService.advanceTaskNextRunIfCurrent(currentTask, nextRunAt);
          }
        }
        appendTaskSchedulerDebugLog('durable_runtime.single_flight_reused', {
          taskId: task.id,
          requestedRunId: runId,
          durableRunId: durableRun.id,
          durableState: durableRun.state,
          sessionId: durableRun.sessionId,
        });
        return {
          runId: durableRun.id,
          sessionId: durableRun.sessionId ?? taskSessionId,
          ...(configuredEmployeeId ? { employeeId: configuredEmployeeId } : {}),
          completion: Promise.resolve(),
          reusedRunState: durableRun.state,
        };
      }
      // A prior generation may have durably enqueued the trigger before it acquired a provider
      // lease. Reuse that exact run/session identity instead of creating a replacement run or
      // leaving the original permanently waiting.
      runId = durableRun.id;
      taskSessionId = durableRun.sessionId ?? taskSessionId;
    }
    const durableLeaseMs = Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000);
    let claimedRun = await this.claimDurableRun(runId, this.leaseOwnerId, durableLeaseMs);
    if (!claimedRun) {
      if (durableRun.resourceKey) {
        const reason = `Waiting for exclusive access to ${durableRun.resourceKey}.`;
        const paused = await this.durableRuntime.waitForResource(runId, reason);
        if (!paused) {
          claimedRun = await this.claimDurableRun(runId, this.leaseOwnerId, durableLeaseMs);
        }
        if (!claimedRun) {
          // Resource admission is automatic waiting, not a user-visible lifecycle pause.
          // The durable resource condition still owns resumption of this exact run/session.
          await this.taskService.updateTask(task.id, {
            status: 'active',
            nextRunAt: null,
            waitingReason: reason,
            waitingResourceKey: durableRun.resourceKey,
            waitingCondition: {
              type: 'resource_available',
              resource_key: durableRun.resourceKey,
            },
          });
          await this.durableRuntime.appendEvent({
            runId,
            type: 'run.waiting_for_resource',
            idempotencyKey: `${runId}:waiting:${durableRun.resourceKey}`,
            payload: { resourceKey: durableRun.resourceKey, reason },
          });
          return {
            runId,
            sessionId: taskSessionId,
            completion: Promise.resolve(),
            waitingForResource: durableRun.resourceKey,
          };
        }
      }
      if (!claimedRun) {
        throw new Error(`Durable run ${runId} could not be claimed by ${this.leaseOwnerId}`);
      }
    }
    await this.durableRuntime.appendEvent({
      runId,
      type: 'run.starting',
      idempotencyKey: `${runId}:starting`,
      payload: { taskId: task.id, sessionId: taskSessionId, triggerSource },
    });
    appendTaskSchedulerDebugLog('task.session.resolve', {
      taskId: task.id,
      ticketId: (task as Record<string, unknown>).ticketId ?? null,
      runId,
      sessionId: taskSessionId,
      resumedExisting: Boolean(reusableTaskSessionId) && taskSessionId === reusableTaskSessionId,
      discardedMissingChatSession: Boolean(reusableTaskSessionId) && !reusableChatSessionExists,
      discardedChatSessionEvidence: reusableChatSessionEvidence,
    });
    const workflowContext: WorkflowContext = {
      taskId: task.id,
      taskName: task.name,
      runId,
      sessionId: taskSessionId,
      triggeredAt: startedAt.toISOString(),
      trigger: task.trigger,
      triggerSource,
      event: options?.triggerEvent,
      runtime: options?.runtime,
      results: {},
      nodes: {},
      logs: options?.runtime?.admission
        ? [
            {
              timestamp: startedAt.toISOString(),
              level: 'info',
              message: 'Task admitted within the hard provider capacity.',
              metadata: {
                admissionDecision: options.runtime.admission,
              },
            },
          ]
        : [],
    };

    if (options?.triggerEvent) {
      workflowContext.results.webhook = {
        eventType: options.triggerEvent.eventType,
        payload: options.triggerEvent.payload,
        headers: options.triggerEvent.headers,
        receivedAt: options.triggerEvent.receivedAt,
      };
    }

    if (options?.slackInbound) {
      this.slackRelayService.bindInboundToSession(options.slackInbound, taskSessionId);
    }

    if (options?.emailInbound) {
      this.emailRelayService.bindInboundToSession(
        options.emailInbound,
        taskSessionId,
        options.emailReplyMailbox
      );
    }

    const waitsForProviderAttachment =
      task.sequence?.tool?.config?.toolId === TOOL_IDS.chat ||
      task.sequence?.tool?.config?.toolId === 'p1_system_chat';
    try {
      const persistInitialRun = async () => {
        await this.taskService.recordTaskRun(task.id, {
          id: workflowContext.runId,
          status: waitsForProviderAttachment ? 'pending' : 'running',
          chatSessionId: taskSessionId,
          startedAt: startedAt.toISOString(),
          summary: waitsForProviderAttachment
            ? `Task "${task.name}" is queued and awaiting provider attachment.`
            : `Task "${task.name}" is running.`,
          triggerSnapshot: {
            triggerSource,
            triggers: task.trigger,
            scheduledNextRun: task.nextRunAt ?? null,
            event: options?.triggerEvent ?? null,
          },
          actionSnapshot: {
            workflowContext,
          },
          logs: workflowContext.logs,
        });
        this.ensureNotCancelled(task.id);
        const currentStartup = await this.durableRuntime.get(workflowContext.runId);
        if (
          currentStartup?.ownerId !== this.leaseOwnerId ||
          currentStartup.taskId !== task.id ||
          currentStartup.sessionId !== taskSessionId ||
          currentStartup.state !== 'starting'
        ) {
          throw new Error(`Durable run ${runId} lost its startup claim during persistence`);
        }
        if (!(await this.durableRuntime.activateStartupTask({
          runId, taskId: task.id, sessionId: taskSessionId,
          ownerId: this.leaseOwnerId, definitionStatus: task.status,
        }))) {
          throw new Error(`Durable run ${runId} lost its activation claim`);
        }
      };
      // SQLite mutation retries are bounded. Await their actual settlement so a
      // losing timeout promise cannot later overwrite the provider's projection.
      await persistInitialRun();
      this.ensureNotCancelled(task.id);
    } catch (error) {
      console.error('⚠️ [TaskScheduler] Failed to record initial task run state:', error);
      // A provider must never attach before its canonical history and task
      // projection have committed. A late initial write could otherwise reopen
      // a stopped occurrence or downgrade an attached run back to pending.
      await this.durableRuntime.failInitialPersistence({
        runId, taskId: task.id, sessionId: taskSessionId, ownerId: this.leaseOwnerId,
      });
      throw error;
    }

    const resolvedAideArguments = aideRootCandidate ? resolveToolArguments({
      ...executableNode.config.arguments, ...options?.runtime?.toolArguments,
    }, workflowContext) : null;
    const resolvedAideGoal = isRecord(resolvedAideArguments) && typeof resolvedAideArguments.message === 'string'
      ? [resolvedAideArguments.message,
          options?.triggerEvent ? `Original trigger payload: ${JSON.stringify(options.triggerEvent.payload)}` : '',
          ...['image_paths', 'imagePaths', 'attachments'].flatMap(field => resolvedAideArguments[field]
            ? [`Original ${field}: ${JSON.stringify(resolvedAideArguments[field])}`] : []),
        ].filter(Boolean).join('\n\n') : undefined;
    if (aideRootCandidate && await this.aideController.begin(task, {
      taskId: task.id, runId, sessionId: taskSessionId, employeeId: configuredEmployeeId,
    }, startedAt.toISOString(), resolvedAideGoal)) {
      if (!(await this.durableRuntime.markRunning(runId, this.leaseOwnerId)))
        throw new Error(`AIDE lost its durable root claim before controller admission ${runId}`);
      await this.durableRuntime.appendEvent({ runId, type: 'run.aide_controller',
        idempotencyKey: `${runId}:aide-controller`, payload: { taskId: task.id } });
      const projection = await this.taskService.getTaskRun(task.id, runId);
      if (!projection) throw new Error('AIDE initial task-run projection unavailable');
      await this.taskService.recordTaskRun(task.id, { ...projection, status: 'running',
        summary: 'AIDE controller admitted; original goal awaits execution and independent review.' });
      // Existing maintenance advances one persisted transition at a time. There
      // is no parent Codex process, timeout loop, or extra admission slot.
      return { runId, sessionId: taskSessionId, ...(configuredEmployeeId ? { employeeId: configuredEmployeeId } : {}),
        completion: Promise.resolve() };
    }

    if (!waitsForProviderAttachment) {
      if (!(await this.durableRuntime.markRunning(runId, this.leaseOwnerId))) {
        throw new Error(`Durable run ${runId} lost its startup claim before execution`);
      }
      await this.durableRuntime.appendEvent({
        runId,
        type: 'run.running',
        idempotencyKey: `${runId}:running`,
      });
    }

    const completion = this.executeTask(task, workflowContext, startedAt, options)
      .then(async state => {
        // A released turn may settle after its run became dormant. It no longer owns
        // completion or a provider-active event for that run.
        if ((await this.durableRuntime.get(runId))?.state === 'paused') return;
        if (state === 'pending') {
          // The provider can attach before the asynchronous queue receipt settles.
          // Do not overwrite its durable admission state with a stale queue event.
          if ((await this.durableRuntime.get(runId))?.providerPid) return;
          await this.durableRuntime.appendEvent({
            runId,
            type: 'run.chat_queued',
            idempotencyKey: `${runId}:chat-queued`,
          });
          return;
        }
        if (state === 'running') {
          // A queued chat response keeps the workflow open but does not prove that a
          // native provider has attached. Report the persisted admission state.
          const currentRun = await this.durableRuntime.get(runId);
          const providerAttached =
            currentRun?.state === 'running' && Boolean(currentRun.providerPid);
          if (providerAttached)
            await this.durableRuntime.appendEvent({
              runId,
              type: 'run.provider_active',
              idempotencyKey: `${runId}:provider-active`,
            });
          return;
        }
        const finished = await this.durableRuntime.finish({
          runId,
          ownerId: this.leaseOwnerId,
          state,
          eventType: `run.${state}`,
          eventKey: `${runId}:${state}`,
        });
        if (!finished) {
          throw new Error(`Lost durable ownership before completing task run ${runId}`);
        }
      })
      .catch(async error => {
        await this.durableRuntime.finish({
          runId,
          ownerId: this.leaseOwnerId,
          state: 'failed',
          eventType: 'run.failed',
          eventKey: `${runId}:failed`,
          payload: { message: error instanceof Error ? error.message : String(error) },
        });
        throw error;
      });
    return {
      runId,
      sessionId: taskSessionId,
      ...(configuredEmployeeId ? { employeeId: configuredEmployeeId } : {}),
      completion,
    };
  }

  private isCreateChatTaskWithExplicitSession(task: Task): boolean {
    const node = task.sequence?.tool as TaskActionNode | undefined;
    if (!node || node.type !== 'call-tool') {
      return false;
    }
    const scheduledToolId =
      node.config.toolId === 'p1_system_chat' ? TOOL_IDS.chat : node.config.toolId;
    if (scheduledToolId !== TOOL_IDS.chat) {
      return false;
    }
    const args = isRecord(node.config.arguments) ? node.config.arguments : {};
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
    if (action !== 'send_message') {
      return false;
    }
    return (
      coerceOptionalString(args.create_session_id) !== undefined ||
      coerceOptionalString(args.createSessionId) !== undefined
    );
  }

  private async waitForProviderStartupOrTerminalRun(task: Task, runId: string): Promise<void> {
    if (await this.aideController.read(runId, task.id)) return;
    const toolId = task.sequence?.tool?.config?.toolId;
    if (toolId !== TOOL_IDS.chat && toolId !== 'p1_system_chat') return;
    const deadline = Date.now() + DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS;
    while (Date.now() < deadline) {
      if (await this.hasActiveProviderForTask(task)) return;
      // History may still say running after a durable pause. The durable owner is
      // authoritative; a stopped run cannot attach a provider to this reservation.
      const durableRun = await this.durableRuntime.get(runId);
      if (durableRun && !['waiting', 'starting', 'running'].includes(durableRun.state)) return;
      const run = await this.taskService.getTaskRun(task.id, runId).catch(() => null);
      if (run && run.status !== 'running') return;
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    appendTaskSchedulerDebugLog('task.provider_startup_reservation_expired', {
      taskId: task.id,
      ticketId: task.ticketId,
      runId,
      graceMs: DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS,
    });
  }

  private async getLatestTaskRun(taskId: string): Promise<TaskRunDetail | null> {
    try {
      const runs = await this.taskService.listTaskRuns(taskId);
      return (runs[0] as TaskRunDetail | undefined) ?? null;
    } catch (error) {
      console.warn(`⚠️ [TaskScheduler] Failed to inspect latest run for task ${taskId}:`, error);
      return null;
    }
  }

  private getMaxAutomaticTaskFailureRetries(): number {
    const raw = process.env.AGLIT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return DEFAULT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES;
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) && parsed >= 0
      ? parsed
      : DEFAULT_MAX_AUTOMATIC_TASK_FAILURE_RETRIES;
  }

  private async recordProviderLimitCooldown(run: TaskRunDetail): Promise<void> {
    try {
      const failureAtMs = Date.parse(run.finishedAt ?? run.startedAt ?? '');
      const untilMs = await recordTaskProviderLimitCooldown({
        runId: run.id,
        taskId: run.taskId,
        occurredAtMs: Number.isFinite(failureAtMs) ? failureAtMs : undefined,
      });
      if (untilMs <= Date.now()) {
        appendTaskSchedulerDebugLog('provider_limit.cooldown_not_renewed', {
          runId: run.id,
          taskId: run.taskId,
          failureAt: Number.isFinite(failureAtMs) ? new Date(failureAtMs).toISOString() : null,
        });
        return;
      }
      appendTaskSchedulerDebugLog('provider_limit.cooldown_recorded', {
        runId: run.id,
        taskId: run.taskId,
        until: new Date(untilMs).toISOString(),
      });
    } catch (error) {
      console.warn('⚠️ [TaskScheduler] Failed to persist provider-limit cooldown:', error);
    }
  }

  private getTaskRunFailureText(run: TaskRunDetail | null | undefined): string {
    if (!run) {
      return '';
    }
    const parts = [
      run.summary,
      run.errorDetails,
      ...(Array.isArray(run.logs)
        ? run.logs.map(log => [log.message, JSON.stringify(log.metadata ?? {})].join(' '))
        : []),
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    return parts.join('\n').toLowerCase();
  }

  private isProviderLimitFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      text.includes('provider quota') ||
      text.includes('quota or rate limit') ||
      text.includes('provider rate limit') ||
      text.includes('usage limit') ||
      text.includes('rate limit') ||
      text.includes('429')
    );
  }

  private isPermanentProviderAuthenticationFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      text.includes('device_signature_unrecognized') ||
      text.includes('invalid_signature') ||
      text.includes('managed_device_owner_missing') ||
      (text.includes('401') &&
        (text.includes('unauthorized') || text.includes('missing authentication')))
    );
  }

  private isAutomaticRetryFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      this.isProviderLimitFailure(run) ||
      text.includes('no active provider invocation') ||
      text.includes('marked stale after runtime recovery') ||
      text.includes('process was dead') ||
      text.includes('stopped unexpectedly') ||
      text.includes('ended before reaching respond_to_user') ||
      text.includes('provider lifecycle did not finalize unresolved todos') ||
      text.includes('task todos are still unresolved')
    );
  }

  private isRuntimeInterruptionFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      text.includes('no active provider invocation') ||
      text.includes('marked stale after runtime recovery') ||
      text.includes('process was dead') ||
      text.includes('stopped unexpectedly')
    );
  }

  private async isDurableProviderRecoveryPending(
    durableRun: DurableTaskRun | null | undefined,
    persistedRun: TaskRunDetail
  ): Promise<boolean> {
    if (
      !durableRun ||
      durableRun.id !== persistedRun.id ||
      !durableRun.sessionId ||
      durableRun.sessionId !== persistedRun.chatSessionId
    ) {
      return false;
    }
    if (durableRun.state === 'waiting') return true;
    if (durableRun.state !== 'starting' && durableRun.state !== 'running') return false;
    if (
      durableRun.providerPid &&
      (await this.isPersistedProviderInvocationAlive(
        durableRun.sessionId,
        durableRun.taskId,
        durableRun.providerPid
      ))
    ) {
      return true;
    }
    // A durable starting/running projection without a provider is only protected during launch.
    // Treating it as recovery forever strands the task whenever the queued chat request never
    // attaches (for example during promotion or a paused-session race).
    return Date.now() - durableRun.updatedAt <= DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS;
  }
  private async preserveDurableProviderRecovery(
    task: Task,
    persistedRun: TaskRunDetail,
    durableRun: DurableTaskRun | null | undefined,
    source: string
  ): Promise<boolean> {
    if (!(await this.isDurableProviderRecoveryPending(durableRun, persistedRun))) {
      return false;
    }
    if (persistedRun.status === 'failed' && this.isRuntimeInterruptionFailure(persistedRun)) {
      const { finishedAt: _finishedAt, errorDetails: _errorDetails, ...resumedRun } = persistedRun;
      await this.taskService.recordTaskRun(task.id, {
        ...resumedRun,
        status: 'running',
        summary: `Task "${task.name || task.id}" is recovering its interrupted provider.`,
      });
    }
    const persistentHourlyReport =
      task.status === 'active' &&
      task.reportHandoffPolicy === 'hourly_persistent_chat' &&
      isSupportedPersistentReportTrigger(getTimeTrigger(task.trigger));
    if (persistentHourlyReport) {
      // Keep a due occurrence pending behind the single-flight run. If an older generation
      // already cleared it, retain one catch-up rather than silently skipping that hour.
      if (!task.nextRunAt) {
        const runStartMs = Date.parse(persistedRun.startedAt ?? '');
        const trigger = getTimeTrigger(task.trigger);
        const next = trigger
          ? computeNextRunAt(
              trigger,
              Number.isFinite(runStartMs) ? new Date(runStartMs) : new Date()
            )
          : null;
        if (next) {
          await this.taskService.updateTask(task.id, { nextRunAt: next.toISOString() });
        }
      }
    } else if (task.nextRunAt != null || task.status !== 'active') {
      await this.taskService.updateTask(task.id, { nextRunAt: null, status: 'active' });
    }
    appendTaskSchedulerDebugLog('task.durable_provider_recovery_preserved', {
      source,
      taskId: task.id,
      ticketId: task.ticketId,
      runId: persistedRun.id,
      sessionId: persistedRun.chatSessionId,
      durableState: durableRun?.state,
      durableOwnerId: durableRun?.ownerId,
      durableProviderPid: durableRun?.providerPid,
    });
    // Launching directly from projection reconciliation bypasses the durable restart event and
    // retry window. A fast provider failure would then leave this projection as `running` while
    // the durable row returned to `waiting`, causing a full provider/prompt relaunch every tick.
    // Durable maintenance owns relaunch: it claims the exact row, reserves provider capacity, and
    // records a bounded restart event before dispatch.
    return true;
  }
  private isUnresolvedTodoFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      text.includes('provider lifecycle did not finalize unresolved todos') ||
      text.includes('task todos are still unresolved')
    );
  }

  private async getAutomaticFailureRetryAt(
    task: Task,
    failure: TaskRunDetail,
    now: Date
  ): Promise<Date | null> {
    const hold = await this.shouldHoldAutomaticTaskRetry(task, failure);
    if (hold.hold) {
      await this.taskService.updateTask(task.id, { nextRunAt: null, status: 'paused' });
      appendTaskSchedulerDebugLog('task.retry.held', {
        taskId: task.id,
        latestRunId: failure.id,
        reason: hold.reason,
      });
      return null;
    }
    // Anchor backoff to the failed occurrence, not the polling time. Persist the deadline so
    // restart and durable recovery cannot shorten it, or move it forward on every tick.
    const failedAtMs = Date.parse(failure.finishedAt ?? failure.startedAt ?? '');
    const existingMs = Date.parse(task.nextRunAt ?? '');
    const failureRetryMs = Number.isFinite(failedAtMs)
      ? failedAtMs + DEFAULT_TASK_FAILURE_RETRY_DELAY_MS
      : Number.isFinite(existingMs)
        ? existingMs
        : now.getTime() + DEFAULT_TASK_FAILURE_RETRY_DELAY_MS;
    const retryAt = new Date(
      Math.max(failureRetryMs, Number.isFinite(existingMs) ? existingMs : 0)
    );
    if (task.nextRunAt !== retryAt.toISOString()) {
      await this.taskService.updateTask(task.id, { nextRunAt: retryAt.toISOString() });
    }
    return retryAt;
  }

  private async shouldHoldAutomaticTaskRetry(
    task: Task,
    currentFailure?: TaskRunDetail
  ): Promise<{ hold: boolean; reason?: string }> {
    if (currentFailure && this.isProviderLimitFailure(currentFailure)) {
      await this.recordProviderLimitCooldown(currentFailure);
      return { hold: true, reason: 'provider_limit' };
    }

    // Retrying a durable task cannot repair a rejected model-gateway credential. Hold the task
    // immediately so an auth outage does not relaunch the same prompt and consume quota forever.
    if (currentFailure && this.isPermanentProviderAuthenticationFailure(currentFailure)) {
      return { hold: true, reason: 'provider_authentication' };
    }

    // Unresolved todos are durable user/agent work state, not a transient launch failure. Starting
    // another run against the same chat session only creates recovery spam and competing owners.
    if (currentFailure && this.isUnresolvedTodoFailure(currentFailure)) {
      return { hold: true, reason: 'unresolved_todos' };
    }

    const maxRetries = this.getMaxAutomaticTaskFailureRetries();
    if (maxRetries <= 0) {
      return { hold: true, reason: 'automatic_retries_disabled' };
    }

    let consecutiveFailures =
      currentFailure && this.isAutomaticRetryFailure(currentFailure) ? 1 : 0;
    if (consecutiveFailures >= maxRetries) {
      return { hold: true, reason: 'retry_limit' };
    }
    try {
      const runs = await this.taskService.listTaskRuns(task.id);
      for (const run of runs) {
        if (currentFailure && run.id === currentFailure.id) {
          continue;
        }
        if (run.status !== 'failed') {
          break;
        }
        if (!this.isAutomaticRetryFailure(run)) {
          break;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures >= maxRetries) {
          return { hold: true, reason: 'retry_limit' };
        }
      }
    } catch (error) {
      console.warn(`⚠️ [TaskScheduler] Failed to inspect retries for task ${task.id}:`, error);
    }

    return { hold: false };
  }

  private async isPersistedProviderInvocationAlive(
    sessionId: string | undefined,
    expectedTaskId?: string,
    expectedProviderPid?: number
  ): Promise<boolean> {
    if (!sessionId) {
      return false;
    }
    const invocationPath = this.getPersistedProviderInvocationPath(sessionId);
    try {
      const parsed = JSON.parse(await fs.promises.readFile(invocationPath, 'utf8')) as {
        pid?: unknown;
        taskId?: unknown;
        sessionId?: unknown;
        ownerProcessPid?: unknown;
        status?: unknown;
        startTime?: unknown;
        lastActivity?: unknown;
        hasPendingApproval?: unknown;
      };
      if (parsed.status && parsed.status !== 'active') {
        return false;
      }
      const pid = typeof parsed.pid === 'number' && Number.isFinite(parsed.pid) ? parsed.pid : null;
      const persistedTaskId =
        typeof parsed.taskId === 'string' && parsed.taskId.trim().length > 0
          ? parsed.taskId.trim()
          : null;
      const taskIdentityMatches =
        !expectedTaskId ||
        persistedTaskId === expectedTaskId ||
        (!persistedTaskId &&
          (await this.readActiveTaskSessionIdentityKeys(sessionId)).has(expectedTaskId));
      if (
        !taskIdentityMatches ||
        (parsed.sessionId !== undefined && parsed.sessionId !== sessionId) ||
        (expectedProviderPid !== undefined && pid !== expectedProviderPid)
      ) {
        appendTaskSchedulerDebugLog('provider_invocation.identity_mismatch', {
          sessionId,
          expectedTaskId,
          persistedTaskId,
          expectedProviderPid,
          persistedProviderPid: pid,
          persistedSessionId: parsed.sessionId,
        });
        return false;
      }
      if (!pid) {
        const startupActivity =
          typeof parsed.lastActivity === 'number'
            ? parsed.lastActivity
            : typeof parsed.lastActivity === 'string'
              ? Date.parse(parsed.lastActivity)
              : typeof parsed.startTime === 'number'
                ? parsed.startTime
                : typeof parsed.startTime === 'string'
                  ? Date.parse(parsed.startTime)
                  : (await fs.promises.stat(invocationPath)).mtimeMs;
        if (
          Number.isFinite(startupActivity) &&
          Date.now() - startupActivity <= DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS
        ) {
          appendTaskSchedulerDebugLog('provider_invocation.starting_without_pid', {
            sessionId,
            startupActivity,
          });
          return true;
        }
        this.removeStalePersistedProviderInvocation(invocationPath, sessionId, 'startup_expired');
        return false;
      }
      if (!(await this.isManagedProviderProcessAlive(pid))) {
        this.removeStalePersistedProviderInvocation(invocationPath, sessionId, 'dead_child', {
          pid,
        });
        return false;
      }
      const ownerProcessPid =
        typeof parsed.ownerProcessPid === 'number' && Number.isFinite(parsed.ownerProcessPid)
          ? parsed.ownerProcessPid
          : null;
      if (ownerProcessPid && !(await this.isNonZombieProcessAlive(ownerProcessPid))) {
        appendTaskSchedulerDebugLog('provider_invocation.stale_owner', {
          sessionId,
          pid,
          ownerProcessPid,
        });
        this.removeStalePersistedProviderInvocation(invocationPath, sessionId, 'dead_owner', {
          pid,
          ownerProcessPid,
        });
        return false;
      }
      if (parsed.hasPendingApproval === true) {
        return true;
      }
      const lastActivity =
        typeof parsed.lastActivity === 'number'
          ? parsed.lastActivity
          : typeof parsed.lastActivity === 'string'
            ? Date.parse(parsed.lastActivity)
            : 0;
      return (
        Number.isFinite(lastActivity) &&
        lastActivity > 0 &&
        Date.now() - lastActivity <= DEFAULT_TASK_ACTIVE_IDLE_TIMEOUT_MS
      );
    } catch {
      return false;
    }
  }

  private removeStalePersistedProviderInvocation(
    invocationPath: string,
    sessionId: string,
    reason: string,
    details: Record<string, unknown> = {}
  ): void {
    try {
      fs.unlinkSync(invocationPath);
      appendTaskSchedulerDebugLog('provider_invocation.stale_removed', {
        sessionId,
        reason,
        ...details,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        appendTaskSchedulerDebugLog('provider_invocation.stale_remove_failed', {
          sessionId,
          reason,
          error: error instanceof Error ? error.message : String(error),
          ...details,
        });
      }
    }
  }

  private getPersistedProviderInvocationPath(sessionId: string): string {
    return path.join(PathManager.getActiveProviderInvocationsDir(), `${sessionId}.json`);
  }

  private removeStaleTaskProviderInvocation(
    invocation: { streamId?: string; sessionId?: string },
    reason: string,
    details: Record<string, unknown> = {}
  ): void {
    const sessionId =
      typeof invocation.sessionId === 'string' && invocation.sessionId.trim().length > 0
        ? invocation.sessionId.trim()
        : typeof invocation.streamId === 'string' && invocation.streamId.trim().length > 0
          ? invocation.streamId.trim()
          : null;
    if (!sessionId) {
      return;
    }
    this.removeStalePersistedProviderInvocation(
      this.getPersistedProviderInvocationPath(sessionId),
      sessionId,
      reason,
      details
    );
  }

  private async isNonZombieProcessAlive(pid: number): Promise<boolean> {
    // Missing processes are the overwhelmingly common recovery case after a deploy or restart.
    // Check that without spawning `ps`: under host pressure, repeated synchronous `ps` timeouts
    // blocked the Electron main loop long enough to make health, remote input, and chat appear down.
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    // Windows has no POSIX zombie state or /bin/ps. A successful native PID
    // probe is sufficient; treating the missing command as death relaunches live providers.
    if (process.platform === 'win32') return true;
    try {
      const { stdout } = await promisify(execFile)('/bin/ps', ['-p', String(pid), '-o', 'stat='], {
        encoding: 'utf8',
        timeout: 1_000,
        maxBuffer: 8 * 1024,
      });
      const stat = stdout.trim();
      return stat.length > 0 && !stat.toUpperCase().startsWith('Z');
    } catch {
      return false;
    }
  }

  private async isManagedProviderProcessAlive(pid: number): Promise<boolean> {
    return await this.isNonZombieProcessAlive(pid);
  }

  private async isTaskRunProviderActive(run: TaskRunDetail | null): Promise<boolean> {
    if (!run) {
      return false;
    }
    const candidateIds = new Set(this.getTaskRunProviderSessionIds(run));
    if (candidateIds.size === 0) {
      return false;
    }
    const hasResidentInvocation = getResidentProviderInvocations().some(invocation => {
      const invocationTaskId =
        typeof invocation.taskId === 'string' ? invocation.taskId.trim() : '';
      if (invocationTaskId && invocationTaskId !== run.taskId) {
        return false;
      }
      return [invocation.sessionId, invocation.streamId].some(
        value => typeof value === 'string' && candidateIds.has(value)
      );
    });
    if (hasResidentInvocation) {
      return true;
    }
    const liveTaskSessionIds = this.getLiveTaskProcessSessionIds();
    if (Array.from(candidateIds).some(sessionId => liveTaskSessionIds.has(sessionId))) {
      return true;
    }
    for (const sessionId of candidateIds) {
      if (await this.isPersistedProviderInvocationAlive(sessionId, run.taskId)) return true;
    }
    return false;
  }

  private async recordOrphanedRunningTaskRun(
    task: Task,
    run: TaskRunDetail,
    now: Date
  ): Promise<null> {
    // A missing provider is runtime recovery state, not a task failure. Keep the exact persisted
    // run/session identity open and make its durable owner launchable again. This avoids both the
    // false failed notification and the replacement-run/"continue" loop after a deploy.
    const sessionId = this.getTaskRunResumeSessionId(run);
    let durableRun = await this.durableRuntime.get(run.id).catch(() => null);
    if (
      durableRun &&
      (durableRun.state === 'succeeded' ||
        durableRun.state === 'failed' ||
        durableRun.state === 'cancelled' ||
        durableRun.state === 'paused')
    ) {
      // Durable terminal/paused state is an explicit stop boundary. A stale `running` task-run
      // projection must never reopen it merely because its provider process is absent. Doing so
      // resurrected cancelled Codex sessions every scheduler tick and let their browser work keep
      // consuming the managed device after the task had been stopped.
      appendTaskSchedulerDebugLog('task.provider_recovery_suppressed', {
        taskId: task.id,
        ticketId: task.ticketId,
        name: task.name,
        runId: run.id,
        sessionId,
        durableState: durableRun.state,
        reason: 'durable_stop_boundary',
      });
      return null;
    }
    if (!durableRun) {
      durableRun = (
        await this.taskRunEnqueue.enqueue({
          taskId: task.id,
          runId: run.id,
          sessionId: sessionId ?? undefined,
          priority: getTaskPriority(task),
          availableAt: now.getTime(),
          trigger: {
            kind: 'manual',
            key: `recover-orphaned-provider:${run.id}`,
            occurredAt: now.getTime(),
            payload: { reason: 'provider_invocation_missing' },
          },
        })
      ).run;
    } else {
      // Expired starting/running leases are converted to waiting by the durable store; a live
      // owner is left untouched and will either attach or expire naturally.
      await this.durableRuntime.recoverExpired();
    }
    await this.taskService.recordTaskRun(task.id, {
      ...run,
      status: 'running',
      summary: `Task "${task.name || task.id}" is recovering its provider.`,
    });
    await this.taskService.updateTask(task.id, {
      nextRunAt: null,
      status: 'active',
    });
    appendTaskSchedulerDebugLog('task.provider_recovery_queued', {
      taskId: task.id,
      ticketId: task.ticketId,
      name: task.name,
      runId: run.id,
      sessionId,
      durableState: durableRun.state,
    });
    this.requestBackfillTick();
    // Durable maintenance now owns the exact recovered run. Returning a due timestamp here also
    // sends the task through normal time-trigger scheduling in this same tick. For one-time tasks,
    // enqueue deduplication can then resolve to an older completed trigger row instead of the run
    // we just resumed, producing repeated launch records without ever attaching a provider to the
    // recovered session. Keep it out of ordinary scheduling and let the requested backfill claim
    // the durable row by run ID.
    return null;
  }

  private getTaskRunSessionIds(run: TaskRunDetail): string[] {
    const workflowContext = run.actionSnapshot?.workflowContext as WorkflowContext | undefined;
    const runRecord = run as Record<string, unknown>;
    const chatSessionId =
      typeof runRecord.chatSessionId === 'string' && runRecord.chatSessionId.trim()
        ? runRecord.chatSessionId.trim()
        : undefined;
    const durableSessionId =
      typeof runRecord.sessionId === 'string' && runRecord.sessionId.trim()
        ? runRecord.sessionId.trim()
        : undefined;
    const nodeSessionId = this.getTaskRunNodeSessionId(run);
    const candidates = [
      run.id,
      durableSessionId,
      chatSessionId,
      workflowContext?.sessionId,
      nodeSessionId,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    return Array.from(new Set(candidates.map(value => value.trim())));
  }

  private getTaskRunProviderSessionIds(run: TaskRunDetail): string[] {
    const workflowContext = run.actionSnapshot?.workflowContext as WorkflowContext | undefined;
    const runRecord = run as Record<string, unknown>;
    const chatSessionId = coerceNativeSessionId(runRecord.chatSessionId);
    const workflowSessionId = coerceNativeSessionId(workflowContext?.sessionId);
    const nodeSessionId = this.getTaskRunNodeSessionId(run);
    const canonicalCandidates = [chatSessionId, workflowSessionId, nodeSessionId].filter(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    );
    if (canonicalCandidates.length > 0) {
      return Array.from(new Set(canonicalCandidates.map(value => value.trim())));
    }

    // Some legacy runs used the run UUID as the chat session ID. Preserve only those that have
    // an actual session directory. Treating every run UUID as a provider session makes exact
    // continuation clear the wrong pause record while leaving the canonical task session stopped.
    const legacyRunSessionId = coerceNativeSessionId(run.id);
    if (
      legacyRunSessionId &&
      this.getTaskRunSessionPaths(legacyRunSessionId).some(sessionPath =>
        fs.existsSync(sessionPath)
      )
    ) {
      return [legacyRunSessionId];
    }
    return [];
  }

  private getRecentTaskRunSessionActivityMs(run: TaskRunDetail): number {
    const runStartedAtMs = Date.parse(run.startedAt ?? '');
    let latestActivityMs = 0;
    for (const sessionId of this.getTaskRunSessionIds(run)) {
      for (const sessionPath of this.getTaskRunSessionPaths(sessionId)) {
        // Keep this bounded. These files are updated by normal provider/timeline activity;
        // recursively resolving a large session would recreate the I/O problem this guard
        // is intended to prevent.
        for (const activityPath of [
          path.join(sessionPath, 'timeline', 'manifest.json'),
          path.join(sessionPath, '.codex-home', '.codex', 'state_5.sqlite'),
          path.join(sessionPath, '.codex-home', '.codex', 'state_5.sqlite-wal'),
          path.join(sessionPath, 'provider-routing-debug.jsonl'),
          path.join(sessionPath, 'todo-list.json'),
        ]) {
          try {
            const mtimeMs = fs.statSync(activityPath).mtimeMs;
            if (
              Number.isFinite(mtimeMs) &&
              (!Number.isFinite(runStartedAtMs) || mtimeMs >= runStartedAtMs)
            ) {
              latestActivityMs = Math.max(latestActivityMs, mtimeMs);
            }
          } catch {
            // Each activity artifact is optional.
          }
        }
      }
    }
    return latestActivityMs;
  }

  private getTaskRunSessionPaths(sessionId: string): string[] {
    let userDataPath: string;
    try {
      userDataPath = PathManager.getUserDataPath();
    } catch {
      return [];
    }

    const candidates = [path.join(userDataPath, 'sessions', sessionId)];
    try {
      const agentsPath = path.join(userDataPath, 'agents');
      for (const entry of fs.readdirSync(agentsPath, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
          continue;
        }
        candidates.push(path.join(agentsPath, entry.name, 'sessions', sessionId));
      }
    } catch {
      // Legacy agent-scoped sessions are optional; fall back to the canonical path.
    }

    return Array.from(new Set(candidates)).filter(sessionPath => fs.existsSync(sessionPath));
  }

  private readTaskRunUserHandoffState(run: TaskRunDetail): {
    handoff: {
      action: 'respond_to_user' | 'request_clarification';
      timestamp?: string;
      responseIntent?: 'reply';
    } | null;
    latestUserMessageAtMs: number | null;
  } {
    const runStartedAtMs = Date.parse(run.startedAt ?? '');
    let latestUserMessageAtMs: number | null = null;
    const handoffs: Array<{
      action: 'respond_to_user' | 'request_clarification';
      timestamp: string;
      timestampMs: number;
      responseIntent?: 'reply';
    }> = [];
    for (const sessionId of this.getTaskRunSessionIds(run)) {
      for (const sessionPath of this.getTaskRunSessionPaths(sessionId)) {
        // Reused task sessions can contain years of prior turns. Only inspect a bounded recent
        // tail, newest first, and never let a handoff from an older run finalize the current run.
        const entries = readRecentSessionTimelineEntries(sessionPath, {
          limit: 200,
          newestFirst: true,
          roles: ['user', 'assistant', 'tool'],
          // A busy task can emit hundreds of screenshots, waits, and tool updates between asking
          // for clarification and the provider exiting. Count only user turns and terminal
          // handoffs toward this bounded tail; otherwise unrelated tool traffic evicts the
          // clarification marker and durable recovery immediately relaunches the blocked task.
          predicate: event => {
            if (event.role === 'user') return true;
            if (event.role !== 'tool' || event.tool_name !== 'p1_system') return false;
            const args =
              event.arguments && typeof event.arguments === 'object'
                ? (event.arguments as Record<string, unknown>)
                : {};
            return args.action === 'respond_to_user' || args.action === 'request_clarification';
          },
        });
        for (const event of entries) {
          const eventTimestampMs = Date.parse(event.timestamp);
          if (
            event.role === 'user' &&
            Number.isFinite(eventTimestampMs) &&
            (!Number.isFinite(runStartedAtMs) || eventTimestampMs >= runStartedAtMs)
          ) {
            latestUserMessageAtMs = Math.max(latestUserMessageAtMs ?? 0, eventTimestampMs);
            continue;
          }
          if (
            event.role !== 'tool' ||
            event.tool_name !== 'p1_system' ||
            event.is_error === true ||
            event.content === 'PENDING_EXECUTION' ||
            (event.metadata as Record<string, unknown> | undefined)?.waitingForUserResolved === true
          ) {
            continue;
          }
          if (
            !Number.isFinite(eventTimestampMs) ||
            (Number.isFinite(runStartedAtMs) && eventTimestampMs < runStartedAtMs)
          ) {
            continue;
          }
          const args =
            event.arguments && typeof event.arguments === 'object'
              ? (event.arguments as Record<string, unknown>)
              : {};
          const action = typeof args.action === 'string' ? args.action : '';
          if (action === 'respond_to_user' || action === 'request_clarification') {
            handoffs.push({
              action,
              timestamp: event.timestamp,
              timestampMs: eventTimestampMs,
              ...(action === 'respond_to_user' &&
              args.response_intent !== 'complete_task' &&
              args.responseIntent !== 'complete_task'
                ? { responseIntent: 'reply' as const }
                : {}),
            });
          }
        }
      }
    }
    const latestHandoff = handoffs
      .filter(
        handoff => latestUserMessageAtMs === null || handoff.timestampMs >= latestUserMessageAtMs
      )
      .sort((left, right) => right.timestampMs - left.timestampMs)[0];
    return {
      handoff: latestHandoff
        ? {
            action: latestHandoff.action,
            timestamp: latestHandoff.timestamp,
            ...(latestHandoff.responseIntent
              ? { responseIntent: latestHandoff.responseIntent }
              : {}),
          }
        : null,
      latestUserMessageAtMs,
    };
  }

  private readTaskRunUserHandoff(run: TaskRunDetail): {
    action: 'respond_to_user' | 'request_clarification';
    timestamp?: string;
    responseIntent?: 'reply';
  } | null {
    return this.readTaskRunUserHandoffState(run).handoff;
  }

  /**
   * A provider can outlive the Electron generation that launched it. In that case the active
   * generation owns durable recovery but never receives the original provider promise callback.
   * Reconcile the session's persisted terminal handoff before treating a dead child as an
   * interruption; otherwise a completed task is requeued and can repeat work or notifications.
   */
  private async reconcileDurableRunTerminalHandoff(
    run: DurableTaskRun,
    source: string
  ): Promise<boolean> {
    // Only independently reviewed children can complete a controller occurrence.
    if (await this.aideController.read(run.id, run.taskId)) return false;
    if (!run.sessionId) return false;

    const taskProjection = await this.taskService.getTaskForLifecycle(run.taskId).catch(() => null);
    const task =
      taskProjection?.reportHandoffPolicy === 'hourly_persistent_chat'
        ? await this.taskService.getTaskForExecution(run.taskId).catch(() => null)
        : taskProjection;
    const persistedRun = await this.taskService.getTaskRun(run.taskId, run.id).catch(() => null);
    // Chat acceptance can precede the task projection becoming running. A persisted
    // terminal handoff is authoritative for that pending run too; do not relaunch
    // a provider merely because its projection missed the running transition.
    if (
      !task ||
      !persistedRun ||
      (persistedRun.status !== 'running' && persistedRun.status !== 'pending')
    ) {
      return false;
    }

    const handoffState = this.readTaskRunUserHandoffState(persistedRun);
    const handoff = handoffState.handoff;
    const terminalReason = handoff
      ? ({ type: 'handoff', ...handoff } as const)
      : handoffState.latestUserMessageAtMs === null &&
          this.readTaskRunFinalMessageCompletion(persistedRun)
        ? ({ type: 'final_message' } as const)
        : null;
    if (!terminalReason) return false;

    try {
      const handoffResult = await this.recordUserHandoffRunningTaskRun(
        task,
        persistedRun,
        terminalReason,
        new Date()
      );
      if (handoffResult === 'pending') {
        return terminalReason.type === 'final_message' || terminalReason.responseIntent === 'reply';
      }
      if (terminalReason.type === 'handoff' && terminalReason.action === 'request_clarification') {
        // Clarification is an awaiting-user state, not successful completion. Keep the same
        // durable run/session paused so it releases its provider slot exactly once and can be
        // resumed in place when the user replies. Marking this row succeeded made the task-run
        // projection disagree with the durable runtime, which in turn caused maintenance to
        // repeatedly recover the same session, resend clarification notifications, and consume
        // provider quota without advancing any todo.
        const paused =
          run.ownerId === this.leaseOwnerId
            ? await this.durableRuntime.pause(run.id, this.leaseOwnerId)
            : await this.durableRuntime.setState(run.id, 'paused');
        if (!paused) return false;
        await this.durableRuntime.appendEvent({
          runId: run.id,
          type: 'run.paused_for_input',
          idempotencyKey: `${run.id}:paused-for-input:${terminalReason.timestamp ?? 'handoff'}`,
          payload: {
            taskId: run.taskId,
            sessionId: run.sessionId,
            terminalReason: terminalReason.action,
          },
        });
        appendTaskSchedulerDebugLog('durable_runtime.clarification_handoff_paused', {
          source,
          taskId: run.taskId,
          runId: run.id,
          sessionId: run.sessionId,
        });
        return true;
      }
      const finished = await this.durableRuntime.finish({
        runId: run.id,
        ...(run.ownerId === this.leaseOwnerId ? { ownerId: this.leaseOwnerId } : {}),
        state: 'succeeded',
        eventType: 'run.succeeded',
        eventKey: `${run.id}:recovered-terminal-handoff`,
        payload: {
          taskId: run.taskId,
          sessionId: run.sessionId,
          terminalReason:
            terminalReason.type === 'handoff' ? terminalReason.action : terminalReason.type,
        },
      });
      if (!finished) return false;
      appendTaskSchedulerDebugLog('durable_runtime.terminal_handoff_reconciled', {
        source,
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        terminalReason:
          terminalReason.type === 'handoff' ? terminalReason.action : terminalReason.type,
      });
      return true;
    } catch (error) {
      appendTaskSchedulerDebugLog('durable_runtime.terminal_handoff_reconcile_failed', {
        source,
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private readTaskRunTodosResolved(run: TaskRunDetail): boolean {
    for (const sessionId of this.getTaskRunSessionIds(run)) {
      for (const sessionPath of this.getTaskRunSessionPaths(sessionId)) {
        const todoPath = path.join(sessionPath, 'todo-list.json');
        let parsed: { items?: unknown; todos?: unknown } | unknown[];
        try {
          parsed = JSON.parse(fs.readFileSync(todoPath, 'utf8')) as
            | { items?: unknown; todos?: unknown }
            | unknown[];
        } catch {
          continue;
        }
        const items = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed.items)
            ? parsed.items
            : Array.isArray(parsed.todos)
              ? parsed.todos
              : [];
        if (items.length === 0) {
          continue;
        }
        const todoItems = items.filter(item => {
          if (!item || typeof item !== 'object') {
            return false;
          }
          const type = (item as Record<string, unknown>).type;
          return type === undefined || type === 'todo';
        });
        if (todoItems.length === 0) {
          continue;
        }
        const unresolved = todoItems.filter(
          item => !isTodoResolvedForTaskCompletion(item as Record<string, unknown>)
        );
        if (unresolved.length === 0) {
          return true;
        }
      }
    }
    return false;
  }

  private readTaskRunFinalMessageCompletion(run: TaskRunDetail): boolean {
    const actionSnapshot = isRecord(run.actionSnapshot) ? run.actionSnapshot : null;
    const workflowContext = isRecord(actionSnapshot?.workflowContext)
      ? actionSnapshot.workflowContext
      : null;
    const nodes = isRecord(workflowContext?.nodes) ? workflowContext.nodes : null;
    const results = isRecord(workflowContext?.results) ? workflowContext.results : null;
    const candidates = [
      ...(nodes ? Object.values(nodes).map(node => (isRecord(node) ? node.result : null)) : []),
      ...(results ? Object.values(results) : []),
    ];
    return candidates.some(result => {
      if (!isRecord(result)) {
        return false;
      }
      const rawMeta = result['_meta'];
      const meta = isRecord(rawMeta) ? rawMeta : null;
      if (!meta) {
        return false;
      }
      // Waiting for any assistant message proves transport completion, not task success. Only
      // the canonical respond_to_user handoff may complete a task from tool-result metadata;
      // blocked/error prose from an ordinary assistant message remains non-terminal evidence.
      return isCanonicalTaskFinalMessageMetadata(meta);
    });
  }

  private reconcileLateChatHandoff(run: TaskRunDetail, action: string): TaskRunDetail {
    const actionSnapshot = isRecord(run.actionSnapshot) ? run.actionSnapshot : null;
    const workflowContext = isRecord(actionSnapshot?.workflowContext)
      ? actionSnapshot.workflowContext
      : null;
    const nodes = isRecord(workflowContext?.nodes) ? workflowContext.nodes : null;
    if (!actionSnapshot || !workflowContext || !nodes) {
      return run;
    }

    let changed = false;
    const reconciledNodes = Object.fromEntries(
      Object.entries(nodes).map(([nodeId, rawNode]) => {
        if (!isRecord(rawNode)) {
          return [nodeId, rawNode];
        }
        const metadata = isRecord(rawNode.metadata) ? rawNode.metadata : null;
        const result = isRecord(rawNode.result) ? rawNode.result : null;
        const resultMeta = isRecord(result?.['_meta']) ? result['_meta'] : null;
        const repairsTimedOutNode =
          rawNode.status === 'failed' && metadata?.chatAwaitFinalMessageTimedOut === true;
        const recordsQueuedTerminalHandoff =
          action === 'respond_to_user' &&
          rawNode.status === 'succeeded' &&
          resultMeta?.queued === true &&
          resultMeta?.lateTerminalHandoffAction !== action;
        if (!repairsTimedOutNode && !recordsQueuedTerminalHandoff) {
          return [nodeId, rawNode];
        }
        changed = true;
        return [
          nodeId,
          {
            ...rawNode,
            ...(repairsTimedOutNode ? { status: 'succeeded' } : {}),
            metadata: {
              ...metadata,
              ...(repairsTimedOutNode ? { chatAwaitFinalMessageTimedOut: false } : {}),
              lateTerminalHandoffAction: action,
            },
            ...(result
              ? {
                  result: {
                    ...result,
                    ...(repairsTimedOutNode ? { isError: false } : {}),
                    ...(resultMeta
                      ? {
                          _meta: {
                            ...resultMeta,
                            ...(repairsTimedOutNode ? { awaitFinalMessageTimedOut: false } : {}),
                            lateTerminalHandoffAction: action,
                          },
                        }
                      : {}),
                  },
                }
              : {}),
          },
        ];
      })
    );
    if (!changed) {
      return run;
    }
    return {
      ...run,
      actionSnapshot: {
        ...actionSnapshot,
        workflowContext: {
          ...workflowContext,
          nodes: reconciledNodes,
        },
      },
    };
  }

  private async recordUserHandoffRunningTaskRun(
    task: Task,
    run: TaskRunDetail,
    terminalReason:
      | {
          type: 'handoff';
          action: 'respond_to_user' | 'request_clarification';
          timestamp?: string;
          responseIntent?: 'reply';
        }
      | { type: 'final_message' },
    now: Date
  ): Promise<'completed' | 'paused' | 'pending'> {
    const reconciledRun = this.reconcileLateChatHandoff(
      run,
      terminalReason.type === 'handoff' ? terminalReason.action : 'final_message'
    );
    const finishedAt =
      terminalReason.type === 'handoff' && terminalReason.timestamp
        ? terminalReason.timestamp
        : now.toISOString();
    try {
      if (terminalReason.type === 'handoff' && terminalReason.action === 'request_clarification') {
        const { finishedAt: _discardedFinishedAt, ...waitingRun } = reconciledRun;
        await this.taskService.recordTaskRun(task.id, {
          ...waitingRun,
          status: 'running',
          summary: `Task "${task.name || task.id}" is awaiting user clarification.`,
        });
        await this.taskService.updateTask(task.id, {
          nextRunAt: null,
          status: 'paused',
        });
        return 'paused';
      }
      const timeTrigger = getTimeTrigger(task.trigger);
      const recurringReportHandoff =
        Boolean(task.chatSessionId) &&
        isSupportedPersistentReportTrigger(timeTrigger) &&
        task.reportHandoffPolicy === 'hourly_persistent_chat' &&
        task.chatSessionId === reconciledRun.chatSessionId;
      if (
        !recurringReportHandoff &&
        !(await this.aideController.isLeaf(task)) &&
        !(task.status === 'completed' && task.resolution === 'completed') &&
        (terminalReason.type === 'final_message' ||
          (terminalReason.type === 'handoff' && terminalReason.responseIntent === 'reply'))
      ) {
        const durableRun = await this.durableRuntime.get(reconciledRun.id);
        if (!durableRun) {
          throw new Error(
            `Cannot await reply for task run ${reconciledRun.id}: durable run is missing.`
          );
        }
        if (durableRun.state !== 'paused') {
          const paused =
            durableRun.ownerId === this.leaseOwnerId
              ? await this.durableRuntime.pause(durableRun.id, this.leaseOwnerId)
              : await this.durableRuntime.setState(durableRun.id, 'paused');
          if (!paused) {
            throw new Error(`Cannot await reply for task run ${reconciledRun.id}: pause failed.`);
          }
          await this.durableRuntime.appendEvent({
            runId: durableRun.id,
            type: 'run.paused_for_input',
            idempotencyKey: `${durableRun.id}:paused-for-reply:${terminalReason.type === 'handoff' ? (terminalReason.timestamp ?? 'handoff') : 'final-message'}`,
            payload: {
              taskId: task.id,
              sessionId: durableRun.sessionId,
              terminalReason: 'reply',
            },
          });
        }
        const { finishedAt: _discardedFinishedAt, ...runningRun } = reconciledRun;
        await this.taskService.recordTaskRun(task.id, {
          ...runningRun,
          status: 'running',
          summary: `Task "${task.name || task.id}" replied without completing the task.`,
        });
        return 'pending';
      }
      await this.taskService.recordTaskRun(task.id, {
        ...reconciledRun,
        status: 'succeeded',
        finishedAt,
        summary:
          terminalReason.type === 'final_message'
            ? `Task "${task.name || task.id}" received a final assistant response.`
            : terminalReason.action === 'respond_to_user'
              ? `Task "${task.name || task.id}" reached respond_to_user.`
              : `Task "${task.name || task.id}" requested clarification.`,
      });
      const recurring = timeTrigger && timeTrigger.frequency !== 'once';
      const retainsEmailTrigger = getEmailTriggers(task.trigger).length > 0;
      const next = recurring ? computeNextRunAt(timeTrigger, now) : null;
      await this.taskService.updateTask(task.id, {
        nextRunAt: next?.toISOString() ?? null,
        status: recurring || retainsEmailTrigger ? 'active' : 'completed',
      });
      return 'completed';
    } finally {
      // The provider exits naturally after its terminal handoff. Never kill Codex from scheduler
      // bookkeeping; that races final persistence and supervised generation adoption.
    }
  }

  private async recordRunningTaskProgress(
    task: Task,
    context: WorkflowContext,
    summary = `Task "${task.name || task.id}" is running.`
  ): Promise<void> {
    try {
      await this.taskService.recordTaskRun(task.id, {
        id: context.runId,
        status: 'running',
        chatSessionId: context.sessionId,
        startedAt: context.triggeredAt,
        summary,
        triggerSnapshot: {
          triggerSource: context.triggerSource,
          triggers: context.trigger,
          scheduledNextRun: task.nextRunAt ?? null,
          event: context.event ?? null,
        },
        actionSnapshot: {
          workflowContext: cloneContext(context) as unknown as WorkflowContext,
        },
        logs: [...context.logs],
      });
    } catch (error) {
      console.warn('⚠️ [TaskScheduler] Failed to persist running task progress:', error);
    }
  }

  private async ensureNextRun(task: Task, now: Date): Promise<Date | null> {
    const aide = await this.aideController.active(task.id);
    if (aide && !aide.terminal) return null;
    const timeTrigger = getTimeTrigger(task.trigger);
    if (!timeTrigger) {
      if (task.nextRunAt) {
        await this.taskService.updateTask(task.id, { nextRunAt: null });
      }
      return null;
    }

    if (timeTrigger.frequency === 'once' && !task.lastRunAt) {
      const pending = task.nextRunAt ? new Date(task.nextRunAt) : null;
      if (pending && Number.isFinite(pending.getTime())) {
        return pending;
      }
      const earliest = computeEarliestTriggerTime(timeTrigger);
      if (!earliest || earliest <= now) {
        await this.taskService.updateTask(task.id, { nextRunAt: now.toISOString() });
        return now;
      }
    }

    if (timeTrigger.frequency === 'once' && task.lastRunAt) {
      if (this.durableRecoveryTaskIds.has(task.id)) {
        return null;
      }
      const inspectionFingerprint = [
        task.lastRunAt,
        task.updatedAt,
        task.nextRunAt,
        task.status,
      ].join('|');
      const cacheInspection = !task.nextRunAt;
      const runningInspectionFingerprint = `${inspectionFingerprint}|running|${Math.floor(
        now.getTime() / RUNNING_ONE_TIME_TASK_RECONCILE_INTERVAL_MS
      )}`;
      const cachedInspectionFingerprint = this.inspectedOneTimeTaskRunFingerprints.get(task.id);
      if (
        cacheInspection &&
        (cachedInspectionFingerprint === inspectionFingerprint ||
          cachedInspectionFingerprint === runningInspectionFingerprint)
      ) {
        return null;
      }

      const latestRun = await this.getLatestTaskRun(task.id);
      if (cacheInspection) {
        // Finished runs remain cached for the persisted task revision. Running runs get one
        // bounded lifecycle audit per interval so a provider exit can finalize the durable run
        // without re-reading every historical run on every scheduler tick.
        this.inspectedOneTimeTaskRunFingerprints.set(
          task.id,
          latestRun?.status === 'running' ? runningInspectionFingerprint : inspectionFingerprint
        );
      }
      try {
        const latestRunStatus = latestRun?.status ?? null;
        if (latestRun && latestRunStatus === 'running') {
          const durableRun = await this.durableRuntime.get(latestRun.id).catch(() => null);
          if (
            await this.preserveDurableProviderRecovery(
              task,
              latestRun,
              durableRun,
              'running_projection'
            )
          ) {
            return null;
          }
          const handoff = this.readTaskRunUserHandoff(latestRun);
          if (handoff) {
            await this.recordUserHandoffRunningTaskRun(
              task,
              latestRun,
              { type: 'handoff', ...handoff },
              now
            );
            return null;
          }
          if (this.readTaskRunFinalMessageCompletion(latestRun)) {
            await this.recordUserHandoffRunningTaskRun(
              task,
              latestRun,
              { type: 'final_message' },
              now
            );
            return null;
          }
          const runStartedAtMs = Date.parse(latestRun.startedAt ?? '');
          if (await this.isTaskRunProviderActive(latestRun)) {
            // A live provider is authoritative. Quiet session artifacts are not evidence that
            // the provider is orphaned: it may be reasoning, running a long tool, or waiting for
            // approval. Only the dead-provider branch below may schedule recovery.
            await this.taskService.updateTask(task.id, { nextRunAt: null, status: 'active' });
            return null;
          }
          if (
            Number.isFinite(runStartedAtMs) &&
            now.getTime() - runStartedAtMs < DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS
          ) {
            appendTaskSchedulerDebugLog('task.provider_startup_grace', {
              taskId: task.id,
              ticketId: task.ticketId,
              runId: latestRun.id,
              ageMs: Math.max(0, now.getTime() - runStartedAtMs),
            });
            return null;
          }
          const latestSessionActivityMs = this.getRecentTaskRunSessionActivityMs(latestRun);
          if (
            latestSessionActivityMs > 0 &&
            now.getTime() - latestSessionActivityMs < DEFAULT_TASK_PROVIDER_RESTART_GRACE_MS
          ) {
            appendTaskSchedulerDebugLog('task.provider_restart_grace', {
              taskId: task.id,
              ticketId: task.ticketId,
              runId: latestRun.id,
              activityAgeMs: Math.max(0, now.getTime() - latestSessionActivityMs),
            });
            return null;
          }
          return this.recordOrphanedRunningTaskRun(task, latestRun, now);
        }
        if (
          latestRun &&
          latestRunStatus === 'failed' &&
          (await this.isTaskRunProviderActive(latestRun))
        ) {
          const { finishedAt: _finishedAt, errorDetails: _errorDetails, ...resumedRun } = latestRun;
          await this.taskService.recordTaskRun(task.id, {
            ...resumedRun,
            status: 'running',
            summary: `Task "${task.name || task.id}" resumed provider execution.`,
          });
          await this.taskService.updateTask(task.id, { nextRunAt: null, status: 'active' });
          appendTaskSchedulerDebugLog('task.provider_resume_restored', {
            taskId: task.id,
            ticketId: task.ticketId,
            runId: latestRun.id,
          });
          return null;
        }
        if (
          latestRun &&
          latestRunStatus === 'succeeded' &&
          (await this.isTaskRunProviderActive(latestRun)) &&
          !this.readTaskRunUserHandoff(latestRun) &&
          !this.readTaskRunFinalMessageCompletion(latestRun)
        ) {
          const { finishedAt: _finishedAt, ...resumedRun } = latestRun;
          await this.taskService.recordTaskRun(task.id, {
            ...resumedRun,
            status: 'running',
            summary: `Task "${task.name || task.id}" is awaiting its live provider's terminal response.`,
          });
          await this.taskService.updateTask(task.id, { nextRunAt: null, status: 'active' });
          appendTaskSchedulerDebugLog('task.provider_completion_reopened', {
            taskId: task.id,
            ticketId: task.ticketId,
            runId: latestRun.id,
          });
          return null;
        }
        if (
          latestRun &&
          latestRunStatus === 'failed' &&
          this.isRuntimeInterruptionFailure(latestRun)
        ) {
          const durableRun = await this.durableRuntime.get(latestRun.id).catch(() => null);
          if (
            await this.preserveDurableProviderRecovery(
              task,
              latestRun,
              durableRun,
              'failed_projection'
            )
          ) {
            return null;
          }
          // Runtime interruption retries are recovery state, not ordinary schedule catch-up.
          // Preserve them even when a one-time trigger did not opt into runOnNextAvailability:
          // otherwise a retry that becomes overdue while all slots are occupied is cleared by
          // computeNextRunAt() and the task remains "active" forever with nextRunAt=null.
          const retryHold = await this.shouldHoldAutomaticTaskRetry(task, latestRun);
          if (retryHold.hold) {
            await this.taskService.updateTask(task.id, {
              nextRunAt: null,
              status: 'paused',
            });
            appendTaskSchedulerDebugLog('task.retry.held', {
              taskId: task.id,
              ticketId: task.ticketId,
              name: task.name,
              reason: retryHold.reason ?? 'runtime_interruption_latest_failed_run',
            });
            return null;
          }
          const existingRetryAt = task.nextRunAt ? new Date(task.nextRunAt) : null;
          if (existingRetryAt && Number.isFinite(existingRetryAt.getTime())) {
            if (existingRetryAt.getTime() > now.getTime()) {
              return existingRetryAt;
            }
            return now;
          }
          const retryAt = new Date(now.getTime() + DEFAULT_TASK_FAILURE_RETRY_DELAY_MS);
          await this.taskService.updateTask(task.id, {
            nextRunAt: retryAt.toISOString(),
            status: 'active',
          });
          appendTaskSchedulerDebugLog('task.retry.scheduled', {
            taskId: task.id,
            ticketId: task.ticketId,
            name: task.name,
            reason: 'runtime_interruption_latest_failed_run',
            latestRunId: latestRun.id,
            nextRunAt: retryAt.toISOString(),
          });
          return retryAt;
        }
        if (latestRunStatus !== 'failed') {
          if (task.nextRunAt || latestRunStatus === 'cancelled') {
            await this.taskService.updateTask(task.id, {
              nextRunAt: null,
              ...(latestRunStatus === 'cancelled' ? { status: 'paused' as const } : {}),
            });
          }
          return null;
        }
        if (latestRun && timeTrigger.runOnNextAvailability === true) {
          const retryHold = await this.shouldHoldAutomaticTaskRetry(task, latestRun);
          if (retryHold.hold) {
            await this.taskService.updateTask(task.id, { nextRunAt: null, status: 'paused' });
            appendTaskSchedulerDebugLog('task.retry.held', {
              taskId: task.id,
              ticketId: task.ticketId,
              name: task.name,
              reason: retryHold.reason ?? 'failed_latest_run',
            });
            return null;
          }
        }
      } catch (error) {
        if (cacheInspection) {
          this.inspectedOneTimeTaskRunFingerprints.delete(task.id);
        }
        throw error;
      }
    }

    const existing = task.nextRunAt ? new Date(task.nextRunAt) : null;
    if (existing && Number.isFinite(existing.getTime())) {
      if (
        existing <= now &&
        timeTrigger.runOnNextAvailability !== true &&
        task.reportHandoffPolicy !== 'hourly_persistent_chat'
      ) {
        const next = computeNextRunAt(timeTrigger, now);
        const nextRunAt = next ? next.toISOString() : null;
        if ((task.nextRunAt ?? null) !== nextRunAt) {
          await this.taskService.updateTask(task.id, { nextRunAt });
        }
        return next;
      }

      // Preserve an already-scheduled run even when it's slightly overdue when
      // the task is allowed to catch up on the next available laptop wake.
      return existing;
    }

    if (timeTrigger.frequency === 'once' && timeTrigger.runOnNextAvailability === true) {
      const earliest = computeEarliestTriggerTime(timeTrigger);
      if (!earliest || earliest <= now) {
        await this.taskService.updateTask(task.id, { nextRunAt: now.toISOString() });
        return now;
      }
    }

    const next = computeNextRunAt(timeTrigger, now);
    const nextRunAt = next ? next.toISOString() : null;
    if ((task.nextRunAt ?? null) !== nextRunAt) {
      await this.taskService.updateTask(task.id, { nextRunAt });
    }
    return next;
  }

  private async executeTask(
    task: Task,
    workflowContext: WorkflowContext,
    startedAt: Date,
    options?: {
      triggerSource?: WorkflowContext['triggerSource'];
      triggerEvent?: WebhookEvent;
      runtime?: TaskExecutionRuntimeOptions;
    }
  ): Promise<'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'> {
    const triggerSource = workflowContext.triggerSource;
    let runStatus: TaskRunDetail['status'] = 'succeeded';
    let failureReason: string | null = null;
    const toolNode = task.sequence.tool as TaskActionNode;
    const toolNodeArgs = isRecord(toolNode.config.arguments) ? toolNode.config.arguments : {};
    const scheduledToolId =
      toolNode.config.toolId === 'p1_system_chat' ? TOOL_IDS.chat : toolNode.config.toolId;
    const isChatSendMessageTask =
      toolNode.type === 'call-tool' &&
      scheduledToolId === TOOL_IDS.chat &&
      typeof toolNodeArgs.action === 'string' &&
      toolNodeArgs.action.trim().toLowerCase() === 'send_message';
    // The executable sequence is authoritative. A report's display description may
    // contain a historical checkpoint and must not replace its current entry prompt.
    const entryNode = toolNode;
    // executeToolNode canonicalizes every task chat to durable queued ownership, including legacy
    // records that still advertise await_final_message. Treat all chat launches consistently here
    // so the run remains active until reconciliation sees a terminal handoff.
    const isAsyncChatLaunchTask = isChatSendMessageTask;
    if (isChatSendMessageTask && isPlaceholderTaskPrompt(entryNode.config.arguments?.message)) {
      throw new Error(
        `Task "${task.name || task.id}" has no concrete chat prompt. Edit the task description/sequence before running it.`
      );
    }

    try {
      const result = await this.executeNode(task, entryNode, workflowContext);
      if (result.status === 'failed') {
        runStatus = 'failed';
        failureReason = result.error?.message ?? `Tool ${toolNode.id} failed`;
      }
    } catch (error) {
      if (error instanceof TaskCancelledError) {
        runStatus = 'cancelled';
        failureReason = 'Cancelled by user';
        this.appendLog(workflowContext, 'warn', failureReason);
      } else {
        runStatus = 'failed';
        failureReason = error instanceof Error ? error.message : 'Task execution failed';
      }
    }

    const finishedAt = new Date();
    const executedCount = Object.keys(workflowContext.nodes).length;

    const triggerSnapshot = {
      triggerSource,
      triggers: task.trigger,
      scheduledNextRun: task.nextRunAt ?? null,
      event: options?.triggerEvent ?? null,
    };

    const actionSnapshot = {
      workflowContext,
    };
    const provisionalRun = {
      id: workflowContext.runId,
      taskId: task.id,
      status: 'running',
      chatSessionId: workflowContext.sessionId,
      startedAt: startedAt.toISOString(),
      actionSnapshot,
    } as TaskRunDetail;
    // Releasing/pausing is a durable lifecycle boundary. A late chat return (including
    // an await timeout) must not reactivate the task projection or finalize the paused run.
    if ((await this.durableRuntime.get(workflowContext.runId))?.state === 'paused') {
      return 'running';
    }
    const chatFinalMessageWaitTimedOut =
      runStatus === 'failed' &&
      isChatSendMessageTask &&
      typeof failureReason === 'string' &&
      /^Timed out waiting for final message in session /.test(failureReason);
    // Resolve provider ownership before considering todo-only completion. A provider can finish
    // its last todo while it is still composing the terminal response. Marking the task complete
    // at that instant leaves visible background execution attached to a completed task and keeps
    // its retired runtime generation alive without an auditable task owner.
    const recentProviderSessionActivityMs = this.getRecentTaskRunSessionActivityMs(provisionalRun);
    const providerSessionRecentlyActive =
      recentProviderSessionActivityMs > 0 &&
      finishedAt.getTime() - recentProviderSessionActivityMs <
        DEFAULT_TASK_PROVIDER_RESTART_GRACE_MS;
    const providerStillActive =
      (runStatus === 'failed' || (runStatus === 'succeeded' && isChatSendMessageTask)) &&
      ((await this.isTaskRunProviderActive(provisionalRun)) || providerSessionRecentlyActive);

    // Runtime task overrides may ask p1_chat to await the final assistant response even when the
    // stored task sequence omits await_final_message and therefore looks asynchronous. Canonical
    // handoff metadata is stronger evidence than the pre-execution configuration: finalize it
    // before preserving a queued chat as running. A truly asynchronous launch has no such
    // metadata and continues through queuedChatAwaitingAssistant below.
    if (runStatus === 'succeeded' && isChatSendMessageTask) {
      const handoff = this.readTaskRunUserHandoff(provisionalRun);
      if (handoff) {
        const disposition = await this.recordUserHandoffRunningTaskRun(
          task,
          provisionalRun,
          { type: 'handoff', ...handoff },
          finishedAt
        );
        // recordUserHandoffRunningTaskRun closes this exact provider turn and terminates its PID.
        // Finish the matching durable row too; returning "running" leaves a dead PID attached to
        // an active runtime row until lease recovery converts it into a misleading waiting run.
        return disposition === 'pending' ? 'running' : 'succeeded';
      }
      if (this.readTaskRunFinalMessageCompletion(provisionalRun)) {
        await this.recordUserHandoffRunningTaskRun(
          task,
          provisionalRun,
          { type: 'final_message' },
          finishedAt
        );
        return 'succeeded';
      }
    }

    // An await timeout is only an observation timeout. In particular, the chat tool reports
    // unresolved todos while the provider continues working in the same native session. During a
    // generation promotion the old scheduler can receive that result just before it drains. Do
    // not finalize the durable run as failed while the provider is still alive: the replacement
    // generation uses that running record to reattach lifecycle ownership without launching a
    // duplicate recovery session.
    const queuedChatAwaitingAssistant = runStatus === 'succeeded' && isAsyncChatLaunchTask;

    if (providerStillActive || queuedChatAwaitingAssistant) {
      const durableRun = await this.durableRuntime.get(workflowContext.runId);
      const assistantExecutionConfirmed =
        durableRun?.state === 'running' &&
        typeof durableRun.providerPid === 'number' &&
        durableRun.providerPid > 0 &&
        (await this.isTaskRunProviderActive(provisionalRun));
      const preservedStatus =
        queuedChatAwaitingAssistant && !assistantExecutionConfirmed ? 'pending' : 'running';
      try {
        await this.taskService.recordTaskRun(task.id, {
          id: workflowContext.runId,
          status: preservedStatus,
          chatSessionId: workflowContext.sessionId,
          startedAt: startedAt.toISOString(),
          summary: chatFinalMessageWaitTimedOut
            ? `Task "${task.name || task.id}" is still running after the final-message wait timed out.`
            : preservedStatus === 'pending'
              ? `Task "${task.name || task.id}" queued its chat and is awaiting assistant execution.`
              : `Task "${task.name || task.id}" is still running in Codex.`,
          triggerSnapshot,
          actionSnapshot,
          logs: workflowContext.logs,
        });
        const reportTrigger = getTimeTrigger(task.trigger);
        const pendingReportNextRunAt =
          task.reportHandoffPolicy === 'hourly_persistent_chat' &&
          reportTrigger !== null &&
          isSupportedPersistentReportTrigger(reportTrigger)
            ? (computeNextRunAt(reportTrigger, finishedAt)?.toISOString() ?? null)
            : null;
        await this.taskService.updateTask(task.id, {
          nextRunAt: pendingReportNextRunAt,
          status: 'active',
        });
      } catch (error) {
        console.error('❌ [TaskScheduler] Failed to preserve active task run:', error);
      }
      return preservedStatus;
    }

    if (runStatus === 'succeeded' && isChatSendMessageTask && !isAsyncChatLaunchTask) {
      runStatus = 'failed';
      failureReason =
        'Task chat session ended before reaching respond_to_user, request_clarification, or resolving all todos.';
    }

    const summary =
      runStatus === 'succeeded'
        ? `Executed ${executedCount} workflow node${executedCount === 1 ? '' : 's'} successfully.`
        : runStatus === 'cancelled'
          ? `Workflow cancelled after ${executedCount} node${executedCount === 1 ? '' : 's'}.`
          : `Workflow stopped after ${executedCount} node${executedCount === 1 ? '' : 's'} due to error: ${failureReason}`;

    try {
      await this.taskService.recordTaskRun(task.id, {
        id: workflowContext.runId,
        status: runStatus,
        chatSessionId: workflowContext.sessionId,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        summary,
        errorDetails: failureReason ?? undefined,
        triggerSnapshot,
        actionSnapshot,
        logs: workflowContext.logs,
      });
    } catch (error) {
      console.error('❌ [TaskScheduler] Failed to record task run:', error);
    }

    const recordedRun: TaskRunDetail = {
      id: workflowContext.runId,
      taskId: task.id,
      status: runStatus,
      chatSessionId: workflowContext.sessionId,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      summary,
      errorDetails: failureReason ?? undefined,
      triggerSnapshot,
      actionSnapshot,
      logs: workflowContext.logs,
    };

    const timeTrigger = getTimeTrigger(task.trigger);
    const shouldRetryFailedOnceTask =
      runStatus === 'failed' &&
      timeTrigger?.frequency === 'once' &&
      timeTrigger.runOnNextAvailability === true;
    const retryHold = shouldRetryFailedOnceTask
      ? await this.shouldHoldAutomaticTaskRetry(task, recordedRun)
      : { hold: false as const };
    const next = shouldRetryFailedOnceTask
      ? retryHold.hold
        ? null
        : new Date(Date.now() + DEFAULT_TASK_FAILURE_RETRY_DELAY_MS)
      : timeTrigger
        ? computeNextRunAt(timeTrigger, runStatus === 'succeeded' ? finishedAt : new Date())
        : null;
    try {
      await this.taskService.updateTask(task.id, {
        nextRunAt: next ? next.toISOString() : null,
        ...(runStatus === 'succeeded' && !isAsyncChatLaunchTask
          ? {
              status:
                getEmailTriggers(task.trigger).length > 0 ||
                (timeTrigger && timeTrigger.frequency !== 'once')
                  ? ('active' as const)
                  : ('completed' as const),
            }
          : {}),
        ...(runStatus === 'failed' && next ? { status: 'active' as const } : {}),
        ...(runStatus === 'failed' && !next ? { status: 'paused' as const } : {}),
        ...(runStatus === 'cancelled' ? { status: 'paused' as const } : {}),
      });
      if (runStatus === 'failed') {
        appendTaskSchedulerDebugLog(retryHold.hold ? 'task.retry.held' : 'task.retry.scheduled', {
          taskId: task.id,
          ticketId: task.ticketId,
          name: task.name,
          reason: retryHold.reason ?? failureReason ?? 'failed_run',
          ...(next ? { nextRunAt: next.toISOString() } : {}),
        });
      }
    } catch (error) {
      console.error('⚠️ [TaskScheduler] Failed to update nextRunAt:', error);
    }

    return runStatus;
  }

  private async executeNode(
    task: Task,
    node: TaskActionNode,
    context: WorkflowContext
  ): Promise<NodeExecutionResult> {
    this.ensureNotCancelled(task.id);
    const startedAt = new Date().toISOString();
    context.nodes[node.id] = {
      id: node.id,
      type: node.type,
      startedAt,
      status: 'pending',
    };
    const nodeLabel = node.type === 'call-tool' ? `tool ${node.config.toolId}` : `node ${node.id}`;
    await this.recordRunningTaskProgress(
      task,
      context,
      `Task "${task.name || task.id}" started ${nodeLabel}.`
    );

    try {
      return await this.executeToolNode(task, node, context);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.appendLog(context, 'error', `Node ${node.id} failed: ${err.message}`);
      context.nodes[node.id] = {
        ...context.nodes[node.id],
        finishedAt: new Date().toISOString(),
        status: 'failed',
        error: err.message,
      };
      return { status: 'failed', error: err };
    }
  }

  private async executeToolNode(
    task: Task,
    node: Extract<TaskActionNode, { type: 'call-tool' }>,
    context: WorkflowContext
  ): Promise<NodeExecutionResult> {
    const startedAt = new Date();
    this.ensureNotCancelled(task.id);
    const taskExecution = mergeTaskExecutionMetadata(
      getTaskExecutionMetadata(node),
      context.runtime?.taskExecution
    );
    const baseMetadata: Record<string, unknown> = {
      stopOnError: node.config.stopOnError ?? false,
      [TASK_EXECUTION_METADATA_KEY]: taskExecution,
    };
    this.appendLog(context, 'info', `Executing tool ${node.config.toolId}`, {
      [TASK_EXECUTION_METADATA_KEY]: taskExecution,
    });
    const resolvedArgs = resolveToolArguments(node.config.arguments ?? {}, context);
    const resolvedTaskArgs = isRecord(resolvedArgs) ? { ...resolvedArgs } : {};
    const toolArgs = { ...resolvedTaskArgs };
    if (isRecord(context.runtime?.toolArguments)) {
      Object.assign(toolArgs, context.runtime.toolArguments);
    }
    const configuredTaskEmployeeId = getConfiguredTaskEmployeeId(task);
    if (!configuredTaskEmployeeId || configuredTaskEmployeeId === 'root-agent')
      throw new TaskAgentUnavailableError(task.id, configuredTaskEmployeeId || 'unassigned');
    const scheduledToolId =
      node.config.toolId === 'p1_system_chat' ? TOOL_IDS.chat : node.config.toolId;
    const isNativeOpenUrl = scheduledToolId === NATIVE_BROWSER_OPEN_URL_TOOL_ID;
    const action = typeof toolArgs.action === 'string' ? toolArgs.action.trim().toLowerCase() : '';
    const isChatSendMessage = scheduledToolId === TOOL_IDS.chat && action === 'send_message';
    const maintenanceDispatch = isDeviceMaintenanceTask(task);
    let maintenanceCanonicalTask: Task | null = null;
    let maintenanceOwner: Awaited<ReturnType<typeof resolveDeviceMaintenanceOwner>> | null = null;
    if (maintenanceDispatch) {
      const deviceId =
        resolveNotificationRemoteDeviceId() ??
        coerceOptionalString(
          await container.resolve(SystemSettingsService).getSetting<string>('remoteAccessDeviceId')
        );
      if (!deviceId || !isChatSendMessage)
        throw new Error('Maintenance chat dispatch identity unavailable');
      maintenanceOwner = await resolveDeviceMaintenanceOwner(
        container.resolve(FileStorageManager),
        deviceId
      );
      maintenanceCanonicalTask = await this.taskService.getTaskForExecution(task.id);
      if (
        !maintenanceCanonicalTask ||
        maintenanceCanonicalTask.id !== task.id ||
        node.config.employeeId !== maintenanceOwner.employeeId
      ) {
        throw new Error('Maintenance canonical task or node owner unavailable');
      }
      for (const argumentsSource of [resolvedTaskArgs, context.runtime?.toolArguments, toolArgs]) {
        if (isRecord(argumentsSource))
          assertMaintenanceChatArguments(
            maintenanceCanonicalTask,
            maintenanceOwner,
            context.sessionId,
            argumentsSource
          );
      }
      const runtimeSessionId = context.runtime?.toolExecutionContext?.sessionId;
      if (runtimeSessionId !== undefined && runtimeSessionId !== context.sessionId) {
        throw new Error('Maintenance runtime target conflicts with its canonical chat');
      }
      const evidence = readPersistedChatDispatchEvidence(
        maintenanceOwner.employeeId,
        context.sessionId
      );
      if (
        !evidence.sessionPresent ||
        evidence.taskId !== task.id ||
        (await this.isTaskSessionShared(task.id, context.sessionId))
      ) {
        throw new Error('Maintenance canonical chat ownership unavailable');
      }
    }
    if (isChatSendMessage && task.complexity !== undefined) {
      // Only explicit task complexity overrides session or code-owned agent defaults.
      // Provider translation remains in the shared chat/provider path.
      toolArgs.reasoning_effort = task.complexity;
    }
    const configuredCreateSessionId =
      coerceOptionalString(resolvedTaskArgs.createSessionId) ??
      coerceOptionalString(resolvedTaskArgs.create_session_id);
    const configuredExistingSessionId =
      coerceOptionalString(resolvedTaskArgs.sessionId) ??
      coerceOptionalString(resolvedTaskArgs.session_id);
    // A task-bound config shell preserves its preallocated ID, but only timeline history can
    // turn a generated create request into an existing-session resume (the same ChatTool rule).
    const configuredCreateSessionExists = Boolean(
      isChatSendMessage &&
      configuredCreateSessionId &&
      configuredCreateSessionId === context.sessionId &&
      configuredTaskEmployeeId &&
      readPersistedChatDispatchEvidence(configuredTaskEmployeeId, configuredCreateSessionId)
        .hasConversationHistory
    );
    if (configuredCreateSessionExists && configuredCreateSessionId) {
      delete toolArgs.createSessionId;
      delete toolArgs.create_session_id;
      delete toolArgs.sessionId;
      toolArgs.session_id = configuredCreateSessionId;
      toolArgs.resume_inactive_session = true;
    } else if (isChatSendMessage && configuredCreateSessionId && !configuredExistingSessionId) {
      delete toolArgs.sessionId;
      delete toolArgs.session_id;
    }
    if (configuredTaskEmployeeId) {
      if (isChatSendMessage) {
        (toolArgs as Partial<SendMessageInput>).employee_id = configuredTaskEmployeeId;
        delete (toolArgs as Record<string, unknown>).employeeId;
      } else {
        toolArgs.employeeId = configuredTaskEmployeeId;
        delete toolArgs.employee_id;
      }
    } else {
      delete toolArgs.employeeId;
      delete toolArgs.employee_id;
    }
    const slackInbound = context.event
      ? this.slackRelayService.parseInboundMessage(context.event)
      : null;
    const emailInbound = context.event
      ? this.emailRelayService.parseInboundMessage(context.event)
      : null;
    const emailReplyMailbox = emailInbound
      ? getEmailReplyMailboxForInbound(this.emailRelayService, context.trigger, emailInbound)
      : null;
    const mappedSlackSessionId = slackInbound
      ? this.slackRelayService.resolveSessionForInbound(slackInbound)
      : null;
    const mappedEmailSessionId = emailInbound
      ? await this.emailRelayService.resolveSessionForInbound(emailInbound)
      : null;
    const runtimeExecutionContext = context.runtime?.toolExecutionContext ?? {};
    const runtimeExistingSessionId = coerceOptionalString(runtimeExecutionContext.sessionId);
    if (
      isChatSendMessage &&
      runtimeExistingSessionId &&
      !coerceOptionalString(toolArgs.sessionId) &&
      !coerceOptionalString(toolArgs.session_id) &&
      !coerceOptionalString(toolArgs.createSessionId) &&
      !coerceOptionalString(toolArgs.create_session_id)
    ) {
      toolArgs.session_id = runtimeExistingSessionId;
      if (
        typeof toolArgs.resume_inactive_session !== 'boolean' &&
        typeof toolArgs.resumeInactiveSession !== 'boolean'
      ) {
        toolArgs.resume_inactive_session = true;
      }
    }
    let hasExplicitSessionId =
      Boolean(coerceOptionalString(toolArgs.sessionId)) ||
      Boolean(coerceOptionalString(toolArgs.session_id)) ||
      Boolean(coerceOptionalString(toolArgs.createSessionId)) ||
      Boolean(coerceOptionalString(toolArgs.create_session_id));
    if (isChatSendMessage && !hasExplicitSessionId && mappedSlackSessionId) {
      toolArgs.sessionId = mappedSlackSessionId;
      hasExplicitSessionId = true;
    }
    if (isChatSendMessage && !hasExplicitSessionId && mappedEmailSessionId) {
      toolArgs.sessionId = mappedEmailSessionId;
      hasExplicitSessionId = true;
    }
    const implicitCreateSessionId =
      isChatSendMessage && !hasExplicitSessionId && context.sessionId.startsWith(`task-${task.id}-`)
        ? context.sessionId
        : null;
    // Scheduled and recovery work is background automation. A task node must never activate
    // Chrome (or any other foreground app) as a side effect of dispatching a chat message.
    // Browser activation is reserved for the explicit p1_browser switch_tab action. Successful
    // launches separately publish task_chat_ready to open the web/mobile in-product dock.

    if (isChatSendMessage) {
      // Task sessions receive only the durable task objective, run state, and evidence
      // references. Never forward an arbitrary caller/root context blob into the child.
      toolArgs.context = buildScopedTaskSessionContext(task, context);
      const inboundPrompt = coerceOptionalString(toolArgs.message);
      if (slackInbound) {
        toolArgs.message = this.slackRelayService.buildChatPromptForInbound(
          slackInbound,
          inboundPrompt
        );
      } else if (emailInbound) {
        toolArgs.message = this.emailRelayService.buildChatPromptForInbound(
          emailInbound,
          inboundPrompt
        );
      } else if (inboundPrompt) {
        // Keep orchestration policy in the hidden session context above. The message is a
        // human-readable record and feeds chat previews and notification surfaces, so internal
        // runtime instructions must never be persisted as part of the visible user turn.
        toolArgs.message = inboundPrompt;
      }
      const focusRequest = resolveTaskChatFocusRequest({
        toolFocus: toolArgs.focus,
        requestedWindowedChatFocus: false,
      });
      if (focusRequest.requestedBy) {
        appendTaskSchedulerDebugLog('task_chat_focus_suppressed', {
          taskId: task.id,
          runId: context.runId,
          nodeId: node.id,
          requestedBy: focusRequest.requestedBy,
          hadExplicitSessionId: hasExplicitSessionId,
          triggerSource: context.triggerSource,
        });
      }
      toolArgs.focus = focusRequest.focus;
      if (
        implicitCreateSessionId &&
        !coerceOptionalString(toolArgs.createSessionId) &&
        !coerceOptionalString(toolArgs.create_session_id)
      ) {
        toolArgs.create_session_id = implicitCreateSessionId;
      } else if (
        !hasExplicitSessionId &&
        !coerceOptionalString(toolArgs.sessionId) &&
        !coerceOptionalString(toolArgs.session_id) &&
        context.sessionId
      ) {
        toolArgs.session_id = context.sessionId;
        toolArgs.resume_inactive_session = true;
      }
      // Task providers own their lifecycle independently of the scheduler generation. Always
      // launch the durable session in queued mode and let task reconciliation observe its
      // terminal handoff. Legacy task records may still contain await_final_message=true; passing
      // that through couples provider lifetime to a bounded tool observation timeout and can
      // terminate healthy work during a long task or deploy promotion.
      delete toolArgs.completionMode;
      delete toolArgs.await_final_message;
      delete toolArgs.awaitFinalMessage;
      delete toolArgs.await_response;
      delete toolArgs.awaitResponse;
      toolArgs.completion_mode = 'queued';
      if (taskExecution.autoApproveTools) {
        toolArgs.enable_agent_mode = true;
      }
    }

    const createChatSessionId =
      isChatSendMessage &&
      !coerceOptionalString(toolArgs.sessionId) &&
      !coerceOptionalString(toolArgs.session_id)
        ? (coerceOptionalString(toolArgs.createSessionId) ??
          coerceOptionalString(toolArgs.create_session_id) ??
          implicitCreateSessionId)
        : null;
    if (maintenanceCanonicalTask && maintenanceOwner) {
      assertMaintenanceChatArguments(
        maintenanceCanonicalTask,
        maintenanceOwner,
        context.sessionId,
        toolArgs
      );
      const finalSessionId =
        createChatSessionId ??
        coerceOptionalString(toolArgs.session_id) ??
        coerceOptionalString(toolArgs.sessionId);
      if (finalSessionId !== maintenanceCanonicalTask.chatSessionId) {
        throw new Error('Maintenance final dispatch target conflicts with its canonical chat');
      }
    }
    await this.recordRunningTaskProgress(
      task,
      context,
      `Task "${task.name || task.id}" is executing ${node.config.toolId}.`
    );
    const executionEmployeeId = isChatSendMessage ? undefined : configuredTaskEmployeeId;
    const baseExecutionContext = {
      id: `task:${task.id}:${context.runId}:${node.id}`,
      sessionId: createChatSessionId
        ? 'hidden'
        : ((isChatSendMessage
            ? (coerceOptionalString(toolArgs.session_id) ??
              coerceOptionalString(toolArgs.sessionId))
            : null) ??
          coerceOptionalString(runtimeExecutionContext.sessionId) ??
          coerceOptionalString(toolArgs.sessionId) ??
          coerceOptionalString(toolArgs.createSessionId) ??
          coerceOptionalString(toolArgs.create_session_id) ??
          coerceOptionalString(toolArgs.session_id) ??
          context.sessionId),
      ...(typeof runtimeExecutionContext.userHidden === 'boolean'
        ? { userHidden: runtimeExecutionContext.userHidden }
        : {}),
      ...(typeof runtimeExecutionContext.publicApiAccessToken === 'string' &&
      runtimeExecutionContext.publicApiAccessToken.trim().length > 0
        ? { publicApiAccessToken: runtimeExecutionContext.publicApiAccessToken.trim() }
        : {}),
      metadata: {
        ...(isRecord(runtimeExecutionContext.metadata) ? runtimeExecutionContext.metadata : {}),
        workflowContext: cloneContext(context),
        ...(coerceOptionalString(runtimeExecutionContext.requestedByEmail)
          ? { requestedByEmail: coerceOptionalString(runtimeExecutionContext.requestedByEmail) }
          : {}),
        ...(isRecord(runtimeExecutionContext.remoteAuth)
          ? { remoteAuth: runtimeExecutionContext.remoteAuth }
          : {}),
        taskId: task.id,
        taskRunId: context.runId,
        taskRunOwnerId: this.leaseOwnerId,
      },
      ...(typeof node.config.timeoutMs === 'number' &&
      Number.isFinite(node.config.timeoutMs) &&
      node.config.timeoutMs > 0
        ? { timeoutMs: node.config.timeoutMs }
        : {}),
    };
    const executionContext = {
      ...baseExecutionContext,
      ...(executionEmployeeId ? { employeeId: executionEmployeeId } : {}),
    };

    let ensuredTaskSessionId =
      coerceOptionalString(toolArgs.createSessionId) ??
      coerceOptionalString(toolArgs.create_session_id) ??
      coerceOptionalString(toolArgs.sessionId) ??
      coerceOptionalString(toolArgs.session_id) ??
      executionContext.sessionId ??
      context.sessionId;

    const chatSessionSeedEmployeeId =
      (isChatSendMessage
        ? configuredTaskEmployeeId
        : (executionContext.employeeId ?? configuredTaskEmployeeId)) ?? null;

    if (isChatSendMessage && emailInbound && chatSessionSeedEmployeeId && ensuredTaskSessionId) {
      const targetSessionPath = employeeStoragePath(PathManager.getUserDataPath(), chatSessionSeedEmployeeId, 'sessions', ensuredTaskSessionId);
      const inboundAttachments = await this.emailRelayService.downloadInboundAttachments(
        emailInbound,
        targetSessionPath
      );
      if (inboundAttachments.length > 0) {
        const existingAttachments = Array.isArray(toolArgs.attachments)
          ? (toolArgs.attachments as unknown[])
          : [];
        toolArgs.attachments = [...existingAttachments, ...inboundAttachments];
        this.appendLog(context, 'info', `Attached ${inboundAttachments.length} email file(s).`, {
          attachments: inboundAttachments.map((attachment: EmailInboundAttachmentFile) => ({
            label: attachment.label,
            mimeType: attachment.mimeType,
          })),
        });
      }
    }

    if (
      isChatSendMessage &&
      taskExecution.autoApproveTools &&
      chatSessionSeedEmployeeId &&
      ensuredTaskSessionId &&
      ensuredTaskSessionId !== 'hidden'
    ) {
      const seededSessionPath = employeeStoragePath(PathManager.getUserDataPath(), chatSessionSeedEmployeeId, 'sessions', ensuredTaskSessionId);
      setSessionAutoApproveTools(ensuredTaskSessionId, true);
      await updateSessionAgentMode(seededSessionPath, { autoApproveTools: true });
    }

    if (!isChatSendMessage && !isNativeOpenUrl) {
      const seedEmployeeId = configuredTaskEmployeeId;
      const seedChatContext = { ...executionContext };
      delete seedChatContext.employeeId;
      try {
        const seedResult = await this.toolsProviderService.executeTool(
          TOOL_IDS.chat,
          {
            action: 'send_message',
            employee_id: seedEmployeeId,
            ...(task.complexity !== undefined ? { reasoning_effort: task.complexity } : {}),
            session_id: ensuredTaskSessionId,
            focus: false,
            message: `[Task automation session] Task "${task.name}" run ${context.runId} started. Use this session id for all related follow-up actions.`,
          },
          {
            ...seedChatContext,
            id: `${executionContext.id}:seed_task_session`,
            sessionId: ensuredTaskSessionId,
          }
        );

        const seededSessionId =
          getSessionIdFromToolResult(seedResult) ?? ensuredTaskSessionId ?? context.sessionId;
        ensuredTaskSessionId = seededSessionId;
        await this.ensureTaskSessionRegistered(task, context, {
          employeeId: seedEmployeeId,
          sessionId: seededSessionId,
          autoApproveTools: taskExecution.autoApproveTools,
        });
        setSessionAutoApproveTools(seededSessionId, taskExecution.autoApproveTools);

        const seedIsError = isToolError(seedResult);
        if (seedIsError) {
          this.appendLog(
            context,
            'warn',
            `Failed to initialize task chat session ${seededSessionId ?? '(unknown)'}.`,
            { result: seedResult }
          );
        } else if (seededSessionId) {
          await this.emitTaskChatReady(task, context, seedEmployeeId, seededSessionId);
          try {
            const setAgentModeArgs: SetAgentModeInput = {
              action: 'set_agent_mode',
              session_id: seededSessionId,
              employee_id: seedEmployeeId,
              auto_approve_tools: taskExecution.autoApproveTools,
            };
            await this.toolsProviderService.executeTool(TOOL_IDS.chat, setAgentModeArgs, {
              ...executionContext,
              id: `${executionContext.id}:seed_set_agent_mode`,
              employeeId: seedEmployeeId,
              sessionId: seededSessionId,
            });
          } catch (error) {
            this.appendLog(
              context,
              'warn',
              `Failed to set chat autopilot for seeded session ${seededSessionId}: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      } catch (error) {
        this.appendLog(
          context,
          'warn',
          `Failed to initialize task chat session: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    if (
      !isChatSendMessage &&
      !coerceOptionalString(toolArgs.sessionId) &&
      !coerceOptionalString(toolArgs.session_id) &&
      !coerceOptionalString(toolArgs.createSessionId) &&
      !coerceOptionalString(toolArgs.create_session_id)
    ) {
      toolArgs.sessionId = ensuredTaskSessionId;
    }

    if (isNativeOpenUrl) {
      const urlRaw = coerceOptionalString(toolArgs.url);
      if (!urlRaw) {
        const error = new Error('native_browser_open_url requires a url argument.');
        context.nodes[node.id] = {
          ...context.nodes[node.id],
          finishedAt: new Date().toISOString(),
          status: 'failed',
          error: error.message,
          metadata: {
            ...baseMetadata,
            taskSessionId: ensuredTaskSessionId,
          },
        };
        return { status: 'failed', error };
      }

      let normalizedUrl: string;
      try {
        const parsed = new URL(urlRaw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('native_browser_open_url only supports http:// and https:// URLs.');
        }
        normalizedUrl = parsed.toString();
      } catch (error) {
        const parsedError =
          error instanceof Error
            ? error
            : new Error('native_browser_open_url received an invalid URL.');
        context.nodes[node.id] = {
          ...context.nodes[node.id],
          finishedAt: new Date().toISOString(),
          status: 'failed',
          error: parsedError.message,
          metadata: {
            ...baseMetadata,
            taskSessionId: ensuredTaskSessionId,
          },
        };
        return { status: 'failed', error: parsedError };
      }

      const openResult = await this.desktopService.openUrl(normalizedUrl, { background: false });
      const result = {
        success: openResult.success === true,
        url: normalizedUrl,
        ...(openResult.error ? { error: openResult.error } : {}),
      };
      const finishedAt = new Date().toISOString();
      context.nodes[node.id] = {
        ...context.nodes[node.id],
        finishedAt,
        status: openResult.success ? 'succeeded' : 'failed',
        result,
        metadata: {
          ...baseMetadata,
          taskSessionId: ensuredTaskSessionId,
          nativeOpenUrl: true,
        },
      };
      const resultKey = node.config.resultKey || node.id;
      context.results[resultKey] = result;

      if (!openResult.success) {
        const error = new Error(openResult.error || 'Failed to open URL in native browser.');
        this.appendLog(context, 'error', `Failed opening native browser URL: ${normalizedUrl}`, {
          error: error.message,
        });
        return { status: 'failed', error, result };
      }

      this.appendLog(context, 'info', `Opened native browser URL: ${normalizedUrl}`);
      return { status: 'succeeded', result };
    }

    const nodeExecutionContext = isChatSendMessage
      ? withTaskContinuationAuthor(
          !emailInbound && !slackInbound
            ? withScheduledTaskDispatch(
                baseExecutionContext,
                task,
                chatSessionSeedEmployeeId,
                context.sessionId
              )
            : baseExecutionContext,
          task.delegatedExecution?.role === 'employee'
            ? await getDelegatedTaskAuthor(task, container.resolve(FileStorageManager))
            : undefined
        )
      : executionContext;
    // Migrate stored sequence configuration at the caller boundary. Retired public
    // registry IDs remain denied; every generated native call uses this node's
    // existing authenticated execution context and permission profile.
    const storedNativeToolId = scheduledToolId === 'p1_browser'
      ? 'p1_codex_browser'
      : scheduledToolId === 'p1_desktop' ? 'p1_codex_computer' : undefined;
    const invokeNodeTool = (toolId: string, args: Record<string, unknown>) =>
      this.toolsProviderService.executeTool(toolId, args, {
        ...nodeExecutionContext,
        sessionId: createChatSessionId ? executionContext.sessionId : ensuredTaskSessionId,
      });
    const nodeResult = storedNativeToolId
      ? adaptNativeControl(
          { toolName: storedNativeToolId, args: toolArgs, reason: `Stored task ${task.id}, node ${node.id}` },
          async native => {
            this.ensureNotCancelled(task.id);
            const response = await invokeNodeTool(native.toolName, native.args);
            if (isToolError(response)) throw new Error('Stored task native control failed; do not replay the mutation.');
            return response;
          },
          unwrapNativeControlResult
        ).then(response => (response as any)?.data?.result ?? response)
      : invokeNodeTool(scheduledToolId, toolArgs);
    let result = await this.raceWithTaskCancellation(
      task.id,
      nodeResult
    );
    const resultIsError = isToolError(result);
    const nonzeroExitMessage = getNonzeroToolExitMessage(result);
    const providerLimitMessage = getProviderLimitMessage(result);
    const preDispatchRuntimeFailureMessage = getToolRuntimeFailureMessage(result);
    const awaitFinalMessageRequested = isChatSendMessage && isAwaitFinalMessageRequested(toolArgs);
    const awaitFinalMessageBlockedByUnresolvedTodos =
      awaitFinalMessageRequested && isAwaitFinalMessageBlockedByUnresolvedTodos(result);
    const awaitFinalMessageTimedOut =
      awaitFinalMessageRequested && isAwaitFinalMessageTimedOut(result);
    const awaitFinalMessageCompleted =
      awaitFinalMessageRequested &&
      !awaitFinalMessageBlockedByUnresolvedTodos &&
      hasFinalMessageCompletionEvidence(result);
    const awaitFinalMessageUnresolvedTodosFailed =
      awaitFinalMessageBlockedByUnresolvedTodos && !awaitFinalMessageCompleted;
    const awaitFinalMessageFailed =
      (awaitFinalMessageTimedOut || awaitFinalMessageBlockedByUnresolvedTodos) &&
      !awaitFinalMessageCompleted;
    const emailRelayFinalResponseMissing =
      isChatSendMessage && emailInbound && isEmailRelayFinalResponseMissing(result);
    let autopilotEnforcementError: string | null = null;
    let autopilotSessionId: string | null = null;

    if (
      !resultIsError &&
      !nonzeroExitMessage &&
      !providerLimitMessage &&
      !preDispatchRuntimeFailureMessage &&
      isChatSendMessage
    ) {
      const sessionId = getSessionIdFromToolResult(result);
      const chatEmployeeId = getEmployeeIdFromToolResult(result) ?? configuredTaskEmployeeId;
      if (maintenanceCanonicalTask && maintenanceOwner) {
        assertMaintenanceChatArguments(
          maintenanceCanonicalTask,
          maintenanceOwner,
          context.sessionId,
          { session_id: sessionId, employee_id: chatEmployeeId }
        );
      }
      if (!chatEmployeeId) {
        throw new Error(`Task ${task.id} is missing sequence.tool.config.employeeId`);
      }
      if (
        task.reportHandoffPolicy === 'hourly_persistent_chat' &&
        sessionId !== ensuredTaskSessionId
      ) {
        throw new Error(`Hourly report ${task.id} returned a different chat session`);
      }
      autopilotSessionId = sessionId;
      if (sessionId && sessionId !== context.sessionId) {
        const priorSessionId = context.sessionId;
        const durableRun = await this.durableRuntime.get(context.runId);
        if (
          durableRun?.sessionId === priorSessionId &&
          (durableRun.state === 'waiting' ||
            durableRun.state === 'starting' ||
            durableRun.state === 'running')
        ) {
          const rebound = await this.durableRuntime.rebindProviderlessSession({
            runId: context.runId,
            taskId: task.id,
            priorSessionId,
            sessionId,
          });
          if (!rebound) {
            throw new Error(
              `Task ${task.id} could not bind run ${context.runId} to its delivered chat session`
            );
          }
        }
        context.sessionId = sessionId;
        const persistedRun = await this.taskService.getTaskRun(task.id, context.runId);
        if (persistedRun) {
          const actionSnapshot = isRecord(persistedRun.actionSnapshot)
            ? { ...persistedRun.actionSnapshot }
            : {};
          await this.taskService.recordTaskRun(task.id, {
            ...persistedRun,
            chatSessionId: sessionId,
            actionSnapshot: {
              ...actionSnapshot,
              workflowContext: context,
            },
          });
        }
        await this.taskService.updateTask(task.id, { chatSessionId: sessionId });
      }
      await this.ensureTaskSessionRegistered(task, context, {
        employeeId: chatEmployeeId,
        sessionId: sessionId ?? ensuredTaskSessionId,
        autoApproveTools: taskExecution.autoApproveTools,
      });
      if (sessionId) {
        // In-product attention is independent of foreground/browser activation. Dispatch only
        // after the real launcher returns its durable session identity.
        await this.emitTaskChatReady(task, context, chatEmployeeId, sessionId);
      }
      if (sessionId) {
        setSessionAutoApproveTools(sessionId, taskExecution.autoApproveTools);
      }

      if (!sessionId) {
        autopilotEnforcementError =
          'Task chat execution did not return a session ID, so autopilot mode could not be enforced.';
        this.appendLog(context, 'error', autopilotEnforcementError);
      } else {
        try {
          const setAgentModeArgs: SetAgentModeInput = {
            action: 'set_agent_mode',
            session_id: sessionId,
            employee_id: chatEmployeeId,
            auto_approve_tools: taskExecution.autoApproveTools,
          };
          const autopilotResult = await this.toolsProviderService.executeTool(
            TOOL_IDS.chat,
            setAgentModeArgs,
            {
              ...executionContext,
              id: `${executionContext.id}:set_agent_mode`,
              employeeId: chatEmployeeId,
              sessionId,
            }
          );
          const autopilotIsError = isToolError(autopilotResult);
          if (autopilotIsError) {
            autopilotEnforcementError = `Failed to set chat autopilot for session ${sessionId}.`;
            this.appendLog(context, 'error', autopilotEnforcementError, {
              employeeId: chatEmployeeId,
              sessionId,
              autoApproveTools: taskExecution.autoApproveTools,
              result: autopilotResult,
            });
          } else {
            this.appendLog(
              context,
              'info',
              `Set chat autopilot for session ${sessionId} to ${taskExecution.autoApproveTools}.`,
              { employeeId: chatEmployeeId, sessionId, autoApproveTools: taskExecution.autoApproveTools }
            );
          }
        } catch (error) {
          autopilotEnforcementError = `Failed to set chat autopilot for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`;
          this.appendLog(context, 'error', autopilotEnforcementError, {
            employeeId: chatEmployeeId,
            sessionId,
            autoApproveTools: taskExecution.autoApproveTools,
          });
        }
      }
    }
    let persistedDispatchError: string | null = null;
    if (
      !resultIsError &&
      !nonzeroExitMessage &&
      !providerLimitMessage &&
      !preDispatchRuntimeFailureMessage &&
      isChatSendMessage &&
      awaitFinalMessageRequested
    ) {
      const dispatchSessionId =
        autopilotSessionId ?? getSessionIdFromToolResult(result) ?? ensuredTaskSessionId;
      const dispatchEmployeeId = getEmployeeIdFromToolResult(result) ?? configuredTaskEmployeeId;
      let evidence = readPersistedChatDispatchEvidence(dispatchEmployeeId, dispatchSessionId);
      for (
        let attempt = 0;
        attempt < 5 && evidence.sessionPresent && (!evidence.hasUserTurn || !evidence.hasAgentTurn);
        attempt += 1
      ) {
        await new Promise(resolve => setTimeout(resolve, 200));
        evidence = readPersistedChatDispatchEvidence(dispatchEmployeeId, dispatchSessionId);
      }
      if (evidence.sessionPresent && (!evidence.hasUserTurn || !evidence.hasAgentTurn)) {
        persistedDispatchError = `Task chat dispatch did not persist a real user and assistant/tool timeline for session ${dispatchSessionId ?? '(unknown)'}.`;
        this.appendLog(context, 'error', persistedDispatchError, {
          employeeId: dispatchEmployeeId,
          sessionId: dispatchSessionId,
          ...evidence,
        });
      }
    }
    if (!resultIsError && isChatSendMessage && slackInbound) {
      const resolvedSlackSessionId = autopilotSessionId ?? ensuredTaskSessionId;
      if (resolvedSlackSessionId) {
        this.slackRelayService.bindInboundToSession(slackInbound, resolvedSlackSessionId);
      }
    }
    if (!resultIsError && isChatSendMessage && emailInbound) {
      const resolvedEmailSessionId = autopilotSessionId ?? ensuredTaskSessionId;
      if (resolvedEmailSessionId) {
        this.emailRelayService.bindInboundToSession(
          emailInbound,
          resolvedEmailSessionId,
          emailReplyMailbox
        );
      }
    }

    if (awaitFinalMessageFailed) {
      this.appendLog(
        context,
        'error',
        `Task chat session ${ensuredTaskSessionId} timed out waiting for a final response.`
      );
    }
    if (emailRelayFinalResponseMissing) {
      this.appendLog(
        context,
        'error',
        `Email-triggered chat session ${ensuredTaskSessionId} finished without sending a final email response.`
      );
    }

    const runtimeFailureMessage = preDispatchRuntimeFailureMessage;
    const nodeFailed =
      resultIsError ||
      Boolean(nonzeroExitMessage) ||
      Boolean(providerLimitMessage) ||
      Boolean(runtimeFailureMessage) ||
      Boolean(autopilotEnforcementError) ||
      Boolean(persistedDispatchError) ||
      awaitFinalMessageFailed ||
      emailRelayFinalResponseMissing;

    if (nodeFailed && result && typeof result === 'object' && !Array.isArray(result)) {
      result = {
        ...(result as Record<string, unknown>),
        isError: true,
      };
    }

    const finishedAt = new Date().toISOString();
    const postToolEmployeeId =
      getEmployeeIdFromToolResult(result) ??
      (isChatSendMessage ? undefined : executionContext.employeeId) ??
      configuredTaskEmployeeId ??
      undefined;
    await this.ensureTaskSessionRegistered(task, context, {
      employeeId: postToolEmployeeId,
      sessionId: autopilotSessionId ?? ensuredTaskSessionId,
      autoApproveTools: taskExecution.autoApproveTools,
    });
    context.nodes[node.id] = {
      ...context.nodes[node.id],
      finishedAt,
      status: nodeFailed ? 'failed' : 'succeeded',
      result,
      metadata: {
        ...baseMetadata,
        taskSessionId: ensuredTaskSessionId,
        ...(postToolEmployeeId ? { employeeId: postToolEmployeeId } : {}),
        ...(nonzeroExitMessage ? { toolNonzeroExitMessage: nonzeroExitMessage } : {}),
        ...(isChatSendMessage
          ? {
              chatSessionId: autopilotSessionId,
              chatEmployeeId: postToolEmployeeId,
              chatAutopilotEnforcementError: autopilotEnforcementError ?? undefined,
              chatPersistedDispatchError: persistedDispatchError ?? undefined,
              chatAwaitFinalMessageTimedOut: awaitFinalMessageFailed,
              chatAwaitFinalMessageBlockedByUnresolvedTodos: awaitFinalMessageUnresolvedTodosFailed,
              chatEmailRelayFinalResponseMissing: emailRelayFinalResponseMissing,
              chatProviderLimitMessage: providerLimitMessage ?? undefined,
            }
          : {}),
      },
    };

    const resultKey = node.config.resultKey || node.id;
    context.results[resultKey] = result;

    if (autopilotEnforcementError) {
      return { status: 'failed', error: new Error(autopilotEnforcementError), result };
    }

    if (persistedDispatchError && !awaitFinalMessageUnresolvedTodosFailed) {
      return { status: 'failed', error: new Error(persistedDispatchError), result };
    }

    if (providerLimitMessage) {
      this.appendLog(context, 'error', providerLimitMessage, { result });
      return { status: 'failed', error: new Error(providerLimitMessage), result };
    }

    if (runtimeFailureMessage) {
      this.appendLog(context, 'error', runtimeFailureMessage, { result });
      return { status: 'failed', error: new Error(runtimeFailureMessage), result };
    }

    if (nonzeroExitMessage) {
      this.appendLog(context, 'error', nonzeroExitMessage, { result });
      return { status: 'failed', error: new Error(nonzeroExitMessage), result };
    }

    if (awaitFinalMessageFailed) {
      if (awaitFinalMessageUnresolvedTodosFailed) {
        return {
          status: 'failed',
          error: new Error(
            `Task chat session ${ensuredTaskSessionId} provider lifecycle did not finalize unresolved todos before the await timeout`
          ),
          result,
        };
      }
      return {
        status: 'failed',
        error: new Error(`Timed out waiting for final message in session ${ensuredTaskSessionId}`),
        result,
      };
    }

    if (emailRelayFinalResponseMissing) {
      return {
        status: 'failed',
        error: new Error(
          `Email-triggered session ${ensuredTaskSessionId} did not send a final email response`
        ),
        result,
      };
    }

    if (resultIsError && node.config.stopOnError) {
      this.appendLog(
        context,
        'error',
        `Tool ${node.config.toolId} reported error and stopOnError=true: ${JSON.stringify(
          result.content
        )}`
      );
      return { status: 'failed', error: new Error('Tool execution reported error') };
    }

    this.appendLog(
      context,
      resultIsError ? 'warn' : 'info',
      `Tool ${node.config.toolId} finished in ${Math.round(
        (Date.parse(finishedAt) - startedAt.getTime()) / 1000
      )}s`
    );

    return {
      status: resultIsError ? 'failed' : 'succeeded',
      result,
    };
  }

  // Tasks execute a single tool node.

  private appendLog(
    context: WorkflowContext,
    level: TaskRunLogEntry['level'],
    message: string,
    metadata?: Record<string, unknown>
  ): void {
    recordSessionActivity(context.sessionId);
    const entry: TaskRunLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(metadata ? { metadata } : {}),
    };
    context.logs.push(entry);
  }

  private async emitTaskChatReady(
    task: Task,
    context: Pick<WorkflowContext, 'runId' | 'sessionId' | 'logs'>,
    employeeId: string,
    sessionId: string,
    continuationId?: string
  ): Promise<void> {
    try {
      const deviceId =
        resolveNotificationRemoteDeviceId() ??
        coerceOptionalString(
          await container.resolve(SystemSettingsService).getSetting<string>('remoteAccessDeviceId')
        );
      // Attention keeps the exact task/session owner and registered runtime device.
      if (!deviceId) return;
      const data: TaskChatReadyData = {
        employeeId,
        sessionId,
        taskId: task.id,
        taskRunId: context.runId,
        taskName: task.name,
        ...(task.ticketId ? { ticketId: task.ticketId } : {}),
        deviceId,
        createdAt: new Date().toISOString(),
      };
      const idempotencyKey = `task_chat_ready:${context.runId}:${sessionId}${continuationId ? `:${continuationId}` : ''}`;
      await this.durableRuntime.appendEvent({
        runId: context.runId,
        type: 'task_chat_ready',
        idempotencyKey,
        payload: { ...data },
      });
      // A launch retry must reuse the first durable timestamp, including after handover.
      const persisted = await this.durableRuntime.getEvent(idempotencyKey);
      if (!persisted?.payload) throw new Error('Task chat attention was not persisted');
      broadcastSessionEventGlobally(sessionId, employeeId, {
        type: 'task_chat_ready',
        sessionId,
        data: persisted.payload,
        timestamp: persisted.payload.createdAt,
      });
      // The requester can be watching the manager device, so its SSE connection
      // cannot receive this employee's local event. Reuse the authenticated push
      // relay once a real chat exists; task-created delivery already deduplicates.
      const requester = coerceOptionalString(task.requestedByEmail)?.toLowerCase();
      if (requester) {
        const assignmentAuthor =
          task.delegatedExecution?.role === 'employee'
            ? await getDelegatedTaskAuthor(task, container.resolve(FileStorageManager)).catch(
                error => {
                  context.logs.push({
                    timestamp: new Date().toISOString(),
                    level: 'warn',
                    message: 'Could not resolve delegated assignment sender for notification.',
                    metadata: { error: error instanceof Error ? error.message : String(error) },
                  });
                  return undefined;
                }
              )
            : undefined;
        const { EmployeeManagementService } = await import('../agent/employee-management-service');
        await container
          .resolve(EmployeeManagementService)
          .sendTaskCreatedPushNotification(employeeId, employeeId, task.id, task.name, {
            ticketId: task.ticketId,
            sessionId,
            toolReason: task.name,
            assignedByName: assignmentAuthor?.displayName,
            allowedNotificationRecipientEmails: [requester],
          });
      }
    } catch (error) {
      context.logs.push({
        timestamp: new Date().toISOString(),
        level: 'warn',
        message: 'Task chat launched but in-product attention failed.',
        metadata: { error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private async ensureTaskSessionRegistered(
    task: Task,
    context: WorkflowContext,
    options?: {
      employeeId?: string;
      sessionId?: string;
      autoApproveTools?: boolean;
    }
  ): Promise<void> {
    const sessionId = coerceOptionalString(options?.sessionId) ?? context.sessionId;
    if (!sessionId || sessionId === 'hidden') {
      return;
    }

    if (sessionId !== context.sessionId) {
      this.emailRelayService.transferSessionRelayTarget(context.sessionId, sessionId);
    }

    const employeeId = coerceOptionalString(options?.employeeId) ?? getConfiguredTaskEmployeeId(task);
    if (!employeeId) {
      throw new Error(`Task ${task.id} is missing sequence.tool.config.employeeId`);
    }

    if (typeof options?.autoApproveTools === 'boolean') {
      const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
      await updateSessionAgentMode(sessionPath, {
        autoApproveTools: options.autoApproveTools,
      });
    }
  }
}
