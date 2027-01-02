import { TaskSchedulerService, type ScheduledPassSource } from './task-scheduler-service';
import { DurableUserReplyWatches, evaluateDurableWait, isDurableWaitCondition, recordDurableWaitWake } from './durable-wait';
import { buildRecoveryResumePrompt, readRecoveryTodos, repeatedBackgroundReply } from './recovery-resume-prompt';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { deliverEmployeeCompletions } from '../devices/employee-completion-delivery';
const computerUseSchedulerOwner = require('./computer-use-scheduler-owner.cjs');
import type { TaskContinuationSender } from '../chat/task-continuation-sender';
import {
  FollowUpNotDeliveredError,
  requireDeliveredTaskContinuation,
  type FollowUpDelivery,
} from '../chat/follow-up-delivery';
import { adaptNativeControl, unwrapNativeControlResult } from '@aglit-ai/sdk';
import { cancelOrphanedDurableTaskRun } from './orphaned-task-run-cancellation';
import { createHash, randomUUID } from 'crypto';
import { isDurableWaitPause } from './durable-wait-run-selection';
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
  pruneReusedInMemoryProviderPidsForSession,
  invokeSession,
  isSessionProviderExplicitlyReleased,
  isResidentProviderCapacityBlocking,
  killProcessBySessionId,
  markSessionAsFinalized,
  recordSessionActivity,
  reserveAutomaticProviderStart,
  resumePausedSession,
  setSessionAutoApproveTools,
  setActiveSessionsChangeCallback,
  hasProviderInvocationOwnerForSession,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';
import {
  coldStopResidentProviderProcessesForSession,
  readProviderProcessRows,
} from '../chat/provider-process-tree-service';
import { readSessionConfig, updateSessionAgentMode } from '../chat/chat-history-service';
import { ensureSessionConfigFile, writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import {
  clearSessionTerminalState,
  isSessionPersistentlyTerminal,
  persistSessionTerminalState,
  readSessionTerminalReason,
} from '../../runtime/desktop-conversation-lifecycle';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import { isOwnedResidentCodexProcess } from '../provider/codex-native-invocation-ownership';
import { withScheduledTaskDispatch } from '../chat/scheduled-task-dispatch';
import {
  withTaskContinuationAuthor,
  type TaskContinuationAuthor,
} from '../chat/task-continuation-author';
import { getDelegatedTaskAuthor } from '../chat/delegated-task-author';
import { TaskSlots, taskGroup, groupKey } from './task-slots';
import { FileStorageManager } from '../core/file-storage-manager';
import { taskSessionLifecycle, type TaskSessionLifecycle } from './task-session-lifecycle';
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
import { isDeviceMaintenanceTask } from './default-device-tasks';
import { resolveDeviceMaintenanceOwner } from './device-maintenance-owner';
import { assertMaintenanceChatArguments } from './device-maintenance-chat-policy';
import {
  DurableTaskRuntimeStore,
  type DurableTaskPriority,
  type DurableTaskPrerequisiteState,
  type DurableTaskRun,
} from '../../runtime/desktop-task-runtime';
import { TaskRunEnqueueService } from './task-run-enqueue-service';
import { getTaskProgressIntervalMs } from './task-progress-update-contract';
import { resolveTaskChatFocusRequest } from './task-chat-focus-policy';
import { resolveNotificationRemoteDeviceId } from '../remote/push-notification-service';
import { SystemSettingsService } from '../system-settings-service';
import { isCanonicalTaskFinalMessageMetadata } from './task-final-message-metadata';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import { readSessionReassignment, readTaskReassignment } from '../devices/task-reassignment-state';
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
  handoffActivation?: boolean;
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

async function readPersistedChatDispatchEvidence(
  employeeId: string | null | undefined,
  sessionId: string | null | undefined
): Promise<PersistedChatDispatchEvidence> {
  if (!employeeId || !sessionId) return {
    sessionPresent: false, hasConversationHistory: false, hasUserTurn: false, hasAgentTurn: false,
  };
  const signal = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', { employeeId, sessionId });
  let taskId: string | undefined;
  let sessionPresent = Boolean(signal);
  // Only the two exact admitted config paths; never enumerate employees or timeline chunks.
  for (const configPath of [
    employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId, 'session-config.json'),
    path.join(PathManager.getUserDataPath(), 'sessions', sessionId, 'session-config.json'),
  ]) {
    try {
      const config = JSON.parse(await fs.promises.readFile(configPath, 'utf8'));
      if (config.employeeId === employeeId && config.sessionId === sessionId) {
        sessionPresent = true;
        taskId = typeof config.taskId === 'string' ? config.taskId : undefined;
        break;
      }
    } catch { /* An absent config cannot establish a preallocated task chat. */ }
  }
  return {
    sessionPresent, taskId,
    hasConversationHistory: Boolean(signal),
    hasUserTurn: Boolean(signal),
    hasAgentTurn: Boolean(signal && signal.state !== 'running'),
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
// A durable row parked without a wait, reply or user pause has no owner that will resume it.
// After this long without a live provider its `running` projection is reported as interrupted.
const STALE_PARKED_RUN_RECONCILE_MS = 10 * 60_000;
const TASK_PROGRESS_NOTIFICATION_FALLBACK_GRACE_MS = 2 * 60_000;
// Remove recovery turns written by older builds. Current recovery starts the provider directly
// and never places a synthetic "continue" message in the pending-user queue.
const LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX = 'The task provider was interrupted.';
const TASK_PROGRESS_MESSAGE_PREFIX = 'A scheduled task progress update is due.';
/** How long a resumed run may take to register its provider turn before an older handoff counts. */
const RESUMED_HANDOFF_REGISTRATION_GRACE_MS = 2 * 60_000;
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
// A transient failure (network, model account pool or peer device restarting) says nothing about
// the task. Retry it soon and keep retrying with backoff; it never counts toward the retry limit.
const TRANSIENT_FAILURE_RETRY_BASE_DELAY_MS = 2 * 60_000;
const TRANSIENT_FAILURE_RETRY_MAX_DELAY_MS = 60 * 60_000;
// A task run whose provider turn ended with a reply while the task is still open is parked
// waiting for a person. Nothing resumed it, so chats sat idle until someone typed. Continue it
// automatically, backing off while successive continues make no todo progress.
const AUTO_CONTINUE_BASE_DELAY_MS = 2 * 60_000;
const AUTO_CONTINUE_MAX_DELAY_MS = 60 * 60_000;
const AUTO_CONTINUE_EVENT_LOOKBACK_MS = 30 * 24 * 60 * 60_000;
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

// Building an Intl.DateTimeFormat costs far more than formatting with one, and the scheduler
// formats for every task on every tick. Reuse one formatter per time zone.
const zonedFormatters = new Map<string, Intl.DateTimeFormat>();
function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let dtf = zonedFormatters.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    zonedFormatters.set(timeZone, dtf);
  }
  return dtf;
}

function getTimezoneOffset(date: Date, timeZone: string): number {
  const dtf = zonedFormatter(timeZone);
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
  const dtf = zonedFormatter(timeZone);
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
      // User-supplied reminder text is literal, never a workflow template.
      acc[key] = key === 'hints' && entries.some(([k,v]) => k === 'action' && v === 'send_message')
        ? entryValue : resolveToolArguments(entryValue, context);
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

function getTimeTrigger(
  triggers: TaskTrigger[] | null | undefined,
  from: Date = new Date()
): TimeBasedTrigger | null {
  if (!Array.isArray(triggers)) {
    return null;
  }
  const timeTriggers = triggers.filter(
    (trigger): trigger is TimeBasedTrigger => trigger.type === 'time'
  );
  if (timeTriggers.length <= 1) {
    return timeTriggers[0] ?? null;
  }
  // Several times a day (e.g. every three hours) are stored as separate triggers. Callers derive
  // nextRunAt from the trigger returned here, so returning the first one skipped every later slot.
  let earliest = timeTriggers[0];
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const trigger of timeTriggers) {
    const nextMs = computeNextRunAt(trigger, from)?.getTime();
    if (nextMs !== undefined && nextMs < earliestMs) {
      earliest = trigger;
      earliestMs = nextMs;
    }
  }
  return earliest;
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

function shouldProcessEmailTaskTriggers(): boolean {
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

/** How long a prerequisite's failed run may sit idle before its waiters are woken. */
const STALLED_PREREQUISITE_MS = 30 * 60 * 1000;

/**
 * Says why a task_completed prerequisite will likely never complete: it is gone,
 * cancelled, or its latest run failed and nothing has run for it since.
 */
export function describeStalledPrerequisite(
  taskId: string,
  prerequisite: Pick<Task, 'status' | 'ticketId' | 'name'> | null | undefined,
  evidence: DurableTaskPrerequisiteState | null,
  now: number
): string | null {
  if (!prerequisite) return `task ${taskId}, which no longer exists`;
  const label = `task ${prerequisite.ticketId ?? taskId}${prerequisite.name ? ` ("${prerequisite.name}")` : ''}`;
  if ((prerequisite.status as string) === 'cancelled') return `${label}, which was cancelled`;
  if (!evidence || evidence.state !== 'failed' || evidence.hasUnfinished !== false ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(evidence.updatedAt) ||
      !Number.isSafeInteger(evidence.lastActivityAt) || evidence.updatedAt <= 0 ||
      evidence.lastActivityAt < evidence.updatedAt || evidence.lastActivityAt > now ||
      now - evidence.lastActivityAt < STALLED_PREREQUISITE_MS) return null;
  return `${label}, whose latest run failed at ${new Date(evidence.updatedAt).toISOString()} and has been idle since ${new Date(evidence.lastActivityAt).toISOString()}`;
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
    task.status === 'ready_for_review' ||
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

function collectToolErrorText(result: unknown): string[] {
  if (!isRecord(result) || !isToolError(result)) return [];

  return collectToolResultText(result.error ?? (Array.isArray(result.content) ? result.content : result.text));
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

  for (const text of collectToolErrorText(result)) {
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
  if (!isRecord(result) || result.success === true) return null;

  const error = isRecord(result.error) ? result.error : null;
  const response = isRecord(error?.response) ? error.response : null;
  const codes = [error?.code, result.errorCode, result.code];
  if (codes.includes('insufficient_quota')) {
    return 'Provider quota or rate limit reached';
  }
  const statuses = [error?.status, error?.statusCode, response?.status, result.status, result.statusCode];
  if (codes.includes('rate_limit_exceeded') || statuses.some(status => status === 429 || status === '429')) {
    return 'Provider rate limit reached';
  }

  const text = collectToolErrorText(result).join('\n').toLowerCase();
  if (text.includes('provider quota') || text.includes('quota or rate limit')) {
    return 'Provider quota or rate limit reached';
  }
  if (/\brate[ -]limit\b|\b429\b/.test(text)) {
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

  for (const text of collectToolErrorText(result)) {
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

/** Hold a task after a failed scheduled launch: 10 s, doubling to 5 minutes. */
const TASK_LAUNCH_ERROR_BACKOFF_MIN_MS = 10_000;
const TASK_LAUNCH_ERROR_BACKOFF_MAX_MS = 5 * 60_000;

@singleton()
export class TaskExecutionService {
  private readonly intervalMs: number;
  private readonly scheduler: TaskSchedulerService;
  private releaseImmediateTaskListener?: () => void;
  private releaseSessionEndListener?: () => void;
  private readonly endedProviderChecks = new Set<NodeJS.Timeout>();
  private endedProviderCheckRepeat = false;
  private readonly startupAtMs = Date.now();
  private readonly leaseKey = 'worker:scheduler';
  private readonly leaseOwnerId = `${process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || 'local'}:${process.pid}`;
  private readonly leaseStaleMs: number;
  private taskProgressTimer: NodeJS.Timeout | null = null;
  private taskTruthMaintenanceTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private durableMaintenanceInFlight: Promise<void> | null = null;
  private emailTriggerTickInFlight: Promise<void> | null = null;
  private readonly runningTaskCounts = new Map<string, number>();
  private readonly runningTaskKeyCounts = new Map<string, number>();
  private readonly runningTaskStartedAt = new Map<string, number>();
  // A failed launch releases its active-run slot, which requests another scheduler pass while
  // the task is still due. Without a per-task hold that retries the same failing launch every
  // ~150 ms and saturates the main thread for every other request on this device.
  private readonly launchErrorBackoff = new Map<string, { until: number; delayMs: number }>();
  private readonly cancelRequested = new Set<string>();
  private readonly cancellationWaiters = new Map<string, Set<() => void>>();
  private readonly inFlightEmailMessageIds = new Set<string>();
  private readonly inspectedOneTimeTaskRunFingerprints = new Map<string, string>();
  private durableRecoveryTaskIds = new Set<string>();
  private durableRecoveryPriorityBarrier: DurableTaskPriority | null = null;
  private dependencyBlockedDurableRunIds = new Set<string>();
  private includeFailedDurableRecoveryCandidates = true;
  private readonly reconciledFailedDurableRunIds = new Set<string>();
  /** Failed runs whose automatic retry is due later; re-inspected once it is due. */
  private readonly deferredFailedDurableRunRetryAt = new Map<string, number>();
  /** Recovery candidates whose task is not active must not fence newly due tasks. */
  private inactiveTaskDurableRunIds = new Set<string>();
  private autoContinuePending = false;
  private inactiveGenerationLogAt = 0;
  private lastVerifiedActiveGeneration: ActiveRuntimeGenerationIdentity | null = null;
  private liveTaskProcessSessionIds = new Set<string>();
  private liveTaskProcessPidBySessionId = new Map<string, number>();
  private liveTaskProcessScanStartedAt = 0;
  private liveTaskProcessScanInFlight: Promise<void> | null = null;
  private scheduledTaskSnapshot: Task[] = [];
  private scheduledTaskSnapshotAt = 0;
  private immediateTaskRevision = 0;
  private scheduledTaskSnapshotRevision = 0;
  private pausedWaitSnapshot: DurableTaskRun[] | null = null;
  private readonly userReplyWatches = new DurableUserReplyWatches(() => this.scheduler.requestPass());
  private pausedWaitRevision = 0;
  private pausedWaitRefreshAt = 0;
  private unsubscribePausedWaitChanges: (() => void) | null = null;
  private taskTruthMaintenanceInFlight: Promise<void> | null = null;
  private taskProgressInFlight: Promise<void> | null = null;
  private readonly compactedLegacyTodoScaffoldSessions = new Set<string>();
  private readonly repairedRecoveredSessionScopes = new Set<string>();
  /** Recent provider restarts per durable run, used to back off repeated recovery prompts. */
  private readonly recoveryRestartHistory = new Map<string, number[]>();
  private readonly recoveryRestartBaseBackoffMs = 60_000;
  private readonly recoveryRestartMaxBackoffMs = 30 * 60_000;
  private readonly recoveryRestartHistoryWindowMs = 6 * 60 * 60_000;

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
    this.scheduler = new TaskSchedulerService(
      this.intervalMs,
      source => this.runBackgroundPass(source),
      (source, error) => appendTaskSchedulerDebugLog('tick.error', {
        source,
        error: error instanceof Error ? error.message : String(error),
      }),
      () => this.taskService.taskChangeRevision
    );
  }

  start(): void {
    if (this.taskTruthMaintenanceTimer || this.disposed) {
      appendTaskSchedulerDebugLog('start.skipped', {
        hasTimer: Boolean(this.taskTruthMaintenanceTimer),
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
    this.releaseImmediateTaskListener = this.taskService.onImmediateTaskCreated(() => {
      this.immediateTaskRevision += 1;
      this.scheduler.requestPass();
    });
    this.releaseSessionEndListener = setActiveSessionsChangeCallback((reason, retainedSessionId) => {
      if (reason !== 'session-end') return;
      if (retainedSessionId) {
        // Restored continuations can lack a provider PID, so the normal owned
        // provider scan misses them. Wake maintenance only for a linked run.
        void this.durableRuntime.getActiveBySessionId(retainedSessionId).then(async active => {
          const run = active ?? await this.durableRuntime.getResumableBySessionId(retainedSessionId);
          if ((run?.triggerKind === 'manual' && (active || run.state === 'waiting')) ||
              (active?.triggerKind === 'time' && active.ownerId === this.leaseOwnerId)) {
            this.requestSchedulerPass('resident_turn_ended');
          }
        }).catch(error => {
          appendTaskSchedulerDebugLog('ended_provider_check.error', { error: String(error) });
        });
      } else {
        this.scheduleEndedProviderRunCheck();
      }
    });
    this.scheduler.start();
    this.runTaskProgressCadenceIfIdle('Initial');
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

  /**
   * Run a pass now that something outside the scheduler has changed whether this process may own
   * the lease. The installed Computer Use ownership proof mounts after the scheduler has started,
   * so the Initial pass is refused and, without this, chats interrupted by an update waited for the
   * next poll (30 s) before their task run resumed.
   */
  requestSchedulerPass(reason: string): void {
    if (this.disposed || !this.taskTruthMaintenanceTimer) return;
    appendTaskSchedulerDebugLog('pass.requested', { reason });
    this.scheduler.requestPass();
  }

  /**
   * A task chat's provider ending its turn leaves its durable run `running` until a pass sees
   * the provider is gone, and summaries report the chat as `interrupted` until then (up to a
   * full poll; Agle 2026-12-16 EFTO-1751 finished at 22:34:15 and was reconciled at 22:34:59).
   * Check this scheduler's own provider runs shortly after any turn ends and request the normal
   * pass, which reconciles the finished turn or requeues a provider that died. The second check
   * covers a provider process that is still exiting at the first one.
   */
  private scheduleEndedProviderRunCheck(): void {
    if (this.disposed || !this.taskTruthMaintenanceTimer) return;
    if (this.endedProviderChecks.size) {
      this.endedProviderCheckRepeat = true;
      return;
    }
    for (const delayMs of [1_000, 5_000]) {
      const timer = setTimeout(() => {
        this.endedProviderChecks.delete(timer);
        void this.requestPassForEndedProviderRuns(delayMs).catch(error => {
          appendTaskSchedulerDebugLog('ended_provider_check.error', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
        if (!this.endedProviderChecks.size && this.endedProviderCheckRepeat) {
          this.endedProviderCheckRepeat = false;
          this.scheduleEndedProviderRunCheck();
        }
      }, delayMs);
      timer.unref?.();
      this.endedProviderChecks.add(timer);
    }
  }

  private async requestPassForEndedProviderRuns(delayMs: number): Promise<void> {
    if (this.disposed) return;
    const runs = await this.durableRuntime.listOwnedProviderRuns(this.leaseOwnerId);
    const ended = runs.filter(run => run.sessionId && !hasProviderInvocationOwnerForSession(run.sessionId));
    if (!ended.length || this.disposed) return;
    appendTaskSchedulerDebugLog('pass.requested', {
      reason: 'task_provider_turn_ended',
      delayMs,
      sessionIds: ended.map(run => run.sessionId),
    });
    this.scheduler.requestPass();
  }

  private slots?: TaskSlots;
  private taskSlots() {
    return this.slots ??= new TaskSlots(container.resolve(FileStorageManager), this.durableRuntime,
      () => { if (!this.disposed) this.scheduler.requestPass(); });
  }

  private async claimDurableRun(runId: string, ownerId: string, leaseMs: number, task: Task | null) {
    if (ownerId !== this.leaseOwnerId ||
        !(await this.tryOwnSchedulerLease('Claim', { runRecovery: false }))) return null;
    const group = taskGroup(task);
    if (task) {
      const latest = await this.taskService.getTaskForExecution(task.id);
      if (!latest || !isDeepStrictEqual(group, taskGroup(latest))) return null;
    }
    if (!group) return this.durableRuntime.claim(runId, ownerId, leaseMs);
    return this.taskSlots().claim(group, runId, async () => {
      if (!(await this.tryOwnSchedulerLease('Claim', {runRecovery: false}))) return null;
      return this.durableRuntime.claim(runId, ownerId, leaseMs);
    });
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
      !activeGenerationId && await computerUseSchedulerOwner.qualifies(PathManager.getUserDataPath());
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
    // A queued tick can finish its ownership checks after shutdown began.
    if (this.disposed) return false;
    const acquired = await this.durableRuntime.acquireLease(
      this.leaseKey,
      this.leaseOwnerId,
      this.leaseStaleMs
    );
    if (acquired && ownsInstalledComputerUsePrimary &&
        !(await computerUseSchedulerOwner.qualifies(PathManager.getUserDataPath()))) {
      await this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId);
      return false;
    }
    if (this.disposed) {
      if (acquired) await this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId);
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
            this.scheduler.requestPass();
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

  private getRecoveredProviderRetry(runId: string, now: number) {
    const recentRestarts = (this.recoveryRestartHistory.get(runId) ?? []).filter(
      at => at <= now && now - at < this.recoveryRestartHistoryWindowMs
    );
    const lastRestartAt = recentRestarts.at(-1);
    const retryAt = lastRestartAt === undefined
      ? 0
      : lastRestartAt + Math.min(
          this.recoveryRestartMaxBackoffMs,
          this.recoveryRestartBaseBackoffMs * 2 ** (recentRestarts.length - 1)
        );
    return { recentRestarts, retryAt };
  }

  private async restartRecoveredTaskProvider(
    task: Task,
    run: DurableTaskRun
  ): Promise<{ providerPid: number | null; dispatched: boolean; waitingForSync?: boolean }> {
    if (!run.sessionId || isTaskSchedulingDisabled(task)) {
      return { providerPid: null, dispatched: false };
    }
    const employeeId = getConfiguredTaskEmployeeId(task);
    if (!employeeId) return { providerPid: null, dispatched: false };

    // Preserve the same intentional release boundary as invokeSession. Requeueing a
    // provider-less released session makes every maintenance tick request a doomed restart.
    // Only a real continuation (resumeTaskRun) clears release/terminal ownership.
    if (
      wasSessionUserCancelled(run.sessionId) ||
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
    // The source loses execution ownership at commit, before the destination
    // acknowledges activation. A return archives this receipt by source chat.
    const { readSessionReassignment, readTaskReassignment } = await import('../devices/task-reassignment-state');
    const root = PathManager.getUserDataPath();
    const transfer = readTaskReassignment(root, run.taskId) ??
      readSessionReassignment(root, run.taskId, run.sessionId);
    if (transfer && (transfer.status === 'committed' || transfer.status === 'completed')) {
      await this.durableRuntime.pause(run.id, this.leaseOwnerId);
      appendTaskSchedulerDebugLog('durable_runtime.recovery_skipped_reassigned', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        destinationDeviceId: transfer.destination.deviceId,
      });
      return { providerPid: null, dispatched: false };
    }


    // A recovery turn that ends without closing the run releases its provider, and lease recovery
    // moves run.updatedAt, so the event key below is new every time. Without spacing, the scheduler
    // re-prompts the same session back to back and the agent answers "nothing changed" in a loop.
    // Space consecutive restarts of one run: 1, 2, 4, 8... minutes, capped at 30.
    const now = Date.now();
    const { recentRestarts, retryAt } = this.getRecoveredProviderRetry(run.id, now);
    if (retryAt > now) {
      appendTaskSchedulerDebugLog('durable_runtime.provider_restart_backoff', {
        taskId: run.taskId,
        runId: run.id,
        sessionId: run.sessionId,
        recentRestarts: recentRestarts.length,
        retryInMs: retryAt - now,
      });
      return { providerPid: null, dispatched: false };
    }

    const eventKey = this.getRecoveredTaskProviderRestartEventKey(task, run);
    if (await this.durableRuntime.getEvent(eventKey)) {
      return { providerPid: null, dispatched: false };
    }
    try {
      await this.prepareRecoveredTaskProviderSession(task, run.sessionId, employeeId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'PROJECT_SYNC_UNAVAILABLE' &&
          await this.durableRuntime.deferProjectRecovery(run.id, this.leaseOwnerId, run.sessionId, run.attempt)) {
        return { providerPid: null, dispatched: false, waitingForSync: true };
      }
      appendTaskSchedulerDebugLog('durable_runtime.session_prepare_deferred', {
        taskId: run.taskId, runId: run.id, sessionId: run.sessionId,
        code: (error as NodeJS.ErrnoException)?.code ?? 'SESSION_OR_PROJECT_UNAVAILABLE',
      });
      return { providerPid: null, dispatched: false };
    }
    await this.durableRuntime.appendEvent({
      runId: run.id,
      type: 'run.provider_restart_requested',
      idempotencyKey: eventKey,
      payload: { taskId: run.taskId, sessionId: run.sessionId },
    });
    this.recoveryRestartHistory.set(run.id, [...recentRestarts, now]);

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
        query: buildRecoveryResumePrompt({
          taskLabel,
          todos: readRecoveryTodos(sessionPath),
          previousResumes: recentRestarts.length,
        }),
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

    let autoApproveTools = taskExecution.autoApproveTools;
    const now = new Date().toISOString();

    // Merge against the latest session config so a concurrent Stop or preference
    // change survives workspace repair. A valid config needs no write.
    const configPath = path.join(sessionPath, 'session-config.json');
    const { recoveredProject, projectVersion } = await import('./recovered-project');
    const checked = await recoveredProject(container.resolve(FileStorageManager), employeeId, configPath);
    await ensureSessionConfigFile(
      configPath,
      { autoApproveTools, createdAt: now, updatedAt: now },
      current => {
        if (typeof current.autoApproveTools === 'boolean') {
          autoApproveTools = current.autoApproveTools;
        }
        const configuredDirectory =
          coerceOptionalString(current.workingDirectory) ?? coerceOptionalString(current.project);
        if (projectVersion(current) !== checked.version) throw Error('Session project changed');
        const workspace = checked.directory ?? (!configuredDirectory ||
          isAppBundleExecutableDirectory(configuredDirectory) ? resolveAglitWorkspaceRoot() : null);
        if (workspace && workspace === current.project && workspace === current.workingDirectory &&
            current.autoApproveTools === autoApproveTools) return {};
        if (!workspace && current.autoApproveTools === autoApproveTools) return {};
        return {
          autoApproveTools,
          ...(workspace ? { project: workspace, workingDirectory: workspace } : {}),
          updatedAt: now,
        };
      }
    );
    setSessionAutoApproveTools(sessionId, autoApproveTools);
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
            `[TaskExecutionService] Failed to inspect recovered session scope ${configPath}:`,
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
      // A Pipeline QA checklist can finish while the provider is still writing
      // its final report. Keep the same run open until that turn closes.
      if (run.payload?.pipelineQa === true && await this.isTaskRunProviderActive(persistedRun)) {
        return true;
      }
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

    if (
      persistedRun?.id === run.id &&
      persistedRun.taskId === task.id &&
      (persistedRun.status === 'running' || persistedRun.status === 'pending') &&
      (await this.taskService.listTaskRuns(task.id))[0]?.id === run.id
    ) {
      await this.taskService.recordTaskRun(task.id, {
        ...persistedRun,
        status: 'cancelled',
        finishedAt: new Date().toISOString(),
        summary: 'Task run was cancelled.',
      });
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
    // Keep the previous pass's blocked rows out of the priority fence while
    // the new pass checks them. Clearing first races the concurrent due scan.
    const blockedThisPass = new Set<string>();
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
      let deferredFailedRetryAt: number | null = null;
      try {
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
                  if (!restart.providerPid && !restart.waitingForSync) {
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
          if (run.triggerKey === `${run.taskId}:pipeline:${run.id}` && run.payload?.pipelineRunId) {
            // Pipeline owns retries. Project the original terminal failure only
            // after its exact native provider has stopped, even across restart.
            if (run.finishedAt && !run.providerPid && latestRun?.id === run.id &&
                latestRun.chatSessionId === run.sessionId && ['pending', 'running'].includes(latestRun.status) &&
                !this.hasActiveRun(run.taskId) && !await this.isTaskRunProviderActive(latestRun)) {
              const current = await this.durableRuntime.get(run.id);
              if (current?.state === 'failed' && current.finishedAt === run.finishedAt) {
                await this.taskService.recordTaskRun(run.taskId, {
                  ...latestRun, status: 'failed', finishedAt: new Date(run.finishedAt).toISOString(),
                  errorDetails: 'The original Pipeline workflow provider failed.',
                });
              }
            }
            continue;
          }
          if (
            task?.status === 'active' &&
            latestRun?.id === run.id &&
            (latestRun.status === 'running' ||
              (latestRun.status === 'failed' && this.isRuntimeInterruptionFailure(latestRun)))
          ) {
            if (latestRun.status === 'failed') {
              const retryAt = await this.getAutomaticFailureRetryAt(task, latestRun, new Date());
              if (!retryAt) continue;
              if (retryAt.getTime() > Date.now()) {
                deferredFailedRetryAt = retryAt.getTime();
                continue;
              }
            }
            const limitCooldown = await readTaskProviderLimitCooldown();
            if (limitCooldown.active) {
              deferredFailedRetryAt = Math.max(limitCooldown.untilMs, Date.now() + 60_000);
              continue;
            }
            const resumed = await this.durableRuntime.resume(run.id);
            appendTaskSchedulerDebugLog('durable_runtime.interrupted_run_requeued', {
              taskId: run.taskId,
              runId: run.id,
              sessionId: run.sessionId,
              resumed,
            });
            if (resumed) this.scheduler.requestPass();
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
            blockedThisPass.add(run.id);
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
        // Review submissions can retain a waiting row after provider release.
        // Claiming it increments the attempt and reserves a slot, but restart
        // refuses disabled tasks and requeues them forever. Preserve live
        // providers and leave the review status for an explicit continuation.
        if (!recoveredProviderPid && task?.status === 'ready_for_review') {
          blockedThisPass.add(run.id);
          continue;
        }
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
        // A live owner can be adopted during backoff. Only delay starting a replacement.
        if (!recoveredProviderPid) {
          const now = Date.now();
          if (this.getRecoveredProviderRetry(run.id, now).retryAt > now) continue;
          if ((await readTaskProviderLimitCooldown()).active) continue;
        }
        if (!recoveredProviderPid && run.waitReason === 'Waiting for sync') {
          if (!task || !run.sessionId || isTaskSchedulingDisabled(task) ||
              isTaskTerminalForAutomaticScheduling(task) || run.availableAt > Date.now() ||
              wasSessionUserCancelled(run.sessionId)) continue;
          const employeeId = getConfiguredTaskEmployeeId(task);
          if (!employeeId) continue;
          const { projectReadyForRecovery } = await import('./recovered-project');
          const file = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', run.sessionId, 'session-config.json');
          if (!projectReadyForRecovery(container.resolve(FileStorageManager), employeeId, file, run.id)) continue;
        }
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
          Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000), task
        );
        if (!claimed) {
          recoveryAdmission?.reservation.release();
          // A group that denied this claim (including a paused, zero-limit
          // group) cannot use the free provider slot. Retry in maintenance
          // without preventing unrelated groups from starting in the meantime.
          if (task && taskGroup(task)) blockedThisPass.add(run.id);
          continue;
        }
        // recoverExpired() deliberately clears provider_pid when it relinquishes an expired lease.
        // The provider process itself may still be alive and connected through the stable supervisor,
        // so recover its exact task/session identity before launching a replacement.
        let providerRestartDispatched = false;
        try {
          if (!recoveredProviderPid && task) {
            const restart = await this.restartRecoveredTaskProvider(task, claimed);
            if (restart.waitingForSync) continue;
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
          const retryClock = Date.now();
          const { recentRestarts, retryAt } = this.getRecoveredProviderRetry(run.id, retryClock);
          if (retryAt <= retryClock) {
            this.recoveryRestartHistory.set(run.id, [...recentRestarts, retryClock]);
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
        if (run.state === 'failed') {
          // A retry that is not due yet stays a candidate. Retiring it here left transient
          // failures unretried until the next app restart.
          if (deferredFailedRetryAt !== null) {
            this.deferredFailedDurableRunRetryAt.set(run.id, deferredFailedRetryAt);
          } else {
            this.deferredFailedDurableRunRetryAt.delete(run.id);
            this.reconciledFailedDurableRunIds.add(run.id);
          }
        }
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
    this.dependencyBlockedDurableRunIds = blockedThisPass;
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
    const inactiveTaskRunIds = new Set<string>();
    let inspectedFailedRun = false;
    for (const run of candidates) {
      // Historical reconciliation may read a large session. Inspect at most one
      // failure per pass, before any expensive task/session projection reads, so
      // work resumed during this pass can enter the next live recovery snapshot.
      if (run.state === 'failed') {
        if (inspectedFailedRun || this.reconciledFailedDurableRunIds.has(run.id)) continue;
        if ((this.deferredFailedDurableRunRetryAt.get(run.id) ?? 0) > Date.now()) continue;
        inspectedFailedRun = true;
      }
      const task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
      if (task?.delegatedExecution?.role === 'manager') {
        if (run.state === 'failed') this.reconciledFailedDurableRunIds.add(run.id);
        continue;
      }
      if (task?.status !== 'active') inactiveTaskRunIds.add(run.id);
      runs.push(run);
    }
    this.inactiveTaskDurableRunIds = inactiveTaskRunIds;
    return runs;
  }

  private updateDurableRecoveryProjection(runs: readonly DurableTaskRun[]): void {
    const liveRuns = runs.filter(
      run => run.state === 'waiting' || run.state === 'starting' || run.state === 'running'
    );
    this.durableRecoveryTaskIds = new Set(liveRuns.map(run => run.taskId));
    const priorityRank: Record<DurableTaskPriority, number> = { p0: 0, p1: 1, p2: 2 };
    const now = Date.now();
    this.durableRecoveryPriorityBarrier =
      liveRuns
        .filter(run =>
          run.state === 'waiting' &&
          // A never-started admission (attempt 0) is launched by the due scan, not by recovery,
          // and maintenance skips it. Counting it fenced every due task behind a row nothing
          // would ever start (Mike, EFTO-1036 waiting since 2026-12-07 held all retries).
          run.attempt > 0 &&
          // A pending workspace probe has no provider to reserve. Maintenance
          // still checks readiness and claims the original run when it can.
          run.waitReason !== 'Waiting for sync' &&
          !this.dependencyBlockedDurableRunIds.has(run.id) &&
          !this.inactiveTaskDurableRunIds.has(run.id) &&
          this.getRecoveredProviderRetry(run.id, now).retryAt <= now
        )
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

  async stop(reason = 'shutdown'): Promise<void> {
    if (this.disposed) return;
    appendTaskSchedulerDebugLog('stop', {
      reason,
      hadTimer: Boolean(this.taskTruthMaintenanceTimer),
      scheduledPassInFlight: this.scheduler.busy,
      taskTruthMaintenanceInFlight: Boolean(this.taskTruthMaintenanceInFlight),
    });
    this.disposed = true;
    this.slots?.stop();
    this.releaseImmediateTaskListener?.();
    this.releaseImmediateTaskListener = undefined;
    this.releaseSessionEndListener?.();
    this.releaseSessionEndListener = undefined;
    for (const timer of this.endedProviderChecks) clearTimeout(timer);
    this.endedProviderChecks.clear();
    this.scheduler.stop();
    this.unsubscribePausedWaitChanges?.();
    this.unsubscribePausedWaitChanges = null;
    this.pausedWaitSnapshot = null;
    this.userReplyWatches.close();
    const released = this.durableRuntime.releaseLease(this.leaseKey, this.leaseOwnerId).catch(error => {
      appendTaskSchedulerDebugLog('stop.durable_lease_release_error', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    if (this.taskProgressTimer) {
      clearInterval(this.taskProgressTimer);
      this.taskProgressTimer = null;
    }
    if (this.taskTruthMaintenanceTimer) {
      clearInterval(this.taskTruthMaintenanceTimer);
      this.taskTruthMaintenanceTimer = null;
    }
    await released;
    console.log('🛑 [TaskScheduler] Stopped');
  }

  private runTaskProgressCadenceIfIdle(source: 'Initial' | 'Scheduled'): void {
    if (
      this.disposed ||
      this.taskProgressInFlight ||
      this.scheduler.busy ||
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

  private runTaskTruthMaintenanceIfIdle(): void {
    if (
      this.disposed ||
      this.taskTruthMaintenanceInFlight ||
      this.scheduler.busy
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
        await this.taskService.drainTaskCompletions();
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

  /** Resolves true when the pass found nothing to supervise, so the scheduler may back off. */
  private async runBackgroundPass(source: ScheduledPassSource): Promise<boolean> {
    // A missed lease during a Desktop handoff says nothing about queued work.
    // Retry on the usual tick instead of doubling the idle delay.
    if (!(await this.tryOwnSchedulerLease(source))) return false;
    if (this.disposed) return true;
    const { recoverTaskReassignments } = await import('../devices/task-reassignment');
    void recoverTaskReassignments(container.resolve(FileStorageManager)).catch(error =>
      console.warn('[TaskScheduler] Task reassignment recovery unavailable:', error instanceof Error ? error.message : 'unknown'));
    if (!(await this.canContinueAutomaticScheduling())) return false;
    await this.taskSlots().restore().catch(() => console.warn('[TaskSlots] Pending receipts unavailable'));
    void import('./manifest-queue').then(({ refill }) =>
      refill(container.resolve(FileStorageManager),
        () => !isTaskResumptionDisabled() && !this.disposed && this.canContinueAutomaticScheduling(),
        () => this.scheduler.requestRefill()))
      .catch(() => console.warn('[TaskScheduler] Manifest queue unavailable'));
    await this.resumeSatisfiedWaits();
    if (this.disposed) return true;
    await this.autoContinueParkedReplies();
    if (this.disposed) return true;
    appendTaskSchedulerDebugLog('tick.schedule', { source });
    await this.scanDueTasks();
    return this.isSchedulerIdle();
  }

  private async isSchedulerIdle(): Promise<boolean> {
    const activeRuns = await this.getActiveRunCount();
    const horizon = Date.now() + TaskSchedulerService.MAX_IDLE_PASS_INTERVAL_MS;
    const busyTask = activeRuns > 0 ? undefined : this.scheduledTaskSnapshot.find(task => {
      if (task.status === 'paused' && task.waitingCondition) return true;
      if (task.waitingCondition?.type === 'concurrency_available') return true;
      if (task.trigger?.some(trigger => trigger.type === 'email')) return true;
      const nextRunAt = task.nextRunAt ? Date.parse(task.nextRunAt) : NaN;
      return Number.isFinite(nextRunAt) && nextRunAt <= horizon;
    });
    const idle = activeRuns === 0 && !busyTask && !this.autoContinuePending;
    appendRepeatedTaskSchedulerDebugLog('tick.idle', {
      idle,
      activeRuns,
      busyTaskId: busyTask?.ticketId ?? busyTask?.id ?? null,
    });
    return idle;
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
    this.scheduler.requestPass();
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
        console.warn('[TaskExecutionService] Failed to enumerate agent session roots:', error);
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
            `[TaskExecutionService] Failed to read active task session config ${configPath}:`,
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

  // A successful hourly turn can leave its original Codex process listening for a
  // reply. Only the next time trigger can reuse it. All other owners still block.
  private async canReuseScheduledChat(task: Task, sessionId: string, pid: number): Promise<boolean> {
    const trigger = getTimeTrigger(task.trigger);
    const recurring = !task.reportHandoffPolicy && trigger && trigger.frequency !== 'once';
    const hourly = task.reportHandoffPolicy === 'hourly_persistent_chat' && trigger?.frequency === 'hourly';
    if (task.status !== 'active' || (!recurring && !hourly) ||
        task.chatSessionId !== sessionId || task.reassignment || task.waitingReason || task.waitingCondition ||
        task.trigger?.length !== 1 ||
        !(Date.parse(task.nextRunAt ?? '') <= Date.now())) return false;
    let prior = await this.getLatestTaskRun(task.id);
    if (recurring && prior?.status === 'running' && prior.chatSessionId === sessionId) {
      const parked = await this.durableRuntime.get(prior.id);
      if (parked?.state !== 'paused' || parked.taskId !== task.id ||
          !await this.finishIdleCodexReply(task, prior, parked)) return false;
      prior = await this.taskService.getTaskRun(task.id, parked.id);
    }
    if (!prior || prior.status !== 'succeeded' || prior.chatSessionId !== sessionId) return false;
    const turn = await this.readTaskRunLifecycle(prior, task);
    if (!turn || turn.state !== 'completed' || turn.source !== 'codex' || !turn.turn_id ||
        turn.session_id !== sessionId || turn.updated_at !== Date.parse(prior.finishedAt ?? '')) return false;
    const { PausedToolService } = await import('../../runtime/desktop-approvals');
    const approvals = container.resolve(PausedToolService);
    await approvals.ensureStorageLoaded();
    // A manual wait can exist without a history entry. It still owns the chat.
    const previous = await this.durableRuntime.get(prior.id);
    if (previous?.taskId !== task.id || previous.sessionId !== sessionId ||
        previous.triggerKind !== 'time' || previous.state !== 'succeeded') return false;
    const latest = await this.durableRuntime.getPrerequisiteState(task.id);
    if (latest?.state !== 'succeeded' || latest.hasUnfinished || latest.updatedAt !== previous.updatedAt) return false;
    return this.isIdleReplyOwner(task, prior.id, sessionId, turn.employee_id, pid, approvals);
  }

  private async hasActiveProviderForTask(task: Task, scheduled = false): Promise<boolean> {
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
        if (scheduled && invocationTaskId === task.id && linkedChatSessionId &&
            invocation.sessionId === linkedChatSessionId && invocation.status === 'stopped' &&
            invocation.awaitingUserMessage && await this.canReuseScheduledChat(task, linkedChatSessionId, invocation.pid)) {
          continue;
        }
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

  private async hasLivePausedTaskQuestion(
    task: Task,
    run: DurableTaskRun,
    employeeId: string,
    sessionId: string
  ): Promise<boolean> {
    if ((task.status !== 'paused' && task.status !== 'active') || isDurableWaitPause(task, run)) return false;
    const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
    const findOwner = () => {
      const owners = getResidentProviderInvocations('runtime').filter(owner => owner.sessionId === sessionId);
      if (owners.length !== 1) return null;
      const owner = owners[0];
      return owner.employeeId === employeeId && owner.taskId === task.id && owner.sessionPath === sessionPath &&
        owner.provider === 'codex' && owner.pausedByUser !== true && owner.finalized !== true &&
        owner.prewarm !== true && owner.hiddenUntilUserMessage !== true &&
        (owner.status === 'active' || (owner.status === 'stopped' && owner.awaitingUserMessage === true))
        ? owner : null;
    };
    const owner = findOwner();
    if (!owner) return false;
    try {
      const config = JSON.parse(await fs.promises.readFile(path.join(sessionPath, 'session-config.json'), 'utf8'));
      if (config.employeeId !== employeeId || config.taskId !== task.id || config.taskRunId !== run.id ||
          config.pausedByUser === true || config.terminalReason != null) return false;
      const lifecycle = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', { employeeId, sessionId });
      if (lifecycle?.state !== 'awaiting_input' || !(await this.isManagedProviderProcessAlive(owner.pid))) return false;
      const currentOwner = findOwner();
      return Boolean(currentOwner?.pid === owner.pid && currentOwner.streamId === owner.streamId &&
        !wasSessionUserCancelled(sessionId) && !isSessionProviderExplicitlyReleased(sessionId) &&
        !isSessionPersistentlyTerminal(sessionId, employeeId));
    } catch {
      return false;
    }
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
    if (!owner || wasSessionUserCancelled(sessionId) || isSessionProviderExplicitlyReleased(sessionId)) return false;
    const readBoundConfig = async (startedAt: number | undefined) => {
      const config = JSON.parse(await fs.promises.readFile(path.join(sessionPath, 'session-config.json'), 'utf8'));
      // A resumed provider can retain the previous turn's completion marker.
      // Only a strictly newer, verified owner can receive a reply past it.
      const previousTurn = config.terminalReason === 'completed' && startedAt !== undefined &&
        Number.isSafeInteger(config.terminalAt) && config.terminalAt > 0 && config.terminalAt < startedAt;
      return config.employeeId === employeeId && config.taskId === task.id && config.taskRunId === run.id &&
        (config.terminalReason == null || previousTurn) && config.pausedAction == null &&
        (config.pausedByUser == null || config.pausedByUser === false) &&
        (config.pauseReason == null || config.pauseReason === '') &&
        (config.pendingApprovals == null ||
          (Array.isArray(config.pendingApprovals) && config.pendingApprovals.length === 0));
    };
    try {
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
      const startedAt: number | undefined = Number.isSafeInteger(persistedOwner.startTime) &&
        persistedOwner.startTime > 0 && persistedOwner.startTime <= Date.now() ? persistedOwner.startTime : undefined;
      if (!(await readBoundConfig(startedAt))) return false;
      const [currentTask, currentRun] = await Promise.all([
        this.taskService.getTaskForLifecycle(task.id), this.durableRuntime.get(run.id),
      ]);
      if (!(await readBoundConfig(startedAt))) return false;
      const currentOwner = activeOwner();
      return Boolean(currentTask && currentRun && eligible(currentTask, currentRun) &&
        currentOwner?.pid === owner.pid && currentOwner.streamId === owner.streamId &&
        !wasSessionUserCancelled(sessionId) &&
        !isSessionProviderExplicitlyReleased(sessionId) &&
        readSessionTerminalReason(sessionId, employeeId, sessionPath, startedAt) === null);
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
      clientMessageId?: string;
      focus?: boolean;
      author?: TaskContinuationAuthor;
      isMarkdown?: boolean;
      userMetadata?: TaskContinuationSender['userMetadata'];
      automaticCompletionReport?: boolean;
    }
  ): Promise<{
    runId: string;
    sessionId: string;
    employeeId: string;
    delivery: FollowUpDelivery | 'queued_for_capacity';
  } | null> {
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
          (await readPersistedChatDispatchEvidence(employeeId, sessionId)).sessionPresent));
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
    // A continuation into a paused task is a resume. A paused durable row goes through
    // resumeTaskRun below; any other row (including one just restored above) must reactivate
    // the task the same way, or the follow-up dispatcher refuses to launch a paused task's
    // chat and the message is never read. A follow-up to a completed, cancelled or in-review
    // task reopens it the same way: finished tasks always take follow-ups.
    const reopensFinishedTask = ['completed', 'cancelled', 'ready_for_review'].includes(task.status);
    if ((task.status === 'paused' || reopensFinishedTask) && run.state !== 'paused') {
      this.pendingUserMessageService.discardMatching(sessionId, {
        messagePrefix: LEGACY_TASK_PROVIDER_RECOVERY_MESSAGE_PREFIX,
      });
      await clearReleasedProviderInvocationsForSession(sessionId);
      clearUserCancelledFlag(sessionId);
      resumePausedSession(sessionId);
      await clearSessionTerminalState(sessionId, employeeId);
      await this.taskService.updateTask(task.id, {
        status: 'active',
        nextRunAt: null,
        waitingReason: null,
        waitingResourceKey: null,
        waitingCondition: null,
        ...(reopensFinishedTask ? { resolution: null, resolutionNote: null } : {}),
      });
      appendTaskSchedulerDebugLog('task.continuation.reactivated_paused_task', {
        taskId: task.id,
        runId: run.id,
        sessionId,
        runState: run.state,
        priorTaskStatus: task.status,
      });
    }

    let activeRun: DurableTaskRun | null = run;
    let providerAlive = false;
    let livePausedDelivery = false;
    // EFTO-406: set when the follow-up runs as a chat turn beside a registered durable wake-up.
    let durableWaitDelivery = false;
    // A run waiting for its first resource lease has no task-run record to reopen.
    // Save the reply in the same mailbox. Only the scheduler may acquire the lease
    // and start this turn, even if the resource becomes free during the send.
    const waitingForResource = task.status === 'active' && run.state === 'paused' &&
      run.waitCondition?.type === 'resource_available';
    if (waitingForResource) {
      if (isTaskSchedulingDisabled(task) || task.chatSessionId !== sessionId ||
          !run.resourceKey || task.waitingResourceKey !== run.resourceKey ||
          task.waitingCondition?.type !== 'resource_available' ||
          task.waitingCondition.resource_key !== run.resourceKey ||
          run.waitCondition?.resource_key !== run.resourceKey) return null;
    } else if (run.state === 'waiting') {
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
      (await this.hasLivePausedTaskQuestion(task, run, employeeId, sessionId) ||
        await this.canQueuePausedTaskContinuation(task, run, employeeId, sessionId))) {
      // A reply can pause the durable row while its healthy provider continues a turn.
      // Message delivery does not reopen that row or acquire another provider lease.
      providerAlive = true;
      livePausedDelivery = true;
    } else if (isDurableWaitPause(task, run)) {
      // The run is paused on a registered wake-up (p1_system wait until). Resuming it would
      // clear that wake-up, so a teammate or user follow-up runs as an ordinary chat turn and the
      // paused row keeps its condition; resumeSatisfiedWaits still wakes it on time (EFTO-406).
      providerAlive = true;
      livePausedDelivery = true;
      durableWaitDelivery = true;
      appendTaskSchedulerDebugLog('task.continuation.durable_wait_preserved', {
        taskId: task.id,
        runId: run.id,
        sessionId,
      });
    } else {
      activeRun = await this.resumeTaskRun(task, run.id, {
        deferTick: true,
      });
    }
    if (!activeRun) return null;

    let continuationReservation: { release(): void } | undefined;
    let queuedForCapacity = waitingForResource;
    // The run this reply belongs to is being started by another owner (durable maintenance, or a
    // runtime that has not taken the scheduler lease yet right after an update). Never launch
    // through its identity, but keep the reply: persist it for that provider's next turn instead
    // of refusing the operator with 409.
    const queueForStartingOwner = async (): Promise<boolean> => {
      const current = await this.durableRuntime.get(run.id);
      if (
        current?.taskId !== task.id ||
        current.sessionId !== sessionId ||
        !['waiting', 'starting', 'running'].includes(current.state)
      ) {
        return false;
      }
      activeRun = current;
      queuedForCapacity = true;
      appendTaskSchedulerDebugLog('task.continuation.queued_for_starting_owner', {
        taskId: task.id,
        runId: current.id,
        sessionId,
        state: current.state,
        ownerId: current.ownerId,
      });
      return true;
    };
    // A failed requeue may mean another owner won the lease. Never launch through its identity.
    if (!queuedForCapacity && !providerAlive && activeRun.state !== 'waiting' && !(await queueForStartingOwner())) {
      return null;
    }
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
            Math.max(DEFAULT_TASK_PROVIDER_STARTUP_GRACE_MS, 5 * 60_000), task
          );
          if (!activeRun || activeRun.ownerId !== this.leaseOwnerId) {
            continuationReservation.release();
            continuationReservation = undefined;
            if (!(await queueForStartingOwner())) return null;
          }
        } catch (error) {
          continuationReservation?.release();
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
          ...(input.isMarkdown === true ? { isMarkdown: true } : {}),
          ...(input.clientMessageId ? { client_message_id: input.clientMessageId } : {}),
          // Persist the follow-up even when saturated, without claiming or launching a provider.
          // A follow-up beside a durable wait still needs its own chat turn launched.
          resume_inactive_session: (!queuedForCapacity && !livePausedDelivery) || durableWaitDelivery,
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
              ...(input.userMetadata ?? {}),
              explicitTaskContinuation: true,
              livePausedTaskContinuation: livePausedDelivery,
            },
          },
          input.author
        )
      );
    } catch (error) {
      continuationReservation?.release();
      if (!livePausedDelivery) this.scheduler.requestPass();
      throw error;
    }
    if (result.isError) {
      continuationReservation?.release();
      if (!livePausedDelivery) this.scheduler.requestPass();
      throw new Error(`Task ${task.id} continuation chat dispatch failed.`);
    }
    // A non-error receipt only means the mailbox accepted the message. "Continued" requires
    // that something reads it now; a parked owner or a declined launch is an explicit failure.
    let delivery: FollowUpDelivery | 'queued_for_capacity' = 'queued_for_capacity';
    if (!queuedForCapacity) {
      try {
        delivery = requireDeliveredTaskContinuation(
          sessionId,
          result._meta as Record<string, unknown> | undefined
        );
      } catch (error) {
        continuationReservation?.release();
        if (!livePausedDelivery) this.scheduler.requestPass();
        appendTaskSchedulerDebugLog('task.continuation.not_delivered', {
          taskId: task.id,
          ticketId: task.ticketId,
          runId: activeRun.id,
          sessionId,
          delivery: (result._meta as Record<string, unknown> | undefined)?.delivery ?? null,
          blocker: error instanceof FollowUpNotDeliveredError ? error.blocker : String(error),
        });
        throw error;
      }
    }

    // Keep a metadata-only receipt for explicit task follow-ups, including
    // live answers that never launch another run. A retry with the same
    // client ID is one intervention. Never retry delivery for a metrics error.
    if (!input.automaticCompletionReport) {
      const receipt = createHash('sha256').update(JSON.stringify([
        task.id, sessionId, input.clientMessageId || continuationId,
      ])).digest('hex');
      try {
        await this.durableRuntime.appendEvent({
          runId: activeRun.id, type: 'task.follow_up',
          idempotencyKey: 'task.follow_up:' + receipt, payload: { delivery },
        });
      } catch {
        console.warn('[TaskScheduler] Follow-up metrics unavailable');
      }
    }
    if (!livePausedDelivery) {
      await this.emitTaskChatReady(
        task,
        { runId: activeRun.id, sessionId, logs: [] },
        employeeId,
        sessionId,
        continuationId
      );
      this.scheduler.requestPass();
    }
    appendTaskSchedulerDebugLog(
      queuedForCapacity ? 'task.continuation.queued' : 'task.continuation.dispatched',
      {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: activeRun.id,
        sessionId,
        delivery,
      }
    );
    return { runId: activeRun.id, sessionId, employeeId, delivery };
  }

  /** Persist dormancy before provider release so recovery cannot mistake it for a crash. */
  public async pauseTaskRunForProviderRelease(
    sessionId: string,
    reason: string,
    options: { cancelRunIfTaskMissing?: boolean } = {}
  ): Promise<DurableTaskRun | null> {
    const run = (await this.durableRuntime.list(500))
      .filter(
        candidate =>
          candidate.sessionId === sessionId &&
          ['waiting', 'starting', 'running', 'paused'].includes(candidate.state)
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!run) return null;
    // The execution lookup returns null for a saved task whose definition is no longer
    // runnable. Pausing needs only the record, so that task can still be stopped.
    const task = await this.taskService.getTaskForLifecycle(run.taskId);
    if (!task) {
      // Nothing can resume a run whose task record is gone, so an explicit chat stop
      // cancels it instead of leaving the chat "queued".
      if (
        options.cancelRunIfTaskMissing &&
        (await cancelOrphanedDurableTaskRun(this.durableRuntime, run.taskId, run.id, this.leaseOwnerId))
      ) {
        appendTaskSchedulerDebugLog('durable_runtime.missing_task_run_cancelled', {
          taskId: run.taskId,
          runId: run.id,
          sessionId,
          reason,
        });
        return null;
      }
      throw new Error(`Cannot release provider: task ${run.taskId} is missing.`);
    }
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
    const parked = await this.taskService.updateTask(task.id, {
      status: 'paused',
      nextRunAt: null,
      waitingReason: run.waitReason || reason,
      waitingResourceKey: run.resourceKey,
      waitingCondition: run.waitCondition,
    }, undefined, { preserveCompleted: true });
    if (isTaskTerminalForAutomaticScheduling(parked)) {
      await this.retirePausedRunsForTerminalTask(parked);
      return null;
    }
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
          // An exact runId may name a queued run, e.g. one attachDurableWaitRun reopened parked.
          (['starting', 'running', 'paused'].includes(candidate.state) ||
            (Boolean(input.runId) && candidate.state === 'waiting')) &&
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
          'For external readiness (Dev or a URL healthy, a release landing), use p1_system action="wait" with until. ' +
          'Resolve credentials and broken tools yourself first.'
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
    const parked = await this.taskService.updateTask(input.task.id, {
      status: 'paused',
      nextRunAt: null,
      waitingReason: input.reason,
      waitingResourceKey: resourceKey ?? null,
      waitingCondition: input.condition,
    }, undefined, { preserveCompleted: true });
    if (isTaskTerminalForAutomaticScheduling(parked)) {
      await this.retirePausedRunsForTerminalTask(parked);
      throw new Error('Task closed before the wait was registered.');
    }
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
   * Find or reattach the durable run that a chat's `p1_system wait until` pauses (EFTO-406).
   * A task chat's run is often not `running` when its agent asks for a wake-up: an earlier
   * durable wait leaves it `paused` while user follow-ups execute as ordinary chat turns, and
   * a finished turn leaves it `succeeded`. Such runs are reopened parked (available far in the
   * future, so no scheduler can claim and launch them) and then paused on the new condition.
   */
  public async attachDurableWaitRun(
    sessionId: string
  ): Promise<{ task: Task; runId: string; reattachedFrom: DurableTaskRun['state'] | null } | null> {
    const { selectDurableWaitRun } = await import('./durable-wait-run-selection');
    const runs = (await this.durableRuntime.list(500)).filter(run => run.sessionId === sessionId);
    const tasks = new Map<string, Task | null>();
    for (const taskId of new Set(runs.map(run => run.taskId))) {
      tasks.set(taskId, await this.taskService.getTask(taskId).catch(() => null));
    }
    const selection = selectDurableWaitRun(runs, sessionId, taskId => {
      const task = tasks.get(taskId);
      return Boolean(task) && !isTaskTerminalForAutomaticScheduling(task!);
    });
    const parkedUntil = Date.now() + 365 * 24 * 60 * 60 * 1000;
    if (selection.kind === 'none') {
      // A chat bound to an open task but with no run of its own (for example a follow-up turn
      // after the run was removed): create a parked run, available far in the future so no
      // scheduler launches it, for the wake-up to pause on.
      const boundTask = await this.taskService.resolveTaskBySessionId(sessionId).catch(() => null);
      if (!boundTask || isTaskTerminalForAutomaticScheduling(boundTask)) return null;
      const runId = randomUUID();
      const startedAt = new Date().toISOString();
      await this.taskService.recordTaskRun(boundTask.id, {
        id: runId,
        status: 'running',
        chatSessionId: sessionId,
        startedAt,
        summary: `Task "${boundTask.name || boundTask.id}" is waiting on a durable wake-up.`,
      });
      const created = await this.taskRunEnqueue.enqueue({
        taskId: boundTask.id,
        runId,
        sessionId,
        priority: boundTask.priority === 'p0' || boundTask.priority === 'p1' ? boundTask.priority : 'p2',
        availableAt: parkedUntil,
        trigger: {
          kind: 'manual',
          key: `durable-wait:${sessionId}:${runId}`,
          occurredAt: Date.parse(startedAt),
          payload: { durableWaitRunCreated: true },
        },
      });
      appendTaskSchedulerDebugLog('durable_wait.run_created', {
        taskId: boundTask.id,
        runId: created.run.id,
        sessionId,
        deduplicated: created.deduplicated,
      });
      return created.run.id === runId
        ? { task: boundTask, runId, reattachedFrom: null }
        : null;
    }
    const { run } = selection;
    const task = tasks.get(run.taskId)!;
    if (selection.kind !== 'parked') return { task, runId: run.id, reattachedFrom: null };
    const reopened =
      run.state === 'succeeded'
        ? await this.durableRuntime.reopenSucceededContinuation(run.id, parkedUntil)
        : await this.durableRuntime.resume(run.id, parkedUntil);
    appendTaskSchedulerDebugLog('durable_wait.run_reattached', {
      taskId: task.id,
      runId: run.id,
      sessionId,
      priorState: run.state,
      reopened,
    });
    return reopened ? { task, runId: run.id, reattachedFrom: run.state } : null;
  }

  public async resumeTaskRun(
    task: Task,
    runId?: string,
    options: {
      deferTick?: boolean;
      automaticWait?: { run: DurableTaskRun; recordWake?: () => Promise<void> };
    } = {}
  ): Promise<DurableTaskRun | null> {
    const directRun = runId ? await this.durableRuntime.get(runId) : null;
    const expectedWait = options.automaticWait?.run;
    if (expectedWait && (
      directRun?.state !== 'paused' ||
      directRun.updatedAt !== expectedWait.updatedAt ||
      directRun.sessionId !== expectedWait.sessionId ||
      directRun.resourceKey !== expectedWait.resourceKey ||
      JSON.stringify(directRun.waitCondition) !== JSON.stringify(expectedWait.waitCondition) ||
      isTaskTerminalForAutomaticScheduling(task)
    )) return null;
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
    // A resource wait can be replaced by a chat wait before the first claim.
    // Neither has a task-run projection until runTaskNow claims the resource.
    const beforeFirstClaim = run.attempt === 0 && run.startedAt === null && run.finishedAt === null &&
      run.ownerId === null && run.providerPid === null && run.leaseExpiresAt === null;
    const firstGroupWait = beforeFirstClaim && expectedWait?.waitCondition?.type === 'concurrency_available';
    if (firstGroupWait && (task.status !== 'active' || isTaskSchedulingDisabled(task) ||
        // A first admission wait can predate the task chat projection.
        // Only accept the exact generated session of this durable run in that case.
        !run.sessionId || (task.chatSessionId ?? `task-${task.id}-${run.id}`) !== run.sessionId ||
        !isDeepStrictEqual(task.waitingCondition, run.waitCondition))) return null;
    const firstResourceWait = beforeFirstClaim && expectedWait?.waitCondition?.type === 'resource_available';
    if (firstResourceWait && (
      task.status !== 'active' || isTaskSchedulingDisabled(task) ||
      !run.sessionId || task.chatSessionId !== run.sessionId ||
      !run.resourceKey || task.waitingResourceKey !== run.resourceKey ||
      task.waitingCondition?.type !== 'resource_available' ||
      task.waitingCondition.resource_key !== run.resourceKey ||
      run.waitCondition?.resource_key !== run.resourceKey
    )) return null;
    const firstChatWait = beforeFirstClaim && isDurableWaitCondition(expectedWait?.waitCondition);
    if (firstChatWait && (
      task.status !== 'paused' || task.delegatedExecution?.role === 'manager' ||
      !run.sessionId || task.chatSessionId !== run.sessionId ||
      run.waitCondition?.session_id !== run.sessionId ||
      (task.waitingResourceKey ?? null) !== run.resourceKey ||
      !isDeepStrictEqual(task.waitingCondition, run.waitCondition)
    )) return null;
    if (run.state === 'paused' && run.sessionId) {
      await pruneReusedInMemoryProviderPidsForSession(run.sessionId);
      if (expectedWait && (wasSessionUserCancelled(run.sessionId) ||
          getResidentProviderInvocations().some(owner => owner.sessionId === run.sessionId &&
            (owner.hasPendingApproval || owner.pausedByUser)))) return null;
      // A Codex process stays resident after its turn completes, stopped and awaiting the next
      // message, and never exits by itself. That idle resident takes the resumed turn; only a
      // provider still running a turn blocks resume (otherwise a paused task never resumes).
      if (
        getResidentProviderInvocations().some(
          invocation =>
            invocation.sessionId === run.sessionId &&
            !(invocation.status === 'stopped' && invocation.awaitingUserMessage === true)
        )
      ) {
        throw new Error(
          'The paused task provider is still exiting; retry resume after it releases capacity.'
        );
      }
    }
    if (expectedWait && run.sessionId) {
      // A condition may become true while its source chat is being handed off.
      // Leave the wake intact until the transfer settles or returns to this chat.
      const { assertTaskNotReassigning } = await import('../devices/task-reassignment-state');
      try {
        assertTaskNotReassigning(PathManager.getUserDataPath(), run.taskId, run.sessionId, run.id);
      } catch (error) {
        if ((error as { code?: string })?.code === 'task_reassigned') return null;
        throw error;
      }
    }
    await options.automaticWait?.recordWake?.();
    if (!firstGroupWait && !firstResourceWait && run.sessionId) {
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
    if (!persistedRun && !firstGroupWait && !firstResourceWait && !firstChatWait) {
      throw new Error(
        `Cannot resume durable run ${run.id}: its persisted task-run projection is missing.`
      );
    }
    // Resuming is itself a continuation request. Reopen the existing projection
    // consistently, whether the previous turn paused, replied, failed, or was cancelled.
    // Automatic recovery calls this method only for paused durable runs.
    const projectionToReopen = persistedRun && (
      persistedRun.status === 'succeeded' ||
      persistedRun.status === 'failed' ||
      persistedRun.status === 'cancelled'
    ) ? persistedRun : null;
    const resumeSucceededRun = run.state === 'succeeded';
    if (projectionToReopen) {
      const {
        finishedAt: _finishedAt,
        errorDetails: _errorDetails,
        ...reopenedPersistedRun
      } = projectionToReopen;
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
    const resumed = await this.taskService.updateTask(task.id, {
      status: 'active',
      nextRunAt: null,
      waitingReason: null,
      waitingResourceKey: null,
      waitingCondition: null,
    }, undefined, { preserveCompleted: Boolean(options.automaticWait) });
    if (isTaskTerminalForAutomaticScheduling(resumed)) {
      await this.retirePausedRunsForTerminalTask(resumed);
      return null;
    }
    const durableReopened = resumeSucceededRun
      ? await this.durableRuntime.reopenSucceededContinuation(run.id)
      : await this.durableRuntime.resume(run.id);
    if (!durableReopened) {
      if (projectionToReopen) {
        await this.taskService.recordTaskRun(task.id, projectionToReopen);
      }
      await this.taskService.updateTask(task.id, {
        status: task.status,
        nextRunAt: null,
      }, undefined, { preserveCompleted: true });
      return null;
    }
    appendTaskSchedulerDebugLog('durable_runtime.resume_committed', {
      taskId: task.id,
      runId: run.id,
      sessionId: run.sessionId,
      priorState: run.state,
    });
    if (!options.deferTick) {
      this.scheduler.requestPass();
    }
    return (await this.durableRuntime.get(run.id))!;
  }

  public async stopTaskForTerminalStatus(
    task: Task,
    options: { callerSessionId?: string; fromProvider?: boolean; excludeToolExecutionId?: string } = {}
  ): Promise<{
    cancelRequested: boolean;
    providerTerminated: boolean;
    runReconciled: boolean;
  }> {
    const callerSessionId = options.callerSessionId?.trim();
    const wasCancelled = task.status === 'cancelled' || (task.status === 'completed' && task.resolution === 'cancelled');
    if (callerSessionId && isTaskTerminalForAutomaticScheduling(task) && (!wasCancelled || options.fromProvider)) {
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
      if (
        options.fromProvider &&
        callerSessionId &&
        (await this.durableRuntime.getActiveByTaskId(task.id))?.sessionId === callerSessionId
      ) {
        // Use the same graceful provider release as pause_until. A hard stop here
        // aborts the pause tool itself and can cut off its native history.
        const { releaseProviderInvocationsForSession } =
          await import('../chat/chat-orchestrator-service');
        const release = await releaseProviderInvocationsForSession(callerSessionId, {
          reason: 'Task paused',
        });
        if (!release.success) {
          throw new Error(
            `Task pause recorded, but provider release is incomplete: ${release.errors.join('; ')}`
          );
        }
        return { cancelRequested: false, providerTerminated: false, runReconciled: false };
      }
      await this.durableRuntime.pauseTask(task.id);
    }
    if (isTaskTerminalForAutomaticScheduling(task)) {
      // Durable maintenance retires waiting/running rows of terminal tasks, but its recovery
      // list skips paused rows. A parked pause_until wait would otherwise outlive the task and
      // be reopened by resumeSatisfiedWaits once its prerequisite completes.
      await this.retirePausedRunsForTerminalTask(task);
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
    const terminalReason = task.status === 'completed' && !wasCancelled ? 'completed' : 'cancelled';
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
      cancelActiveToolExecutions(sessionId: string, reason?: string, excludeToolExecutionId?: string): number;
    } | null = null;
    try {
      const { EmployeeManagementService } = await import('../agent/employee-management-service');
      employeeManagementService = container.isRegistered(EmployeeManagementService)
        ? container.resolve(EmployeeManagementService)
        : null;
    } catch {
      employeeManagementService = null;
    }
    // Finalizing hides live questions from the approval service. Retire them first,
    // after persisting cancellation and only for the task that owns this chat.
    if (wasCancelled && configuredEmployeeId && linkedSessionIds.size) {
      try {
        const { PausedToolService } = await import('../../runtime/desktop-approvals');
        const approvals = container.resolve(PausedToolService);
        await approvals.ensureStorageLoaded();
        for (const sessionId of linkedSessionIds) {
          const questions = approvals.listPendingApprovalsForSession(sessionId).filter(
            entry => entry.employeeId === configuredEmployeeId && entry.userInputRequest
          );
          if (!questions.length) continue;
          const config = readSessionConfig(employeeStoragePath(
            PathManager.getUserDataPath(), configuredEmployeeId, 'sessions', sessionId
          ));
          if (config?.taskId !== task.id || config.terminalReason !== 'cancelled') continue;
          for (const question of questions) {
            approvals.consumePendingApproval(question.id, {
              status: 'rejected', resolvedAt: new Date().toISOString(), message: 'Task was cancelled',
            });
          }
        }
      } catch (error) {
        console.warn('[TaskExecutionService] Could not retire cancelled task questions', task.id, error);
      }
    }
    for (const sessionId of linkedSessionIds) {
      markSessionAsFinalized(sessionId);
      cancelledToolExecutions +=
        employeeManagementService?.cancelActiveToolExecutions(
          sessionId,
          wasCancelled ? 'Task was cancelled' : task.status === 'paused' ? 'Task was paused' : 'Task was closed',
          options.excludeToolExecutionId
        ) ?? 0;
      providerTerminated =
        killProcessBySessionId(sessionId, 'SIGTERM', {
          markUserCancelled: terminalReason === 'cancelled',
        }) || providerTerminated;
      // The stable supervisor can route this update to a newer generation than
      // the provider owner. Use the same durable/session-scoped stop path as
      // the chat stop action; the current process's registry is insufficient.
      const coldStoppedProviders = coldStopPersistedProviderInvocationsForSession(sessionId, {
        markSessionCancelled: terminalReason === 'cancelled',
      });
      const coldStoppedResidentTrees = await coldStopResidentProviderProcessesForSession(sessionId);
      providerTerminated =
        coldStoppedProviders > 0 || coldStoppedResidentTrees > 0 || providerTerminated;
      // Closing a task closes its unfinished to-dos here, silently: nobody has to resolve them
      // one by one, and the chat gets no message that would reopen it. (Allen, 2026-12-01.)
      if ((wasCancelled || task.status === 'completed') && configuredEmployeeId) {
        const summary = await this.sessionTodoService.getSummary(configuredEmployeeId, sessionId);
        for (const item of summary.unresolvedItems) {
          if (item.type !== 'message') {
            await this.sessionTodoService.markCancelled(
              configuredEmployeeId, sessionId, item.id, 'no_longer_needed',
              wasCancelled ? 'Task was cancelled.' : 'Task was marked complete.'
            );
          }
        }
      }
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
      const handoff = await this.readTaskRunUserHandoff(latestRun, task);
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

  public async reconcileOrphanedRunningRunCancellation(
    task: Task,
    options: { expectedRunId?: string; explicit?: boolean } = {}
  ): Promise<boolean> {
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
    if (options.expectedRunId && latestRun?.id !== options.expectedRunId) return false;
    if (!latestRun || !['running', 'cancelled'].includes(latestRun.status)) {
      appendTaskSchedulerDebugLog('task.run.orphan_cancel_rejected', {
        taskId: task.id,
        ticketId: task.ticketId,
        reason: latestRun ? `latest_run_${latestRun.status}` : 'missing_durable_run',
      });
      return false;
    }

    const startedAtMs = Date.parse(latestRun.startedAt);
    if (
      !options.explicit && (
      !Number.isFinite(startedAtMs) ||
      Date.now() - startedAtMs < DEFAULT_TASK_TICK_STALE_TIMEOUT_MS)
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

    if (!(await cancelOrphanedDurableTaskRun(
      this.durableRuntime, task.id, latestRun.id, this.leaseOwnerId
    ))) {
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

  /** Called at return cutover for the exact chat named in the completed outgoing receipt. */
  public async retireTransferredRun(taskId: string, sessionId: string): Promise<void> {
    const run = await this.durableRuntime.getActiveBySessionId(sessionId) ??
      await this.durableRuntime.getResumableBySessionId(sessionId);
    if (!run || ['succeeded', 'failed', 'cancelled'].includes(run.state)) return;
    const projection = await this.taskService.getTaskRun(taskId, run.id);
    if (run.taskId !== taskId || run.sessionId !== sessionId || run.providerPid ||
        this.hasActiveRun(taskId) || this.hasActiveRunForKey(this.getTaskSingleFlightKey(taskId)) ||
        (projection && (projection.chatSessionId !== sessionId || await this.isTaskRunProviderActive(projection))) ||
        !(await cancelOrphanedDurableTaskRun(this.durableRuntime, taskId, run.id, this.leaseOwnerId))) {
      throw new Error('The previous local task run has not released its execution');
    }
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
    const { assertTaskNotReassigning } = await import('../devices/task-reassignment-state');
    assertTaskNotReassigning(container.resolve(FileStorageManager).userDataPath, task.id, task.chatSessionId, options?.runtime?.runId);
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
    await this.assertTaskAgentAvailable(task, options?.runtime?.runId);
    const singleFlightKey = this.getTaskSingleFlightKey(task.id);
    const assertNoActiveOwner = async (phase: 'before_prepare' | 'before_admission'): Promise<void> => {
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
    if ((options?.triggerSource ?? 'manual') === 'manual') {
      // Reject an existing owner before reopening an occurrence or clearing its stop gates.
      await assertNoActiveOwner('before_prepare');
      if (!options?.runtime?.handoffActivation) await this.prepareTaskForContinuation(task);
    }
    // Manual preparation yields, so all launches check ownership at admission.
    await assertNoActiveOwner('before_admission');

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
    let execution: Awaited<ReturnType<TaskExecutionService['startTaskExecution']>>;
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

  private async assertTaskAgentAvailable(task: Task, runId?: string): Promise<void> {
    const { assertTaskNotReassigning } = await import('../devices/task-reassignment-state');
    assertTaskNotReassigning(container.resolve(FileStorageManager).userDataPath, task.id, task.chatSessionId, runId);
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
      let execution: Awaited<ReturnType<TaskExecutionService['startTaskExecution']>>;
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
        shouldProcessEmailTaskTriggers() &&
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
          let execution: Awaited<ReturnType<TaskExecutionService['startTaskExecution']>>;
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
    if (!this.unsubscribePausedWaitChanges) {
      try {
        const unsubscribe = await container.resolve(FileStorageManager).subscribeNamespace('managed-task-runtime', () => {
          this.pausedWaitRevision += 1;
          this.pausedWaitSnapshot = null;
        });
        if (this.disposed) {
          unsubscribe();
          return;
        }
        this.unsubscribePausedWaitChanges = unsubscribe;
      } catch (error) {
        appendRepeatedTaskSchedulerDebugLog('paused_waits.watch_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        // A failed subscription must not disable the indexed fallback below.
      }
    }
    const revision = this.pausedWaitRevision;
    // A missed namespace notification must not leave an empty snapshot cached
    // indefinitely. Do not move this deadline on cache hits.
    const refresh = !this.pausedWaitSnapshot || Date.now() >= this.pausedWaitRefreshAt;
    const pausedRuns = refresh ? await this.durableRuntime.listPausedWaits() : this.pausedWaitSnapshot!;
    if (this.disposed) return;
    if (revision !== this.pausedWaitRevision) {
      this.scheduler.requestPass();
      return;
    }
    if (this.pausedWaitSnapshot !== pausedRuns) this.userReplyWatches.reconcile(pausedRuns);
    if (refresh) this.pausedWaitRefreshAt = Date.now() + 15_000;
    this.pausedWaitSnapshot = pausedRuns;
    const residentSessions = new Set(
      getResidentProviderInvocations()
        // An idle Codex process stays open for the next turn. Match the
        // final admission check in resumeTaskRun, retaining explicit holds.
        .filter(owner => owner.status !== 'stopped' || owner.awaitingUserMessage !== true ||
          owner.hasPendingApproval || owner.pausedByUser)
        .map(owner => owner.sessionId)
    );
    // Launch below is asynchronous. Give the first eligible waiter in priority
    // and enqueue order a chance to claim its lease before waking a competitor.
    const resumedResources = new Set<string>();
    const checkedGroups = new Set<string>();
    for (const run of pausedRuns) {
      // Recheck edited assignments during the periodic sweep. Between sweeps
      // skip redundant reads for the same group in a large backlog.
      if (!refresh && run.waitCondition?.type === 'concurrency_available' &&
          typeof run.waitCondition.concurrencyId === 'string' &&
          checkedGroups.has(run.waitCondition.concurrencyId)) continue;
      if (!(await this.canContinueAutomaticScheduling())) return;
      try {
        // Pausing is durable before native shutdown. Do not satisfy its wait while
        // the old provider is still recording its final tool response or exiting.
        if (run.sessionId && (residentSessions.has(run.sessionId) || wasSessionUserCancelled(run.sessionId))) {
          if (isDurableWaitCondition(run.waitCondition) && run.waitCondition.until.type === 'time' &&
              Date.now() >= Date.parse(run.waitCondition.until.at ?? '')) {
            appendRepeatedTaskSchedulerDebugLog('run.timer_held', {
              taskId: run.taskId, runId: run.id,
              reason: wasSessionUserCancelled(run.sessionId) ? 'user_cancelled' : 'resident_provider',
            });
          }
          continue;
        }
        // A satisfied prerequisite must never reopen a task that is itself completed or
        // cancelled (resumeTaskRun reopens terminal projections and reactivates the task).
        // Only an explicit continuation (p1_task resume, a user message) may do that.
        if (await this.retireTerminalTaskWait(run)) continue;
        const condition = run.waitCondition!;
        const type = condition.type;
        let satisfied = false;
        let stalledPrerequisite: string | null = null;
        let recordWake: (() => Promise<void>) | undefined;
        if (type === 'concurrency_available') {
          const queuedTask = await this.taskService.getTaskForExecution(run.taskId);
          if (!queuedTask || isTaskSchedulingDisabled(queuedTask)) continue;
          const group = taskGroup(queuedTask);
          // The saved wait identifies this run. Its assignment can change while queued.
          if (group && checkedGroups.has(groupKey(group))) continue;
          if (group) {
            const admission = await this.taskSlots().available(group,run);
            if (!admission.checkOtherRuns) checkedGroups.add(groupKey(group));
            satisfied = admission.ready;
          } else satisfied = true;
        } else if (type === 'resource_available') {
          const resourceKey =
            typeof condition.resource_key === 'string' ? condition.resource_key : run.resourceKey;
          satisfied = Boolean(
            resourceKey &&
            resourceKey === run.resourceKey &&
            !resumedResources.has(resourceKey) &&
            (await this.durableRuntime.isLeaseAvailable(resourceKey))
          );
        } else if (type === 'task_completed' && typeof condition.task_id === 'string') {
          const prerequisite = await this.taskService.getTaskForLifecycle(condition.task_id);
          satisfied = prerequisite?.status === 'completed';
          if (!satisfied) {
            // A prerequisite that failed and is not running may never complete. Wake the
            // waiter once with that fact instead of leaving it paused indefinitely.
            const evidence = prerequisite ? await this.durableRuntime.getPrerequisiteState(prerequisite.id) : null;
            const stalled = describeStalledPrerequisite(condition.task_id, prerequisite, evidence, Date.now());
            if (stalled) {
              satisfied = true;
              stalledPrerequisite = stalled;
            }
          }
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
        } else if (type === 'wait_until') {
          // Durable p1_system wait: met, or its deadline passed (which escalates once).
          if (isDurableWaitCondition(condition)) {
            const result = condition.until.type === 'user_reply'
              ? await this.userReplyWatches.evaluate(condition, run.id)
              : await evaluateDurableWait(condition, run.id);
            satisfied = result.met;
            if (satisfied) recordWake = () => recordDurableWaitWake(condition, result);
          }
        }
        if (!satisfied) continue;
        const task = await this.taskService.getTaskForExecution(run.taskId);
        if (!task || !(await this.resumeTaskRun(task, run.id, {
          deferTick: true,
          automaticWait: { run, recordWake },
        }))) continue;
        if (type === 'resource_available' && run.resourceKey) resumedResources.add(run.resourceKey);
        // Only after a successful resume, so a failed resume never repeats the hint.
        if (stalledPrerequisite && run.sessionId) {
          const content =
            `Hint: You were waiting for ${stalledPrerequisite}, so it may never complete. ` +
            'Do not wait on it again. Check the condition you actually need yourself ' +
            '(for Dev or a URL being healthy, use p1_system action="wait" with until url_ok) ' +
            'and continue with your next open todo.';
          const messageId = `prerequisite-stalled:${run.id}:${run.updatedAt}`;
          try {
            // Canonical queued delivery owns hint identity/history; do not append it twice.
            this.pendingUserMessageService.queue(run.sessionId, content, {
              source: 'pending_todo_automation', displayMessage: content, idempotencyKey: messageId,
            });
          } catch (error) {
            appendTaskSchedulerDebugLog('run.prerequisite_hint_queue_failed', {
              taskId: task.id, runId: run.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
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

  /**
   * A task run is parked (`run.paused_for_input`, reason `reply`) when its provider turn ends with
   * a message while the task is still open. Typical after an app update: the recovered turn hits
   * a restarting peer ("fetch failed", "Session not found", "Employee not found on this
   * computer"), reports it and stops. That park has no wake condition, so the chat sat idle until a
   * person typed. Continue each such run in the same task and session. A person's stop, pause,
   * clarification or registered wait is never overridden: those leave the task paused, a wait
   * condition or reason on the row, or a stopped/cancelled session.
   */
  private async autoContinueParkedReplies(): Promise<void> {
    const now = Date.now();
    let pending = false;
    try {
      const parked = (await this.durableRuntime.listCapacityRuns(500)).filter(
        run => run.state === 'paused' && run.sessionId && !run.waitCondition && !run.waitReason
      ).sort((left, right) => right.updatedAt - left.updatedAt);
      if (parked.length === 0) {
        this.autoContinuePending = false;
        return;
      }
      const replyParks = new Map<string, number>();
      // Earlier continues per run, oldest first. Durable, so backoff survives app updates.
      const continues = new Map<string, string[]>();
      for (const type of ['run.paused_for_input', 'run.auto_continued']) {
        let afterSequence = 0;
        for (let page = 0; page < 50; page += 1) {
          const events = await this.durableRuntime.listRecentEvents({
            type,
            since: now - AUTO_CONTINUE_EVENT_LOOKBACK_MS,
            afterSequence,
          });
          for (const event of events) {
            afterSequence = Math.max(afterSequence, event.sequence);
            if (type === 'run.auto_continued') {
              const todos = event.payload?.openTodos;
              continues.set(event.runId, [
                ...(continues.get(event.runId) ?? []),
                typeof todos === 'string' ? todos : '',
              ]);
            } else if (event.payload?.terminalReason === 'reply') {
              replyParks.set(event.runId, Math.max(replyParks.get(event.runId) ?? 0, event.createdAt));
            }
          }
          if (events.length < 100) break;
        }
      }
      const residentSessions = new Set(
        getResidentProviderInvocations()
          .filter(
            invocation =>
              !(invocation.status === 'stopped' && invocation.awaitingUserMessage === true)
          )
          .map(invocation => invocation.sessionId)
      );
      for (const run of parked) {
        if (!(await this.canContinueAutomaticScheduling())) return;
        const sessionId = run.sessionId!;
        // Only a park written by the reply handoff. It is recorded in the same pass that pauses
        // the row, so it is never older than the row's last state change by more than a moment.
        const parkedAt = replyParks.get(run.id);
        if (parkedAt === undefined || parkedAt < run.updatedAt - 60_000) continue;
        if (residentSessions.has(sessionId) || wasSessionUserCancelled(sessionId)) continue;
        const task = await this.taskService.getTaskForExecution(run.taskId).catch(() => null);
        if (!task || task.status !== 'active' || isTaskSchedulingDisabled(task)) continue;
        const employeeId = getConfiguredTaskEmployeeId(task);
        if (!employeeId) continue;
        const terminal = readSessionTerminalReason(sessionId, employeeId);
        if (terminal === 'stopped' || terminal === 'cancelled') continue;
        const sessionPath = employeeStoragePath(
          PathManager.getUserDataPath(), employeeId, 'sessions', sessionId
        );
        const todos = readRecoveryTodos(sessionPath);
        if (terminal === 'completed' && await this.finishParkedOccurrence(task, run)) continue;
        const openTodos = createHash('sha256').update(JSON.stringify(
          todos.filter(todo => todo.status === 'pending' || todo.status === 'in_progress')
            .map(todo => todo.content)
        )).digest('hex').slice(0, 16);
        // Consecutive continues that left the same todos open.
        const earlier = continues.get(run.id) ?? [];
        let repeats = 0;
        while (repeats < earlier.length && earlier[earlier.length - 1 - repeats] === openTodos) {
          repeats += 1;
        }
        const delay = Math.min(
          AUTO_CONTINUE_MAX_DELAY_MS,
          AUTO_CONTINUE_BASE_DELAY_MS * 2 ** Math.min(repeats, 10)
        );
        if (now - Math.max(run.updatedAt, parkedAt) < delay) {
          pending = true;
          continue;
        }
        // Leave the existing reply available for review. Never close a task
        // or consume a scheduled occurrence based on matching messages.
        if (repeats >= 2 && !todos.length && task.trigger?.length === 1 &&
            getTimeTrigger(task.trigger)?.frequency === 'once' &&
            repeatedBackgroundReply(sessionPath, run.enqueuedAt)) {
          appendRepeatedTaskSchedulerDebugLog('task.auto_continue.repeated_reply', {
            taskId: task.id, runId: run.id, sessionId,
          });
          continue;
        }
        pending = true;
        if ((await readTaskProviderLimitCooldown()).active) continue;
        // Same measured-capacity gate as durable maintenance: a saturated computer keeps the run
        // parked for the next pass instead of launching past its provider capacity.
        const admissionProbe = reserveAutomaticProviderStart({
          source: 'stale-recovery',
          reservationId: `task-scheduler:${run.id}:auto-continue-probe`,
          sessionIds: [sessionId],
          taskIds: [run.taskId],
          priority: run.priority,
          suppressRejectionLog: true,
        });
        if (!admissionProbe.accepted && admissionProbe.reason === 'max_concurrency') continue;
        if (admissionProbe.accepted) admissionProbe.reservation.release();
        const content = buildRecoveryResumePrompt({
          taskLabel: task.ticketId ? `${task.ticketId} ${task.name ?? ''}`.trim() : task.name || task.id,
          todos,
          previousResumes: repeats,
        });
        const messageId = `auto-continue:${run.id}:${run.updatedAt}`;
        let resumed: DurableTaskRun | null = null;
        try {
          resumed = await this.resumeTaskRun(task, run.id, {
            deferTick: true,
            automaticWait: {
              run,
              recordWake: async () => {
                this.pendingUserMessageService.queue(sessionId, content, {
                  source: 'pending_todo_automation',
                  displayMessage: content,
                  idempotencyKey: messageId,
                });
              },
            },
          });
        } catch (error) {
          appendTaskSchedulerDebugLog('task.auto_continue.deferred', {
            taskId: task.id,
            runId: run.id,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        if (!resumed) continue;
        await this.durableRuntime.appendEvent({
          runId: run.id,
          type: 'run.auto_continued',
          idempotencyKey: messageId,
          payload: { taskId: task.id, sessionId, repeats, parkedAt, openTodos },
        });
        appendTaskSchedulerDebugLog('task.auto_continue.resumed', {
          taskId: task.id,
          ticketId: task.ticketId,
          runId: run.id,
          sessionId,
          repeats,
          parkedForMs: now - parkedAt,
        });
        void this.runTaskNow(task.id, {
          triggerSource: 'manual',
          runtime: { runId: run.id, sessionId },
        }).catch(error => {
          appendTaskSchedulerDebugLog('task.auto_continue.launch_failed', {
            taskId: task.id,
            runId: run.id,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    } catch (error) {
      appendRepeatedTaskSchedulerDebugLog('task.auto_continue.sweep_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.autoContinuePending = pending;
    }
  }

  private async scanDueTasks(): Promise<void> {
    let tasks = this.scheduledTaskSnapshot;
    const snapshotAgeMs = Date.now() - this.scheduledTaskSnapshotAt;
    const immediateTaskRevision = this.immediateTaskRevision;
    if (tasks.length === 0 || snapshotAgeMs >= 60_000 ||
        this.scheduledTaskSnapshotRevision !== immediateTaskRevision) {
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
        this.scheduledTaskSnapshotRevision = immediateTaskRevision;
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
    void deliverEmployeeCompletions(tasks, (task, input) =>
      this.continueTaskRun(task, {...input,automaticCompletionReport:true}).catch(error => {
        // The completion report is already in the origin chat's mailbox and timeline;
        // a parked origin reads it when it next runs. Not an unavailable delegation.
        if (error instanceof FollowUpNotDeliveredError) return null;
        throw error;
      }));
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
    // Committed transfers keep their schedule as history on the source. Only
    // the receiving device can act on it, including when determining P0 capacity.
    const localTasks = tasks.filter(task =>
      task.reassignment?.status !== 'committed' && task.reassignment?.status !== 'completed'
    );
    const p0TaskIds = getP0TaskIds(localTasks);
    // Capacity discovery walks the cross-generation provider registry and the bounded live-process
    // cache. It is a snapshot for this scheduler pass, so compute it once rather than repeating the
    // same filesystem/process work for every due task. Global admission still performs the
    // authoritative reservation immediately before each launch.
    const activeScheduledRunsAtTickStart = await this.getActiveRunCount();

    for (const task of this.sortTasksForScheduling(localTasks, now)) {
      if (!(await this.canContinueAutomaticScheduling())) return;
      // The durable waiter owns the wake. Do not re-enqueue its time trigger every tick.
      if (task.waitingCondition?.type === 'concurrency_available' && task.status === 'active') continue;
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
          if (task.status === 'active' && task.latestRunStatus === 'failed') {
            await this.scheduleOrphanedFailureRetry(task);
          }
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
        activeDurableRun?.taskId === task.id ||
        (await this.hasActiveProviderForTask(task, true))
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
      const launchBackoff = this.launchErrorBackoff.get(task.id);
      if (launchBackoff && launchBackoff.until > Date.now()) {
        dueCandidates[dueCandidates.length - 1].reason = 'launch_error_backoff';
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
      if (launchTask.reassignment?.status === 'committed' || launchTask.reassignment?.status === 'completed') {
        dueCandidates[dueCandidates.length - 1].reason = 'task_reassigned';
        continue;
      }
      if (isTaskSchedulingDisabled(launchTask)) {
        dueCandidates[dueCandidates.length - 1].reason = 'scheduling_disabled_refresh';
        continue;
      }
      // Idle-chat reuse was checked against the original scheduled occurrence.
      // If its binding or schedule changed during admission, reassess on a fresh tick.
      if (getTimeTrigger(task.trigger) &&
          (launchTask.reportHandoffPolicy !== task.reportHandoffPolicy ||
           launchTask.chatSessionId !== task.chatSessionId || launchTask.nextRunAt !== task.nextRunAt ||
           launchTask.status !== task.status ||
           JSON.stringify(launchTask.trigger) !== JSON.stringify(task.trigger))) {
        dueCandidates[dueCandidates.length - 1].reason = 'schedule_changed';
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
      let execution: Awaited<ReturnType<TaskExecutionService['startTaskExecution']>>;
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
        const retryInMs = invalidDefinition
          ? null
          : Math.min(
              TASK_LAUNCH_ERROR_BACKOFF_MAX_MS,
              (this.launchErrorBackoff.get(task.id)?.delayMs ?? TASK_LAUNCH_ERROR_BACKOFF_MIN_MS / 2) * 2
            );
        if (retryInMs !== null) {
          this.launchErrorBackoff.set(task.id, { until: Date.now() + retryInMs, delayMs: retryInMs });
        }
        appendTaskSchedulerDebugLog('task.launch.error', {
          taskId: task.id,
          ticketId: task.ticketId,
          name: task.name,
          paused: invalidDefinition,
          agentUnavailable,
          retryInMs,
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
      this.launchErrorBackoff.delete(task.id);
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
    // Compute each key once: next-run times involve time-zone math, and a comparator would
    // repeat it O(n log n) times on the main thread every tick.
    const keyed = tasks.map(task => ({
      task,
      rank: getTaskPriorityRank(task),
      next: this.getSchedulingSortTime(task, now),
      createdAt: Date.parse(task.createdAt ?? ''),
    }));
    keyed.sort((a, b) => {
      if (a.rank !== b.rank) {
        return a.rank - b.rank;
      }
      if (a.next !== b.next) {
        return a.next - b.next;
      }
      if (Number.isFinite(a.createdAt) && Number.isFinite(b.createdAt) && a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
      }
      return a.task.id.localeCompare(b.task.id);
    });
    return keyed.map(entry => entry.task);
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

  /**
   * A triggerless task's explicit `nextRunAt` is its owner's continuation request ("retry at
   * 04:47"). When it comes due while the run is parked after a reply, continue that same run and
   * session the way a user message would. Otherwise every tick deduplicates onto the paused row,
   * returns, and leaves `nextRunAt` due forever. A wait condition or a user pause still owns its
   * row: then only the stale request is cleared.
   */
  // A provider can exit after persisting completion but before releasing its
  // queue row. Reconcile only that occurrence, never resume a paused provider.
  private async finishParkedOccurrence(task: Task, run: DurableTaskRun): Promise<boolean> {
    const sessionId = run.sessionId;
    const trigger = task.trigger?.length === 1 ? getTimeTrigger(task.trigger) : null;
    if (!trigger || trigger.frequency === 'once' || task.reportHandoffPolicy || task.reassignment ||
        task.status !== 'active' || !sessionId || task.chatSessionId !== sessionId ||
        run.taskId !== task.id || run.state !== 'paused' || run.ownerId || run.providerPid ||
        run.leaseExpiresAt || run.waitCondition || run.waitReason || run.payload?.pipelineId) return false;
    const persisted = await this.taskService.getTaskRun(task.id, run.id);
    if (!persisted || persisted.chatSessionId !== sessionId ||
        await this.isTaskRunProviderActive(persisted)) return false;
    const turn = await this.readTaskRunLifecycle(persisted, task);
    if (turn?.state !== 'completed' || turn.source !== 'codex' || turn.session_id !== sessionId ||
        !turn.turn_id || !(turn.started_at >= Date.parse(persisted.startedAt ?? '')) ||
        turn.updated_at > run.updatedAt) return false;
    const path = employeeStoragePath(PathManager.getUserDataPath(), turn.employee_id, 'sessions', sessionId);
    return this.taskService.finishIdleChatReply(task, run, turn, () => {
      const config = readSessionConfig(path);
      const todos = readRecoveryTodos(path);
      return config?.taskId === task.id && config.taskRunId === run.id &&
        config.employeeId === turn.employee_id && config.terminalReason === 'completed' &&
        !config.pausedByUser && !config.pausedAction && !config.pauseReason &&
        !config.pendingApprovals?.length && !wasSessionUserCancelled(sessionId) &&
        !this.pendingUserMessageService.hasPending(sessionId) &&
        !getResidentProviderInvocations().some(owner => owner.sessionId === sessionId || owner.streamId === sessionId) &&
        todos.length > 0 && todos.every(todo => todo.status === 'completed');
    });
  }

  private async continueScheduledPausedRun(
    task: Task,
    durableRun: DurableTaskRun,
    context: { triggerSource: string; explicitRunId: boolean }
  ): Promise<DurableTaskRun> {
    const due =
      context.triggerSource === 'time' &&
      !context.explicitRunId &&
      !getTimeTrigger(task.trigger) &&
      typeof task.nextRunAt === 'string' &&
      Date.parse(task.nextRunAt) <= Date.now();
    if (!due) return durableRun;
    const log = {
      taskId: task.id,
      ticketId: task.ticketId,
      runId: durableRun.id,
      sessionId: durableRun.sessionId,
      nextRunAt: task.nextRunAt,
    };
    if (task.status !== 'active' || durableRun.waitCondition || durableRun.waitReason) {
      await this.taskService.updateTask(task.id, { nextRunAt: null });
      appendTaskSchedulerDebugLog('durable_runtime.scheduled_continuation_dropped', {
        ...log,
        reason:
          task.status !== 'active'
            ? `task_${task.status}`
            : durableRun.waitCondition
              ? 'durable_wait_owns_run'
              : 'paused_by_user',
      });
      return durableRun;
    }
    try {
      const { resumedRunId } = await this.prepareTaskForContinuation(task, {
        sessionId: durableRun.sessionId,
      });
      const resumed =
        resumedRunId === durableRun.id ? await this.durableRuntime.get(durableRun.id) : null;
      appendTaskSchedulerDebugLog('durable_runtime.scheduled_continuation_resumed', {
        ...log,
        resumedRunId,
        state: resumed?.state ?? null,
      });
      return resumed?.state === 'waiting' ? resumed : durableRun;
    } catch (error) {
      // e.g. the paused provider is still exiting; nextRunAt stays due for the next tick.
      appendTaskSchedulerDebugLog('durable_runtime.scheduled_continuation_deferred', {
        ...log,
        error: error instanceof Error ? error.message : String(error),
      });
      return durableRun;
    }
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
      if (
        owner.deviceId !== deviceId ||
        persistedTask.systemTaskKey !== `daily-device-maintenance:${owner.deviceId}` ||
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
      (await readPersistedChatDispatchEvidence(configuredEmployeeId, existingTaskSessionId)).sessionPresent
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
      (await readPersistedChatDispatchEvidence(configuredEmployeeId, latestRunNodeSessionId)).sessionPresent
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
        ? await readPersistedChatDispatchEvidence(configuredEmployeeId, reusableTaskSessionId)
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
      // Existing exact chat identity survives adoption even before its first SQL callback.
      reusableChatSessionEvidence?.sessionPresent === true;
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
    if (options?.runtime?.handoffActivation &&
        (durableRun.id !== runId || durableRun.sessionId !== taskSessionId || durableRun.taskId !== task.id)) {
      throw new Error('Another run still owns the returning task');
    }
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
    if (deduplicated && triggerSource === 'time' && !options?.runtime?.runId &&
        durableRun.state === 'paused' && await this.finishParkedOccurrence(persistedTask, durableRun)) {
      // Keep the original trigger key so concurrent schedulers share one launch.
      ({ run: durableRun, deduplicated } = await this.taskRunEnqueue.enqueue(enqueueRequest));
    }
    if (deduplicated) {
      if (durableRun.state === 'paused') {
        durableRun = await this.continueScheduledPausedRun(task, durableRun, {
          triggerSource,
          explicitRunId: Boolean(options?.runtime?.runId),
        });
      }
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
            await this.taskService.updateTask(task.id, { nextRunAt }, undefined, { preserveCompleted: true });
          } else {
            await this.taskService.updateTask(task.id, { status: 'paused', nextRunAt: null }, undefined, { preserveCompleted: true });
          }
        } else if (triggerSource === 'time' && durableRun.state === 'paused') {
          // A paused run already owns this occurrence and only an explicit resume or its
          // satisfied wait reopens it. Consume the due cursor: leaving it due made every
          // backfill pass (about 20 a second) re-trigger and reuse the same paused row.
          const timeTrigger = getTimeTrigger(task.trigger);
          const nextRunAt = timeTrigger && timeTrigger.frequency !== 'once'
            ? computeNextRunAt(timeTrigger, new Date())?.toISOString() ?? null
            : null;
          await this.taskService.updateTask(task.id, { nextRunAt }, undefined, { preserveCompleted: true });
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
          triggerSource,
          taskNextRunAt: task.nextRunAt ?? null,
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
    let claimedRun = await this.claimDurableRun(runId, this.leaseOwnerId, durableLeaseMs, persistedTask);
    if (!claimedRun) {
      const group = taskGroup(persistedTask);
      if (group && (!durableRun.resourceKey || await this.durableRuntime.isLeaseAvailable(durableRun.resourceKey))) {
        // A first run has no provider or history yet. Keep its exact queued
        // identity and let the scheduler wake it like an exclusive resource.
        const reason = 'Waiting for concurrency capacity: ' + [group.teamConcurrencyId, group.employeeConcurrencyId].filter(Boolean).join(' / ');
        const condition = { type: 'concurrency_available', concurrencyId: groupKey(group) };
        if (await this.durableRuntime.pauseUntil({runId, ownerId: null, reason, condition})) {
          await this.taskService.updateTask(task.id, {
            nextRunAt: null, waitingReason: reason, waitingCondition: condition,
            ...(!persistedTask.chatSessionId ? { chatSessionId: taskSessionId } : {}),
          }, undefined, {preserveCompleted:true});
          return {runId, sessionId:taskSessionId, completion:Promise.resolve(), waitingForResource:groupKey(group)};
        }
        return {runId, sessionId:taskSessionId, completion:Promise.resolve(), reusedRunState:durableRun.state};
      }
      if (durableRun.resourceKey) {
        const reason = `Waiting for exclusive access to ${durableRun.resourceKey}.`;
        const paused = await this.durableRuntime.waitForResource(runId, reason);
        if (!paused) {
          claimedRun = await this.claimDurableRun(runId, this.leaseOwnerId, durableLeaseMs, persistedTask);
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
          }, undefined, { preserveCompleted: true });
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
      this.isTransientProviderFailure(run) ||
      text.includes('no active provider invocation') ||
      text.includes('marked stale after runtime recovery') ||
      text.includes('process was dead') ||
      text.includes('stopped unexpectedly') ||
      text.includes('ended before reaching respond_to_user') ||
      text.includes('provider lifecycle did not finalize unresolved todos') ||
      text.includes('task todos are still unresolved')
    );
  }

  /**
   * Model availability failures (a rate limit, or an unavailable account pool or gateway) say
   * nothing about the task. They typically hit every run that resumes together after an app
   * restart or crash, so the run must stay recoverable instead of failing permanently.
   */
  private isTransientProviderFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      this.isProviderLimitFailure(run) ||
      text.includes('account pool is unavailable') ||
      // The pool computer or the network is restarting, typically during an app update.
      text.includes('account pool did not answer') ||
      text.includes('account pool could not serve') ||
      text.includes('has no verified route') ||
      text.includes('selected model account is unavailable') ||
      text.includes('fetch failed') ||
      text.includes('aborted due to timeout') ||
      text.includes('the operation was aborted') ||
      text.includes('socket hang up') ||
      text.includes('econnreset') ||
      text.includes('econnrefused') ||
      text.includes('etimedout') ||
      text.includes('502 bad gateway') ||
      text.includes('503 service unavailable') ||
      text.includes('504 gateway timeout')
    );
  }

  private isRuntimeInterruptionFailure(run: TaskRunDetail | null | undefined): boolean {
    const text = this.getTaskRunFailureText(run);
    return (
      text.includes('no active provider invocation') ||
      text.includes('marked stale after runtime recovery') ||
      text.includes('process was dead') ||
      text.includes('stopped unexpectedly') ||
      text.includes('lost its provider session') ||
      text.includes('stayed marked running after the provider session ended') ||
      // Durable recovery resumes the same run and chat session once the failure retry backoff
      // and the shared provider-limit cooldown have passed.
      this.isTransientProviderFailure(run)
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
    const schedule = getTimeTrigger(task.trigger);
    if (persistentHourlyReport || (task.status === 'active' && schedule && schedule.frequency !== 'once')) {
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
      const updated = await this.taskService.updateTaskIfCurrentFailure(
        task, failure.id, { nextRunAt: null, status: 'paused' }
      );
      if (!updated) return null;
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
    const retryDelayMs = this.isTransientProviderFailure(failure)
      ? Math.min(
          TRANSIENT_FAILURE_RETRY_MAX_DELAY_MS,
          TRANSIENT_FAILURE_RETRY_BASE_DELAY_MS *
            2 ** Math.min(10, await this.countEarlierTransientFailures(task, failure))
        )
      : DEFAULT_TASK_FAILURE_RETRY_DELAY_MS;
    const failureRetryMs = Number.isFinite(failedAtMs)
      ? failedAtMs + retryDelayMs
      : Number.isFinite(existingMs)
        ? existingMs
        : now.getTime() + retryDelayMs;
    const retryAt = new Date(
      Math.max(failureRetryMs, Number.isFinite(existingMs) ? existingMs : 0)
    );
    const updated = await this.taskService.updateTaskIfCurrentFailure(
      task, failure.id, { nextRunAt: retryAt.toISOString() }
    );
    return updated ? retryAt : null;
  }

  /** Consecutive transient failures of this task before `failure`, newest first. */
  private async countEarlierTransientFailures(task: Task, failure: TaskRunDetail): Promise<number> {
    let count = 0;
    try {
      for (const run of await this.taskService.listTaskRuns(task.id)) {
        if (run.id === failure.id) continue;
        if (run.status !== 'failed' || !this.isTransientProviderFailure(run)) break;
        count += 1;
      }
    } catch {
      // Backoff only; an unreadable history retries at the base delay.
    }
    return count;
  }

  /**
   * A provider failure finalized outside the workflow finish path (for example a 429 after a
   * follow-up) records the failed run but leaves a triggerless task active with no next run,
   * which the due scan never admits. Apply the normal retry policy so the task either retries
   * after the backoff or is visibly paused by a hold.
   */
  private async scheduleOrphanedFailureRetry(task: Task): Promise<void> {
    try {
      if (await this.durableRuntime.getActiveByTaskId(task.id)) return;
      const latestRun = await this.getLatestTaskRun(task.id);
      if (!latestRun || latestRun.status !== 'failed') return;
      // Unknown failures retain their previous behavior; only recognized recovery
      // failures or explicit policy holds belong to automatic orphan recovery.
      if (!this.isAutomaticRetryFailure(latestRun) &&
          !this.isPermanentProviderAuthenticationFailure(latestRun) &&
          !this.isUnresolvedTodoFailure(latestRun)) return;
      const retryAt = await this.getAutomaticFailureRetryAt(task, latestRun, new Date());
      appendTaskSchedulerDebugLog(retryAt ? 'task.retry.scheduled' : 'task.retry.held', {
        taskId: task.id,
        ticketId: task.ticketId,
        latestRunId: latestRun.id,
        reason: 'orphaned_failed_run',
        ...(retryAt ? { nextRunAt: retryAt.toISOString() } : {}),
      });
    } catch (error) {
      console.warn(`⚠️ [TaskScheduler] Failed to schedule retry for task ${task.id}:`, error);
    }
  }

  private async shouldHoldAutomaticTaskRetry(
    task: Task,
    currentFailure?: TaskRunDetail
  ): Promise<{ hold: boolean; reason?: string }> {
    if (currentFailure && this.isProviderLimitFailure(currentFailure)) {
      // A rate limit is transient. The shared cooldown already gates every start until it
      // expires, so retry after it instead of holding the task forever; consecutive limit
      // failures still count toward the retry limit below.
      await this.recordProviderLimitCooldown(currentFailure);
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
    // Holding a transient failure paused the task for good once the pool or network stayed
    // down across three attempts (for example while several computers update together). Its
    // retry backs off instead.
    if (currentFailure && this.isTransientProviderFailure(currentFailure)) {
      return { hold: false };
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
    // kill(0) above detects exit immediately. Zombie state comes from one background `ps`
    // snapshot refreshed at most once a minute, so no caller waits on a process spawn.
    this.refreshZombiePidSnapshot();
    return !this.zombiePids.has(pid);
  }

  private zombiePids = new Set<number>();
  private zombieSnapshotAt = 0;

  private refreshZombiePidSnapshot(): void {
    if (Date.now() - this.zombieSnapshotAt < 60_000) return;
    this.zombieSnapshotAt = Date.now();
    void promisify(execFile)('/bin/ps', ['-Ao', 'pid=,stat='], {
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: 4 * 1024 * 1024,
    }).then(({ stdout }) => {
      const zombies = new Set<number>();
      for (const line of stdout.split('\n')) {
        const [pid, stat] = line.trim().split(/\s+/);
        if (stat?.toUpperCase().startsWith('Z')) zombies.add(Number(pid));
      }
      this.zombiePids = zombies;
    }, () => undefined);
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

  /**
   * Retire a parked wait whose task can no longer continue automatically: the task is completed or
   * cancelled, or the run's own projection already reached a succeeded/cancelled outcome.
   */
  private async retireTerminalTaskWait(run: DurableTaskRun): Promise<boolean> {
    const task = await this.taskService.getTaskForLifecycle(run.taskId).catch(() => null);
    if (!task) return false;
    const persistedRun = await this.taskService.getTaskRun(run.taskId, run.id).catch(() => null);
    if (isTaskTerminalForAutomaticScheduling(task)) {
      await this.reconcileTerminalTaskDurableRun(run, task, persistedRun);
      appendTaskSchedulerDebugLog('durable_runtime.terminal_task_wait_retired', {
        taskId: run.taskId,
        ticketId: task.ticketId,
        runId: run.id,
        sessionId: run.sessionId,
        taskStatus: task.status,
        condition: run.waitCondition,
      });
      return true;
    }
    if (persistedRun?.status === 'succeeded' || persistedRun?.status === 'cancelled') {
      // pause_until only parks a live run, so a terminal projection was written by a later stop,
      // cancel or completion. That outcome supersedes the wait.
      await this.durableRuntime.finish({
        runId: run.id,
        state: persistedRun.status,
        eventType: `run.${persistedRun.status}`,
        eventKey: `${run.id}:wait-retired:${persistedRun.status}`,
        payload: {
          taskId: run.taskId,
          sessionId: run.sessionId,
          reason: 'terminal_run_projection',
          condition: run.waitCondition,
        },
      });
      appendTaskSchedulerDebugLog('durable_runtime.terminal_run_wait_retired', {
        taskId: run.taskId,
        ticketId: task.ticketId,
        runId: run.id,
        sessionId: run.sessionId,
        persistedRunStatus: persistedRun.status,
      });
      return true;
    }
    return false;
  }

  private async retirePausedRunsForTerminalTask(task: Task): Promise<void> {
    const pausedRuns = (await this.durableRuntime.list(500)).filter(
      run => run.taskId === task.id && run.state === 'paused'
    );
    for (const run of pausedRuns) {
      const persistedRun = await this.taskService.getTaskRun(task.id, run.id).catch(() => null);
      await this.reconcileTerminalTaskDurableRun(run, task, persistedRun);
      appendTaskSchedulerDebugLog('durable_runtime.terminal_task_paused_run_retired', {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: run.id,
        sessionId: run.sessionId,
        taskStatus: task.status,
        hadWaitCondition: Boolean(run.waitCondition),
      });
    }
  }

  /**
   * A `running` projection over a stopped durable row means the runtime lost the session. Project
   * the durable outcome, or report a parked row nobody will resume as interrupted. The durable row
   * is left as it is, so a user message or p1_task resume still continues the same run/session.
   */
  private async reconcileStoppedRunningProjection(
    task: Task,
    run: TaskRunDetail,
    durableRun: DurableTaskRun,
    now: Date
  ): Promise<string | null> {
    if (durableRun.id !== run.id || run.status !== 'running') return null;
    const name = task.name || task.id;
    const continueHint =
      'Send a message or resume the task to continue in the same session.';
    if (durableRun.state === 'paused') {
      // pause_until waits and explicit user pauses own their resumption; leave them running.
      if (durableRun.waitCondition || durableRun.waitReason || task.status !== 'active') {
        return null;
      }
      if (now.getTime() - durableRun.updatedAt < STALE_PARKED_RUN_RECONCILE_MS) return null;
      const current = await this.durableRuntime.get(run.id).catch(() => null);
      if (!current || current.state !== 'paused' || current.updatedAt !== durableRun.updatedAt) {
        return null;
      }
      const parkedAt = new Date(durableRun.updatedAt).toISOString();
      const reason =
        `Interrupted: task "${name}" lost its provider session. Its run was parked at ${parkedAt} ` +
        `with no live provider, reply or wait, so nothing would resume it. ${continueHint}`;
      await this.taskService.recordTaskRun(task.id, {
        ...run,
        status: 'failed',
        finishedAt: now.toISOString(),
        summary: reason,
        errorDetails: reason,
      });
      appendTaskSchedulerDebugLog('task.run.lost_session_interrupted', {
        taskId: task.id,
        ticketId: task.ticketId,
        runId: run.id,
        sessionId: durableRun.sessionId,
        parkedAt,
      });
      return 'interrupted';
    }
    if (
      durableRun.state !== 'succeeded' &&
      durableRun.state !== 'failed' &&
      durableRun.state !== 'cancelled'
    ) {
      return null;
    }
    const state = durableRun.state;
    const finishedAt = new Date(durableRun.finishedAt ?? now.getTime()).toISOString();
    let failureMessage = '';
    if (state === 'failed') {
      const failure = await this.durableRuntime
        .getEvent(`${run.id}:provider-failed`)
        .catch(() => null);
      const message = failure?.payload?.message;
      failureMessage = typeof message === 'string' ? message.trim().slice(0, 400) : '';
    }
    const summary =
      state === 'succeeded'
        ? `Task "${name}" finished its run; the stale running record was reconciled.`
        : `Interrupted: task "${name}" ${state === 'failed' ? 'failed' : 'was cancelled'} at ` +
          `${finishedAt}${failureMessage ? ` (${failureMessage})` : ''}, but its run stayed ` +
          `marked running after the provider session ended. ${continueHint}`;
    await this.taskService.recordTaskRun(task.id, {
      ...run,
      status: state,
      finishedAt,
      summary,
      errorDetails: state === 'succeeded' ? undefined : summary,
    });
    appendTaskSchedulerDebugLog('task.run.stale_running_reconciled', {
      taskId: task.id,
      ticketId: task.ticketId,
      runId: run.id,
      sessionId: durableRun.sessionId,
      durableState: state,
    });
    return state;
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
      // consuming the managed device after the task had been stopped. The projection itself is
      // still wrong, though: reconcile it so attention, the hint and waits see the real state.
      const reconciledAs = await this.reconcileStoppedRunningProjection(task, run, durableRun, now);
      appendTaskSchedulerDebugLog('task.provider_recovery_suppressed', {
        taskId: task.id,
        ticketId: task.ticketId,
        name: task.name,
        runId: run.id,
        sessionId,
        durableState: durableRun.state,
        reason: 'durable_stop_boundary',
        reconciledAs,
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
    this.scheduler.requestPass();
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
      legacyRunSessionId === run.chatSessionId
    ) {
      return [legacyRunSessionId];
    }
    return [];
  }

  private async readTaskRunLifecycle(run: TaskRunDetail, task: Task): Promise<TaskSessionLifecycle | null> {
    const employeeId = getTaskDefinitionEmployeeId(task);
    const sessionId = this.getTaskRunNodeSessionId(run) ?? run.chatSessionId ?? task.chatSessionId;
    if (!employeeId || typeof sessionId !== 'string' || !sessionId) return null;
    const state = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', { employeeId, sessionId });
    const startedAt = Date.parse(run.startedAt ?? '');
    // An earlier turn in a reused chat must never finalize the current run.
    return state && (!Number.isFinite(startedAt) || state.updated_at >= startedAt) ? state : null;
  }

  private async getRecentTaskRunSessionActivityMs(run: TaskRunDetail, task: Task): Promise<number> {
    return (await this.readTaskRunLifecycle(run, task))?.updated_at ?? 0;
  }

  private async readTaskRunUserHandoffState(run: TaskRunDetail, task: Task): Promise<{
    handoff: { action: 'respond_to_user' | 'request_clarification'; timestamp?: string } | null;
    latestUserMessageAtMs: number | null;
  }> {
    const state = await this.readTaskRunLifecycle(run, task);
    return {
      handoff: state?.state === 'awaiting_input'
        ? { action: 'request_clarification', timestamp: new Date(state.updated_at).toISOString() }
        : state?.state === 'completed'
          ? { action: 'respond_to_user', timestamp: new Date(state.updated_at).toISOString() }
          : null,
      latestUserMessageAtMs: state?.state === 'running' ? state.updated_at : null,
    };
  }

  private async readTaskRunUserHandoff(run: TaskRunDetail, task: Task): Promise<{
    action: 'respond_to_user' | 'request_clarification'; timestamp?: string;
  } | null> {
    return (await this.readTaskRunUserHandoffState(run, task)).handoff;
  }

  // A retained child still excludes a second launch. A completed hourly report
  // can settle just this occurrence once the next one is already scheduled.
  private async finishIdleCodexReply(task: Task, persisted: TaskRunDetail, run: DurableTaskRun): Promise<boolean> {
    const sessionId = run.sessionId;
    const manual = run.triggerKind === 'manual' && task.status === 'ready_for_review' &&
      !task.reportHandoffPolicy && !task.nextRunAt && !getTimeTrigger(task.trigger);
    const trigger = task.trigger?.length === 1 ? task.trigger[0] : null;
    const recurring = run.triggerKind === 'time' && !task.reportHandoffPolicy &&
      task.status === 'active' && trigger?.type === 'time' && trigger.frequency !== 'once' &&
      Date.parse(task.nextRunAt ?? '') > Date.parse(persisted.startedAt ?? '') &&
      (run.state === 'paused' || (run.state === 'running' && run.ownerId === this.leaseOwnerId));
    const hourly = run.triggerKind === 'time' && run.ownerId === this.leaseOwnerId &&
      (run.state === 'starting' || (run.state === 'running' && run.providerPid != null)) &&
      task.status === 'active' && task.reportHandoffPolicy === 'hourly_persistent_chat' &&
      trigger?.type === 'time' && trigger.frequency === 'hourly' &&
      Date.parse(task.nextRunAt ?? '') > Date.parse(persisted.startedAt ?? '');
    if (!sessionId || (!manual && !hourly && !recurring) || task.chatSessionId !== sessionId ||
        persisted.chatSessionId !== sessionId || task.reassignment ||
        (run.ownerId && run.ownerId !== this.leaseOwnerId) || getEmailTriggers(task.trigger).length ||
        run.waitReason || run.waitCondition || run.payload?.pipelineId) return false;
    const ids = new Set(this.getTaskRunProviderSessionIds(persisted));
    if (ids.size !== 1 || !ids.has(sessionId)) return false;
    const findOwner = () => {
      const owners = getResidentProviderInvocations().filter(
        owner => owner.sessionId === sessionId || owner.streamId === sessionId
      );
      return owners.length === 1 ? owners[0] : null;
    };
    const original = findOwner();
    if (original?.sessionId !== sessionId || original.provider !== 'codex' ||
        original.status !== 'stopped' || !original.awaitingUserMessage ||
        (run.providerPid !== null && original.pid !== run.providerPid)) return false;
    const turn = await this.readTaskRunLifecycle(persisted, task);
    if (turn?.state !== 'completed' || turn.source !== 'codex' || turn.session_id !== sessionId ||
        !turn.turn_id || turn.employee_id !== original.employeeId ||
        !(turn.updated_at >= Date.parse(persisted.startedAt ?? ''))) return false;
    const { PausedToolService } = await import('../../runtime/desktop-approvals');
    const approvals = container.resolve(PausedToolService);
    await approvals.ensureStorageLoaded();
    if (await this.isPersistedProviderInvocationAlive(sessionId, task.id)) return false;
    if (recurring) {
      const path = employeeStoragePath(PathManager.getUserDataPath(), turn.employee_id, 'sessions', sessionId);
      const todos = readRecoveryTodos(path);
      if (!todos.length || todos.some(todo => todo.status !== 'completed')) return false;
    }
    // Check the original owner again after queued writes. The worker checks the
    // exact turn and pending inputs in the same transaction as all three writes.
    return this.taskService.finishIdleChatReply(task, run, turn, () =>
      this.isIdleReplyOwner(task, run.id, sessionId, turn.employee_id, original.pid, approvals)
    );
  }

  private isIdleReplyOwner(
    task: Task, runId: string, sessionId: string, employeeId: string, pid: number,
    approvals: import('../../runtime/desktop-approvals').PausedToolService
  ): boolean {
    const root = PathManager.getUserDataPath();
    const sessionPath = employeeStoragePath(root, employeeId, 'sessions', sessionId);
    const owners = getResidentProviderInvocations().filter(
      entry => entry.sessionId === sessionId || entry.streamId === sessionId
    );
    const owner = owners.length === 1 ? owners[0] : null;
    if (owner?.pid !== pid || owner.sessionId !== sessionId || owner.employeeId !== employeeId ||
        owner.sessionPath !== sessionPath || (owner.taskId && owner.taskId !== task.id) ||
        owner.provider !== 'codex' || owner.status !== 'stopped' || !owner.awaitingUserMessage ||
        owner.pausedByUser || owner.hasPendingApproval || owner.prewarm || owner.finalized ||
        owner.hiddenUntilUserMessage || !isOwnedResidentCodexProcess(sessionId, employeeId, pid, true) ||
        wasSessionUserCancelled(sessionId) || isSessionProviderExplicitlyReleased(sessionId) ||
        this.pendingUserMessageService.hasPending(sessionId) ||
        approvals.listPendingApprovalSessionIds().includes(sessionId) ||
        readTaskReassignment(root, task.id) || readSessionReassignment(root, task.id, sessionId)) return false;
    const config = readSessionConfig(sessionPath);
    return config?.employeeId === employeeId && config.taskId === task.id && config.taskRunId === runId &&
      (!config.terminalReason || config.terminalReason === 'completed') && !config.pausedByUser &&
      !config.pausedAction && !config.pauseReason && !config.pendingApprovals?.length;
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

    // Live waiters own their input. A completed idle child has a separate
    // atomic success path that cannot park or finish a newer turn.
    if (await this.isTaskRunProviderActive(persistedRun)) {
      return this.finishIdleCodexReply(task, persistedRun, run);
    }
    const handoffState = await this.readTaskRunUserHandoffState(persistedRun, task);
    const handoff = handoffState.handoff;
    const terminalReason = handoff
      ? ({ type: 'handoff', ...handoff } as const)
      : handoffState.latestUserMessageAtMs === null &&
          this.readTaskRunFinalMessageCompletion(persistedRun)
        ? ({ type: 'final_message' } as const)
        : null;
    if (!terminalReason) return false;

    // A reply resumes the durable run before the new provider turn registers or the session
    // lifecycle leaves awaiting_input. Seen in that gap, the answered handoff looked current and
    // maintenance re-paused a working run 100 ms after resuming it, so the chat showed "blocked"
    // and later triggers treated it as parked. Let a freshly resumed run register first.
    if (terminalReason.type === 'handoff' && handoff?.timestamp) {
      const handoffAtMs = Date.parse(handoff.timestamp);
      if (
        Number.isFinite(handoffAtMs) &&
        run.updatedAt > handoffAtMs &&
        Date.now() - run.updatedAt < RESUMED_HANDOFF_REGISTRATION_GRACE_MS
      ) {
        return false;
      }
    }

    if (terminalReason.type === 'handoff' && terminalReason.action === 'request_clarification') {
      const employeeId = getConfiguredTaskEmployeeId(task);
      if (employeeId && (await this.hasLivePausedTaskQuestion(task, run, employeeId, run.sessionId))) {
        return false;
      }
    }

    try {
      const handoffResult = await this.recordUserHandoffRunningTaskRun(
        task,
        persistedRun,
        terminalReason,
        new Date()
      );
      if (handoffResult === 'pending') {
        return true;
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
      // This recognizes delivery of a reply, never completion of the task's work.
      // Task completion is read from the canonical checklist/status below.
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
        }
      | { type: 'final_message' },
    now: Date
  ): Promise<'completed' | 'paused' | 'pending'> {
    // The checklist owns task completion, including after a generation handoff.
    // Reply metadata only describes delivery of this provider turn.
    const sessionId = coerceOptionalString(run.chatSessionId);
    const employeeId = getTaskDefinitionEmployeeId(task);
    if (sessionId && employeeId) {
      await this.taskService.reconcileChatSessionTaskTodos(sessionId, employeeId, {
        taskId: task.id,
        finalReply: terminalReason.type === 'final_message',
      });
    }
    task = (await this.taskService.getTaskForLifecycle(task.id)) ?? task;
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
        task.status !== 'ready_for_review' && task.status !== 'completed'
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
            // One event per park: an automatically continued run can park again on a later
            // final message, and the continue sweep keys off this event.
            idempotencyKey: `${durableRun.id}:paused-for-reply:${terminalReason.type === 'handoff' ? (terminalReason.timestamp ?? 'handoff') : 'final-message'}:${durableRun.updatedAt}`,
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
        // A recurring occurrence that finished its checklist sits in review; the next occurrence
        // still has to run, so only one-time and email-only tasks keep that review status.
        ...(task.status !== 'completed' &&
          (recurring || (retainsEmailTrigger && task.status !== 'ready_for_review'))
          ? { status: 'active' as const }
          : {}),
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
          if (await this.isTaskRunProviderActive(latestRun)) return null;
          const handoff = await this.readTaskRunUserHandoff(latestRun, task);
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
          const latestSessionActivityMs = await this.getRecentTaskRunSessionActivityMs(latestRun, task);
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
          !(await this.readTaskRunUserHandoff(latestRun, task)) &&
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
            }, undefined, { preserveCompleted: true });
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
        // A normal poll arrives after the scheduled instant. Only skip genuinely
        // missed occurrences, never the one this poll is meant to dispatch.
        (timeTrigger.frequency === 'once' ? existing <= now :
          now.getTime() - existing.getTime() > this.intervalMs * 2) &&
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
    const recentProviderSessionActivityMs = await this.getRecentTaskRunSessionActivityMs(provisionalRun, task);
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
      const handoff = await this.readTaskRunUserHandoff(provisionalRun, task);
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
      }, undefined, { preserveCompleted: true });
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
      const evidence = await readPersistedChatDispatchEvidence(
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
    // Chat determines whether a reserved session needs its first turn or a
    // follow-up. Keep the task definition's reserved target on the launch.
    if (isChatSendMessage && configuredCreateSessionId && !configuredExistingSessionId) {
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
        ? (createChatSessionId === context.sessionId ? context.sessionId : 'hidden')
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
      ? 'p1_browser_use'
      : scheduledToolId === 'p1_desktop' ? 'p1_computer_use' : undefined;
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
    const emailRelayFinalResponseMissing =
      isChatSendMessage && emailInbound && isEmailRelayFinalResponseMissing(result);
    let dispatchedChatSessionId: string | null = null;

    if (
      !resultIsError &&
      !nonzeroExitMessage &&
      !providerLimitMessage &&
      !preDispatchRuntimeFailureMessage &&
      isChatSendMessage
    ) {
      const sessionId = getSessionIdFromToolResult(result);
      if (!sessionId) throw new Error(`Task ${task.id} chat launch returned no session ID`);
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
      dispatchedChatSessionId = sessionId;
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
        sessionId,
        autoApproveTools: taskExecution.autoApproveTools,
      });
      setSessionAutoApproveTools(sessionId, taskExecution.autoApproveTools);
      // Chat has accepted the turn. Completion is tracked by the durable run.
      await this.emitTaskChatReady(task, context, chatEmployeeId, sessionId);
    }
    if (!resultIsError && isChatSendMessage && slackInbound) {
      const resolvedSlackSessionId = dispatchedChatSessionId ?? ensuredTaskSessionId;
      if (resolvedSlackSessionId) {
        this.slackRelayService.bindInboundToSession(slackInbound, resolvedSlackSessionId);
      }
    }
    if (!resultIsError && isChatSendMessage && emailInbound) {
      const resolvedEmailSessionId = dispatchedChatSessionId ?? ensuredTaskSessionId;
      if (resolvedEmailSessionId) {
        this.emailRelayService.bindInboundToSession(
          emailInbound,
          resolvedEmailSessionId,
          emailReplyMailbox
        );
      }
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
    if (!dispatchedChatSessionId) {
      await this.ensureTaskSessionRegistered(task, context, {
        employeeId: postToolEmployeeId,
        sessionId: ensuredTaskSessionId,
        autoApproveTools: taskExecution.autoApproveTools,
      });
    }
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
              chatSessionId: dispatchedChatSessionId,
              chatEmployeeId: postToolEmployeeId,
              chatEmailRelayFinalResponseMissing: emailRelayFinalResponseMissing,
              chatProviderLimitMessage: providerLimitMessage ?? undefined,
            }
          : {}),
      },
    };

    const resultKey = node.config.resultKey || node.id;
    context.results[resultKey] = result;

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
      // Show known routing failures without copying private tool output into task summaries.
      const targetFailure = isChatSendMessage && collectToolErrorText(result).some(text =>
        /^\s*(?:No existing task chat is available on this device|Task chat unavailable in the current workspace|Session '[^'\r\n]+' for agent '[^'\r\n]+' does not exist)\./.test(text)
      );
      return { status: 'failed', error: new Error(targetFailure
        ? 'The task chat was not found on the assigned computer. Check the chat and employee.'
        : 'Tool execution reported error') };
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
      const claimed = await this.durableRuntime.claimEvent({
        runId: context.runId,
        type: 'task_chat_ready',
        idempotencyKey,
      });
      if (!claimed) return;
      broadcastSessionEventGlobally(sessionId, employeeId, {
        type: 'task_chat_ready',
        sessionId,
        data,
        timestamp: data.createdAt,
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
