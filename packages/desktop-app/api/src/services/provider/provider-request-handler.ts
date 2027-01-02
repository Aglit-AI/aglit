import { isDesktopAppQuitting } from '../../utils/desktop-app-quitting';
import { getLocalAppAuthorizationHeaders } from '../sdk/local-sdk-authorization';
import { avatarEmotionHint } from '@aglit-ai/runtime-api/node/avatar/avatar-emotion-hint';
import { resolveAvatarChatSessionId } from '../tool/first-party-providers/avatar/avatar-session-scope';
import { nativeHistoryRequestBinding } from '../../middleware/native-history-routing';
import { prepareWindowsChildMeasurement } from './codex-pending-mcp-ownership';
import { usesResidentCodexOwner } from './codex-resident-policy';
import { captureSessionEvent } from '../chat/chat-orchestrator-service';
import { resolveModelProxyPreference } from '@aglit-ai/runtime-api/provider/account-model';
import type { CodexAmbientContext } from './codex-native-ambient-context';
import { hasUserModelConnectionBroker, prepareSelectedUserModelConnection, resolveUserModelConnection, watchNativeModelRejection } from './model-connection-broker';
import { waitForModelAccountRoute } from './wait-for-model-account-route';
import { userModelConnections } from './user-model-connections';
import { isNativeCodexConnection } from './native-codex-connection';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID } from './aglit-account-pool-connection';
import { referenceCodexTranscriptEntry } from '@aglit-ai/runtime-api/node/conversations/codex-transcript-reader';
import { INTERNAL_PROVIDER_DISPATCH_HEADER, consumeInternalProviderDispatch } from '../../utils/internal-provider-dispatch';
import { isCustomerVmOnlyHost } from '../../middleware/customer-vm-host-boundary';
import { consumeProviderJsonEvents } from './provider-json-events';
import {
  classifyProviderPolicyRejection,
  sanitizeProviderPolicyFailure,
  serializeCodexProtocolOutput,
} from '@aglit-ai/runtime-api/provider/policy-rejection';
import {
  BACKGROUND_MESSAGE_AUTHOR_HEADER,
  consumeBackgroundMessageAuthor,
} from '../../utils/background-message-author';
import { resolveSessionToolSnapshot } from '../chat/managed-session-tools';
import { MAX_REQUEST_ATTACHMENT_BYTES, persistRequestAttachments } from './request-attachments';
import { queueProviderFollowUp } from './queue-provider-follow-up';
import { withMessageSenderContext, hasUnresolvedSessionTodos } from '../chat/message-sender-context';
import { readDeviceLoadForPrompt } from '../chat/device-load-prompt';
import { resolveAuthenticatedMessageAuthor } from '../chat/authenticated-message-author';
import { getVerifiedRemoteWorkerEmail } from '../../routers/remote-worker-api-gate';
import * as crypto from 'crypto';
import type { Request, Response } from 'express';
import * as fs from 'fs';
import { appendProxyDebugLog } from '../../utils/proxy-debug-log';
import * as path from 'path';
import { container } from 'tsyringe';

const OPTIONAL_PROVIDER_CONTEXT_TIMEOUT_MS = Math.max(
  100,
  Number.parseInt(process.env.AGLIT_OPTIONAL_PROVIDER_CONTEXT_TIMEOUT_MS ?? '750', 10) || 750
);

export async function resolveOptionalProviderContextForTest<T>(
  label: string,
  operation: Promise<T>,
  fallback: T,
  timeoutMs: number = OPTIONAL_PROVIDER_CONTEXT_TIMEOUT_MS
): Promise<T> {
  const startedAt = performance.now();
  let timeoutId: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      operation,
      new Promise<T>(resolve => {
        timeoutId = setTimeout(() => {
          console.warn(
            `[ProviderRequestHandler] Optional context '${label}' exceeded ${timeoutMs}ms; continuing without it.`
          );
          resolve(fallback);
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    console.warn(
      `[ProviderRequestHandler] Optional context '${label}' failed after ${Math.round(performance.now() - startedAt)}ms; continuing without it:`,
      error
    );
    return fallback;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export const shouldHydrateOptionalProviderContextForTest = (
  sessionTaskId: string | undefined
): boolean => !sessionTaskId;

/**
 * Same-request Aglit failover must be able to replace the PID this invocation already
 * attached. Ordinary launches still cannot steal a different owner's live PID.
 */
export const resolveDurableAttachExpectedProviderPid = (options: {
  currentRunProviderPid: number | null | undefined;
  nextProviderPid: number;
  attachedProviderPidForThisInvocation: number | null;
}): number | null => {
  const currentPid =
    typeof options.currentRunProviderPid === 'number' &&
    Number.isFinite(options.currentRunProviderPid)
      ? options.currentRunProviderPid
      : null;
  if (currentPid == null || currentPid === options.nextProviderPid) {
    return currentPid;
  }
  if (currentPid === options.attachedProviderPidForThisInvocation) {
    return currentPid;
  }
  return null;
};

export const buildTaskWorkflowContextEnvironment = (input: {
  taskId?: string;
  runId?: string;
  sessionId: string;
}): Record<string, string> => {
  const taskId = input.taskId?.trim();
  if (!taskId) return {};
  return {
    AGLIT_WORKFLOW_CONTEXT: JSON.stringify({
      taskId,
      ...(input.runId?.trim() ? { runId: input.runId.trim() } : {}),
      sessionId: input.sessionId,
    }),
  };
};

const TASK_SESSION_ID_PATTERN =
  /^task-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const resolveTaskIdFromTaskSessionId = (sessionId: string): string | undefined =>
  TASK_SESSION_ID_PATTERN.exec(sessionId)?.[1];

import { perfLog } from '../../utils/perf-log';
import { buildProviderInvocationPrompt, containsReservedAttribution, FOLLOW_UP_CONTINUATION_PROMPT } from '@aglit-ai/runtime-api/provider/prompt';
import { takeProviderFollowUps } from './provider-follow-up-delivery';
import type {
  AgentConfig,
  Provider,
  ProviderModelSettings,
  ProviderReasoningEffort,
  SessionMessageAttachment,
  SessionSecuritySnapshot,
} from '@aglit-ai/types';
import {
  ALWAYS_ENABLED_TOOL_IDS,
  ROOT_EMPLOYEE_ID,
  isProviderDefaultModelSelection,
  normalizeProviderInput,
  normalizeProviderReasoningEffort,
  providerDisplayLabel,
  resolveProviderModelSelection,
} from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';

import type { LiveStreamEventStore } from '../../runtime/desktop-streams';
import type { StreamStateRepository } from '../../runtime/desktop-streams';
import type { AdapterInvocationContext, ProviderEventPayload } from '@aglit-ai/runtime-api/provider/contracts';
import { normalizeCodexCompatibleModel } from './codex-model-compat';
import { guestPoolEnvironment, resolveCustomerHarnessSelection } from './customer-model-catalog';
import { isGlmFallbackActive, isGlmFallbackModel } from './glm-fallback';
import { handleReconnection } from './handlers/reconnect-handler';
import { stripAnsi } from './support/ansi-service';
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../../utils/chat-session-focus';
import {
  isAppBundleExecutableDirectory,
  resolveAglitWorkspaceRoot,
  resolveProviderWorkingDirectory,
} from '../../utils/workspace-root';

import type { EmployeeManagementService } from '../agent/employee-management-service';
import { publishPersistedReplyAttention } from './persisted-reply-attention';
import { readAgentMemories } from '../agent/agent-memory-storage';
import {
  buildSystemPromptWithAssets,
  buildCodexPromptComposition,
  type BuildSystemPromptOptions,
  type DelegationAgent,
  type OpenSessionStreamPromptInfo,
  type OpenAppInfo,
  type UserInfo,
  type VoicePersonality,
  resolveOsLabel,
} from '../agent/agent-system-prompt-service';
import { resolveUserGivenName } from '../agent/user-display-name';
import type { PausedToolService } from '../../runtime/desktop-approvals';
import { ConversationSearchService } from '../chat/conversation-search-service';
import {
  CUSTOM_TOOLS_DISABLED_PROMPT_SECTION,
  areCustomToolsEnabled,
} from '../tool/custom-tools-feature-flag';
import {
  appendSessionContext,
  ChatHistoryService,
  updateSessionPrewarmState,
} from '../chat/chat-history-service';
import { patchSessionConfigFile, writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { assertSessionNotReassigning } from '../devices/task-reassignment-state';
import {
  appendSessionTimelineEntry,
  hasSessionTimelineEntries,
  readFirstSessionTimelineMatches,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import type { ChatOrchestratorService } from '../chat/chat-orchestrator-service';
import {
  broadcastToSubscribers,
  clearUserCancelledFlag,
  recordSessionActivity,
  clearClarificationFlag,
  markSessionAsClarificationRequested,
  clearFinalizedFlag,
  emitEventToSession,
  setProviderStartupStatus,
  readCodexNativeSessionId,
  getActiveProviderInvocations,
  getActiveToolCount,
  hasProviderInvocationOwnerForSession,
  getProviderInvocationEntry,
  markAglitProviderFailoverInProgress,
  clearAglitProviderFailoverInProgress,
  markSessionAsFinalized,
  ProviderInvocationHandle,
  resumePausedSession,
  registerProviderInvocation,
  setProviderNativeSessionId,
  setSessionHiddenUntilUserMessage,
  setSessionAutoApproveTools,
  unregisterProviderInvocation,
  wasSessionClarificationRequested,
  wasSessionFinalized,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';

import { clearSessionTerminalState } from '../../runtime/desktop-conversation-lifecycle';

import type { PendingUserMessageService } from '../chat/pending-user-message-service';
import type { SessionTodoService } from '../chat/session-todo-service';
import { DurableTaskRuntimeStore, type DurableTaskRun } from '../../runtime/desktop-task-runtime';
import { TaskService } from '../task/task-service';
import type { DesktopService } from '../core/desktop-automation-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { TerminalService } from '../core/terminal/terminal-automation-service';
import {
  type WindowRecordingService,
} from '../core/window/window-recording-service';
import type { BrowserProfileService } from '../profile/browser-profile-service';
import type { DesktopAppProfileService } from '../profile/desktop-app-profile-service';
import { SystemSettingsService } from '../system-settings-service';
import type { DesktopWindow } from '../tool/first-party-providers/desktop/types';
import { normalizeRequestScopedAccessToken } from '../../utils/public-api-client';
import {
  claimProviderSessionLaunch,
  releaseProviderSessionLaunch,
} from './provider-session-launch-claim';

import { shouldCompleteQueuedMessageOnProviderExit } from './provider-exit-finalization';
import {
  isLivePrewarmWaiterForAgent,
  shouldBypassCodexPrewarmResume,
} from './prewarm-resume-policy';

const DEFAULT_PROVIDER_IDLE_TIMEOUT_MS = 90_000;
const TASK_PROVIDER_IDLE_TIMEOUT_MS = 15 * 60_000;

type DurableTaskProviderFailureIdentity = {
  taskId: string;
  runId: string;
  ownerId: string;
};

export const isCurrentDurableTaskInvocation = (
  durableRun: Pick<DurableTaskRun, 'id' | 'taskId' | 'sessionId' | 'ownerId' | 'state'> | null,
  identity: { taskId: string; runId: string; ownerId: string },
  sessionId: string
): boolean =>
  durableRun?.id === identity.runId &&
  durableRun.taskId === identity.taskId &&
  durableRun.sessionId === sessionId &&
  durableRun.ownerId === identity.ownerId &&
  (durableRun.state === 'starting' || durableRun.state === 'running');

export async function finalizeDurableTaskProviderFailure(options: {
  identity: DurableTaskProviderFailureIdentity;
  sessionId: string;
  failureMessage: string;
  durableRuntime: Pick<DurableTaskRuntimeStore, 'get' | 'finish'>;
  taskService: Pick<TaskService, 'getTaskRun' | 'recordTaskRun'>;
}): Promise<boolean> {
  const { identity, sessionId, durableRuntime, taskService } = options;
  const currentRun = await durableRuntime.get(identity.runId);
  if (
    currentRun?.id !== identity.runId ||
    currentRun.taskId !== identity.taskId ||
    currentRun.sessionId !== sessionId ||
    currentRun.ownerId !== identity.ownerId ||
    (currentRun.state !== 'starting' && currentRun.state !== 'running')
  ) {
    return false;
  }

  const failureMessage = options.failureMessage.trim() || 'Provider invocation failed';
  const finished = await durableRuntime.finish({
    runId: identity.runId,
    ownerId: identity.ownerId,
    state: 'failed',
    eventType: 'run.failed',
    eventKey: `${identity.runId}:provider-failed`,
    payload: {
      taskId: identity.taskId,
      sessionId,
      message: failureMessage,
    },
  });
  if (!finished || finished.run.state !== 'failed') {
    return false;
  }

  const existingRun = await taskService.getTaskRun(identity.taskId, identity.runId);
  await taskService.recordTaskRun(identity.taskId, {
    ...(existingRun ?? {}),
    id: identity.runId,
    status: 'failed',
    chatSessionId: sessionId,
    startedAt:
      existingRun?.startedAt ??
      (currentRun.startedAt ? new Date(currentRun.startedAt).toISOString() : undefined),
    finishedAt: new Date(finished.run.finishedAt ?? Date.now()).toISOString(),
    summary: `Task provider failed: ${failureMessage}`,
    errorDetails: failureMessage,
  });
  return true;
}

export const shouldAbortQuietProviderInvocation = (options: {
  provider?: string | null;
  assistantOutputObserved?: boolean;
  activeToolCount?: number;
  hasUnresolvedTodos?: boolean;
}): boolean => {
  if ((options.activeToolCount ?? 0) > 0) {
    return false;
  }
  // Grok 502 retries keep the CLI alive with zero stdout for ~12 minutes.
  // Abort so Aglit can fail over instead of swallowing follow-ups behind a
  // Grok-only lock.
  if (options.provider === 'grok' && options.assistantOutputObserved !== true) {
    return true;
  }
  return false;
};

function resumeProviderSession(
  sessionId: string,
  message?: string
): ReturnType<typeof resumePausedSession> {
  return resumePausedSession(sessionId, message);
}

function resolveSuccessfulSystemToolInvocation(
  event: Record<string, unknown>
): { action: string; arguments: Record<string, unknown> } | null {
  const eventData =
    event.data && typeof event.data === 'object'
      ? (event.data as Record<string, unknown>)
      : undefined;
  const toolName =
    (typeof event.toolName === 'string' && event.toolName.trim().toLowerCase()) ||
    (typeof event.toolId === 'string' && event.toolId.trim().toLowerCase()) ||
    (typeof eventData?.toolName === 'string' && eventData.toolName.trim().toLowerCase()) ||
    (typeof eventData?.toolId === 'string' && eventData.toolId.trim().toLowerCase()) ||
    '';
  const rawArguments = event.arguments ?? eventData?.arguments;
  let toolArguments: Record<string, unknown> | undefined;
  if (rawArguments && typeof rawArguments === 'object') {
    toolArguments = rawArguments as Record<string, unknown>;
  } else if (typeof rawArguments === 'string') {
    try {
      const parsed = JSON.parse(rawArguments) as unknown;
      if (parsed && typeof parsed === 'object') {
        toolArguments = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  const action =
    typeof toolArguments?.action === 'string' ? toolArguments.action.trim().toLowerCase() : '';
  // A successful transport result may only deliver queued input, not execute the requested
  // terminal action. Never turn a skipped/stale reply into a session-finalized event.
  const result = (event.result ?? eventData?.result) as Record<string, any> | undefined;
  const pendingInput = [
    event._meta,
    eventData?._meta,
    result?._meta,
    (event.response as Record<string, any> | undefined)?._meta,
    (eventData?.response as Record<string, any> | undefined)?._meta,
  ].some(
    meta =>
      meta &&
      typeof meta === 'object' &&
      ((meta as Record<string, unknown>).x_aglit_tool_skipped_for_user_message === true ||
        Boolean((meta as Record<string, unknown>).x_aglit_user_msg))
  );
  if (
    event.type !== 'tool_complete' ||
    toolName !== 'p1_system' ||
    event.isError === true ||
    eventData?.isError === true ||
    result?.isError === true ||
    pendingInput
  ) {
    return null;
  }
  return action && toolArguments ? { action, arguments: toolArguments } : null;
}

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;
const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';
const GENERIC_PROVIDER_ERROR_MESSAGE = 'Sorry, something went wrong. Please try again later.';
const MAX_PROVIDER_ERROR_DETAIL_CHARS = 320;
const MAX_PROVIDER_ERROR_STACK_DETAIL_CHARS = 4000;

const sanitizeProviderErrorDetail = (
  value: string,
  maxChars: number = MAX_PROVIDER_ERROR_DETAIL_CHARS,
  preserveEdges: boolean = false
): string | null => {
  const cleaned = stripAnsi(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return null;
  }

  const redacted = cleaned
        .replace(/\b(bearer\s+)[A-Za-z0-9._-]+\b/gi, '$1[redacted]')
        .replace(/\b(api[_-]?key\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
        .replace(/\b(access[_-]?token\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
        .replace(/\b(refresh[_-]?token\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]');

  if (redacted.length <= maxChars) {
    return redacted;
  }

  if (!preserveEdges || maxChars <= 120) {
    return `${redacted.slice(0, maxChars).trimEnd()}…`;
  }

  const omitted = redacted.length - maxChars;
  const marker = ` …[truncated ${omitted} chars]… `;
  const available = maxChars - marker.length;
  if (available <= 40) {
    return `${redacted.slice(0, maxChars).trimEnd()}…`;
  }

  const headLength = Math.max(24, Math.floor(available * 0.65));
  const tailLength = Math.max(12, available - headLength);
  return `${redacted.slice(0, headLength).trimEnd()}${marker}${redacted
    .slice(redacted.length - tailLength)
    .trimStart()}`;
};

const extractProviderErrorDetail = (value: unknown, depth: number = 0): string | null => {
  if (depth > 2 || value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    return sanitizeProviderErrorDetail(value);
  }

  if (typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const candidateKeys = ['detail', 'error', 'message', 'reason', 'stderr', 'stdout'] as const;
  for (const key of candidateKeys) {
    const candidate = extractProviderErrorDetail(record[key], depth + 1);
    if (candidate) {
      return candidate;
    }
  }

  return null;
};

const isGenericProviderErrorMessage = (value: string): boolean =>
  value.trim().toLowerCase() === GENERIC_PROVIDER_ERROR_MESSAGE.toLowerCase();

const formatProviderLabel = (provider: Provider | undefined): string => {
  if (!provider) {
    return 'Provider';
  }
  return provider.charAt(0).toUpperCase() + provider.slice(1);
};

const buildProviderFallbackMessage = (
  provider: Provider | undefined,
  detail: string | null
): string => {
  if (!detail) {
    return GENERIC_PROVIDER_ERROR_MESSAGE;
  }
  return `${formatProviderLabel(provider)} error: ${detail}`;
};


const TRANSIENT_PROVIDER_HTTP_STATUSES = new Set([429, 502, 503, 504]);
const MAJOR_PROVIDER_OUTAGE_HTTP_STATUSES = new Set([502, 503, 504]);
const PROVIDER_FAILURE_HTTP_STATUSES = new Set([401, 403, 422, 429, 502, 503, 504]);


const SELECTED_MODEL_AT_CAPACITY_RE = /selected model is at capacity/i;

const isHttpErrorStatus = (value: number): boolean =>
  Number.isInteger(value) && value >= 400 && value <= 599;

export const extractProviderHttpStatus = (value: unknown, depth: number = 0): number | null => {
  if (depth > 3 || value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return isHttpErrorStatus(value) ? value : null;
  }
  if (typeof value === 'string') {
    const normalized = value.toLowerCase();
    const explicitStatusMatch = normalized.match(
      /\b(?:status|http|code)\s*[:=]?\s*(401|403|422|429|502|503|504)\b/
    );
    if (explicitStatusMatch) {
      return Number.parseInt(explicitStatusMatch[1], 10);
    }
    if (normalized.includes('unauthorized') || normalized.includes('missing bearer')) {
      return 401;
    }
    if (normalized.includes('forbidden')) {
      return 403;
    }
    if (normalized.includes('too many requests')) {
      return 429;
    }
    if (
      normalized.includes('quota exhausted') ||
      normalized.includes('quota_exhausted') ||
      normalized.includes('rate-limited') ||
      normalized.includes('rate limited') ||
      normalized.includes('usage limit') ||
      normalized.includes('capacity limit') ||
      SELECTED_MODEL_AT_CAPACITY_RE.test(normalized)
    ) {
      return 429;
    }
    if (normalized.includes('bad gateway')) {
      return 502;
    }
    if (normalized.includes('service unavailable')) {
      return 503;
    }
    if (normalized.includes('gateway timeout')) {
      return 504;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = extractProviderHttpStatus(item, depth + 1);
      if (nested) {
        return nested;
      }
    }
    return null;
  }
  if (typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'httpStatus'] as const) {
    const nested = record[key];
    if (typeof nested === 'number' && isHttpErrorStatus(nested)) {
      return nested;
    }
  }
  const candidateKeys = [
    'code',
    'detail',
    'details',
    'error',
    'message',
    'reason',
    'stderr',
    'stdout',
  ] as const;
  for (const key of candidateKeys) {
    const nested = extractProviderHttpStatus(record[key], depth + 1);
    if (nested) {
      return nested;
    }
  }
  return null;
};

const extractRetryableProviderHttpStatus = (value: unknown): number | null => {
  const status = extractProviderHttpStatus(value);
  return status && TRANSIENT_PROVIDER_HTTP_STATUSES.has(status) ? status : null;
};

const classifyProviderFailureHttpStatus = (options: {
  providerEventType?: string | null;
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
}): number | null => {
  if (classifyProviderPolicyRejection(options)) return null;
  if (options.providerEventType === 'provider_quota_exceeded') {
    return 429;
  }
  const status =
    extractProviderHttpStatus(options.details) ??
    extractProviderHttpStatus(options.detail) ??
    extractProviderHttpStatus(options.errorMessage);
  return status && PROVIDER_FAILURE_HTTP_STATUSES.has(status) ? status : null;
};
const parseRetryAfterMs = (value: unknown, depth: number = 0): number | null => {
  if (depth > 3 || value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const numeric = Number.parseFloat(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return Math.round(numeric * 1000);
    }
    const retryAfterMatch = trimmed.match(/retry[- ]after[^0-9]*(\d+(?:\.\d+)?)/i);
    if (retryAfterMatch) {
      return Math.round(Number.parseFloat(retryAfterMatch[1]) * 1000);
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return Math.max(0, parsedDate - Date.now());
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = parseRetryAfterMs(item, depth + 1);
      if (nested) {
        return nested;
      }
    }
    return null;
  }
  if (typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const parseSeconds = (candidate: unknown): number | null => {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      return Math.round(candidate * 1000);
    }
    return parseRetryAfterMs(candidate, depth + 1);
  };
  return (
    parseRetryAfterMs(record.retryAfterMs, depth + 1) ??
    parseRetryAfterMs(record.retry_after_ms, depth + 1) ??
    parseSeconds(record.retryAfterSeconds) ??
    parseSeconds(record.retry_after_seconds) ??
    parseRetryAfterMs(record.retryAfter, depth + 1) ??
    parseRetryAfterMs(record['retry-after'], depth + 1) ??
    parseRetryAfterMs(record.detail, depth + 1) ??
    parseRetryAfterMs(record.message, depth + 1) ??
    null
  );
};


export const isCodexCliUserFacingFailure = (
  options?:
    | {
        errorMessage?: string | null;
        details?: Record<string, unknown> | null;
        providerEventType?: string | null;
      }
    | string
    | null
): boolean => {
  const normalized = typeof options === 'string' ? { errorMessage: options } : (options ?? {});
  return classifyProviderFailureHttpStatus(normalized) != null;
};


const RECOVERY_SCAFFOLD_MARKERS = [
  '[Session Recovery - Previous Conversation Context]',
  '[Current Task]',
  'INTERNAL RECOVERY CONTEXT',
  'TASK TO COMPLETE:',
  'When responding to the user, do not mention recovery, retries, or internal scaffolding.',
];

export const containsRecoveryScaffold = (value: string): boolean =>
  RECOVERY_SCAFFOLD_MARKERS.some(marker => value.includes(marker));

export const shouldQueueActiveSessionFollowUp = (input: {
  query: unknown;
  isRecoverySession: boolean;
}): input is { query: string; isRecoverySession: false } =>
  typeof input.query === 'string' && input.query.trim().length > 0 && !input.isRecoverySession;

export const shouldClearDurablePauseForInvocation = (options: {
  isExplicitUserFollowUp: boolean;
  isSubInvocation: boolean;
}): boolean => options.isExplicitUserFollowUp && !options.isSubInvocation;

export const resolveVisiblePendingFollowUp = (entry: {
  message: string;
  displayMessage?: string;
}): string | null => {
  const rawMessage = entry.message.trim();
  const displayMessage = entry.displayMessage?.trim();
  const visibleMessage = displayMessage || rawMessage;
  if (!visibleMessage) {
    return null;
  }
  const rawHasRecoveryScaffold = containsRecoveryScaffold(rawMessage);
  const visibleHasRecoveryScaffold = containsRecoveryScaffold(visibleMessage);
  if (rawHasRecoveryScaffold && (!displayMessage || visibleHasRecoveryScaffold)) {
    return null;
  }
  if (visibleHasRecoveryScaffold) {
    const sanitized = sanitizeRecoveryScaffoldContent(visibleMessage);
    return sanitized || null;
  }
  return visibleMessage;
};

const stripRecoveryScaffoldInline = (value: string): string => {
  let output = value;
  for (const marker of RECOVERY_SCAFFOLD_MARKERS) {
    output = output.split(marker).join('');
  }
  return output;
};

const sanitizeRecoveryScaffoldContent = (value: string): string => {
  const inlineStripped = stripRecoveryScaffoldInline(value);
  const filteredLines = inlineStripped
    .split(/\r?\n/)
    .filter(line => {
      const normalized = line.trim();
      if (!normalized) {
        return true;
      }
      return !RECOVERY_SCAFFOLD_MARKERS.some(marker => normalized.includes(marker));
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return filteredLines;
};

/**
 * Normalize provider names from UI/user settings to backend provider identifiers.
 * Handles legacy aliases (anthropic/openai/google/qwen) and falls back to undefined for unknowns.
 */
const normalizeProvider = (provider: string | undefined): Provider | undefined => {
  const shared = normalizeProviderInput(provider);
  if (shared) {
    return shared;
  }
  return provider?.trim().toLowerCase() === 'alibaba' ? 'qwen' : undefined;
};

const normalizeRequestedProviderModel = (
  _provider: Provider | null | undefined,
  model: string | null | undefined
): string | null => typeof model === 'string' ? model.trim() || null : model ?? null;

const appendModelConnectionDebugLog = appendProxyDebugLog;

const buildNativeModelConnectionEnvironment = async (): Promise<Record<string, string>> => {
  if (!hasUserModelConnectionBroker()) throw new Error('Native model connection unavailable');
  const baseUrl = process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;
  const token = process.env.AGLIT_PROXY_DUMMY_TOKEN;
  if (!baseUrl || !token) throw new Error('Native model connection unavailable');
  return { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: baseUrl, AGLIT_PROXY_DUMMY_TOKEN: token };
};

const appendSessionProviderDebugLog = (
  sessionPath: string | null | undefined,
  event: string,
  payload: Record<string, unknown>
) => {
  if (!sessionPath) {
    return;
  }
  try {
    fs.appendFileSync(
      path.join(sessionPath, 'provider-routing-debug.jsonl'),
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        event,
        ...payload,
      })}\n`,
      'utf8'
    );
  } catch {}
};

export const resolveWorkspaceRootForTest = resolveAglitWorkspaceRoot;

const resolveCodingWorkspace = (): string =>
  resolveAglitWorkspaceRoot() ?? resolveProviderWorkingDirectory();

const normalizeRequestImageAttachment = (
  value: unknown
): { path: string; mimeType: string } | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const rawPath = typeof record.path === 'string' ? record.path.trim() : '';
  const mimeType =
    typeof record.mimeType === 'string' && record.mimeType.trim().length > 0
      ? record.mimeType.trim()
      : 'image/*';
  if (!rawPath || !path.isAbsolute(rawPath) || !mimeType.toLowerCase().startsWith('image/')) {
    return undefined;
  }
  try {
    const stats = fs.statSync(rawPath);
    if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_REQUEST_ATTACHMENT_BYTES) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return { path: rawPath, mimeType };
};

const normalizePromptString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const resolveOpenSessionStreamsForPrompt = (
  liveStreamStateService: StreamStateRepository,
  employeeId: string,
  sessionId: string
): OpenSessionStreamPromptInfo[] | null => {
  try {
    const state = liveStreamStateService.loadState(employeeId, sessionId);
    const openStreams: OpenSessionStreamPromptInfo[] = [];
    for (const [stateKey, rawEntry] of Object.entries(state)) {
      if (!rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      const status = normalizePromptString(entry.status) ?? 'unknown';
      if (status === 'ended') {
        continue;
      }
      const streamId = normalizePromptString(entry.streamId) ?? normalizePromptString(stateKey);
      if (!streamId) {
        continue;
      }
      const windowId =
        normalizePromptString(entry.windowId) ??
        (typeof entry.windowId === 'number' && Number.isFinite(entry.windowId)
          ? entry.windowId
          : undefined);
      const tabId =
        normalizePromptString(entry.tabId) ??
        (typeof entry.tabId === 'number' && Number.isFinite(entry.tabId) ? entry.tabId : undefined);
      const type = normalizePromptString(entry.type);
      const appName = normalizePromptString(entry.appName);
      const windowName =
        normalizePromptString(entry.windowName) ??
        normalizePromptString(entry.title) ??
        normalizePromptString(entry.url);
      openStreams.push({
        streamId,
        ...(type ? { type } : {}),
        ...(windowId !== undefined ? { windowId } : {}),
        ...(tabId !== undefined ? { tabId } : {}),
        ...(appName ? { appName } : {}),
        ...(windowName ? { windowName } : {}),
        status,
      });
    }
    return openStreams.sort((left, right) => left.streamId.localeCompare(right.streamId));
  } catch (error) {
    console.warn('[ProviderInvocationRouter] Failed to load session stream state:', error);
    return null;
  }
};

export interface ProviderRequestHandlerDependencies {
  employeeManagementService: EmployeeManagementService;
  sessionOrchestratorService: ChatOrchestratorService;
  storageManager: FileStorageManager;
  toolApprovalService: PausedToolService;
  toolsProviderService: any;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  desktopCapturerService?: WindowRecordingService;
  liveStreamStateService: StreamStateRepository;
  liveStreamEventStore: LiveStreamEventStore;
  sessionTodoService: SessionTodoService;
  pendingUserMessageService: PendingUserMessageService;
  systemSettingsService?: SystemSettingsService;
  desktopAppProfileService?: DesktopAppProfileService;
  browserProfileService?: BrowserProfileService;
}

const NATIVE_TIMING_DIAGNOSTIC = /^\s*\{"type":"native\.[a-z_]+_timing"/;
// Codex CLI prints config warnings on stderr before real errors. They are not
// the failure reason and must not replace the actual provider or pool error.
const CODEX_CONFIG_WARNING = /unrecognized configuration|check for typos or deprecated settings|more ignored settings?\.?\s*$|`[^`]+` is ignored|^\W*ignored settings?:/i;


export const createProviderRequestHandler = (deps: ProviderRequestHandlerDependencies) => {
  const {
    employeeManagementService,
    sessionOrchestratorService,
    storageManager,
    toolApprovalService,
    liveStreamStateService,
    // liveStreamEventStore,
    sessionTodoService,
    pendingUserMessageService,
    systemSettingsService,
    desktopService,
    terminalService,
    desktopAppProfileService,
    browserProfileService,
  } = deps;

  const OPEN_APPS_CACHE_TTL_MS = 10000;
  let cachedWindows: DesktopWindow[] | null = null;
  let cachedWindowsAt = 0;
  let windowsRefreshPromise: Promise<DesktopWindow[]> | null = null;

  const fetchWindows = async (): Promise<DesktopWindow[]> => {
    if (!desktopService) {
      return [];
    }

    if (windowsRefreshPromise) {
      return windowsRefreshPromise;
    }

    windowsRefreshPromise = desktopService
      .getWindows()
      .catch(error => {
        console.warn('âš ï¸ [ProviderRequestHandler] Failed to get windows:', error);
        return [];
      })
      .then(windows => {
        cachedWindows = windows;
        cachedWindowsAt = Date.now();
        return windows;
      })
      .finally(() => {
        windowsRefreshPromise = null;
      });

    return windowsRefreshPromise;
  };

  /**
   * Get open applications filtered by the agent's security profile.
   * Only returns apps that the agent is allowed to access.
   */
  // PERF: Accept pre-fetched agent config to avoid duplicate getAgent() call
  const getFilteredOpenApps = async (
    employeeId: string,
    agentConfig?: AgentConfig | null
  ): Promise<OpenAppInfo[]> => {
    if (!desktopService || !desktopAppProfileService) {
      return [];
    }

    try {
      // Get the agent's security profile to determine allowed apps
      // Use pre-fetched config if available to avoid duplicate getAgent() call
      const agent =
        agentConfig ?? (await employeeManagementService.getAgent(employeeId).catch(() => null));
      const profileId = agent?.securityConfig?.desktopAppProfileId;
      const allowedAppIds = await desktopAppProfileService.getAllowedAppIds(profileId);

      // If no allowed apps or empty list, return empty
      if (!allowedAppIds || allowedAppIds.length === 0) {
        return [];
      }

      // Check if wildcard access is granted
      const hasWildcard = allowedAppIds.some(id => id === '*');

      // Get all open windows
      const now = Date.now();
      let windows: DesktopWindow[] = [];
      if (cachedWindows && now - cachedWindowsAt < OPEN_APPS_CACHE_TTL_MS) {
        windows = cachedWindows;
      } else if (cachedWindows) {
        windows = cachedWindows;
        void fetchWindows();
      } else {
        windows = await fetchWindows();
      }
      if (!windows || windows.length === 0) {
        return [];
      }

      // Filter windows by allowed app IDs
      const filteredApps: OpenAppInfo[] = [];
      for (const win of windows) {
        const appId = win.appId;
        const appIdentifier = appId || win.ownerName;
        if (!appIdentifier) continue;

        // Check if this app is allowed (apps without bundle IDs pass through with wildcard)
        const normalizedAppId = (appId || '').toLowerCase();
        const isAllowed =
          hasWildcard ||
          (appId && allowedAppIds.some(allowed => allowed.toLowerCase() === normalizedAppId));

        if (isAllowed) {
          filteredApps.push({
            appId: appIdentifier,
            appName: win.ownerName || appIdentifier,
            windowId: win.id,
            windowTitle: win.title,
            zOrderIndex: win.zOrderIndex,
          });
        }
      }

      // Sort by z-order (frontmost first) and return top 10 so the agent
      // knows which windows the user is currently looking at.
      filteredApps.sort((a, b) => (a.zOrderIndex ?? Infinity) - (b.zOrderIndex ?? Infinity));
      return filteredApps.slice(0, 10);
    } catch (error) {
      console.warn('âš ï¸ [ProviderRequestHandler] Failed to get filtered open apps:', error);
      return [];
    }
  };

  /**
   * Get user info for personalization in system prompts.
   * Returns timezone/locale from the system, and user name/email if available.
   * PERF: Cached to avoid hitting storage on every request
   */
  let cachedUserInfo: UserInfo | null = null;
  let cachedUserInfoNoFrontmost: UserInfo | null = null;
  let userInfoFetchPromise: Promise<UserInfo> | null = null;
  let userInfoNoFrontmostPromise: Promise<UserInfo> | null = null;

  const getUserInfo = async (options?: {
    allowFrontmostCapture?: boolean;
    sessionId?: string;
    captureOnce?: boolean;
  }): Promise<UserInfo> => {
    const allowFrontmostCapture = options?.allowFrontmostCapture !== false;
    const cache = allowFrontmostCapture ? cachedUserInfo : cachedUserInfoNoFrontmost;

    // Return cached value if available
    if (cache) {
      return cache;
    }

    // Reuse in-flight request if one exists
    const inflight = allowFrontmostCapture ? userInfoFetchPromise : userInfoNoFrontmostPromise;
    if (inflight) {
      return inflight;
    }

    // Fetch and cache
    const fetchPromise = (async (): Promise<UserInfo> => {
      const userInfo: UserInfo = {};

      // Always available from the system
      try {
        const resolvedOptions = Intl.DateTimeFormat().resolvedOptions();
        userInfo.timezone = resolvedOptions.timeZone;
        userInfo.locale = resolvedOptions.locale;
      } catch {
        // Ignore errors
      }
      userInfo.os = resolveOsLabel();

      // Try to get user info from storage (OAuth sessions have user info)
      // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
      try {
        const oauthStorage = await storageManager.get<{
          userSessions?: Record<
            string,
            {
              session?: { isActive?: boolean };
              user: {
                firstName?: string;
                lastName?: string;
                email?: string;
              };
            }
          >;
        } | null>('oauth', 'sessions');

        if (oauthStorage?.userSessions) {
          // Find the active session's user info
          const sessions = Object.values(oauthStorage.userSessions);
          const activeSession = sessions.find(s => s?.session?.isActive) || sessions[0];
          if (activeSession?.user) {
            if (activeSession.user.firstName) userInfo.firstName = activeSession.user.firstName;
            if (activeSession.user.lastName) userInfo.lastName = activeSession.user.lastName;
            if (activeSession.user.email) userInfo.email = activeSession.user.email;
            const givenName = resolveUserGivenName(userInfo);
            if (givenName) userInfo.firstName = givenName;
          }
        }
      } catch {
        // Ignore errors - user info is optional
      }

      if (allowFrontmostCapture) {
        cachedUserInfo = userInfo;
      } else {
        cachedUserInfoNoFrontmost = userInfo;
      }
      return userInfo;
    })();

    if (allowFrontmostCapture) {
      userInfoFetchPromise = fetchPromise;
    } else {
      userInfoNoFrontmostPromise = fetchPromise;
    }

    return fetchPromise;
  };

  const getPersistedProviderSettings = async (
    employeeId: string
  ): Promise<ProviderModelSettings | null> => {
    try {
      const agents = (await storageManager.get<AgentConfig[]>('agents', 'list')) || [];
      const match = agents.find(agent => agent?.id === employeeId);
      return match?.providerSettings ?? null;
    } catch {
      return null;
    }
  };

  const buildSecuritySnapshot = async (
    agentConfig: AgentConfig | null,
    existingConfig: Record<string, any>
  ): Promise<SessionSecuritySnapshot | undefined> => {
    if (existingConfig.securitySnapshot && typeof existingConfig.securitySnapshot === 'object') {
      return existingConfig.securitySnapshot as SessionSecuritySnapshot;
    }
    if (!agentConfig?.securityConfig) {
      return undefined;
    }

    const browserProfileId = agentConfig.securityConfig.browserProfileId;
    const desktopAppProfileId = agentConfig.securityConfig.desktopAppProfileId;

    const browserProfile = browserProfileId
      ? await (async () => {
          if (!browserProfileService) {
            return { id: browserProfileId };
          }
          try {
            const profile = await browserProfileService.getProfile(browserProfileId);
            if (!profile) {
              return { id: browserProfileId };
            }
            return {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedOrigins: profile.settings?.securitySettings?.allowedOrigins,
            };
          } catch {
            return { id: browserProfileId };
          }
        })()
      : undefined;

    const desktopAppProfile = desktopAppProfileId
      ? await (async () => {
          if (!desktopAppProfileService) {
            return { id: desktopAppProfileId };
          }
          try {
            const profile = await desktopAppProfileService.getProfile(desktopAppProfileId);
            if (!profile) {
              return { id: desktopAppProfileId };
            }
            return {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedAppIds: profile.settings?.securitySettings?.allowedAppIds,
            };
          } catch {
            return { id: desktopAppProfileId };
          }
        })()
      : undefined;

    return {
      ...(browserProfile ? { browserProfile } : {}),
      ...(desktopAppProfile ? { desktopAppProfile } : {}),
    };
  };


  const queueProcessingSessions = new Set<string>();

  // PERF: Cache system settings to avoid 4 separate getSettings() calls per request
  interface SystemDefaults {
    model: string | null;
    provider: Provider | null;
    reasoningEffort: ProviderReasoningEffort | null;
  }

  const fallbackSystemDefaults = (): SystemDefaults => ({
    model: null,
    provider: null,
    reasoningEffort: null,
  });
  let cachedSystemDefaults: {
    value: SystemDefaults;
    expiresAt: number;
  } | null = null;
  let pendingSystemDefaults: Promise<SystemDefaults> | null = null;

  // Provider dispatch must not wait indefinitely for a tiny settings read. Keep one short-lived
  // snapshot per router and one in-flight read; settings writes already update the underlying
  // service cache, while this bounded snapshot prevents five serial reads per invocation.
  const getSystemDefaults = async (): Promise<SystemDefaults> => {
    if (cachedSystemDefaults && cachedSystemDefaults.expiresAt > Date.now()) {
      return cachedSystemDefaults.value;
    }
    if (!systemSettingsService) {
      return fallbackSystemDefaults();
    }
    if (!pendingSystemDefaults) {
      pendingSystemDefaults = resolveOptionalProviderContextForTest(
        'system_defaults',
        systemSettingsService.getSettings().then(settings => {
          const providerSettings = settings.providerSettings;
          const provider =
            normalizeProvider(providerSettings?.chatProvider ?? undefined) ?? null;
          return {
            model:
              typeof providerSettings?.chatModel === 'string' &&
              providerSettings.chatModel.length > 0
                ? providerSettings.chatModel
                : (resolveProviderModelSelection(provider, null) ?? null),
            provider,
            reasoningEffort: normalizeProviderReasoningEffort(providerSettings?.reasoningEffort),
          } satisfies SystemDefaults;
        }),
        fallbackSystemDefaults(),
        500
      )
        .then(value => {
          cachedSystemDefaults = { value, expiresAt: Date.now() + 1_000 };
          return value;
        })
        .finally(() => {
          pendingSystemDefaults = null;
        });
    }
    return pendingSystemDefaults;
  };

  // Legacy wrappers for compatibility - they all use the cached getSystemDefaults()
  const getSystemDefaultModel = async (): Promise<string | null> =>
    (await getSystemDefaults()).model;
  const getSystemDefaultProvider = async (): Promise<Provider | null> =>
    (await getSystemDefaults()).provider;
  const getSystemDefaultReasoningEffort = async (): Promise<ProviderReasoningEffort | null> =>
    (await getSystemDefaults()).reasoningEffort;

  const broadcastQueueState = async (employeeId: string, sessionId: string) => {
    try {
      const items = await sessionTodoService.list(employeeId, sessionId);
      const summary = await sessionTodoService.getSummary(employeeId, sessionId);
      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          pendingCount: summary.pending,
          items,
          summary,
        },
      }, employeeId);
    } catch (error) {
      console.warn('âš ï¸ [ProviderInvocationRouter] Failed to broadcast queue state:', error);
    }
  };

  const maybeProcessQueuedMessages = async (
    employeeId: string,
    sessionId: string,
    reason: string = 'unknown'
  ): Promise<void> => {
    verboseLog(
      `ðŸ”„ [ChatQueue] maybeProcessQueuedMessages called: reason=${reason}, employeeId=${employeeId}, sessionId=${sessionId}`
    );

    if (!employeeId || !sessionId) {
      verboseLog(`ðŸ”„ [ChatQueue] Skipping: missing employeeId or sessionId`);
      return;
    }

    const queueKey = `${employeeId}:${sessionId}`;
    if (queueProcessingSessions.has(queueKey)) {
      verboseLog(`ðŸ”„ [ChatQueue] Skipping: already processing queue for ${queueKey}`);
      return;
    }

    await toolApprovalService.ensureStorageLoaded();
    if (toolApprovalService.hasBlockingApprovalForTurn(sessionId)) {
      verboseLog('[ChatQueue] Skipping: session has a pending approval');
      return;
    }

    const activeInvocation = getActiveProviderInvocations().find(
      entry => entry.sessionId === sessionId && entry.status === 'active'
    );

    if (activeInvocation) {
      verboseLog(
        `ðŸ”„ [ChatQueue] Skipping: active invocation exists for session (streamId=${activeInvocation.streamId})`
      );
      return;
    }

    const claimed = await sessionTodoService.claimNextPending(employeeId, sessionId);
    if (!claimed) {
      verboseLog(`ðŸ”„ [ChatQueue] No pending messages to process`);
      return;
    }

    verboseLog(
      `ðŸ”„ [ChatQueue] Claimed queued message: ${claimed.id} - "${claimed.content.substring(0, 50)}..."`
    );

    queueProcessingSessions.add(queueKey);
    await broadcastQueueState(employeeId, sessionId);

    const fetchImpl: ((input: string, init?: any) => Promise<any>) | undefined = (globalThis as any)
      ?.fetch;

    if (!fetchImpl) {
      console.warn('âš ï¸ [ChatQueue] Fetch API unavailable; queued message cannot be processed');
      await sessionTodoService.markPending(employeeId, sessionId, claimed.id);
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(employeeId, sessionId);
      return;
    }

    const getInternalServerPort = (): string => {
      const primaryPort = (process.env.SERVER_PORT || process.env.PORT || '').trim();
      if (primaryPort) {
        return primaryPort;
      }
      const remoteAccessPort = (process.env.REMOTE_ACCESS_SERVER_PORT || '').trim();
      if (remoteAccessPort) {
        return remoteAccessPort;
      }
      return '49117';
    };

    // Check if server is ready before attempting to process
    const internalPort = getInternalServerPort();
    try {
      const healthCheck = await fetchImpl(`http://localhost:${internalPort}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(2000),
      });
      if (!healthCheck.ok) {
        throw new Error('Health check failed');
      }
    } catch {
      console.warn('âš ï¸ [ChatQueue] Server not ready, deferring queue processing');
      await sessionTodoService.markPending(employeeId, sessionId, claimed.id);
      queueProcessingSessions.delete(queueKey);
      // Retry after a delay instead of immediately
      setTimeout(() => {
        void maybeProcessQueuedMessages(employeeId, sessionId, 'server-retry');
      }, 3000);
      return;
    }

    let queueInvocationAccepted = false;
    try {
      const agentConfig = await employeeManagementService.getAgent(employeeId).catch(() => null);

      const sessionPath = resolveSessionPath(storageManager, { employeeId, sessionId });
      const sessionConfigPath = path.join(sessionPath, 'session-config.json');
      let sessionConfigProvider: Provider | undefined;
      let sessionPersistedProvider: Provider | undefined;
      let sessionConfigModel: string | undefined;
      if (fs.existsSync(sessionConfigPath)) {
        try {
          const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
          const parsed = JSON.parse(rawConfig) as {
            providerSettings?: { chatProvider?: string; chatModel?: string };
            providerSource?: string;
          };
          const providerSource =
            typeof parsed.providerSource === 'string' ? parsed.providerSource : undefined;
          if (parsed.providerSettings?.chatProvider) {
            sessionPersistedProvider = normalizeProvider(parsed.providerSettings.chatProvider);
            sessionConfigModel = parsed.providerSettings.chatModel || undefined;
          }
          if (providerSource === 'session' && sessionPersistedProvider) {
            sessionConfigProvider = sessionPersistedProvider;
          }
        } catch {
          // Ignore malformed config and fall back to agent/system defaults.
        }
      }

      // Provider precedence for queued follow-ups: persisted session provider > agent > system.
      // This preserves provider continuity for existing sessions.
      const systemDefaultProvider = await getSystemDefaultProvider();

      const providerFromConfig =
        sessionPersistedProvider ??
        sessionConfigProvider ??
        normalizeProvider(agentConfig?.providerSettings?.chatProvider) ??
        systemDefaultProvider;

      if (!providerFromConfig) {
        verboseLog(`âŒ [ChatQueue] No provider configured for agent ${employeeId}`);
        await sessionTodoService.updateStatus(employeeId, sessionId, claimed.id, 'cancelled');
        queueProcessingSessions.delete(queueKey);
        return;
      }

      // Model precedence: session-config model (if compatible) > agent model > system default model
      const systemDefaultModel = await getSystemDefaultModel();
      const isModelCompatibleWithProvider = (
        model: string | undefined,
        provider: Provider
      ): boolean => {
        if (!model) return false;
        const modelLower = model.toLowerCase();
        switch (provider) {
          case 'codex':
            return (
              modelLower.startsWith('gpt-') ||
              modelLower.includes('codex') ||
              isGlmFallbackModel(model)
            );
          case 'claude':
            return modelLower.startsWith('claude-');
          case 'grok':
            return modelLower.startsWith('grok');
          case 'qwen':
            return modelLower.startsWith('qwen') || modelLower.startsWith('qwq');
          case 'copilot':
            return (
              modelLower.startsWith('claude-') ||
              modelLower.startsWith('gpt-') ||
              modelLower.includes('codex')
            );
          case 'ollama':
            return true;
          default:
            return true;
        }
      };

      let modelFromConfig: string | undefined;
      if (
        sessionConfigModel &&
        isModelCompatibleWithProvider(sessionConfigModel, providerFromConfig)
      ) {
        modelFromConfig = sessionConfigModel;
      } else if (
        typeof agentConfig?.providerSettings?.chatModel === 'string' &&
        agentConfig.providerSettings.chatModel.trim().length > 0 &&
        isModelCompatibleWithProvider(
          agentConfig.providerSettings.chatModel.trim(),
          providerFromConfig
        )
      ) {
        modelFromConfig = agentConfig.providerSettings.chatModel.trim();
      } else if (
        systemDefaultModel &&
        isModelCompatibleWithProvider(systemDefaultModel, providerFromConfig)
      ) {
        modelFromConfig = systemDefaultModel;
      }

      const queueResponse = await fetchImpl(
        `http://localhost:${internalPort}/chats/${encodeURIComponent(employeeId)}/stream`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...getLocalAppAuthorizationHeaders(),
          },
          body: JSON.stringify({
            employeeId,
            provider: providerFromConfig,
            query: claimed.content,
            sessionId,
            model: modelFromConfig ?? null,
            suppressUserMessageLog: false,
            recordUserMessage: true,
            queuedMessageId: claimed.id,
          }),
        }
      );

      if (!queueResponse.ok || !queueResponse.body) {
        throw new Error(`Queue invocation failed with status ${queueResponse.status}`);
      }
      // This record tracks delivery of the queued message, not completion of all work requested
      // by that message. Once the provider accepts the stream, durable task/provider recovery owns
      // later interruptions. Replaying accepted text after an ordinary tool boundary duplicates
      // work and can grow a session every few seconds while the original provider is still alive.
      queueInvocationAccepted = true;

      const reader = queueResponse.body.getReader();
      // Drain the SSE stream; stop once the session returns to a waiting state.
      const decoder = new TextDecoder();
      let buffer = '';
      let stopped = false;
      let queuedMessageHandled = false;

      // eslint-disable-next-line no-labels
      drainLoop: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) {
            continue;
          }
          let event: Record<string, unknown> | null = null;
          try {
            event = JSON.parse(line.slice(6)) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = typeof event?.type === 'string' ? event.type : null;
          if (type === 'session_finalized') {
            queuedMessageHandled = true;
            stopped = true;
            // eslint-disable-next-line no-labels
            break drainLoop;
          }
          if (type === 'session_stop') {
            queuedMessageHandled = queueInvocationAccepted;
            stopped = true;
            // eslint-disable-next-line no-labels
            break drainLoop;
          }
          const waitingToolAction = (() => {
            if (type !== 'tool_start' && type !== 'tool_started') {
              return null;
            }
            const data =
              event.data && typeof event.data === 'object'
                ? (event.data as Record<string, unknown>)
                : null;
            if (!data) {
              return null;
            }
            const toolNameRaw = data.toolName ?? data.name;
            const toolName = typeof toolNameRaw === 'string' ? toolNameRaw.trim() : '';
            if (toolName !== 'p1_system') {
              return null;
            }
            const args =
              (data.arguments && typeof data.arguments === 'object'
                ? (data.arguments as Record<string, unknown>)
                : null) ??
              (data.args && typeof data.args === 'object'
                ? (data.args as Record<string, unknown>)
                : null) ??
              (data.input && typeof data.input === 'object'
                ? (data.input as Record<string, unknown>)
                : null) ??
              (data.parameters && typeof data.parameters === 'object'
                ? (data.parameters as Record<string, unknown>)
                : null);
            const action = args?.action;
            return typeof action === 'string' && action.trim().length > 0 ? action.trim() : null;
          })();
          if (waitingToolAction === 'request_clarification') {
            queuedMessageHandled = true;
            stopped = true;
            // eslint-disable-next-line no-labels
            break drainLoop;
          }
        }
      }

      if (stopped) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel errors (connection may already be closed).
        }
      }

      queuedMessageHandled =
        queuedMessageHandled ||
        queueInvocationAccepted ||
        wasSessionFinalized(sessionId) ||
        wasSessionClarificationRequested(sessionId);
      if (queuedMessageHandled) {
        await sessionTodoService.markCompleted(employeeId, sessionId, claimed.id);
      } else {
        console.warn(
          `⚠️ [ChatQueue] Provider stream ended before final response; keeping queued message pending session=${sessionId} messageId=${claimed.id}`
        );
        await sessionTodoService.markPending(employeeId, sessionId, claimed.id);
      }
      // Successfully processed - check for more messages immediately
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(employeeId, sessionId);
      if (queuedMessageHandled) {
        setImmediate(() => {
          void maybeProcessQueuedMessages(employeeId, sessionId, 'follow-up');
        });
      } else {
        setTimeout(() => {
          void maybeProcessQueuedMessages(employeeId, sessionId, 'incomplete-retry');
        }, 5000);
      }
    } catch (error) {
      console.error('âŒ [ChatQueue] Failed to process queued message:', error);
      if (queueInvocationAccepted) {
        await sessionTodoService.markCompleted(employeeId, sessionId, claimed.id);
      } else {
        await sessionTodoService.markPending(employeeId, sessionId, claimed.id);
      }
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(employeeId, sessionId);
      if (!queueInvocationAccepted) {
        // Retry only when dispatch itself failed. Accepted messages must never be replayed.
        setTimeout(() => {
          void maybeProcessQueuedMessages(employeeId, sessionId, 'error-retry');
        }, 5000);
      }
    }
  };

  // E2E timing helper - enabled in dev unless AGLIT_PERF_LOGS=0, or via AGLIT_E2E_TIMING=1
  const E2E_TIMING_ENABLED =
    process.env.AGLIT_E2E_TIMING === '1' ||
    process.env.AGLIT_PERF_LOGS === '1' ||
    (process.env.NODE_ENV !== 'production' && process.env.AGLIT_PERF_LOGS !== '0');
  const timeStart = (_label: string): (() => void) => {
    const start = performance.now();
    return () => {
      const _elapsed = performance.now() - start;
      if (E2E_TIMING_ENABLED) {
        perfLog(`[PERF] ${_label}: ${_elapsed.toFixed(1)}ms`);
      }
    };
  };

  const executeInvocationHandler = async (req: Request, res: Response) => {
    if (isCustomerVmOnlyHost()) {
      res.status(403).json({ error: 'customer_host_vm_only', message: 'Run employee chats inside your VM.' });
      return;
    }
    const endE2E = timeStart('TOTAL E2E');
    const requestReceivedAt = performance.now();

    verboseLog('ðŸŽ¯ [ProviderInvocationRouter] executeInvocationHandler (streaming) called');
    verboseLog('ðŸŽ¯ [ProviderInvocationRouter] Request params:', req.params);
    verboseLog('ðŸŽ¯ [ProviderInvocationRouter] Request body:', req.body);
    perfLog(
      `[PERF] Provider stream request start employeeId=${req.params.employeeId} sessionId=${req.body?.sessionId ?? 'new'}`
    );

    // Ensure SSE headers (only if not already sent, e.g., by remote access proxy)
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
    }

    let queuedMessageFinalized = false;
    let durableTaskProviderFailureFinalized = false;
    let terminalProviderFailureObserved = false;
    let handoffBlockedReply: string | null = null;
    // Why the turn failed before a provider ran (model or account selection, setup).
    let handlerFailureDetail: string | null = null;
    let accountResolutionFailureProvider: Provider | undefined;
    let persistedProviderFailure: { id: string; content: string; timestamp: string } | undefined;
    let finalizeQueuedMessage: (status: 'completed' | 'failed') => Promise<void> = async () => {};

    try {
      const { employeeId } = req.params;
      const {
        query,
        sessionId,
        streamId,
        focus,
        mode,
        suppressUserMessageLog,
        recordUserMessage,
        reconnect,
        isRecoverySession,
        isSubInvocation,
        voiceMode,
        hidden, // Hidden mode: skip all file I/O (for ephemeral invocations like intent classification)
        disableTools, // When true, force provider tool use off (Codex/Claude no-tool mode)
        autoApproveTools, // Test mode: bypass tool approvals for this session
        provider: requestBodyProvider, // Provider override from request body (e.g., for priming)
        model: requestBodyModel, // Model override from request body
        reasoningEffort: requestBodyReasoningEffort,
        reasoning_effort: requestBodyReasoningEffortSnake,
        prewarm, // Prewarm mode: use minimal prompt and tools for faster greeting generation
        attachments: requestAttachments,
        imageAttachment: requestBodyImageAttachment,
        codexResumeSessionId,

        taskRunIdentity: requestBodyTaskRunIdentity,
      } = req.body ?? {};
      const forwardedSenderEmail = consumeBackgroundMessageAuthor(
        {
          employeeId,
          sessionId: typeof sessionId === 'string' ? sessionId.trim() : '',
          body: req.body ?? {},
        },
        req.headers[BACKGROUND_MESSAGE_AUTHOR_HEADER],
        req.socket?.remoteAddress
      );
      const authenticatedSenderEmail =
        (req as any).remoteUser?.email ?? getVerifiedRemoteWorkerEmail(req) ??
        (req as any).userEmail ?? forwardedSenderEmail;
      const authenticatedUserAuthor = await resolveAuthenticatedMessageAuthor(storageManager, authenticatedSenderEmail);
      const messageHints = !hidden && !suppressUserMessageLog && authenticatedUserAuthor
        ? (await employeeManagementService.getAgent(employeeId, { skipProviderHydration: true }))?.hints
        : undefined;
      const attributeHumanMessage = (message: string, attributedSessionId: string, deviceLoad?: Awaited<ReturnType<typeof readDeviceLoadForPrompt>>): string =>
        !hidden && !suppressUserMessageLog && authenticatedUserAuthor
          ? withMessageSenderContext(message, authenticatedUserAuthor, null, undefined, false, messageHints,
              hasUnresolvedSessionTodos(resolveSessionPath(storageManager, { employeeId, sessionId: attributedSessionId })), deviceLoad)
          : message;
      const normalizedCodexResumeSessionId =
        typeof codexResumeSessionId === 'string' && codexResumeSessionId.trim().length > 0
          ? codexResumeSessionId.trim()
          : null;
      const remoteUserAccessToken =
        typeof (req as any).remoteUserAccessToken === 'string'
          ? ((req as any).remoteUserAccessToken as string)
          : null;
      const requestScopedUserToken = normalizeRequestScopedAccessToken(
        typeof req.headers['x-aglit-user-token'] === 'string'
          ? req.headers['x-aglit-user-token']
          : typeof remoteUserAccessToken === 'string'
            ? remoteUserAccessToken
            : typeof req.headers.authorization === 'string'
              ? req.headers.authorization
              : null
      );
      const hasRemoteAccessRequestHeader =
        typeof req.headers['x-aglit-remote-access-request'] === 'string' &&
        req.headers['x-aglit-remote-access-request'].trim() === '1';
      const isRemoteAccessProviderRequest =
        hasRemoteAccessRequestHeader ||
        Boolean(requestScopedUserToken) ||
        Boolean((req as any).remoteSession) ||
        Boolean((req as any).remoteUser?.email) ||
        (typeof req.originalUrl === 'string' && req.originalUrl.includes('/remote-access/'));
      const requestScopedPublicApiToken = requestScopedUserToken;
      appendModelConnectionDebugLog('provider_request_token', {
        employeeId,
        sessionId,
        requestBodyProvider,
        hasUserToken: Boolean(requestScopedUserToken),
        hasPublicApiToken: Boolean(requestScopedPublicApiToken),
        hasRemoteAccessRequestHeader,
        isRemoteAccessProviderRequest,
        originalUrl: typeof req.originalUrl === 'string' ? req.originalUrl : null,
      });
      const internalDispatch = consumeInternalProviderDispatch({ employeeId,
        sessionId: typeof sessionId === 'string' ? sessionId : undefined, body: req.body ?? {},
      }, req.headers[INTERNAL_PROVIDER_DISPATCH_HEADER], req.socket?.remoteAddress);
      const runtimeGeneratedAttribution = internalDispatch && req.body?.runtimeGeneratedAttribution === true;
      if (containsReservedAttribution(query) && !runtimeGeneratedAttribution) {
        throw new Error('Message attribution requires verified backend provenance');
      }
      if (requestBodyTaskRunIdentity !== undefined) {
        if (!internalDispatch) throw new Error('Durable task dispatch requires verified backend provenance');
        const identity = requestBodyTaskRunIdentity && typeof requestBodyTaskRunIdentity === 'object'
          ? requestBodyTaskRunIdentity as Record<string, unknown> : null;
        const taskId = typeof identity?.taskId === 'string' ? identity.taskId.trim() : '';
        const runId = typeof identity?.runId === 'string' ? identity.runId.trim() : '';
        const ownerId = typeof identity?.ownerId === 'string' ? identity.ownerId.trim() : '';
        if (!taskId || !runId || !ownerId || typeof sessionId !== 'string' || !sessionId.trim())
          throw new Error('Invalid durable task invocation identity');
        const durable = await container.resolve(DurableTaskRuntimeStore).get(runId);
        if (!isCurrentDurableTaskInvocation(durable, { taskId, runId, ownerId }, sessionId.trim()))
          throw new Error('Durable task invocation identity is no longer current');
      }
      const internalFlags = recordUserMessage === false || suppressUserMessageLog === true ||
        hidden === true || hidden === 'true' || isRecoverySession === true || isSubInvocation === true || prewarm === true;
      if (typeof query === 'string' && query.trim() && internalFlags && !internalDispatch)
        throw new Error('Internal provider dispatch flags require verified backend provenance');
      const hiddenInvocation = hidden === true || hidden === 'true';
      const disableToolsRequested = disableTools === true || disableTools === 'true';
      const isPrewarmInvocation = prewarm === true;
      // Only the verified internal Voice route may prepare an existing native
      // owner without a user turn, including saved Aglit chats whose native
      // thread is resolved below. Public empty-query requests stay rejected.
      const nativeVoicePreparation = internalDispatch && voiceMode === true && query === '' &&
        typeof sessionId === 'string' && !!sessionId &&
        recordUserMessage === false && suppressUserMessageLog === true;
      const trimmedIncomingQuery = typeof query === 'string' ? query.trim() : '';
      const queuedMessageId =
        typeof req.body?.queuedMessageId === 'string' && req.body.queuedMessageId.trim().length > 0
          ? req.body.queuedMessageId.trim()
          : undefined;
      const isExplicitUserFollowUp =
        Boolean(sessionId && trimmedIncomingQuery) &&
        (Boolean(queuedMessageId) || recordUserMessage !== false) &&
        suppressUserMessageLog !== true &&
        !hiddenInvocation &&
        !isRecoverySession;
      if (sessionId && wasSessionUserCancelled(sessionId)) {
        if (isExplicitUserFollowUp) {
          clearUserCancelledFlag(sessionId);
          verboseLog(
            `▶️ [ProviderInvocationRouter] Clearing manual-stop gate for explicit user follow-up on session ${sessionId}`
          );
        } else if (trimmedIncomingQuery || reconnect || isRecoverySession || isPrewarmInvocation) {
          console.warn(
            `⏸️ [ProviderInvocationRouter] Blocking non-user resume for manually stopped session ${sessionId}`
          );
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
          }
          if (!res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({
                type: 'session_stop',
                status: 'stopped',
                reason: 'user_paused',
                message: 'Session was manually stopped and is waiting for the next user message.',
                sessionId,
                employeeId,
                timestamp: new Date().toISOString(),
              })}\n\n`
            );
            res.end();
          }
          return;
        }
      }

      const consumePrewarmMessage = async (
        targetSessionId: string,
        userQuery: string
      ): Promise<boolean> => {
        // The prewarm text waiter cannot accept file payloads. Let the normal
        // provider follow-up path persist attachments before acknowledging the turn.
        if (Array.isArray(requestAttachments) && requestAttachments.length > 0) return false;
        if (!pendingUserMessageService) {
          return false;
        }
        const sessionPath = resolveSessionPath(storageManager, {
          employeeId,
          sessionId: targetSessionId,
        });
        const configPath = path.join(sessionPath, 'session-config.json');
        let awaitingOnDisk = false;
        try {
          if (fs.existsSync(configPath)) {
            const rawConfig = fs.readFileSync(configPath, 'utf-8');
            const parsedConfig = JSON.parse(rawConfig) as {
              awaitingUserMessage?: boolean;
              hiddenUntilUserMessage?: boolean;
            };
            awaitingOnDisk =
              parsedConfig.awaitingUserMessage === true ||
              parsedConfig.hiddenUntilUserMessage === true;
          }
        } catch {
          awaitingOnDisk = false;
        }

        // Only deliver to a prewarm waiter if the provider invocation is still running.
        const activeInvocation = getActiveProviderInvocations(true).find(
          entry =>
            entry.sessionId === targetSessionId && isLivePrewarmWaiterForAgent(entry, employeeId)
        );
        if (activeInvocation && shouldBypassCodexPrewarmResume(activeInvocation)) {
          console.log(
            `🧹 [Prewarm] Bypassing Codex prewarm resume for ${targetSessionId}; starting a fresh invocation instead.`
          );
          unregisterProviderInvocation(activeInvocation.streamId, { persist: false });
          await updateSessionPrewarmState(sessionPath, {
            hiddenUntilUserMessage: false,
            awaitingUserMessage: false,
            context: null,
          });
          setSessionHiddenUntilUserMessage(targetSessionId, false);
          clearFinalizedFlag(targetSessionId);
          clearClarificationFlag(targetSessionId);
          return false;
        }
        if (!activeInvocation) {
          if (awaitingOnDisk) {
            // A registered invocation exists before its provider process launches, so no
            // matching active entry means there is no waiter to receive this message. Clear
            // stale persisted/in-memory prewarm state and let the normal fresh invocation
            // path run. Returning true here accepted follow-ups that could never execute.
            // Clear only the stale waiter state, never accepted human/reviewer input.
            await updateSessionPrewarmState(sessionPath, {
              hiddenUntilUserMessage: false,
              awaitingUserMessage: false,
              context: null,
            });
            setSessionHiddenUntilUserMessage(targetSessionId, false);
            clearFinalizedFlag(targetSessionId);
            clearClarificationFlag(targetSessionId);
          }
          return false;
        }

        const delivered = pendingUserMessageService.tryDeliverToWaiter(
          targetSessionId,
          attributeHumanMessage(userQuery, targetSessionId),
          { displayMessage: userQuery }
        );
        if (delivered) {
          await updateSessionPrewarmState(sessionPath, {
            hiddenUntilUserMessage: false,
            awaitingUserMessage: false,
            context: null,
          });
          setSessionHiddenUntilUserMessage(targetSessionId, false);
          clearFinalizedFlag(targetSessionId);
          clearClarificationFlag(targetSessionId);
          return true;
        }

        // If the prewarm invocation is still active but its receiver isn't registered yet,
        // queue the message for immediate delivery.
        if (awaitingOnDisk) {
          pendingUserMessageService.queue(targetSessionId, attributeHumanMessage(userQuery, targetSessionId), {
            displayMessage: userQuery,
          });
          await updateSessionPrewarmState(sessionPath, {
            hiddenUntilUserMessage: false,
            awaitingUserMessage: false,
            context: null,
          });
          setSessionHiddenUntilUserMessage(targetSessionId, false);
          clearFinalizedFlag(targetSessionId);
          clearClarificationFlag(targetSessionId);
          return true;
        }
        // No active waiter - clear any stale disk state for observability.
        try {
          if (fs.existsSync(configPath)) {
            const rawConfig = fs.readFileSync(configPath, 'utf-8');
            const parsedConfig = JSON.parse(rawConfig) as {
              awaitingUserMessage?: boolean;
            };
            if (parsedConfig.awaitingUserMessage === true) {
              console.log(
                `ðŸ§¹ [Prewarm] Clearing stale awaitingUserMessage for ${targetSessionId}`
              );
              await updateSessionPrewarmState(sessionPath, { awaitingUserMessage: false });
            }
          }
        } catch {
          // Ignore cleanup errors
        }

        return false;
      };

      const queueFollowUpMessage = async (
        targetSessionId: string,
        userQuery: string,
        sourceDetail: string
      ): Promise<void> => {
        if (!pendingUserMessageService) {
          return;
        }
        const trimmedQuery = userQuery.trim();
        if (!trimmedQuery) {
          return;
        }
        if (containsRecoveryScaffold(trimmedQuery)) {
          verboseLog(
            `🛑 [ProviderInvocationRouter] Dropping recovery scaffold from follow-up queue for session ${targetSessionId}`
          );
          return;
        }
        const followUpSessionPath = resolveSessionPath(storageManager, {
          employeeId,
          sessionId: targetSessionId,
          ensureDirectory: true,
        });
        await queueProviderFollowUp({
          dispatcher: (await import('../chat/follow-up-dispatch-runtime')).getFollowUpDispatcher(),
          employeeId,
          sessionId: targetSessionId,
          sessionPath: followUpSessionPath,
          messageId: userTurnId,
          message: trimmedQuery,
          attachments: requestAttachments,
          metadata: {
            source: 'queued_user_message',
            sourceDetail,
            author: authenticatedUserAuthor ?? { kind: 'unknown', id: 'unresolved-request-sender', displayName: 'Unknown sender' },
          },
          logMessage: async metadata => {
            if (suppressUserMessageLog) return;
            await container.resolve(ChatHistoryService).logUserMessage(targetSessionId, employeeId, {
              content: trimmedQuery,
              timestamp: new Date(),
              metadata,
            });
            emitEventToSession(targetSessionId, {
              type: 'message_added',
              message: {
                id: userTurnId,
                clientMessageId: userTurnId,
                role: 'user',
                content: trimmedQuery,
                timestamp: new Date().toISOString(),
                metadata,
              },
            });
          },
          deliver: message =>
            pendingUserMessageService.queue(targetSessionId, attributeHumanMessage(message, targetSessionId), {
              displayMessage: trimmedQuery,
              idempotencyKey: userTurnId,
            }),
        });

        try {
          const sessionPath = resolveSessionPath(storageManager, {
            employeeId,
            sessionId: targetSessionId,
          });
          await updateSessionPrewarmState(sessionPath, {
            hiddenUntilUserMessage: false,
            awaitingUserMessage: false,
            context: null,
          });
          setSessionHiddenUntilUserMessage(targetSessionId, false);
        } catch (updateError) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to update prewarm state for follow-up:',
            updateError
          );
        }
      };

      // One stable identity follows the user turn through persistence, stream reconciliation,
      // and refresh hydration. Callers normally provide it; non-UI callers receive a server ID.
      const userTurnId = queuedMessageId ?? `user-${crypto.randomUUID()}`;

      // Persisted user IDs are transport acceptance receipts, not a second session store.
      // Internal controllers intentionally consume a previously logged input.
      const findAcceptedUserTurn = () => {
        if (!sessionId || !queuedMessageId || !trimmedIncomingQuery || internalDispatch ||
            hiddenInvocation || isPrewarmInvocation || suppressUserMessageLog === true) return;
        return readFirstSessionTimelineMatches(
          resolveSessionPath(storageManager, { employeeId, sessionId }),
          {
            limit: 1,
            roles: ['user'],
            predicate: entry =>
              (entry.metadata as Record<string, unknown> | undefined)?.clientMessageId === queuedMessageId,
          }
        )[0];
      };
      const reconnectAcceptedUserTurn = async (accepted: { content?: unknown }) => {
        if (accepted.content !== query) {
          res.write(`data: ${JSON.stringify({
            type: 'error',
            error: 'This message ID was already accepted with different content',
            sessionId,
          })}\n\n`);
          res.end();
          return;
        }
        await handleReconnection({ req, res, sessionId: sessionId!, employeeId });
      };
      const acceptedUserTurn = findAcceptedUserTurn();
      if (acceptedUserTurn) {
        await reconnectAcceptedUserTurn(acceptedUserTurn);
        return;
      }

      // Allow reconnection without query - just subscribe to existing streams
      if (reconnect && sessionId) {
        const handled = await handleReconnection({
          req,
          res,
          sessionId,
          employeeId,
        });
        if (handled) {
          return;
        }
      } else if (!query && !nativeVoicePreparation) {
        verboseLog('âŒ [ProviderInvocationRouter] Missing query');
        // Send error as SSE event
        res.write(
          `data: ${JSON.stringify({
            type: 'error',
            error: 'Query is required',
          })}\n\n`
        );
        res.end();
        return;
      }

      const writeImmediateSseEvent = (event: Record<string, unknown>) => {
        if (res.writableEnded) {
          return;
        }
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        } catch (writeError) {
          console.warn(
            '⚠️ [ProviderInvocationRouter] Failed to write immediate SSE event:',
            writeError
          );
        }
      };

      // Unified approval behavior for text chat:
      // only explicit approval/rejection intent should resolve a pending approval,
      // and only for direct user text turns (never queued/internal invocations).
      // Voice mode keeps its stricter fallback behavior in voice-websocket-service.
      const shouldAttemptTextApprovalResolution =
        !voiceMode &&
        !(Array.isArray(requestAttachments) && requestAttachments.length > 0) &&
        !!sessionId &&
        !!query &&
        suppressUserMessageLog !== true &&
        hiddenInvocation !== true &&
        reconnect !== true &&
        !isPrewarmInvocation;

      if (shouldAttemptTextApprovalResolution) {
        const trimmedQuery = String(query).trim();
        const maybeAgentService = employeeManagementService as {
          resolvePendingApprovalFromUserMessage?: (args: {
            sessionId: string;
            message: string;
            unknownIntentBehavior?: 'reject' | 'ignore';
            explicitIntentOnly?: boolean;
          }) => Promise<{
            handled: boolean;
            success: boolean;
            action?: 'approve' | 'reject' | 'reply';
            reason?: string;
            error?: string;
          }>;
        };
        if (trimmedQuery.length > 0) {
          if (typeof maybeAgentService.resolvePendingApprovalFromUserMessage === 'function') {
            let resolution: Awaited<
              ReturnType<
                NonNullable<typeof maybeAgentService.resolvePendingApprovalFromUserMessage>
              >
            > | null = null;
            try {
              resolution = await maybeAgentService.resolvePendingApprovalFromUserMessage({
                sessionId,
                message: trimmedQuery,
                unknownIntentBehavior: 'ignore',
                explicitIntentOnly: true,
              });
            } catch (approvalResolutionError) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Text approval preflight failed; continuing normal chat stream:',
                approvalResolutionError
              );
            }
            if (resolution?.handled) {
              if (resolution.action === 'reply' && resolution.success) {
                const repliedAt = new Date();
                if (!suppressUserMessageLog && !queuedMessageId) {
                  try {
                    const chatHistoryService = container.resolve(ChatHistoryService);
                    await chatHistoryService.logUserMessage(sessionId, employeeId, {
                      content: trimmedQuery,
                      timestamp: repliedAt,
                      metadata: {
                        source: 'waiting_user_reply',
                        messageId: userTurnId,
                        clientMessageId: userTurnId,
                        author: authenticatedUserAuthor ?? { kind: 'unknown', id: 'unresolved-request-sender', displayName: 'Unknown sender' },
                      },
                    });
                    emitEventToSession(sessionId, {
                      type: 'message_added',
                      message: {
                        id: userTurnId,
                        clientMessageId: userTurnId,
                        role: 'user',
                        content: trimmedQuery,
                        timestamp: repliedAt.toISOString(),
                        metadata: {
                          source: 'waiting_user_reply',
                          messageId: userTurnId,
                          clientMessageId: userTurnId,
                          ...(authenticatedUserAuthor ? { author: authenticatedUserAuthor } : {}),
                        },
                      },
                    });
                  } catch (replyLogError) {
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Failed to persist waiting-user reply:',
                      replyLogError
                    );
                  }
                }
                try {
                  const sessionPath = resolveSessionPath(storageManager, {
                    employeeId,
                    sessionId,
                    ensureDirectory: true,
                  });
                  await updateSessionPrewarmState(sessionPath, {
                    awaitingUserMessage: false,
                    hiddenUntilUserMessage: false,
                    context: null,
                  });
                } catch (replyStateError) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to clear waiting-user state:',
                    replyStateError
                  );
                }
                writeImmediateSseEvent({
                  type: 'waiting_user_reply_delivered',
                  sessionId,
                  success: true,
                  timestamp: repliedAt.toISOString(),
                });
                res.end();
                return;
              }

              // Ensure rejection text is always available to the model on the next tool/result turn.
              // Some approval-resolution paths can stop the current stream before the queued
              // rejection reason is consumed, so we defensively re-queue it here when needed.
              if (
                resolution.action === 'reject' &&
                resolution.success &&
                trimmedQuery.length > 0 &&
                pendingUserMessageService
              ) {
                try {
                  const hasPendingMessage = pendingUserMessageService.hasPending(sessionId);
                  if (!hasPendingMessage) {
                    pendingUserMessageService.queue(
                      sessionId,
                      attributeHumanMessage(trimmedQuery, sessionId),
                      {
                        displayMessage: trimmedQuery,
                        source: 'tool_rejection_reason',
                      }
                    );
                  }
                  if (DEBUG_REJECTION_REASON) {
                    console.log(
                      '🔎 [RejectionReason] Approval message handled in provider router',
                      {
                        sessionId,
                        action: resolution.action,
                        success: resolution.success,
                        hadPendingMessageBeforeQueue: hasPendingMessage,
                        reasonPreview: trimmedQuery.slice(0, 120),
                      }
                    );
                  }
                } catch (queueError) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to ensure rejection follow-up queue:',
                    queueError
                  );
                }
              }

              if (queuedMessageId) {
                try {
                  if (resolution.success) {
                    await sessionTodoService.markCompleted(employeeId, sessionId, queuedMessageId);
                  } else {
                    await sessionTodoService.markPending(employeeId, sessionId, queuedMessageId);
                  }
                  await broadcastQueueState(employeeId, sessionId);
                  setImmediate(() => {
                    void maybeProcessQueuedMessages(employeeId, sessionId, 'approval-resolution');
                  });
                } catch (queueFinalizeError) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to finalize queued message after approval resolution:',
                    queueFinalizeError
                  );
                }
              }

              writeImmediateSseEvent({
                type: 'approval_message_handled',
                sessionId,
                action: resolution.action,
                success: resolution.success,
                ...(resolution.reason ? { reason: resolution.reason } : {}),
                ...(resolution.error ? { error: resolution.error } : {}),
                timestamp: new Date().toISOString(),
              });
              writeImmediateSseEvent({
                type: 'session_stop',
                sessionId,
                status: resolution.success ? 'completed' : 'error',
                reason: 'approval_resolved',
                timestamp: new Date().toISOString(),
              });
              res.end();
              return;
            }
          }
        }
      }

      let prewarmMessageConsumed = false;
      if (sessionId && query && !isPrewarmInvocation) {
        try {
          // Check if there's an active prewarm session waiting for this message.
          // We must verify the session is BOTH awaiting a message AND actively running.
          const wasConsumedByPrewarm = await consumePrewarmMessage(sessionId, query);
          prewarmMessageConsumed = wasConsumedByPrewarm;
          if (wasConsumedByPrewarm) {
            // Message delivered to active waiter - log and reconnect to stream.
            if (!suppressUserMessageLog) {
              const prewarmSessionPath = resolveSessionPath(storageManager, {
                employeeId,
                sessionId,
                ensureDirectory: true,
              });
              const legacyPrewarmSessionPath = storageManager.getFullFilePath([
                'agents',
                employeeId,
                'sessions',
                sessionId,
              ]);
              // Check if this exact message was already logged to prevent duplicates
              // (can happen if client retries after connection drop)
              const hasRecentUserMessage = (sessionPath: string): boolean => {
                try {
                  const recentEntries = readRecentSessionTimelineEntries(sessionPath, {
                    limit: 5,
                  });
                  for (const entry of recentEntries) {
                    if (entry.role === 'user' && entry.content === query) {
                      return true;
                    }
                  }
                } catch {
                  // File doesn't exist or can't be read, proceed with logging.
                }
                return false;
              };
              const alreadyLogged =
                hasRecentUserMessage(prewarmSessionPath) ||
                hasRecentUserMessage(legacyPrewarmSessionPath);
              if (alreadyLogged) {
                verboseLog(
                  'âš ï¸ [ProviderInvocationRouter] Skipping duplicate user message for prewarm'
                );
              }

              if (!alreadyLogged) {
                const userLogEntry = {
                  role: 'user',
                  content: query,
                  timestamp: new Date().toISOString(),
                  metadata: {
                    mode: 'prewarm-resume',
                  },
                };
                try {
                  appendSessionTimelineEntry(prewarmSessionPath, userLogEntry);
                  verboseLog(
                    'ðŸ“ [ProviderInvocationRouter] Logged user message for prewarmed session'
                  );
                } catch (logError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Failed to log user message for prewarm:',
                    logError
                  );
                }
              }
            }

            verboseLog(
              `âœ… [ProviderInvocationRouter] Prewarmed session ${sessionId} received message, reconnecting`
            );
            const resumeResult = resumeProviderSession(sessionId);
            if (resumeResult.resumed) {
              verboseLog(
                `âœ… [ProviderInvocationRouter] Resumed paused prewarm session ${sessionId} before reconnect`
              );
            }
            if (
              await handleReconnection({
                req,
                res,
                sessionId,
                employeeId,
                allowFallback: true,
                includeHidden: true,
              })
            ) {
              return;
            }
          }
        } catch (error) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to consume prewarm message:',
            error
          );
        }
      }

      if (sessionId && query) {
        const trimmedQuery = String(query).trim();
        if (trimmedQuery) {
          const resumeResult = resumeProviderSession(sessionId, trimmedQuery);
          if (resumeResult.resumed) {
            try {
              const sessionPath = resolveSessionPath(storageManager, { employeeId, sessionId });
              await updateSessionPrewarmState(sessionPath, {
                hiddenUntilUserMessage: false,
                awaitingUserMessage: false,
                context: null,
              });
              setSessionHiddenUntilUserMessage(sessionId, false);
            } catch (error) {
              console.warn(
                'âš ï¸ [ProviderInvocationRouter] Failed to clear prewarm state on resume:',
                error
              );
            }
            await queueFollowUpMessage(sessionId, trimmedQuery, 'resume_user_message');

            await handleReconnection({ req, res, sessionId, employeeId });
            return;
          }
        }
      }

      // Log streamId if provided (used for process tracking and cancellation)
      if (streamId) {
        verboseLog('ðŸ“¡ [ProviderInvocationRouter] Stream ID for process tracking:', streamId);
      }

      if (suppressUserMessageLog) {
        verboseLog(
          '[ProviderInvocationRouter] Suppressing user message logging to session timeline'
        );
      }

      // Use provided sessionId or generate one
      const actualSessionId = sessionId || crypto.randomUUID();
      const focusRequested = isRemoteAccessProviderRequest ? false : parseSessionFocusFlag(focus);
      const focusMode: 'text' | 'voice' = mode === 'voice' ? 'voice' : 'text';
      if (DEBUG_REJECTION_REASON && pendingUserMessageService.hasPending(actualSessionId)) {
        console.log('🔎 [RejectionReason] Starting provider invocation with pending follow-up', {
          sessionId: actualSessionId,
          queryPreview: String(query || '').slice(0, 120),
        });
      }

      // A message sent while this chat's task is being handed off, or after it moved, is
      // kept instead of bounced. The durable follow-up path holds it until the hand-off
      // settles, then delivers it to the receiving chat (or here, if it is abandoned).
      if (sessionId && isExplicitUserFollowUp && !internalDispatch &&
          shouldQueueActiveSessionFollowUp({ query, isRecoverySession })) {
        let heldForHandoff = false;
        try {
          assertSessionNotReassigning(storageManager.userDataPath,
            resolveSessionPath(storageManager, { employeeId, sessionId }));
        } catch (error) {
          heldForHandoff = (error as { code?: string } | null)?.code === 'task_reassigned';
        }
        if (heldForHandoff) {
          await queueFollowUpMessage(sessionId, query, 'task_handoff');
          res.status(202).json({ status: 'in_progress', sessionId, reused: true, handoff: 'held' });
          return;
        }
      }

      // Existing controller chats retain their durable continuation owner.
      // Fresh conversation lets the configured agent choose its response/work path.
      if (sessionId) {
        const existing = getActiveProviderInvocations().find(
          i => i.sessionId === sessionId && i.status === 'active' && i.provider !== 'task'
        );
        if (existing) {
          const existingEntry = getProviderInvocationEntry(existing.streamId);
          // writeEvent only proves that an HTTP/SSE request exists. A provider is not live
          // until startup attaches a process handle, pid, or termination callback.
          const isPlaceholderEntry =
            !!existingEntry &&
            !existingEntry.process &&
            !existingEntry.terminate &&
            !existingEntry.pid;
          if (isPlaceholderEntry) {
            const placeholderAgeMs = Date.now() - Number(existingEntry?.startTime ?? Date.now());
            if (placeholderAgeMs > 2 * 60_000) {
              unregisterProviderInvocation(existing.streamId);
            } else {
              // The provider process has not attached yet, but this is still a real user turn.
              // Persist it before returning the startup receipt so it is delivered as soon as
              // the placeholder becomes a live provider (or is recovered after startup).
              if (shouldQueueActiveSessionFollowUp({ query, isRecoverySession })) {
                await queueFollowUpMessage(sessionId, query, 'text_barge_in_starting');
              }
              res.status(202).json({
                status: 'in_progress',
                sessionId,
                streamId: existing.streamId,
                reused: true,
              });
              return;
            }
          } else {
            // A recovery request is internal orchestration, not a new user turn. If the original
            // provider is still alive, reuse it without queueing recovery prose into its context.
            if (shouldQueueActiveSessionFollowUp({ query, isRecoverySession })) {
              await queueFollowUpMessage(sessionId, query, 'text_barge_in');
            }
            console.warn(
              `âš ï¸ [ProviderInvocationRouter] Session ${sessionId} already active, redirecting to reconnect`
            );
            if (await handleReconnection({ req, res, sessionId, employeeId })) return;
            res.status(202).json({
              status: 'in_progress',
              sessionId,
              streamId: existing.streamId,
              reused: true,
            });
            return;
          }
        }
      }

      const startTime = Date.now();
      const registryStreamId = streamId || actualSessionId;
      // Resolved later once provider/model precedence is evaluated.
      // Keep them mutable here so early SSE events can be enriched safely.
      let effectiveProviderForAgent: Provider | undefined;
      let effectiveModelForAgent: string | null = null;
      let aglitNativeModelChanged = false;
      let modelConnectionEnv: Record<string, string> | null = null;
      let terminalPolicyFailure: ProviderEventPayload | null = null;
      // Which model, provider and connection served the turn, for the failure note.
      let failureAccountLabel: string | null = null;
      let attemptProducedAssistantOutput = false;
      // Unlike the per-attempt flag, these survive route retries for the final failure note.
      let requestProducedAssistantOutput = false;
      let lastProviderErrorMessage: string | null = null;
      let followUpDelivery: ReturnType<typeof takeProviderFollowUps> | undefined;
      let refusalDelay: number | undefined;
      let providerFailureNotePersisted = false;
      let modelAccountUnavailable = false;
      let providerErrorWithSpecificMessageObserved = false;
      let providerErrorDetailHint: string | null = null;
      let stderrLineBuffer = '';
      let stderrLineOmitted = false;
      const recordProviderErrorDetailHint = (candidate: string | null) => {
        // Native timing diagnostics share stderr with real errors; keep them
        // from becoming a task's recorded failure reason.
        if (!candidate || NATIVE_TIMING_DIAGNOSTIC.test(candidate) || CODEX_CONFIG_WARNING.test(candidate)) {
          return;
        }
        providerErrorDetailHint = candidate;
      };

      const captureProviderErrorHintFromEvent = (event: Record<string, unknown>) => {
        const eventType = typeof event.type === 'string' ? event.type : null;
        if (eventType === 'provider_error' || eventType === 'provider_quota_exceeded') {
          const eventMessage =
            typeof event.message === 'string' ? sanitizeProviderErrorDetail(event.message) : null;
          if (eventMessage && !isGenericProviderErrorMessage(eventMessage)) {
            providerErrorWithSpecificMessageObserved = true;
          }
          recordProviderErrorDetailHint(extractProviderErrorDetail(event.details));
          return;
        }

        if (eventType !== 'message_added') {
          return;
        }

        const messagePayload = event.message;
        if (!messagePayload || typeof messagePayload !== 'object') {
          return;
        }
        const messageRecord = messagePayload as Record<string, unknown>;
        const metadataPayload = messageRecord.metadata;
        if (!metadataPayload || typeof metadataPayload !== 'object') {
          return;
        }
        const metadataRecord = metadataPayload as Record<string, unknown>;
        const providerEventType =
          typeof metadataRecord.providerEventType === 'string'
            ? metadataRecord.providerEventType
            : null;
        if (
          providerEventType !== 'provider_error' &&
          providerEventType !== 'provider_quota_exceeded'
        ) {
          return;
        }

        const messageContent =
          typeof messageRecord.content === 'string'
            ? sanitizeProviderErrorDetail(messageRecord.content)
            : null;
        if (messageContent && !isGenericProviderErrorMessage(messageContent)) {
          providerErrorWithSpecificMessageObserved = true;
        }
        recordProviderErrorDetailHint(extractProviderErrorDetail(metadataRecord));
      };

      const appendStderrDetailHints = (chunk: string) => {
        const normalizedChunk = stripAnsi(chunk).replace(/\r/g, '\n');
        if (!normalizedChunk) {
          return;
        }
        const parts = normalizedChunk.split('\n');
        for (let index = 0; index < parts.length; index += 1) {
          const part = parts[index];
          if (!stderrLineOmitted) {
            if (stderrLineBuffer.length + part.length > 64 * 1024) {
              stderrLineBuffer = '';
              stderrLineOmitted = true;
            } else {
              stderrLineBuffer += part;
            }
          }
          if (index < parts.length - 1) {
            if (!stderrLineOmitted)
              recordProviderErrorDetailHint(sanitizeProviderErrorDetail(stderrLineBuffer));
            stderrLineBuffer = '';
            stderrLineOmitted = false;
          }
        }
      };

      const flushStderrDetailHints = () => {
        if (!stderrLineOmitted && stderrLineBuffer) {
          recordProviderErrorDetailHint(sanitizeProviderErrorDetail(stderrLineBuffer));
        }
        stderrLineBuffer = '';
        stderrLineOmitted = false;
      };

      const buildProviderErrorLogPayload = (
        eventType: string,
        event: Record<string, unknown>
      ): { message: string; attributes: Record<string, unknown> } => {
        const policyFailure = sanitizeProviderPolicyFailure(event);
        if (policyFailure) {
          return {
            message: '[desktop-api] provider policy rejection',
            attributes: {
              event_type: eventType,
              session_id: actualSessionId,
              employee_id: employeeId,
              stream_id: registryStreamId,
              ...policyFailure.details,
            },
          };
        }
        const provider =
          typeof event.provider === 'string' ? event.provider : effectiveProviderForAgent;
        const model = typeof event.model === 'string' ? event.model : effectiveModelForAgent;

        const eventMessage =
          typeof event.message === 'string' ? sanitizeProviderErrorDetail(event.message) : null;
        const eventDetails =
          event.details !== null &&
          typeof event.details === 'object' &&
          !Array.isArray(event.details)
            ? (event.details as Record<string, unknown>)
            : null;
        const detailFromEvent = eventDetails ? extractProviderErrorDetail(eventDetails) : null;
        const fallbackDetail =
          detailFromEvent ??
          (providerErrorDetailHint ? sanitizeProviderErrorDetail(providerErrorDetailHint) : null) ??
          null;
        const reason =
          eventMessage && !isGenericProviderErrorMessage(eventMessage)
            ? eventMessage
            : fallbackDetail;

        const toolNameCandidate =
          typeof event.toolName === 'string' && event.toolName.trim()
            ? event.toolName.trim()
            : eventDetails &&
                typeof eventDetails.toolName === 'string' &&
                eventDetails.toolName.trim()
              ? eventDetails.toolName.trim()
              : undefined;

        const attributes: Record<string, unknown> = {
          event_type: eventType,
          provider: provider ?? undefined,
          model: model ?? undefined,
          session_id: actualSessionId ?? undefined,
          employee_id: employeeId ?? undefined,
          stream_id: registryStreamId ?? undefined,
        };

        if (toolNameCandidate) {
          attributes.tool_name = toolNameCandidate;
        }

        if (reason) {
          attributes.reason = reason;
        }

        if (eventDetails) {
          const detailKeys = [
            'code',
            'status',
            'reason',
            'detail',
            'exitCode',
            'signal',
            'retryCount',
            'softTimeoutMs',
            'maxRetries',
            'error',
            'capturedAt',
          ] as const;
          for (const key of detailKeys) {
            const detailValue = eventDetails[key];
            if (
              typeof detailValue === 'string' ||
              typeof detailValue === 'number' ||
              typeof detailValue === 'boolean'
            ) {
              const detailLimit =
                key === 'detail'
                  ? MAX_PROVIDER_ERROR_STACK_DETAIL_CHARS
                  : MAX_PROVIDER_ERROR_DETAIL_CHARS;
              attributes[`detail_${String(key)}`] =
                typeof detailValue === 'string'
                  ? sanitizeProviderErrorDetail(detailValue, detailLimit, key === 'detail')
                  : detailValue;
            }
          }
        }

        const messageBase = `${eventType}: ${reason || 'provider invocation failed'}`
          .slice(0, 240)
          .trim();

        return {
          message: `[desktop-api] ${messageBase}`,
          attributes,
        };
      };




      const getAdditionalEnvForInvocationAttempt = (
        invocationProvider: Provider
      ): Record<string, string> | undefined => {
        const additionalEnv: Record<string, string> = buildTaskWorkflowContextEnvironment({
          taskId: sessionConfigTaskId ?? sessionConfigParentTaskId,
          runId: sessionConfigTaskRunId,
          sessionId: actualSessionId,
        });
        if (directCodexConnectionId) additionalEnv.AGLIT_MODEL_CONNECTION_ID = directCodexConnectionId;
        const voiceConnectionId = selectedConnection?.routing_connection_id ?? selectedConnection?.id;
        if (voiceConnectionId?.startsWith('local:'))
          additionalEnv.AGLIT_REALTIME_MODEL_CONNECTION_ID = voiceConnectionId;
        if (sessionAutoApproveTools === true) {
          additionalEnv.AGLIT_AUTO_APPROVE_TOOLS = '1';
        }
        if (effectiveReasoningEffort) {
          additionalEnv.AGLIT_REASONING_EFFORT = effectiveReasoningEffort;
          {
            additionalEnv.AGLIT_CODEX_REASONING_EFFORT = effectiveReasoningEffort;
          }
        }
        if (invocationProvider === 'codex' && modelConnectionEnv) {
          Object.assign(additionalEnv, modelConnectionEnv);
        }
        if (invocationProvider === 'gemini' && modelConnectionEnv) {
          Object.assign(additionalEnv, modelConnectionEnv);
          additionalEnv.AGLIT_GEMINI_MODEL_CONNECTION = '1';
        }
        return Object.keys(additionalEnv).length > 0 ? additionalEnv : undefined;
      };

      let observedProviderSessionFinalized = false;
      let observedProviderClarificationRequested = false;
      let recordedFirstTextDelta = false;
      let recordedFirstAssistantMessage = false;

      const safeWrite = (event: Record<string, unknown>) => {
        if (event.type === 'provider_error' || event.type === 'provider_quota_exceeded') {
          const policyFailure = sanitizeProviderPolicyFailure(event);
          if (policyFailure) {
            terminalPolicyFailure ??= policyFailure;
            event = { ...terminalPolicyFailure, sessionId: actualSessionId, employeeId };
          }
        }
        captureProviderErrorHintFromEvent(event);
        const eventType = typeof event?.type === 'string' ? event.type : undefined;
        if (!recordedFirstTextDelta && eventType === 'text_delta' &&
            typeof event.delta === 'string' && event.delta.length > 0) {
          recordedFirstTextDelta = true;
          setProviderStartupStatus(actualSessionId, employeeId, null);
          appendSessionProviderDebugLog(sessionPath, 'provider_first_text_delta', {
            sessionId: actualSessionId,
            requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
          });
        }
        const streamedMessage = event.message as Record<string, unknown> | undefined;
        if (!recordedFirstAssistantMessage && eventType === 'message_added' &&
            streamedMessage?.role === 'assistant') {
          recordedFirstAssistantMessage = true;
          setProviderStartupStatus(actualSessionId, employeeId, null);
          appendSessionProviderDebugLog(sessionPath, 'provider_first_assistant_message', {
            sessionId: actualSessionId, messageType: streamedMessage.messageType,
            chatDelivery: (streamedMessage.metadata as Record<string, unknown> | undefined)?.chatDelivery,
            requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
          });
        }

        const eventData =
          event.data && typeof event.data === 'object'
            ? (event.data as Record<string, unknown>)
            : undefined;
        const toolNameCandidate =
          (typeof event.toolName === 'string' && event.toolName.trim()) ||
          (typeof eventData?.toolName === 'string' && eventData.toolName.trim()) ||
          '';
        const toolIdCandidate =
          (typeof event.toolId === 'string' && event.toolId.trim()) ||
          (typeof event.resolvedToolId === 'string' && event.resolvedToolId.trim()) ||
          (typeof eventData?.toolId === 'string' && eventData.toolId.trim()) ||
          (typeof eventData?.resolvedToolId === 'string' && eventData.resolvedToolId.trim()) ||
          '';
        const rawToolArgs = event.arguments ?? eventData?.arguments ?? null;
        let parsedToolArgs: Record<string, unknown> | undefined;
        if (rawToolArgs && typeof rawToolArgs === 'object') {
          parsedToolArgs = rawToolArgs as Record<string, unknown>;
        } else if (typeof rawToolArgs === 'string') {
          try {
            const parsed = JSON.parse(rawToolArgs) as unknown;
            if (parsed && typeof parsed === 'object') {
              parsedToolArgs = parsed as Record<string, unknown>;
            }
          } catch {
            // Ignore malformed tool args payload.
          }
        }
        const toolAction =
          typeof parsedToolArgs?.action === 'string'
            ? parsedToolArgs.action.trim().toLowerCase()
            : '';
        const isRequestClarificationTool =
          (toolNameCandidate.toLowerCase() === 'p1_system' ||
            toolIdCandidate.toLowerCase() === 'p1_system') &&
          toolAction === 'request_clarification';
        if (eventType === 'session_finalized') {
          observedProviderSessionFinalized = true;
        }
        if (
          isRequestClarificationTool &&
          resolveSuccessfulSystemToolInvocation(event)?.action === 'request_clarification'
        ) {
          observedProviderClarificationRequested = true;
          markSessionAsClarificationRequested(actualSessionId);
        }
        if (eventType === 'message_added') {
          const messagePayload = event.message;
          if (
            messagePayload &&
            typeof messagePayload === 'object' &&
            (messagePayload as Record<string, unknown>).role === 'assistant'
          ) {
            attemptProducedAssistantOutput = true;
            requestProducedAssistantOutput = true;
          }
        }
        if ((eventType === 'provider_error' || eventType === 'provider_quota_exceeded') &&
            typeof event.message === 'string' && event.message.trim()) {
          lastProviderErrorMessage = event.message.trim();
          const rateLimited = eventType === 'provider_quota_exceeded' ||
            extractProviderHttpStatus(event) === 429 || /request rejected \(429\)/i.test(lastProviderErrorMessage);
          const poolUnavailable = (event.details as { code?: string } | undefined)?.code === 'model_account_wait';
          refusalDelay = rateLimited || poolUnavailable
            ? parseRetryAfterMs(event.details) ?? parseRetryAfterMs(event) ?? 0 : undefined;
        }
        if (
          eventType === 'provider_error' ||
          eventType === 'provider_quota_exceeded' ||
          eventType === 'tool_error'
        ) {
          const providerLog = buildProviderErrorLogPayload(eventType, event);
          console.error(providerLog.message, providerLog.attributes);
        }

        // Debug logging for session_stop events
        if (eventType === 'session_stop') {
          console.log(
            `ðŸ“ [ProviderInvocationRouter] Writing session_stop event for streamId: ${registryStreamId}`
          );
          console.log(`ðŸ“ [ProviderInvocationRouter] res.writableEnded: ${res.writableEnded}`);
        }

        const enrichedEvent: Record<string, unknown> = {
          ...event,
          ...(Object.prototype.hasOwnProperty.call(event, 'provider') || !effectiveProviderForAgent
            ? {}
            : { provider: effectiveProviderForAgent }),
          ...(Object.prototype.hasOwnProperty.call(event, 'model') || !effectiveModelForAgent
            ? {}
            : { model: effectiveModelForAgent }),
          ...(Object.prototype.hasOwnProperty.call(event, 'sessionId')
            ? {}
            : { sessionId: actualSessionId }),
          ...(Object.prototype.hasOwnProperty.call(event, 'employeeId') ? {} : { employeeId }),
        };

        let payload: Record<string, unknown> = Object.prototype.hasOwnProperty.call(
          enrichedEvent,
          '__serverTiming'
        )
          ? enrichedEvent
          : {
              ...enrichedEvent,
              __serverTiming: {
                emittedAt: Date.now(),
                ...(() => {
                  const rawTimestamp = enrichedEvent?.timestamp;
                  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
                    return { sourceTimestamp: rawTimestamp };
                  }
                  if (typeof rawTimestamp === 'string') {
                    const parsed = Date.parse(rawTimestamp);
                    if (Number.isFinite(parsed)) {
                      return { sourceTimestamp: parsed };
                    }
                  }
                  return {};
                })(),
              },
            };

        if (actualSessionId && typeof employeeId === 'string') payload = captureSessionEvent(employeeId, actualSessionId, payload);

        try {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            if (eventType === 'session_stop') {
              console.log(
                `âœ… [ProviderInvocationRouter] Wrote session_stop to primary SSE response`
              );
            }
          } else if (eventType === 'session_stop') {
            console.warn(
              `âš ï¸ [ProviderInvocationRouter] Could not write session_stop - res already ended`
            );
          }
        } catch (writeError) {
          console.warn('âš ï¸ [ProviderInvocationRouter] Failed to write SSE event:', writeError);
        }

        if (actualSessionId) {
          recordSessionActivity(actualSessionId);
        }

        // Broadcast to any additional subscribers
        try {
          broadcastToSubscribers(registryStreamId, payload);
        } catch (broadcastError) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to broadcast SSE event:',
            broadcastError
          );
        }
      };

      // Recovery/finalization steering reuses an existing visible session.
      // Re-emitting a generic "start" event makes the web UI treat it like a
      // brand-new session boot, which can remount live-stream UI and cause
      // visible flicker/reset. Keep the fast-start path for normal invocations,
      // but suppress it for recovery restarts.
      if (!isRecoverySession) {
        safeWrite({
          type: 'start',
          sessionId: actualSessionId,
          employeeId,
        });
      }

      if (!hidden && focusRequested) {
        try {
          const focusResult = await openChatSessionDeepLink({
            desktopService,
            employeeId,
            sessionId: actualSessionId,
            focusRequested: true,
            mode: focusMode,
          });
          if (!focusResult.opened) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Requested session focus but deep link open failed:',
              {
                employeeId,
                sessionId: actualSessionId,
                deepLinkUrl: focusResult.deepLinkUrl,
                error: focusResult.error ?? 'unknown',
              }
            );
          }
          safeWrite({
            type: 'session_focus',
            sessionId: actualSessionId,
            employeeId,
            requested: true,
            opened: focusResult.opened,
            deepLinkUrl: focusResult.deepLinkUrl,
            ...(focusResult.error ? { error: focusResult.error } : {}),
          });
        } catch (focusError) {
          console.warn(
            '⚠️ [ProviderInvocationRouter] Failed to open focused session deep link:',
            focusError
          );
        }
      }

      if (!isRecoverySession) {
        perfLog(
          `[PERF] Sent start SSE event after ${(performance.now() - requestReceivedAt).toFixed(1)}ms`
        );
      }

      verboseLog('ðŸš€ [ProviderInvocationRouter] Executing one-shot for agent:', employeeId);
      verboseLog('ðŸš€ [ProviderInvocationRouter] Session ID:', actualSessionId);
      verboseLog('ðŸš€ [ProviderInvocationRouter] Query:', query);

      finalizeQueuedMessage = async (status: 'completed' | 'failed') => {
        verboseLog(
          `ðŸ”„ [ChatQueue] finalizeQueuedMessage called: status=${status}, queuedMessageId=${queuedMessageId}, employeeId=${employeeId}, sessionId=${actualSessionId}`
        );

        // Only mark the queued message if this session was processing one
        if (queuedMessageId && !queuedMessageFinalized) {
          queuedMessageFinalized = true;
          try {
            if (status === 'completed') {
              await sessionTodoService.markCompleted(employeeId, actualSessionId, queuedMessageId);
            } else {
              await sessionTodoService.markPending(employeeId, actualSessionId, queuedMessageId);
            }
          } catch (error) {
            console.warn(
              'âš ï¸ [ProviderInvocationRouter] Failed to finalize queued message:',
              error
            );
          }
        }

        // Keep undelivered input in its original durable mailbox. Converting it into
        // todo-message records loses client identity/agent attribution and replays it as
        // a freshly timestamped message. Native process exit recovery owns this mailbox.

        // Provider errors otherwise reach only the live stream. When nobody holds it
        // (a remote launch that stopped waiting, a closed tab), the chat would show the
        // user's message and nothing else. Keep one durable note of why it stopped.
        if (
          status === 'failed' &&
          terminalProviderFailureObserved &&
          !providerFailureNotePersisted &&
          !requestProducedAssistantOutput &&
          !wasSessionUserCancelled(actualSessionId) &&
          !isDesktopAppQuitting()
        ) {
          providerFailureNotePersisted = true;
          const failureProvider = accountResolutionFailureProvider ?? effectiveProviderForAgent;
          const failureReason = terminalPolicyFailure?.message ?? lastProviderErrorMessage ?? handlerFailureDetail ??
            buildProviderFallbackMessage(failureProvider, providerErrorDetailHint);
          const detail = failureAccountLabel && (terminalPolicyFailure || lastProviderErrorMessage)
            ? `${failureReason}\n\n${failureAccountLabel}` : failureReason;
          let deferred = false;
          let delayWriteFailed = false;
          if (internalDispatch && !terminalPolicyFailure && !handoffBlockedReply &&
              refusalDelay !== undefined && followUpDelivery) {
            try {
              deferred = await followUpDelivery.deferRefused(storageManager, refusalDelay);
            } catch (error) {
              // A storage error must not interrupt finalization or mailbox restoration.
              delayWriteFailed = true;
              console.warn('[ProviderInvocationRouter] Could not save the retry deadline:', error);
            }
          }
          // A failed task can share a chat with unrelated pending input. Only a
          // verified mailbox continuation can defer its own existing dispatch.
          const dispatchId = internalDispatch && requestBodyTaskRunIdentity === undefined &&
            suppressUserMessageLog === true && recordUserMessage === false &&
            query === FOLLOW_UP_CONTINUATION_PROMPT && typeof req.body?.followUpDispatchMessageId === 'string'
              ? req.body.followUpDispatchMessageId : undefined;
          let stillQueued = false;
          // Native input stays in the mailbox until Codex acknowledges it.
          // An empty delivery wrapper must not turn a startup failure into
          // an unlimited series of new launches (EFTO-2948).
          let startupExhausted = false;
          const startupTimeout = failureProvider === 'codex' &&
            /Codex native request timed out: (?:hooks\/list|thread\/start|thread\/resume|initialize)\b/.test(failureReason);
          if (dispatchId && startupTimeout && !terminalPolicyFailure && !handoffBlockedReply &&
              pendingUserMessageService?.hasPending(actualSessionId, dispatchId)) {
            try {
              const outcome = await storageManager.taskRuntime<string>('follow-up.startup-timeout', {
                id: JSON.stringify([actualSessionId, dispatchId]),
              });
              stillQueued = outcome === 'scheduled';
              startupExhausted = outcome === 'exhausted';
            } catch (error) {
              delayWriteFailed = true;
              console.warn('[ProviderInvocationRouter] Could not record native startup timeout', error);
            }
          } else if (dispatchId && !followUpDelivery && handlerFailureDetail !== null &&
              !terminalPolicyFailure && !lastProviderErrorMessage && !handoffBlockedReply &&
              pendingUserMessageService?.hasPending(actualSessionId, dispatchId)) {
            try {
              const scheduled = await storageManager.taskRuntime<boolean>('follow-up.refused', {
                id: JSON.stringify([actualSessionId, dispatchId]), retryAfterMs: 0,
              });
              stillQueued = scheduled === true && pendingUserMessageService.hasPending(actualSessionId, dispatchId);
            } catch (error) {
              delayWriteFailed = true;
              console.warn('[ProviderInvocationRouter] Could not save the retry deadline:', {
                sessionId: actualSessionId, reason: error instanceof Error ? error.message : String(error) });
            }
          }
          const nextStep = delayWriteFailed ? 'Aglit could not confirm a retry. Check the chat before resending.'
            : startupExhausted ? 'Codex could not start after a retry. Your message is saved. Check the project connection, then continue this chat.'
            : startupTimeout && stillQueued ? 'Your message is saved. Aglit will retry startup once in a minute.'
            : deferred || stillQueued ? 'Aglit scheduled a retry for queued input.'
            : requestBodyTaskRunIdentity !== undefined ? 'This task attempt stopped. Check the latest task status before retrying.'
            : 'Check the latest response before sending your message again.';
          const content = handoffBlockedReply ?? `${detail}\n\n${nextStep}`;
          try {
            // Model resolution can fail before the normal timeline append. Keep
            // the submitted text beside that failure, without replaying the turn.
            if (accountResolutionFailureProvider && isExplicitUserFollowUp &&
                !internalDispatch && !isPrewarmInvocation && !isSubInvocation &&
                !reconnect && !requestBodyTaskRunIdentity && queuedMessageId &&
                actualSessionId === sessionId && !requestBodyImageAttachment &&
                !requestAttachments?.length && !findAcceptedUserTurn()) {
              const input = appendSessionTimelineEntry(sessionPath, {
                id: userTurnId,
                role: 'user',
                content: query,
                timestamp: new Date().toISOString(),
                metadata: {
                  messageId: userTurnId,
                  clientMessageId: userTurnId,
                  ...(authenticatedUserAuthor ? { author: authenticatedUserAuthor } : {}),
                  provider: failureProvider,
                  mode: 'one-shot',
                },
              });
              emitEventToSession(actualSessionId, { type: 'message_added', message: input });
            }
            const previousFailure = internalDispatch && (modelAccountUnavailable || deferred || stillQueued)
              ? readRecentSessionTimelineEntries(sessionPath, { roles: ['user', 'assistant'], limit: 1 })[0]
              : undefined;
            const previousMetadata = previousFailure?.metadata;
            if (previousFailure?.role === 'assistant' && previousFailure.content === content &&
                'id' in previousFailure && typeof previousFailure.id === 'string' &&
                previousMetadata?.provider === failureProvider && previousMetadata &&
                'persistedProviderFailure' in previousMetadata && previousMetadata.persistedProviderFailure === true) {
              persistedProviderFailure = { id: previousFailure.id, content, timestamp: previousFailure.timestamp };
            } else {
              const id = `provider-failure-${crypto.randomUUID()}`;
              const entry = appendSessionTimelineEntry(sessionPath, {
                id,
                role: 'assistant',
                content,
                timestamp: new Date().toISOString(),
                metadata: { messageType: 'message', providerEventType: 'provider_error',
                  provider: failureProvider, persistedProviderFailure: true },
              } as never);
              persistedProviderFailure = { id, content, timestamp: entry.timestamp };
              emitEventToSession(actualSessionId, { type: 'message_added', message: entry });
            }
          } catch (error) {
            console.warn('[ProviderInvocationRouter] Failed to persist the provider failure note:', error);
          }
        }

        if (
          status === 'failed' &&
          terminalProviderFailureObserved &&
          !durableTaskProviderFailureFinalized &&
          !handoffBlockedReply &&
          sessionConfigTaskId &&
          sessionConfigTaskRunId &&
          sessionConfigTaskRunOwnerId &&
          !wasSessionUserCancelled(actualSessionId) &&
          // A provider killed by an app quit or update is not a task failure:
          // leave the run active so the next app's dead-provider recovery
          // requeues it instead of failing it permanently.
          !isDesktopAppQuitting()
        ) {
          durableTaskProviderFailureFinalized = true;
          const failureMessage =
            terminalPolicyFailure?.message ??
            sanitizeProviderErrorDetail(
              providerErrorDetailHint ?? handlerFailureDetail ?? 'Provider invocation failed after all configured routes'
            ) ??
            'Provider invocation failed after all configured routes';
          try {
            const finalized = await finalizeDurableTaskProviderFailure({
              identity: {
                taskId: sessionConfigTaskId,
                runId: sessionConfigTaskRunId,
                ownerId: sessionConfigTaskRunOwnerId,
              },
              sessionId: actualSessionId,
              failureMessage,
              durableRuntime: container.resolve(DurableTaskRuntimeStore),
              taskService: container.resolve(TaskService),
            });
            appendSessionProviderDebugLog(sessionPath, 'provider_durable_run_failed', {
              taskId: sessionConfigTaskId,
              runId: sessionConfigTaskRunId,
              sessionId: actualSessionId,
              finalized,
              ...(terminalPolicyFailure?.details ?? { error: failureMessage }),
            });
          } catch (error) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Failed to persist terminal durable provider failure:',
              error
            );
          }
        }

        if (
          status === 'failed' &&
          terminalProviderFailureObserved &&
          !isPrewarmInvocation &&
          !hiddenInvocation &&
          isSubInvocation !== true &&
          !wasSessionClarificationRequested(actualSessionId) &&
          !wasSessionUserCancelled(actualSessionId) &&
          !isDesktopAppQuitting()
        ) {
          safeWrite({ type: 'session_stop', status: 'stopped', reason: 'provider_failed' });
        }

        // Always broadcast queue state and trigger processing of any pending queued messages
        verboseLog(
          `ðŸ”„ [ChatQueue] Broadcasting queue state and triggering queue processing for session ${actualSessionId}`
        );
        await broadcastQueueState(employeeId, actualSessionId);
        setImmediate(() => {
          void maybeProcessQueuedMessages(employeeId, actualSessionId, 'finalize');
        });
      };

      const endAgentFetch = timeStart('Agent config + provider settings');
      let agentConfig: AgentConfig | undefined;
      try {
        agentConfig = (await employeeManagementService.getAgent(employeeId)) ?? undefined;
      } catch (error) {
        console.warn('[ProviderInvocationRouter] Unable to fetch agent config for system prompt:', error);
      }
      // Hydrated employees already carry these settings. Only read the full
      // persisted employee list if the lookup didn't supply them.
      const persistedProviderSettings = agentConfig?.providerSettings == null
        ? await getPersistedProviderSettings(employeeId)
        : null;

      // Read session-config.json to check for explicit provider override (set by ChatTool)
      // This must happen before provider determination so session-level overrides take precedence
      const sessionPath = resolveSessionPath(storageManager, {
        employeeId,
        sessionId: actualSessionId,
      });
      appendSessionProviderDebugLog(sessionPath, 'provider_request_token', {
        employeeId,
        sessionId: actualSessionId,
        requestBodyProvider,
        hasUserToken: Boolean(requestScopedUserToken),
        hasPublicApiToken: Boolean(requestScopedPublicApiToken),
        hasRemoteAccessRequestHeader,
        isRemoteAccessProviderRequest,
      });
      const sessionConfigPath = path.join(sessionPath, 'session-config.json');
      let sessionConfigProvider: Provider | undefined;
      let sessionPersistedProvider: Provider | undefined;
      let sessionConfigModel: string | undefined;
      let sessionConfigReasoningEffort: ProviderReasoningEffort | null = null;
      let sessionReasoningEffortOverride: ProviderReasoningEffort | null = null;
      let hasSessionReasoningEffortOverride = false;
      let sessionConfigProviderSource: string | undefined;
      let inheritsChatModel = false;
      let sessionConfigUseModelProxy: boolean | undefined;
      let sessionChatEndpointId: string | undefined;
      let requiredConnectionId: string | undefined;
      let sessionModelConnectionSource: 'device' | undefined;
      let sessionConfigProviderTransport: 'local' | 'public-model-proxy' | undefined;
      let sessionConfigWorkingDirectory: string | undefined;
      let sessionWorkingDirectoryIsExplicit = false;
      let boundSyncedProject = false;
      // The configured directory before the existence filter: a followed project's SMB mount
      // point can be deleted outright, and the remount below must still see where it was.
      let sessionConfiguredWorkingDirectory: string | undefined;
      type SyncedBinding = { groupId?: unknown; teamId?: unknown; directory?: unknown };
      let syncedBinding: SyncedBinding | undefined;
      let offlineWorld: { directory: string; connected: boolean } | undefined;
      const checkShare = async (probe: Promise<boolean>) => {
        if (!offlineWorld) return probe;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([probe, new Promise<boolean>(resolve => {
            timer = setTimeout(() => resolve(false), 2500);
          })]);
        } finally { clearTimeout(timer); }
      };
      let projectGitBinding: unknown;
      let sessionAglitReferenceId: string | undefined;
      let sessionConfigTaskId: string | undefined;
      let sessionConfigTaskRunId: string | undefined;
      let sessionConfigTaskRunOwnerId: string | undefined;
      let sessionConfigParentTaskId: string | undefined;
      if (fs.existsSync(sessionConfigPath)) {
        try {
          const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
          const parsed = JSON.parse(rawConfig) as {
            providerSettings?: {
              chatProvider?: string | null;
              chatModel?: string | null;
              useModelProxy?: boolean;
              chatEndpointId?: string;
              requiredConnectionId?: string;
              reasoningEffort?: string | null;
            };
            providerSource?: string;
            modelConnectionSource?: 'device';
            reasoningEffortOverride?: ProviderReasoningEffort | null;
            providerRouter?: string;
            providerTransport?: string;
            project?: string;
            workingDirectory?: string;
            workingDirectorySource?: string;
            reassignedProject?: SyncedBinding;
            syncedProject?: SyncedBinding;
            workspaceId?: string;
            taskId?: string;
            parentTaskId?: string;
          };
          sessionConfigProviderSource =
            typeof parsed.providerSource === 'string' ? parsed.providerSource : undefined;
          inheritsChatModel =
            sessionConfigProviderSource === 'session' &&
            parsed.providerSettings?.chatProvider === null &&
            parsed.providerSettings.chatModel === null;
          hasSessionReasoningEffortOverride = Object.prototype.hasOwnProperty.call(
            parsed,
            'reasoningEffortOverride'
          );
          sessionReasoningEffortOverride = normalizeProviderReasoningEffort(
            parsed.reasoningEffortOverride
          );
          sessionConfigUseModelProxy = parsed.providerSettings?.useModelProxy;
          sessionChatEndpointId = parsed.providerSettings?.chatEndpointId || undefined;
          requiredConnectionId = parsed.providerSettings?.requiredConnectionId;
          sessionModelConnectionSource = parsed.modelConnectionSource === 'device' ? 'device' : undefined;
          sessionConfigProviderTransport =
            parsed.providerTransport === 'public-model-proxy' ||
            parsed.providerTransport === 'local'
              ? parsed.providerTransport
              : undefined;
          if (parsed.providerSettings?.chatProvider) {
            sessionPersistedProvider = normalizeProvider(
              parsed.providerSettings.chatProvider
            ) as Provider;
            sessionConfigModel = parsed.providerSettings.chatModel || undefined;
            sessionConfigReasoningEffort = normalizeProviderReasoningEffort(
              parsed.providerSettings.reasoningEffort
            );
          }
          if (sessionPersistedProvider && sessionConfigProviderSource === 'session') {
            sessionConfigProvider = sessionPersistedProvider;
            verboseLog(
              `â„¹ï¸ [ProviderInvocationRouter] Found session-config provider override: ${sessionConfigProvider}`
            );
          }
          syncedBinding = parsed.syncedProject ?? parsed.reassignedProject;
          boundSyncedProject = Boolean(syncedBinding);
          projectGitBinding = syncedBinding;
          if (typeof syncedBinding?.groupId === 'string' && syncedBinding.directory === '') {
            const { folderSync } = await import('../devices/folder-sync-service');
            offlineWorld = await folderSync(storageManager).offlineWorld(employeeId, syncedBinding.groupId,
              typeof syncedBinding.teamId === 'string' ? syncedBinding.teamId : undefined).catch(() => undefined);
          }
          const configuredWorkingDirectory =
            (typeof parsed.workingDirectory === 'string' && parsed.workingDirectory.trim()) ||
            (typeof parsed.project === 'string' && parsed.project.trim()) ||
            '';
          if (configuredWorkingDirectory) {
            const resolvedWorkingDirectory = path.resolve(configuredWorkingDirectory);
            sessionConfiguredWorkingDirectory = resolvedWorkingDirectory;
            // A stale mapped letter, UNC or projection can block even on stat.
            const boundDriveRoot = process.platform === 'win32' && typeof syncedBinding?.groupId === 'string';
            if (isAppBundleExecutableDirectory(resolvedWorkingDirectory)) {
              console.warn(
                `[ProviderInvocationRouter] Ignoring app bundle executable directory from session-config workingDirectory: ${resolvedWorkingDirectory}`
              );
            } else if (boundDriveRoot ||
              await checkShare(fs.promises.stat(resolvedWorkingDirectory).then(stat => stat.isDirectory(), () => false))) {
              sessionConfigWorkingDirectory = resolvedWorkingDirectory;
              sessionWorkingDirectoryIsExplicit = parsed.workingDirectorySource === 'user';
            }
          }
          if (typeof parsed.workspaceId === 'string' && parsed.workspaceId.trim().length > 0) {
            sessionAglitReferenceId = parsed.workspaceId.trim();
          }
          if (typeof parsed.taskId === 'string' && parsed.taskId.trim().length > 0) {
            sessionConfigTaskId = parsed.taskId.trim();
          }
          if (typeof parsed.parentTaskId === 'string' && parsed.parentTaskId.trim().length > 0) {
            sessionConfigParentTaskId = parsed.parentTaskId.trim();
          }
        } catch {
          // Ignore parse errors - will use agent/system defaults
        }
      }

      // A followed project lives on a temporary SMB mount. When its tunnel drops,
      // the empty mount point stays behind, so later turns would start Codex in a
      // dead folder (it timed out at initialize on Mike). Open the project again.
      const savedDirectory = sessionConfigWorkingDirectory ?? sessionConfiguredWorkingDirectory;
      const mountRoot = process.platform === 'darwin' ? savedDirectory?.match(/^.*?\/aglit-smb-[^/]+/)?.[0] : undefined;
      // The agent's history still names the old mount, and it reuses those paths after a
      // remount (EFTO-503 on Mike: `cd .../aglit-smb-x1RbS6` failed while -16vVgb was live).
      let syncedProjectRemountNotice: string | null = null;
      if (typeof syncedBinding?.groupId === 'string') {
        const groupId = syncedBinding.groupId;
        const directory = sessionConfigWorkingDirectory;
        const directoryRoot = directory ? path.parse(directory).root : undefined;
        const savedSubdirectory = typeof syncedBinding.directory === 'string' ? syncedBinding.directory : '';
        const missingProjectDirectory = process.platform === 'win32'
          ? !directory || !await checkShare((await import('../devices/folder-sync-service')).hasCurrentWindowsProjectDrive(
              storageManager, employeeId, groupId, typeof syncedBinding.teamId === 'string' ? syncedBinding.teamId : undefined,
              directory, savedSubdirectory))
          : !directory || directory === directoryRoot;
        const needsReopen = missingProjectDirectory || (mountRoot !== undefined &&
          !await checkShare(Promise.all([fs.promises.stat(mountRoot), fs.promises.stat(path.dirname(mountRoot))])
            .then(([mount, parent]) => mount.dev !== parent.dev, () => false)));
        if (offlineWorld && (needsReopen || !offlineWorld.connected)) {
          sessionConfigWorkingDirectory = offlineWorld.directory;
          projectGitBinding = undefined;
          syncedProjectRemountNotice = 'World is offline. Work in the local directory below.';
        } else if (needsReopen) {
          sessionConfigWorkingDirectory = undefined;
          try {
            const { resolveReassignmentProject } = await import('../devices/task-reassignment-project');
            const reopened = await resolveReassignmentProject(storageManager, employeeId, {
              groupId,
              ...(typeof syncedBinding.teamId === 'string' ? { teamId: syncedBinding.teamId } : {}),
              directory: typeof syncedBinding.directory === 'string' ? syncedBinding.directory : '',
            });
            sessionConfigWorkingDirectory = reopened;
            if (savedDirectory !== reopened) {
              await patchSessionConfigFile(sessionConfigPath, () => ({ project: reopened, workingDirectory: reopened }));
              appendSessionProviderDebugLog(sessionPath, 'synced_project_remounted', { previous: savedDirectory });
              syncedProjectRemountNotice = [
                'SYNCED PROJECT MOVED:',
                `The synced project was reopened at ${reopened}.`,
                'Use the new path for every command and file, including paths remembered from earlier in this chat.',
              ].join('\n');
            }
          } catch (error) {
            appendSessionProviderDebugLog(sessionPath, 'synced_project_remount_failed', {
              message: sanitizeProviderErrorDetail(error instanceof Error ? error.message : String(error)),
            });
            throw Error('The synced project from its source computer is unavailable. Check that computer is online, then send your message again.');
          }
        }
      }

      if (offlineWorld) {
        syncedProjectRemountNotice = [syncedProjectRemountNotice,
          'If the share disconnects, continue in ' + offlineWorld.directory +
          '. Only assigned src/berkeley/visits/NAME_X_Y.js edits sync back automatically. ' +
          'While offline leave registration to the source, defer proof and children, and report pending sync. ' +
          'Verify registration on Dev after reconnecting before claiming completion.'
        ].filter(Boolean).join('\n');
      }
      if (boundSyncedProject && !sessionConfigWorkingDirectory)
        throw Error('The selected synced project directory is unavailable');

      if (requestBodyTaskRunIdentity !== undefined) {
        const identity =
          requestBodyTaskRunIdentity && typeof requestBodyTaskRunIdentity === 'object'
            ? (requestBodyTaskRunIdentity as Record<string, unknown>)
            : null;
        const taskId = typeof identity?.taskId === 'string' ? identity.taskId.trim() : '';
        const runId = typeof identity?.runId === 'string' ? identity.runId.trim() : '';
        const ownerId = typeof identity?.ownerId === 'string' ? identity.ownerId.trim() : '';
        if (!taskId || !runId || !ownerId) {
          throw new Error('Invalid durable task invocation identity');
        }
        const durableRun = await container.resolve(DurableTaskRuntimeStore).get(runId);
        const identityMatches = isCurrentDurableTaskInvocation(
          durableRun,
          { taskId, runId, ownerId },
          actualSessionId
        );
        if (!identityMatches) {
          throw new Error(`Durable task invocation identity is no longer current for run ${runId}`);
        }
        sessionConfigTaskId = taskId;
        sessionConfigTaskRunId = runId;
        sessionConfigTaskRunOwnerId = ownerId;
      }

      // A task-shaped session ID identifies task context only. Durable run ownership is accepted
      // exclusively through the validated taskRunIdentity request above; session-config is a
      // projection and may still contain a prior deployment generation's owner.
      sessionConfigTaskId ??= resolveTaskIdFromTaskSessionId(actualSessionId);

      const effectiveAgentProviderSettings =
        agentConfig?.providerSettings ?? persistedProviderSettings ?? undefined;
      const taskBackedInvocation =
        !shouldHydrateOptionalProviderContextForTest(sessionConfigTaskId);
      endAgentFetch();
      if (taskBackedInvocation) {
        appendSessionProviderDebugLog(sessionPath, 'provider_task_fast_path', {
          employeeId,
          sessionId: actualSessionId,
          taskId: sessionConfigTaskId,
          sessionConfigProvider,
          sessionPersistedProvider,
          sessionConfigModel,
        });
      }

      // Provider/Model precedence:
      // 1) Lock existing/recovery sessions to their established session provider
      //    (conversation-derived first, then persisted session-config provider)
      // 2) Explicit request body provider override (new sessions without history)
      // 3) Explicit session override from ChatTool (providerSource=session)
      // 4) Persisted session provider
      // 5) Agent provider settings
      // 6) System defaults
      const agentProvider = effectiveAgentProviderSettings?.chatProvider as Provider | undefined;
      const agentModel = effectiveAgentProviderSettings?.chatModel;
      const agentReasoningEffort = normalizeProviderReasoningEffort(effectiveAgentProviderSettings?.reasoningEffort);
      const systemDefaultModel = taskBackedInvocation ? null : await getSystemDefaultModel();
      const systemDefaultProvider = taskBackedInvocation ? null : await getSystemDefaultProvider();
      const systemDefaultReasoningEffort = taskBackedInvocation
        ? null
        : await getSystemDefaultReasoningEffort();
      const normalizedRequestBodyReasoningEffort =
        normalizeProviderReasoningEffort(requestBodyReasoningEffort) ??
        normalizeProviderReasoningEffort(requestBodyReasoningEffortSnake);

      // Normalize request body provider if provided
      const normalizedRequestBodyProvider = requestBodyProvider
        ? normalizeProvider(requestBodyProvider as string)
        : undefined;
      // Task dispatch already carries an explicit provider snapshot. Do not scan or lock to an
      // older timeline provider: a retried task can legitimately migrate providers, and reading
      // history is unnecessary work on the hot dispatch path.
      const sessionHasHistory =
        hiddenInvocation || taskBackedInvocation ? false : hasSessionTimelineEntries(sessionPath);
      const shouldForceRequestProviderForHidden =
        hiddenInvocation && Boolean(normalizedRequestBodyProvider);

      let providerSource: 'request' | 'session' | 'agent' | 'system' | null = null;
      if (shouldForceRequestProviderForHidden && normalizedRequestBodyProvider) {
        effectiveProviderForAgent = normalizedRequestBodyProvider;
        providerSource = 'request';
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Hidden invocation forcing request provider: ${effectiveProviderForAgent}`
        );
      } else if (sessionConfigProvider) {
        effectiveProviderForAgent = sessionConfigProvider;
        providerSource = 'session';
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Using session-config provider override: ${effectiveProviderForAgent}`
        );
      } else if (sessionPersistedProvider) {
        effectiveProviderForAgent = sessionPersistedProvider;
        providerSource = 'session';
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Using persisted session provider: ${effectiveProviderForAgent}`
        );
      } else if (normalizedRequestBodyProvider) {
        effectiveProviderForAgent = normalizedRequestBodyProvider;
        providerSource = 'request';
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Using request body provider override: ${effectiveProviderForAgent}`
        );
      } else if (agentProvider) {
        effectiveProviderForAgent = normalizeProvider(agentProvider) as Provider;
        providerSource = 'agent';
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using agent provider: ${effectiveProviderForAgent}`
        );
      } else if (systemDefaultProvider) {
        effectiveProviderForAgent = systemDefaultProvider;
        providerSource = 'system';
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using system default provider: ${systemDefaultProvider}`
        );
      } else {
        const errorMsg =
          'No provider configured. Please configure a provider in agent settings or system settings.';
        verboseLog(`âŒ [ProviderInvocationRouter] ${errorMsg}`);
        res.write(`data: ${JSON.stringify({ type: 'error', error: errorMsg })}\n\n`);
        res.end();
        return;
      }

      // The catalog selects an execution harness for the requested account and model.
      let sourceModel = providerSource === 'request' ? requestBodyModel :
        providerSource === 'session' ? sessionConfigModel :
          providerSource === 'agent' ? agentModel : systemDefaultModel;
      const prepareConnectionsAt = performance.now();
      // Reuse only the device's current registration. A pinned pool still goes
      // through the broker's live owner, model and team grant checks below.
      const savedCodexChat = effectiveProviderForAgent === 'codex' && !!sourceModel &&
        !isProviderDefaultModelSelection(sourceModel) && sessionModelConnectionSource === 'device' &&
        (/^(?:account:[A-Za-z0-9._:-]+|local:codex(?::[A-Za-z0-9._-]+)?)$/.test(sessionChatEndpointId ?? '') ||
          (sessionConfigUseModelProxy === true && sessionChatEndpointId === AGLIT_ACCOUNT_POOL_CONNECTION_ID));
      // After idle the helper may have exited. Overlap its startup with account
      // selection. Process identity and ownership are still measured at binding.
      if (process.platform === 'win32' && effectiveProviderForAgent === 'codex' && !isPrewarmInvocation && !isSubInvocation) {
        prepareWindowsChildMeasurement();
      }
      await prepareSelectedUserModelConnection(storageManager, savedCodexChat ? 'codex' : undefined);
      const connectionsPreparedAt = performance.now();
      // Persisted system-selected models are dispatched as sessions, but retain
      // the device's model connection unless the chat explicitly overrides it.
      const useSystemConnectionSettings = sessionModelConnectionSource === 'device' ||
        providerSource === 'system' ||
        (providerSource === 'session' && sessionConfigProviderSource === 'system');
      const connectionSettings: ProviderModelSettings | undefined = useSystemConnectionSettings
        ? (await (systemSettingsService ?? container.resolve(SystemSettingsService)).getSettings()).providerSettings
        : effectiveAgentProviderSettings;
      let useModelProxy = resolveModelProxyPreference({
        session: sessionConfigUseModelProxy,
        agent: connectionSettings?.useModelProxy ??
          (sessionModelConnectionSource === 'device' && hasUserModelConnectionBroker()),
      });
      let selectedAccountProvider = effectiveProviderForAgent;
      accountResolutionFailureProvider = selectedAccountProvider;
      let configuredAccountModel = sourceModel &&
        /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(sourceModel) && !isProviderDefaultModelSelection(sourceModel)
        ? sourceModel : undefined;
      let configuredCodexModel = selectedAccountProvider === 'codex' ? configuredAccountModel : undefined;
      let selectedConnection: Awaited<ReturnType<typeof resolveUserModelConnection>> | undefined;
      // Ask the owner's broker for the configured Astra route. Never enumerate
      // personal accounts or send a rejected turn through an unverified endpoint.
      const astraModel = 'gpt-6.3-astra';
      let switchedToAstra = false;
      const canSwitch = () => !requiredConnectionId && !switchedToAstra && selectedAccountProvider === 'claude' &&
        (!sourceModel || isProviderDefaultModelSelection(sourceModel)) &&
        !isSubInvocation && !isPrewarmInvocation && !hiddenInvocation && !voiceMode &&
        !terminalPolicyFailure && !wasSessionUserCancelled(actualSessionId) && !isDesktopAppQuitting();
      const findAstra = async () => {
        if (!canSwitch() || !hasUserModelConnectionBroker()) return;
        const route = await resolveUserModelConnection(storageManager, 'codex', true, undefined, astraModel, true);
        if (!route?.available || !route.models.some(m => m.provider === 'codex' && m.id === astraModel)) return;
        return route;
      };
      const selectAstra = (route: NonNullable<typeof selectedConnection>) => {
        selectedConnection = route;
        selectedAccountProvider = effectiveProviderForAgent = accountResolutionFailureProvider = 'codex';
        configuredCodexModel = sourceModel = configuredAccountModel = effectiveModelForAgent = astraModel;
        useModelProxy = true;
        inheritsChatModel = false;
        providerSource = 'session';
        sessionChatEndpointId = route.id;
        switchedToAstra = true;
        aglitNativeModelChanged = true;
        appendSessionProviderDebugLog(sessionPath, 'claude_astra_handoff', { model: astraModel });
        setProviderStartupStatus(actualSessionId, employeeId, {
          code: 'model_retry', text: 'Claude is unavailable. Continuing this chat on Astra.',
        });
      };
      const accountWait = new AbortController();
      let waitingForAccount = false;
      const stopAccountWait = () => { accountWait.abort(); };
      try {
        if (hasUserModelConnectionBroker()) {
          selectedConnection = await waitForModelAccountRoute(
            async () => {
              try {
                return await resolveUserModelConnection(storageManager, selectedAccountProvider,
              useModelProxy, useModelProxy ? sessionChatEndpointId ?? connectionSettings?.chatEndpointId : undefined, configuredAccountModel,
              Boolean(configuredAccountModel && sessionModelConnectionSource === 'device' && sessionConfigProviderSource === 'session'));
              } catch (error) {
                if ((error as { code?: string })?.code !== 'model_account_wait' &&
                    !(error instanceof Error && (/^Connect a claude account/.test(error.message) ||
                      (sessionChatEndpointId === 'local:claude' && error.message === 'Selected model account is unavailable')))) throw error;
                const route = await findAstra().catch(() => undefined);
                if (!route || !canSwitch() || accountWait.signal.aborted) throw error;
                selectAstra(route);
                return route;
              }
            },
            {
              signal: accountWait.signal,
              checkCancelled: () => {
                if (wasSessionUserCancelled(actualSessionId) || isDesktopAppQuitting()) accountWait.abort();
              },
              onWaiting: () => {
                waitingForAccount = true;
                registerProviderInvocation(registryStreamId, {
                  employeeId, sessionId: actualSessionId, sessionPath, startTime,
                  provider: selectedAccountProvider, model: configuredAccountModel,
                  status: 'active', writeEvent: safeWrite, terminate: stopAccountWait,
                  lastActivity: Date.now(),
                });
                setProviderStartupStatus(actualSessionId, employeeId,
                  { code: 'model_retry', text: 'Waiting for a model account' });
              },
            });
        }
      } catch (error) {
        if (accountWait.signal.aborted) {
          safeWrite({ type: 'session_stop', status: 'stopped', reason: 'user_paused' });
          if (!res.writableEnded) res.end();
          return;
        }
        // Account rotation can temporarily remove the selected connection. Accept the
        // human turn into the existing durable mailbox before ending its send stream.
        // Internal continuations must fail normally so the dispatcher retains the input.
        modelAccountUnavailable = error instanceof Error &&
          ['Selected model account is unavailable', 'Preferred model account is unavailable for this provider'].includes(error.message.split('\n', 1)[0]);
        if (!isExplicitUserFollowUp || !pendingUserMessageService || !modelAccountUnavailable) {
          throw error;
        }
        await queueFollowUpMessage(actualSessionId, query, 'model_account_rotation');
        res.write(`data: ${JSON.stringify({
          type: 'message_added',
          sessionId: actualSessionId,
          employeeId,
          message: {
            id: userTurnId,
            clientMessageId: userTurnId,
            role: 'user',
            content: trimmedIncomingQuery,
            status: 'queued',
            timestamp: new Date().toISOString(),
            metadata: { source: 'queued_user_message', sourceDetail: 'model_account_rotation' },
          },
        })}\n\n`);
        res.end();
        return;
      } finally {
        // Remove only this waiter's ownership, including its durable marker.
        // Continue and subsequent messages must never reconnect to a dead waiter.
        if (waitingForAccount && getProviderInvocationEntry(registryStreamId)?.terminate === stopAccountWait) {
          unregisterProviderInvocation(registryStreamId);
        }
      }
      // Discovery may rotate to another eligible login after admission. A
      // pinned request must never reach that account, even after a retry.
      if (requiredConnectionId && (!useModelProxy || selectedConnection?.id !== requiredConnectionId)) {
        throw new Error('The requested model connection is unavailable. No alternate account was used.');
      }
      const accountSelectedAt = performance.now();
      let directCodexConnectionId = selectedConnection?.routing_connection_id ?? selectedConnection?.id;
      const localCodexSelection = configuredCodexModel &&
        (selectedConnection?.routing_connection_id ?? directCodexConnectionId)?.startsWith('local:') &&
        isNativeCodexConnection(selectedConnection, configuredCodexModel)
        ? { provider: 'codex' as const, accountProvider: 'codex', model: configuredCodexModel }
        : undefined;
      const catalogSelection = localCodexSelection ?? await resolveCustomerHarnessSelection({
        provider: effectiveProviderForAgent,
        model: sourceModel,
        connectionId: directCodexConnectionId,
        sourceConnectionId: selectedConnection?.source_connection_id,
      });
      const catalogResolvedAt = performance.now();
      if (catalogSelection) {
        // The harness that runs the turn: Codex, or Claude Code for its own connection.
        effectiveProviderForAgent = catalogSelection.provider;
      }
      if (selectedConnection) {
        const servedModel = catalogSelection?.model ?? configuredAccountModel;
        failureAccountLabel = `${servedModel ? `Model ${servedModel}` : 'This chat\'s model'} (${selectedAccountProvider ?? 'provider unknown'}) on ` +
          `${selectedConnection.name ? `"${selectedConnection.name}" ` : ''}[${directCodexConnectionId}]`;
      }

      // Model must come from the same source as the provider to avoid mismatches.
      // When using session-config provider override, only use session-config model if it's
      // compatible with the provider (Codex models start with 'gpt-', Claude with 'claude-', etc.)
      effectiveModelForAgent = null;
      const isModelCompatibleWithProvider = (
        model: string | undefined,
        provider: Provider
      ): boolean => {
        if (!model) return false;
        const modelLower = model.toLowerCase();
        switch (provider) {
          case 'codex':
            return (
              modelLower.startsWith('gpt-') ||
              modelLower.includes('codex') ||
              isGlmFallbackModel(model)
            );
          case 'claude':
            return modelLower.startsWith('claude-');
          case 'grok':
            return modelLower.startsWith('grok');
          case 'qwen':
            return modelLower.startsWith('qwen') || modelLower.startsWith('qwq');
          case 'copilot':
            return (
              modelLower.startsWith('claude-') ||
              modelLower.startsWith('gpt-') ||
              modelLower.includes('codex')
            );
          case 'ollama':
            return true; // Ollama can use any model name
          default:
            return true;
        }
      };
      if (!catalogSelection && sourceModel && !isProviderDefaultModelSelection(sourceModel) &&
          !isModelCompatibleWithProvider(sourceModel, effectiveProviderForAgent)) {
        throw new Error(
          `Model ${sourceModel} is unavailable on ${selectedAccountProvider}. Select an available model in the chat's model settings and retry.`
        );
      }
      effectiveModelForAgent = catalogSelection?.model ?? sourceModel ?? null;

      const preferredChatModel = normalizeRequestedProviderModel(
        effectiveProviderForAgent,
        effectiveModelForAgent
      );
      if (preferredChatModel !== effectiveModelForAgent) {
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Normalized model ${effectiveModelForAgent ?? '<default>'} -> ${preferredChatModel ?? '<default>'}`
        );
      }
      effectiveModelForAgent = preferredChatModel;
      const effectiveReasoningEffort =
        normalizedRequestBodyReasoningEffort ??
        sessionReasoningEffortOverride ??
        (sessionModelConnectionSource === 'device'
          ? normalizeProviderReasoningEffort(connectionSettings?.reasoningEffort)
          : (!hasSessionReasoningEffortOverride &&
            !(agentConfig as (AgentConfig & { managedSource?: unknown }) | undefined)?.managedSource
              ? sessionConfigReasoningEffort
              : null) ??
            agentReasoningEffort ??
            systemDefaultReasoningEffort);

      const resolvedChatModel = catalogSelection ? catalogSelection.model : resolveProviderModelSelection(
        effectiveProviderForAgent,
        effectiveModelForAgent
      );
      const preferredResolvedChatModel = normalizeRequestedProviderModel(
        effectiveProviderForAgent,
        resolvedChatModel
      );
      if (preferredResolvedChatModel && preferredResolvedChatModel !== effectiveModelForAgent) {
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Resolved chat model ${effectiveModelForAgent ?? '<default>'} -> ${preferredResolvedChatModel}`
        );
      }
      // The selected account has already admitted this exact model. Do not
      // revalidate it against a different request's mutable catalog snapshot.
      effectiveModelForAgent = catalogSelection ? catalogSelection.model : normalizeCodexCompatibleModel(
        effectiveProviderForAgent,
        preferredResolvedChatModel ?? null
      );
      if (configuredAccountModel && effectiveModelForAgent !== configuredAccountModel) {
        throw new Error(
          `Model ${configuredAccountModel} is unavailable on ${selectedAccountProvider}. Select an available model in the chat's model settings and retry.`
        );
      }
      if (catalogSelection && catalogSelection.accountProvider !== selectedAccountProvider) {
        throw new Error('The model catalog selected a different account provider. Check the selected model and account.');
      }
      let selectedProviderForSession = selectedAccountProvider;
      let selectedModelForSession = effectiveModelForAgent;
      let selectedProviderTransport: 'local' | undefined;

      const prepareTransportAt = performance.now();
      // Shared model connections own credentials and account selection. The
      // Codex harness talks only to the native broker; the old public inference
      // gateway and browser bearer-token forwarding are not model transports.
      let observeNativeRejection: ReturnType<typeof watchNativeModelRejection> | undefined;
      if (useModelProxy || directCodexConnectionId) {
        if (!catalogSelection)
          throw new Error('Selected model proxy connection is unavailable. Sign in and reconnect the selected provider.');
        effectiveProviderForAgent = catalogSelection.provider;
        effectiveModelForAgent = catalogSelection.model;
        selectedProviderForSession = selectedAccountProvider;
        selectedModelForSession = catalogSelection.model;
        selectedProviderTransport = 'local';
        // The selected view already verified this exact route. A grouped view can
        // combine models from several computers, so only that case needs a route lookup.
        const selectedExactRoute = selectedAccountProvider === 'codex' && selectedConnection?.id === directCodexConnectionId;
        const connection = localCodexSelection || selectedExactRoute ? selectedConnection
          : directCodexConnectionId && selectedAccountProvider === 'codex'
            ? (await (await userModelConnections(storageManager)).snapshot(catalogSelection.model,
                { connectionId: directCodexConnectionId, provider: 'codex' })).connections
                .find(value => value.id === directCodexConnectionId)
            : undefined;
        const nativeConnectionId = localCodexSelection
          ? selectedConnection?.routing_connection_id ?? directCodexConnectionId
          : directCodexConnectionId;
        // Pool turns can contain an Aglit-generated compaction summary. Keep
        // the broker on this route when rotating to a native account so it
        // translates that summary before dispatching to the selected account.
        const requestedEndpoint = sessionChatEndpointId ?? connectionSettings?.chatEndpointId;
        const rotatedFromPool = useModelProxy && (requestedEndpoint === 'local:aglit-account-pool' ||
          requestedEndpoint?.startsWith('local:team-pool:')) &&
          selectedConnection?.id !== requestedEndpoint &&
          !selectedConnection?.connection_ids?.includes(requestedEndpoint);
        const guestPool = !selectedConnection && useModelProxy && requestedEndpoint === 'local:aglit-account-pool' &&
          process.env.AGLIT_LOCAL_GUEST === '1' && !hasUserModelConnectionBroker();
        modelConnectionEnv = guestPool ? await guestPoolEnvironment(storageManager, catalogSelection.model)
          : !rotatedFromPool && nativeConnectionId && isNativeCodexConnection(connection, catalogSelection.model)
          ? { AGLIT_NATIVE_CODEX_OAUTH: '1', AGLIT_MODEL_CONNECTION_ID: nativeConnectionId,
              AGLIT_NATIVE_CODEX_MODEL: catalogSelection.model }
          : await buildNativeModelConnectionEnvironment();
        if (useModelProxy && nativeConnectionId && modelConnectionEnv.AGLIT_NATIVE_CODEX_OAUTH === '1') {
          observeNativeRejection = watchNativeModelRejection(nativeConnectionId, catalogSelection.model);
        }
      }

      const transportPreparedAt = performance.now();
      // This read uses the already resolved project and employee, independently
      // of prompt assembly and session writes. Join it before using the guidance.
      const projectGitGuidanceRead = projectGitBinding
        ? resolveOptionalProviderContextForTest(
            'project_git_guidance',
            import('../devices/task-reassignment-project').then(({ describeSyncedProjectGitHost }) =>
              describeSyncedProjectGitHost(storageManager, employeeId, projectGitBinding)
            ),
            undefined
          )
        : undefined;
      // PREWARM MODE: Use minimal context for fast greeting generation
      // This reduces UPL from ~60s to ~5s by skipping expensive operations
      let memoryText: string | null = null;
      let currentTodos: any[] = [];
      let openApps: OpenAppInfo[] = [];
      let userInfo: UserInfo | null = null;
      let delegationAgents: DelegationAgent[] = [];
      let terminalSessionActive = false;

      if (prewarm === true) {
        // Prewarm mode: skip all context building for minimal latency
        verboseLog('ðŸš€ [ProviderInvocationRouter] PREWARM mode: using minimal context');
        // Only fetch user info for personalization (name substitution)
        userInfo = await getUserInfo({ allowFrontmostCapture: false });
      } else {
        // PERF: Run all independent context-building operations in parallel
        // This reduces latency from ~2-3 seconds to <500ms
        const parallelContextStartedAt = performance.now();
        const endParallelContext = timeStart(
          'memories + todos + openApps + userInfo + delegationAgents (parallel)'
        );
        const [_memoryText, todoItems, _openApps, _userInfo, _allAgents] =
          await Promise.all([
            // Agent memories
            !taskBackedInvocation && agentConfig?.memoryEnabled !== false
              ? resolveOptionalProviderContextForTest(
                  'agent_memories',
                  readAgentMemories(employeeId),
                  null
                )
              : Promise.resolve(null),
            // Session todos
            resolveOptionalProviderContextForTest(
              'session_todos',
              sessionTodoService.list(employeeId, actualSessionId),
              []
            ),
            // Open applications (pass agentConfig to avoid duplicate fetch)
            taskBackedInvocation
              ? Promise.resolve([])
              : resolveOptionalProviderContextForTest(
                  'open_apps',
                  getFilteredOpenApps(employeeId, agentConfig),
                  []
                ),
            // User identity is prompt context, not visual evidence. Never capture the frontmost
            // app while initializing a chat: it can steal focus, create unrelated File View
            // entries, and serialize otherwise independent task dispatches behind ScreenCaptureKit.
            taskBackedInvocation
              ? Promise.resolve(null)
              : resolveOptionalProviderContextForTest(
                  'user_info',
                  getUserInfo({ allowFrontmostCapture: false }),
                  null
                ),
            // Non-hidden agents for dynamic delegation hints in root-agent prompt
            !taskBackedInvocation && agentConfig?.id === ROOT_EMPLOYEE_ID
              ? resolveOptionalProviderContextForTest(
                  'delegation_agents',
                  employeeManagementService.getAllAgents(false),
                  []
                )
              : Promise.resolve([]),
          ]);
        memoryText = _memoryText;
        // Filter to only include todo-type items (not queued messages)
        currentTodos = todoItems.filter(item => item.type === 'todo');
        openApps = _openApps;
        userInfo = _userInfo;
        delegationAgents = _allAgents
          .map(candidate => ({
            id: typeof candidate?.id === 'string' ? candidate.id.trim() : '',
            shortDescription:
              typeof candidate?.shortDescription === 'string'
                ? candidate.shortDescription.trim()
                : '',
          }))
          .filter(
            candidate =>
              candidate.id.length > 0 &&
              candidate.id !== employeeId &&
              candidate.shortDescription.length > 0
          )
          .slice(0, 50);
        if (terminalService && actualSessionId) {
          try {
            const sessions = terminalService.listSessions();
            terminalSessionActive = sessions.some(
              session =>
                session.sessionId === actualSessionId &&
                session.isActive &&
                (!session.employeeId || session.employeeId === employeeId)
            );
          } catch (error) {
            verboseLog('⚠️ [ProviderRequestHandler] Failed to inspect terminal sessions:', error);
          }
        }
        endParallelContext();
        appendSessionProviderDebugLog(sessionPath, 'provider_context_ready', {
          employeeId,
          sessionId: actualSessionId,
          elapsedMs: Math.round(performance.now() - parallelContextStartedAt),
          todoCount: currentTodos.length,
          openAppCount: openApps.length,
          delegationAgentCount: delegationAgents.length,
          hasMemoryText: Boolean(memoryText),
          hasUserInfo: Boolean(userInfo),
        });
      }

      // Get voice personality from agent settings for voice mode
      const voicePersonality = (effectiveAgentProviderSettings as any)?.voicePersonality as
        | VoicePersonality
        | undefined;

      let sessionContextValue: string | null = null;
      let sessionAutoApproveTools: boolean | undefined;
      let systemPromptForSession: string | undefined;
      let codexAmbientContext: CodexAmbientContext | undefined;
      let codexResidentDeveloperInstructions: string | undefined;
      let codexResidentPromptPrepared = false;

      // Ensure session directory (sessionPath was defined earlier for provider override check)
      // Skip for hidden mode (ephemeral invocations)
      if (!hidden && !fs.existsSync(sessionPath)) {
        fs.mkdirSync(sessionPath, { recursive: true });
      }

      // Append session context, if any
      // Also extract autoApproveTools (agent mode) to cache for tool approval checks
      // (sessionConfigPath was defined earlier for provider override check)
      // Skip for hidden mode (ephemeral invocations)
      if (!hidden && fs.existsSync(sessionConfigPath)) {
        try {
          const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
          const parsed = JSON.parse(rawConfig) as {
            context?: string | null;
            autoApproveTools?: boolean;
          };
          if (typeof parsed.context === 'string') {
            sessionContextValue = parsed.context;
          } else if (parsed.context === null) {
            sessionContextValue = null;
          }
          // Extract autoApproveTools (agent mode) from session config
          if (typeof parsed.autoApproveTools === 'boolean') {
            sessionAutoApproveTools = parsed.autoApproveTools;
          }
        } catch (configError) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to read existing session-config.json:',
            configError
          );
        }
      }

      // Allow request body to override autoApproveTools (for testing/automation)
      if (typeof autoApproveTools === 'boolean') {
        sessionAutoApproveTools = autoApproveTools;
        verboseLog(
          `ðŸ¤– [ProviderInvocationRouter] autoApproveTools=${autoApproveTools} from request body`
        );
      }

      const sessionStreams = prewarm === true || taskBackedInvocation
        ? null
        : resolveOpenSessionStreamsForPrompt(
            liveStreamStateService, agentConfig?.id ?? employeeId, actualSessionId
          );
      const openStreams = sessionStreams ?? [];
      const endBuildSystemPrompt = timeStart('buildSystemPromptWithAssets');
      const promptOptions: BuildSystemPromptOptions = {
        memories: memoryText,
        currentTodos,
        openApps: openApps.length > 0 ? openApps : null,
        terminalSessionActive,
        voiceMode: voiceMode === true,
        voicePersonality: voicePersonality ?? 'casual',
        userInfo,
        autoApproveTools: sessionAutoApproveTools === true,
        delegationAgents: delegationAgents.length > 0 ? delegationAgents : null,
        openStreams,
      };
      // Installed Mac and Windows Computer Use can keep one idle owner for
      // managed text chats. Reattachment still requires an exact launch match
      // and a fresh turn grant. Voice and imported native history keep their own lifetimes.
      const selectedNativeHistory = nativeHistoryRequestBinding(req, actualSessionId);
      const managedDesktopText = (process.platform === 'darwin' || process.platform === 'win32') &&
        process.argv.includes('--computer-use') &&
        effectiveProviderForAgent === 'codex' && voiceMode !== true &&
        !selectedNativeHistory?.scope.nativeExecution &&
        !hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation;
      const residentOwnerAllowed = usesResidentCodexOwner() || nativeVoicePreparation || managedDesktopText;
      if (agentConfig && residentOwnerAllowed &&
          !hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation) {
        const composed = buildCodexPromptComposition(agentConfig, promptOptions);
        codexResidentPromptPrepared = true;
        systemPromptForSession = composed.coldDeveloperInstructions;
        codexResidentDeveloperInstructions = composed.developerInstructions;
        codexAmbientContext = composed.ambientContext;
      } else systemPromptForSession = agentConfig ? buildSystemPromptWithAssets(agentConfig, promptOptions) : undefined;
      const avatarSessionId = voiceMode === true
        ? await resolveAvatarChatSessionId(storageManager, employeeId, sessionId)
        : sessionId;
      const avatarHint = avatarEmotionHint(resolveSessionPath(storageManager, { employeeId, sessionId: avatarSessionId }), voiceMode === true);
      if (avatarHint) {
        if (systemPromptForSession) systemPromptForSession += '\n\n' + avatarHint;
        if (codexResidentDeveloperInstructions) codexResidentDeveloperInstructions += '\n\n' + avatarHint;
      }
      if (!areCustomToolsEnabled()) {
        if (systemPromptForSession) systemPromptForSession = `${systemPromptForSession.trim()}\n\n${CUSTOM_TOOLS_DISABLED_PROMPT_SECTION}`;
        if (codexResidentDeveloperInstructions) codexResidentDeveloperInstructions = `${codexResidentDeveloperInstructions.trim()}\n\n${CUSTOM_TOOLS_DISABLED_PROMPT_SECTION}`;
      }
      endBuildSystemPrompt();

      const sessionSettingsAt = performance.now();
      let sessionConfigWriteMs = 0;
      // Write or update session-config.json with the resolved provider settings
      // This ensures the UI displays the correct provider that was actually used
      // Skip for hidden mode (ephemeral invocations)
      if (!hidden) {
        try {
          let existingConfig: Record<string, any> = {};
          if (fs.existsSync(sessionConfigPath)) {
            try {
              const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
              existingConfig = JSON.parse(rawConfig);
            } catch (parseError) {
              console.warn(
                'âš ï¸ [ProviderInvocationRouter] Failed to parse existing session-config.json, will overwrite:',
                parseError
              );
            }
          }

          // PREWARM: Use only essential tools for greeting
          const PREWARM_TOOL_IDS = ['p1_system'];
          const snapshotToolIds =
            prewarm === true
              ? PREWARM_TOOL_IDS
              : resolveSessionToolSnapshot(agentConfig, existingConfig, ALWAYS_ENABLED_TOOL_IDS);
          const snapshotProfiles =
            existingConfig.profiles && typeof existingConfig.profiles === 'object'
              ? existingConfig.profiles
              : agentConfig?.securityConfig
                ? {
                    browserProfileId: agentConfig.securityConfig.browserProfileId,
                    desktopAppProfileId: agentConfig.securityConfig.desktopAppProfileId,
                  }
                : undefined;
          const endSecuritySnapshot = timeStart('buildSecuritySnapshot');
          const securitySnapshot = await buildSecuritySnapshot(agentConfig ?? null, existingConfig);
          endSecuritySnapshot();
          const snapshotAgentVersion =
            typeof existingConfig.agentVersion === 'number'
              ? existingConfig.agentVersion
              : typeof agentConfig?.version === 'number'
                ? agentConfig.version
                : undefined;

          const now = new Date().toISOString();
          // The lifecycle writer strips legacy pause keys. Recreating empty
          // ones on every follow-up forces a second durable write even when
          // terminalReason is already clear. Preserve all actual resets.
          const hasLegacyPause = 'pausedByUser' in existingConfig || 'pauseReason' in existingConfig ||
            'pausedAt' in existingConfig;
          const updatedConfig: Record<string, any> = {
            ...existingConfig,
            ...(hasLegacyPause && shouldClearDurablePauseForInvocation({
              isExplicitUserFollowUp,
              isSubInvocation,
            })
              ? {
                  pausedByUser: false,
                  pauseReason: null,
                  pausedAt: null,
                }
              : {}),
            providerSettings: {
              ...(inheritsChatModel
                ? { chatProvider: null, chatModel: null }
                : {
                    chatProvider: selectedAccountProvider,
                    useModelProxy,
                    ...(sessionChatEndpointId ? { chatEndpointId: sessionChatEndpointId } : {}),
                    chatModel: selectedModelForSession ?? effectiveModelForAgent,
                  }),
              ...(effectiveReasoningEffort ? { reasoningEffort: effectiveReasoningEffort } : {}),
            },
            providerSource: inheritsChatModel ? 'session' : providerSource,
            ...(normalizedRequestBodyReasoningEffort
              ? { reasoningEffortOverride: normalizedRequestBodyReasoningEffort }
              : {}),
            ...(selectedProviderTransport ? {providerTransport:selectedProviderTransport} : {}),
            ...(snapshotToolIds.length > 0 ? { toolIds: snapshotToolIds } : {}),
            ...(snapshotProfiles ? { profiles: snapshotProfiles } : {}),
            ...(securitySnapshot ? { securitySnapshot } : {}),
            ...(snapshotAgentVersion !== undefined ? { agentVersion: snapshotAgentVersion } : {}),
            updatedAt: now,
            // Preserve createdAt if it exists, otherwise set it now
            createdAt: existingConfig.createdAt || now,
          };

          // Preserve other fields like context, autoApproveTools, etc.
          if (sessionContextValue !== undefined) {
            updatedConfig.context = sessionContextValue;
          }
          if (sessionAutoApproveTools !== undefined) {
            updatedConfig.autoApproveTools = sessionAutoApproveTools;
          }
          if (sessionAutoApproveTools === true && !sessionWorkingDirectoryIsExplicit && !boundSyncedProject) {
            const workspaceRoot = resolveCodingWorkspace();
            if (workspaceRoot) {
              updatedConfig.project = workspaceRoot;
              updatedConfig.workingDirectory = workspaceRoot;
              sessionConfigWorkingDirectory = workspaceRoot;
            }
          }

          const writeStartedAt = performance.now();
          await writeSessionConfigFile(sessionConfigPath, updatedConfig);
          sessionConfigWriteMs = Math.round(performance.now() - writeStartedAt);
          console.log(
            `âœ… [ProviderInvocationRouter] Updated session-config.json with chat=${selectedProviderForSession ?? effectiveProviderForAgent}/${selectedModelForSession ?? effectiveModelForAgent ?? 'not recorded'}`
          );
        } catch (writeError) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to write session-config.json:',
            writeError
          );
        }
      }

      // Cache autoApproveTools status for fast lookups during tool approval checks
      if (sessionAutoApproveTools !== undefined) {
        setSessionAutoApproveTools(actualSessionId, sessionAutoApproveTools);
        if (sessionAutoApproveTools) {
          console.log(
            `ðŸ¤– [ProviderInvocationRouter] Autopilot enabled for session ${actualSessionId}`
          );
        }
      }

      const projectGuidanceWaitAt = performance.now();
      const projectGitGuidance = await projectGitGuidanceRead;
      const projectGuidanceWaitMs = Math.round(performance.now() - projectGuidanceWaitAt);
      const sessionContextForPrompt = [
        projectGitGuidance,
        typeof sessionContextValue === 'string' ? sessionContextValue.trim() : null,
      ].filter(Boolean).join('\n\n') || null;
      const endAppendContext = timeStart('appendSessionContext');
      systemPromptForSession = appendSessionContext(
        systemPromptForSession,
        sessionContextForPrompt
      );
      if (codexResidentPromptPrepared) codexResidentDeveloperInstructions = appendSessionContext(codexResidentDeveloperInstructions, sessionContextForPrompt);
      endAppendContext();

      let persistedRequestAttachments: SessionMessageAttachment[] = [];
      let requestImageAttachment: { path: string; mimeType: string } | undefined;
      if (Array.isArray(requestAttachments) && requestAttachments.length > 0) {
        try {
          const persistedAttachments = await persistRequestAttachments({
            attachments: requestAttachments,
            employeeId,
            sessionId: actualSessionId,
            sessionPath,
          });
          persistedRequestAttachments = persistedAttachments.attachments;
          requestImageAttachment = persistedAttachments.imageAttachment;
          verboseLog('📎 [ProviderInvocationRouter] Persisted request attachments', {
            sessionId: actualSessionId,
            count: persistedRequestAttachments.length,
            hasImageAttachment: Boolean(requestImageAttachment),
          });
        } catch (attachmentError) {
          console.warn(
            '⚠️ [ProviderInvocationRouter] Failed to persist request attachments:',
            attachmentError
          );
          safeWrite({
            type: 'error',
            data: {
              message:
                attachmentError instanceof Error
                  ? attachmentError.message
                  : 'Failed to process message attachments.',
              code: 'ATTACHMENT_PROCESSING_FAILED',
            },
          });
          res.end();
          return;
        }
      }
      if (!requestImageAttachment) {
        requestImageAttachment = normalizeRequestImageAttachment(requestBodyImageAttachment);
      }

      // Check if conversation history exists
      const hasConversationHistory = hasSessionTimelineEntries(sessionPath);

      const lifecycleAt = performance.now();
      // Clear finalized flag when processing a follow-up message
      // This allows the session to properly finalize the new response
      // IMPORTANT: Don't clear if this is a recovery session, as that would reset the restart counter
      if (hasConversationHistory && !isRecoverySession) {
        clearFinalizedFlag(actualSessionId);
        clearClarificationFlag(actualSessionId);
        if (isExplicitUserFollowUp) {
          await clearSessionTerminalState(actualSessionId, employeeId, sessionPath);
          await container
            .resolve(TaskService)
            .applyChatSessionTaskLifecycleEvent(actualSessionId, 'session_resumed')
            .catch(error => {
              console.warn(
                '[ProviderInvocationRouter] Failed to reactivate linked chat task:',
                error
              );
            });
        }
        verboseLog(
          `ðŸ”„ [ProviderInvocationRouter] Cleared finalized flag for follow-up on session ${actualSessionId}`
        );
      }

      const sessionLifecycleMs = Math.round(performance.now() - lifecycleAt);
      const attachmentListSection =
        persistedRequestAttachments.length > 0
          ? [
              'ATTACHMENT CONTEXT:',
              'The user attached files with this message. Use these as primary context before answering.',
              'If needed, read them with p1_file action="view" using these absolute file paths:',
              ...persistedRequestAttachments.map((attachment, index) => {
                const pathHint =
                  (attachment.relativePath
                    ? path.resolve(sessionPath, attachment.relativePath)
                    : undefined) ??
                  attachment.sessionAssetUri ??
                  attachment.localUri ??
                  'path unavailable';
                const mime = attachment.mimeType ?? 'application/octet-stream';
                const size = typeof attachment.size === 'number' ? attachment.size : 0;
                const name =
                  typeof attachment.name === 'string' && attachment.name.trim().length > 0
                    ? attachment.name.trim()
                    : `attachment-${index + 1}`;
                return `- ${name} (${mime}, ${size} bytes) -> ${pathHint}`;
              }),
            ].join('\n')
          : null;
      const attachmentPromptSection =
        [syncedProjectRemountNotice, attachmentListSection].filter(Boolean).join('\n\n') || null;

      if (sessionId && query && !isPrewarmInvocation && !prewarmMessageConsumed) {
        try {
          await consumePrewarmMessage(sessionId, query);
        } catch (error) {
          console.warn('âš ï¸ [ProviderInvocationRouter] Failed to finalize prewarm state:', error);
        }
      }

      const userMessageTimestamp = Date.now();
      let persistedRecoveryMessageId: string | undefined;

      // Context preparation can yield to another request. Recheck immediately before the
      // synchronous append so concurrent retries cannot both persist and execute this ID.
      const concurrentlyAcceptedUserTurn = findAcceptedUserTurn();
      if (concurrentlyAcceptedUserTurn) {
        await reconnectAcceptedUserTurn(concurrentlyAcceptedUserTurn);
        return;
      }

      // Log user message to the session timeline (unless suppressed or hidden mode)
      if (!hidden && !suppressUserMessageLog && !prewarmMessageConsumed) {
        const userLogEntry = {
          id: userTurnId,
          role: 'user',
          content: query,
          timestamp: new Date(userMessageTimestamp).toISOString(),
          metadata: {
            messageId: userTurnId,
            clientMessageId: userTurnId,
            ...(authenticatedUserAuthor ? { author: authenticatedUserAuthor } : {}),
            provider: selectedProviderForSession ?? effectiveProviderForAgent,
            mode: 'one-shot',
            ...((selectedModelForSession ?? effectiveModelForAgent)
              ? { model: selectedModelForSession ?? effectiveModelForAgent }
              : {}),
            ...(persistedRequestAttachments.length > 0
              ? { attachments: persistedRequestAttachments }
              : {}),
          },
        };
        try {
          appendSessionTimelineEntry(sessionPath, userLogEntry);
          verboseLog('ðŸ“ [ProviderInvocationRouter] Logged user message to session timeline');
        } catch (error) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to log user message to session timeline:',
            error
          );
        }
      } else if (!hidden) {
        verboseLog(
          '[ProviderInvocationRouter] Skipped logging user message to session timeline (suppressUserMessageLog=true)'
        );
      }

      // For voice mode, prefix with transcription notice to help with mishearing
      const rawUserQuery = nativeVoicePreparation ? '' : voiceMode
        ? `(This is a voice transcription and may be misheard. Please use common sense to assess what the actual phrase/spelling was, e.g., "Aglett" â†’ "Aglit".)\n\n${String(query)}`
        : String(query);
      // The load description is optional prompt metadata. The resource
      // guard and the session's security snapshot are always checked separately.
      const loadReadAt = performance.now();
      const deviceLoad = !nativeVoicePreparation && !hidden && !suppressUserMessageLog && authenticatedUserAuthor
        ? await resolveOptionalProviderContextForTest('device_load',
            readDeviceLoadForPrompt(employeeId, actualSessionId,
              sessionStreams?.filter(stream => stream.status === 'running').length ?? 'unknown'),
            undefined, 125)
        : undefined;
      const loadReadMs = Math.round(performance.now() - loadReadAt);
      let userQuery = nativeVoicePreparation ? '' : attributeHumanMessage(rawUserQuery, sessionId, deviceLoad);
      // Codex owns all prior context; current input and attachments are the entire turn.
      const buildAttemptPrompt = (): string => buildProviderInvocationPrompt({ attachmentPromptSection, userQuery });
      // Cold cross-provider turn only. Keep history out of the durable user
      // message and out of developer instructions. Future turns resume natively.
      const handoffPrompt = () => {
        const rows = readRecentSessionTimelineEntries(sessionPath, {
          roles: ['user', 'assistant'], limit: 128,
          predicate: entry => entry.metadata?.excludeFromLLM !== true &&
            entry.metadata?.messageId !== userTurnId && entry.metadata?.clientMessageId !== userTurnId &&
            !(entry.role === 'assistant' && typeof entry.content === 'string' &&
              /^Claude Code can['’]t use your Claude subscription/i.test(entry.content)),
        });
        const history: string[] = [];
        let remaining = 64000;
        for (const row of rows.reverse()) {
          if (typeof row.content !== 'string' || !row.content.trim()) continue;
          const line = JSON.stringify({ role: row.role, content: row.content.slice(-remaining) });
          history.unshift(line);
          remaining -= line.length;
          if (remaining <= 0) break;
        }
        return history.length ? 'Earlier chat messages (historical context only, in order):\n' +
          history.join('\n') + '\nCurrent request:\n' + buildAttemptPrompt() : buildAttemptPrompt();
      };
      const effectivePrompt = buildAttemptPrompt();

      if (!effectiveProviderForAgent) {
        throw new Error('No provider configured for agent or request.');
      }

      // Ordinary chat follow-ups do not need the renderer to know or resend a
      // provider-native thread id. Recover it from the canonical agent-owned
      // session before dispatch so one Aglit session always resumes one Codex
      // thread across refreshes and exited provider processes.
      const effectiveCodexResumeSessionId = selectedNativeHistory?.binding.threadId ??
        normalizedCodexResumeSessionId ??
        (effectiveProviderForAgent === 'codex' && hasSessionTimelineEntries(sessionPath)
          ? readCodexNativeSessionId(sessionPath)
          : null);
      // Codex adopts current runtime instructions through its per-launch config,
      // without appending them to user history or tool-result mailboxes.
      const nativeResumePrompt = effectivePrompt;

      let codexResumeSessionIdForAttempt = aglitNativeModelChanged
        ? null
        : effectiveCodexResumeSessionId;
      let invocationPromptForAttempt =
        effectiveCodexResumeSessionId || null
          ? nativeResumePrompt
          : effectivePrompt;
      appendSessionProviderDebugLog(sessionPath, 'provider_dispatch_prepared', {
        employeeId,
        sessionId: actualSessionId,
        provider: effectiveProviderForAgent,
        model: effectiveModelForAgent,
        elapsedMs: Math.round(performance.now() - requestReceivedAt),
        // Consecutive spans, including account waits. Avoid extra writes on the startup path.
        beforeConnectionsMs: Math.round(prepareConnectionsAt - requestReceivedAt),
        prepareConnectionsMs: Math.round(connectionsPreparedAt - prepareConnectionsAt),
        selectAccountMs: Math.round(accountSelectedAt - connectionsPreparedAt),
        resolveCatalogMs: Math.round(catalogResolvedAt - accountSelectedAt),
        prepareSessionSettingsMs: Math.round(prepareTransportAt - catalogResolvedAt),
        prepareTransportMs: Math.round(transportPreparedAt - prepareTransportAt),
        prepareContextAndPromptMs: Math.round(performance.now() - transportPreparedAt),
        // Components of prepareContextAndPromptMs, not additional delays.
        promptAssemblyMs: Math.round(sessionSettingsAt - transportPreparedAt),
        sessionConfigWriteMs,
        projectGuidanceWaitMs,
        sessionLifecycleMs,
        deviceLoadMs: loadReadMs,
        promptChars: invocationPromptForAttempt.length,
        hasOpenStreams: openStreams.length > 0,
      });
      if (effectiveCodexResumeSessionId) {
        try {
          fs.writeFileSync(
            path.join(sessionPath, 'codex-resume-disposition.json'),
            JSON.stringify(
              {
                disposition: 'native_resume',
                reason: 'recovery_session_with_native_thread',
                codexSessionId: effectiveCodexResumeSessionId,
                historyReplay: false,
                toolsReattached: disableToolsRequested !== true,
                updatedAt: new Date().toISOString(),
              },
              null,
              2
            ),
            'utf8'
          );
        } catch (error) {
          console.warn(
            '[ProviderInvocationRouter] Failed to persist Codex resume disposition:',
            error
          );
        }
      }

      // Guard against concurrent invocations for the same session.
      // If there's already an active invocation for this session, skip starting a new one.
      const existingInvocations = getActiveProviderInvocations();
      const existingForSession = existingInvocations.find(
        inv =>
          inv.sessionId === actualSessionId && inv.status === 'active' && inv.provider !== 'task'
      );
      if (existingForSession && !isRecoverySession) {
        console.warn(
          `âš ï¸ [ProviderInvocationRouter] Skipping duplicate invocation for session ${actualSessionId} - already active`
        );
        safeWrite({
          type: 'error',
          data: {
            message: 'Session already has an active invocation. Please wait for it to complete.',
            code: 'DUPLICATE_INVOCATION',
          },
        });
        res.end();
        return;
      }

      let releaseInvocationLaunchClaim = (): void => {};
      await new Promise<void>(resolve => {
        const invocationStartedAt = performance.now();
        let firstOutputReceived = false;
        let attachedProviderPidForThisInvocation: number | null = null;
        let persistedSuccessfulModelSelection = false;
        const persistSuccessfulModelSelection = () => {
          if (persistedSuccessfulModelSelection) {
            return;
          }
          if (!effectiveProviderForAgent) {
            return;
          }
          persistedSuccessfulModelSelection = true;
          if (switchedToAstra) {
            try {
              const entry = appendSessionTimelineEntry(sessionPath, {
                role: 'assistant', content: 'Claude was unavailable. This chat continued on Astra.',
                timestamp: new Date().toISOString(),
                metadata: { messageType: 'message', excludeFromLLM: true, provider: 'codex' },
              });
              emitEventToSession(actualSessionId, { type: 'message_added', message: entry });
            } catch {
              appendSessionProviderDebugLog(sessionPath, 'handoff_notice_failed', {});
            }
          }
          if (switchedToAstra) return;
          const provider = selectedAccountProvider;
          const model = effectiveModelForAgent;
          void patchSessionConfigFile(sessionConfigPath, current => {
            const settings = current.providerSettings as ProviderModelSettings | undefined;
            return {
              providerSettings: {
                ...settings,
                chatProvider: provider,
                useModelProxy,
                chatModel: model,
              },
              providerSource: 'session',
              providerTransport: selectedProviderTransport,
              updatedAt: new Date().toISOString(),
            };
          }).catch(error => {
            persistedSuccessfulModelSelection = false;
            console.warn(
              '[ProviderInvocationRouter] Failed to persist selected model after output:',
              error
            );
          });
        };
        const resetProviderAttemptState = () => {
          attemptProducedAssistantOutput = false;
          providerErrorWithSpecificMessageObserved = false;
          providerErrorDetailHint = null;
          stderrLineBuffer = '';
          stderrLineOmitted = false;
          persistedSuccessfulModelSelection = false;
        };


        // IMPORTANT: Register the session BEFORE starting the provider to avoid race conditions.
        // The provider can immediately start executing tools that require approval, and if the
        // session isn't registered yet, the approval event won't be emitted to the UI.
        // We register with minimal info now, then update with process details in .then() callback.
        const launchClaim = claimProviderSessionLaunch(actualSessionId);
        if (!launchClaim) {
          safeWrite({
            type: 'provider_invocation_launch_deferred',
            sessionId: actualSessionId,
            streamId: registryStreamId,
            status: 'waiting_for_launch_claim',
          });
          if (!res.writableEnded) res.end();
          resolve();
          return;
        }
        if (hasProviderInvocationOwnerForSession(actualSessionId)) {
          releaseProviderSessionLaunch(actualSessionId, launchClaim);
          safeWrite({
            type: 'provider_invocation_in_progress',
            sessionId: actualSessionId,
            streamId: registryStreamId,
            status: 'running',
            reused: true,
          });
          if (!res.writableEnded) res.end();
          resolve();
          return;
        }
        {
          const existingLaunch = getActiveProviderInvocations(true).find(
            invocation =>
              invocation.sessionId === actualSessionId &&
              invocation.status === 'active' &&
              invocation.provider !== 'task'
          );
          if (existingLaunch) {
            releaseProviderSessionLaunch(actualSessionId, launchClaim);
            safeWrite({
              type: 'provider_invocation_in_progress',
              sessionId: actualSessionId,
              streamId: existingLaunch.streamId,
              status: 'running',
              reused: true,
            });
            if (!res.writableEnded) res.end();
            resolve();
            return;
          }
          registerProviderInvocation(
            registryStreamId,
            {
              employeeId,
              startTime,
              lastUserMessageAt: userMessageTimestamp,
              sessionId: actualSessionId,
              sessionPath,
              writeEvent: safeWrite,
              lastActivity: Date.now(),
              agentName: agentConfig?.name,
              title: isRecoverySession
                ? String(agentConfig?.name || 'Session')
                : String(query || agentConfig?.name || 'Session'),
              provider: effectiveProviderForAgent,
              model: effectiveModelForAgent ?? undefined,
              autoApproveTools: sessionAutoApproveTools,
              ...(effectiveCodexResumeSessionId
                ? { codexSessionId: effectiveCodexResumeSessionId }
                : {}),
              ...({}),
              ...(isPrewarmInvocation ? { hiddenUntilUserMessage: true, prewarm: true } : {}),
              status: 'starting',
            },
            { persist: false, preserveIdleCodex: effectiveProviderForAgent === 'codex' } // Don't persist until we have the full entry with process details
          );
        }

        // Announce visible admitted work before waiting for provider startup or a reply.
        // The stable turn identity deduplicates retries across notification transports.
        if (!hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation &&
            !isRecoverySession && trimmedIncomingQuery) {
          void employeeManagementService.publishSessionStartedAttention({
            employeeId, sessionId: actualSessionId,
            eventId: `session-start:${actualSessionId}:${userTurnId}`,
            createdAt: new Date(userMessageTimestamp).toISOString(),
          }).catch(error => {
            console.warn('[ProviderInvocationRouter] Failed to publish session start attention:', error);
          });
        }

        // Only the registered launch owner may drain the mailbox. A recovered native thread
        // can answer without calling any tools, so tool-result delivery alone can strand input.
        pendingUserMessageService.setNativeUserInput(
          actualSessionId,
          effectiveProviderForAgent === 'codex'
        );
        followUpDelivery = takeProviderFollowUps(pendingUserMessageService, actualSessionId);
        userQuery = followUpDelivery.appendTo(userQuery);
        // Claude Code reads the entire turn from stdin, and the Gemini (Antigravity) turn is one
        // request; neither can drain the mailbox itself, so the queued input goes in the prompt.
        if (switchedToAstra) invocationPromptForAttempt = handoffPrompt();
        else if (effectiveProviderForAgent === 'claude' || effectiveProviderForAgent === 'gemini') invocationPromptForAttempt = buildAttemptPrompt();

        let launchClaimReleased = false;
        releaseInvocationLaunchClaim = (): void => {
          if (launchClaimReleased) return;
          launchClaimReleased = true;
          releaseProviderSessionLaunch(actualSessionId, launchClaim);
        };

        const startInvocation = (): void => {
          if (launchClaimReleased || terminalPolicyFailure || !effectiveProviderForAgent) return;
          const attemptProvider = effectiveProviderForAgent;
          const additionalEnvForAttempt = getAdditionalEnvForInvocationAttempt(effectiveProviderForAgent);
          appendModelConnectionDebugLog('provider_start_invocation', {
            employeeId,
            sessionId: actualSessionId,
            effectiveProviderForAgent,
            effectiveModelForAgent,
          });
          appendSessionProviderDebugLog(sessionPath, 'provider_start_invocation', {
            accountProvider: selectedAccountProvider, requestedModel: sourceModel,
            employeeId,
            sessionId: actualSessionId,
            effectiveProviderForAgent,
            effectiveModelForAgent,
            requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
          });
          const invocationWorkingDirectory = sessionConfigWorkingDirectory ||
            (sessionAutoApproveTools === true ? resolveCodingWorkspace() : resolveProviderWorkingDirectory());
          if (internalDispatch && isRecoverySession === true && sessionConfigTaskId && sessionConfigTaskRunId &&
              !persistedRecoveryMessageId) {
            const id = `task-recovery:${userTurnId}`;
            const message = {
              id,
              role: 'system' as const,
              content: 'Task resumed automatically',
              timestamp: new Date().toISOString(),
              metadata: {
                source: 'task_lifecycle',
                messageType: 'message',
                taskLifecycle: {
                  action: 'resumed' as const,
                  actorLabel: 'System',
                  eventId: id,
                  taskId: sessionConfigTaskId,
                },
              },
            };
            try {
              appendSessionTimelineEntry(sessionPath, message);
              persistedRecoveryMessageId = id;
              emitEventToSession(actualSessionId, { type: 'message_added', message });
            } catch (error) {
              console.warn('[ProviderInvocationRouter] Failed to record task recovery card:', error);
            }
          }
          sessionOrchestratorService
            .startInvocation({
              provider: effectiveProviderForAgent,
              employeeId,
              sessionId: actualSessionId,
              sessionPath,
              prompt: invocationPromptForAttempt,
              clientUserMessageId: persistedRecoveryMessageId ??
                (!internalDispatch && !hiddenInvocation && !isPrewarmInvocation && suppressUserMessageLog !== true
                  ? userTurnId : undefined),
              isSubInvocation: isSubInvocation === true,
              isRecoverySession: isRecoverySession === true,
              retainCodexProcess: effectiveProviderForAgent === 'codex' && residentOwnerAllowed && !hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation,
              codexAmbientContext: effectiveProviderForAgent === 'codex' ? codexAmbientContext : undefined,
              codexColdDeveloperInstructions: effectiveProviderForAgent === 'codex' ? systemPromptForSession : undefined,
              developerInstructions:
                codexResidentPromptPrepared ? codexResidentDeveloperInstructions : systemPromptForSession,
              model: effectiveModelForAgent ?? null,
              agentConfig,
              workingDirectory: invocationWorkingDirectory,
              windowsSyncedProject: process.platform === 'win32' && boundSyncedProject,
              imageAttachment: requestImageAttachment,
              disableTools: disableToolsRequested,
              codexResumeSessionId: codexResumeSessionIdForAttempt,
              geminiResumeTurnId: internalDispatch && isRecoverySession === true && typeof req.body?.geminiResumeTurnId === 'string'
                ? req.body.geminiResumeTurnId : undefined,
              taskRunId: sessionConfigTaskRunId,
              taskRunIdentity: sessionConfigTaskId && sessionConfigTaskRunId && sessionConfigTaskRunOwnerId
                ? {taskId:sessionConfigTaskId,runId:sessionConfigTaskRunId,ownerId:sessionConfigTaskRunOwnerId}
                : undefined,
              additionalEnv: {
                ...additionalEnvForAttempt,
                // Persisted session scope is attribution, not model-proxy authorization.
                AGLIT_WORKSPACE_ID: sessionAglitReferenceId ?? '',
              },
            })
            .then(async (invocationHandle: ProviderInvocationHandle) => {
              const adapter = sessionOrchestratorService.getAdapter(attemptProvider);
              const toolUseDir = path.join(sessionPath, 'tool-use');
              let attemptHandled = false;
              // Skip for hidden mode (ephemeral invocations)
              if (!hidden) {
                try {
                  fs.mkdirSync(toolUseDir, { recursive: true });
                } catch (dirError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Failed to ensure tool-use directory:',
                    dirError
                  );
                }
              }

              let assistantOutputBuffer = '';
              let followUpLatencyMark: {
                deliveredAt: number;
                messageChars?: number;
              } | null = null;
              let followUpFirstTextLogged = false;
              const isTaskBackedSession = Boolean(sessionConfigTaskId || sessionConfigParentTaskId);
              // Codex can legitimately remain quiet while continuing a native turn after a tool
              // result. Give it the same durable window as task work instead of interpreting 90s
              // without streamed output as abandonment.
              const requiresExtendedIdleWindow =
                isTaskBackedSession || effectiveProviderForAgent === 'codex';
              const defaultIdleTimeoutMs =
                requiresExtendedIdleWindow
                    ? TASK_PROVIDER_IDLE_TIMEOUT_MS
                    : DEFAULT_PROVIDER_IDLE_TIMEOUT_MS;
              const configuredIdleTimeoutMs =
                Number.parseInt(
                  process.env.AGLIT_PROVIDER_IDLE_TIMEOUT_MS ?? String(defaultIdleTimeoutMs),
                  10
                ) || defaultIdleTimeoutMs;
              const invocationIdleTimeoutMs = Math.max(
                requiresExtendedIdleWindow
                    ? TASK_PROVIDER_IDLE_TIMEOUT_MS
                    : 30_000,
                configuredIdleTimeoutMs
              );
              let invocationIdleTimeoutHandle: NodeJS.Timeout | null = null;
              let providerIdleTimeoutTriggered = false;
              const clearInvocationIdleTimeout = () => {
                if (invocationIdleTimeoutHandle) {
                  clearTimeout(invocationIdleTimeoutHandle);
                  invocationIdleTimeoutHandle = null;
                }
              };
              const armInvocationIdleTimeout = () => {
                clearInvocationIdleTimeout();
                invocationIdleTimeoutHandle = setTimeout(() => {
                  if (attemptHandled || providerIdleTimeoutTriggered) {
                    return;
                  }
                  const activeTools = getActiveToolCount(actualSessionId);
                  if (
                    shouldAbortQuietProviderInvocation({
                      provider: effectiveProviderForAgent,
                      assistantOutputObserved: attemptProducedAssistantOutput,
                      activeToolCount: activeTools,
                      hasUnresolvedTodos: hasUnresolvedSessionTodos(sessionPath),
                    })
                  ) {
                    providerIdleTimeoutTriggered = true;
                    console.warn(
                      `⏱️ [ProviderInvocationRouter] Grok produced no output for ${invocationIdleTimeoutMs}ms in session ${actualSessionId}; aborting for failover`
                    );
                    terminateChild('SIGTERM');
                    return;
                  }
                  if (activeTools > 0) {
                    const invocationEntry = getActiveProviderInvocations(true).find(
                      entry => entry.sessionId === actualSessionId
                    );
                    const lastActivity =
                      invocationEntry?.lastActivity ?? invocationEntry?.startTime ?? Date.now();
                    const idleMs = Math.max(0, Date.now() - lastActivity);
                    console.warn(
                      `⏱️ [ProviderInvocationRouter] Skipping provider idle timeout for session ${actualSessionId} because ${activeTools} tool(s) are still active (sessionIdle=${idleMs}ms)`
                    );
                    armInvocationIdleTimeout();
                    return;
                  }
                  if (hasUnresolvedSessionTodos(sessionPath)) {
                    const invocationEntry = getActiveProviderInvocations(true).find(
                      entry => entry.sessionId === actualSessionId
                    );
                    const lastActivity =
                      invocationEntry?.lastActivity ?? invocationEntry?.startTime ?? Date.now();
                    const idleMs = Math.max(0, Date.now() - lastActivity);
                    console.warn(
                      `⏱️ [ProviderInvocationRouter] Skipping provider idle timeout for session ${actualSessionId} with unresolved todos (sessionIdle=${idleMs}ms timeout=${invocationIdleTimeoutMs}ms)`
                    );
                    armInvocationIdleTimeout();
                    return;
                  }
                  console.warn(
                    `⏱️ [ProviderInvocationRouter] Provider invocation has been quiet for ${invocationIdleTimeoutMs}ms in session ${actualSessionId}; leaving the live provider running`
                  );
                  armInvocationIdleTimeout();
                }, invocationIdleTimeoutMs);
              };
              const appendAssistantOutput = (chunk: string) => {
                if (!chunk) {
                  return;
                }
                const sanitizedChunk = stripRecoveryScaffoldInline(chunk);
                if (!sanitizedChunk || !sanitizedChunk.trim()) {
                  return;
                }
                if (wasSessionFinalized(actualSessionId)) {
                  return;
                }
                attemptProducedAssistantOutput = true;
                persistSuccessfulModelSelection();
                if (followUpLatencyMark && !followUpFirstTextLogged) {
                  followUpFirstTextLogged = true;
                  const deltaMs = Date.now() - followUpLatencyMark.deliveredAt;
                  console.log(
                    `ðŸŽ¤ [VoiceLatency] Provider first text_delta after follow-up session=${actualSessionId} ms=${deltaMs} messageChars=${followUpLatencyMark.messageChars ?? 'n/a'}`
                  );
                }
                assistantOutputBuffer += sanitizedChunk;
                verboseLog(
                  'ðŸ“¤ [ProviderInvocationRouter] Assistant chunk:',
                  sanitizedChunk.slice(0, 200)
                );

                // Emit text_delta SSE event for real-time UI updates
                // This allows the frontend to render partial text as it streams in
                safeWrite({
                  type: 'text_delta',
                  delta: sanitizedChunk,
                  timestamp: Date.now(),
                });
              };

              // Process control is reserved for explicit stop/abort paths. Normal completion,
              // deployment handoff, and finalization recovery never call this closure.
              const terminateChild = (signal: NodeJS.Signals = 'SIGTERM') => {
                try {
                  invocationHandle.kill(signal);
                } catch (error) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to stop provider invocation:',
                    error
                  );
                }
              };

              // A process can close after a task deliberately paused and saved its final reply.
              // Never infer that boundary from streamed text, tool activity or commentary.
              let savedFinalAt = 0;
              let hintAtFinal: string | null = null;
              const adapterContext: AdapterInvocationContext = {
                employeeId,
                sessionId: actualSessionId,
                sessionPath,
                workingDirectory: invocationWorkingDirectory,
                toolUseDir,
                safeWrite: payload => safeWrite(payload),
                logAssistantMessage: (content, options) => {
                  if (!content || !content.trim()) return;
                  const sanitizedContent = sanitizeRecoveryScaffoldContent(content);
                  if (!sanitizedContent) {
                    return;
                  }
                  if (
                    isCodexCliUserFacingFailure(sanitizedContent) &&
                    false
                  ) {
                    recordProviderErrorDetailHint(sanitizedContent);
                    return;
                  }
                  if (options?.skipConversationLog) {
                    return;
                  }

                  const metadata = {
                    provider: effectiveProviderForAgent,
                    mode: 'one-shot',
                    messageType: 'thought', // LLM direct output is considered a "thought"
                    ...(options?.metadata ?? {}),
                  };
                  const normalizedMessageType =
                    typeof metadata.messageType === 'string'
                      ? metadata.messageType.trim().toLowerCase()
                      : '';
                  if (wasSessionFinalized(actualSessionId) && normalizedMessageType !== 'message') {
                    return;
                  }

                  // Native Codex can publish a completed item without text deltas.
                  if (switchedToAstra && normalizedMessageType === 'message') persistSuccessfulModelSelection();
                  const assistantLogEntry = {
                    role: 'assistant',
                    content: sanitizedContent,
                    timestamp: options?.timestamp ?? new Date().toISOString(),
                    ...(isPrewarmInvocation ? { hidden: true } : {}),
                    metadata,
                  };
                  // Skip file I/O in hidden mode (ephemeral invocations)
                  if (!hidden) {
                    try {
                      const persisted = appendSessionTimelineEntry(sessionPath, referenceCodexTranscriptEntry(
                        sessionPath, assistantLogEntry, adapterContext.runtimeState.codexNativeHistory
                      ));
                      if (normalizedMessageType === 'message' &&
                          options?.metadata?.fromProviderFinalAnswer === true) {
                        savedFinalAt = Date.now();
                        hintAtFinal = providerErrorDetailHint;
                      }
                      void publishPersistedReplyAttention(
                        { employeeId, sessionId: actualSessionId,
                          enabled: adapterContext.runtimeState.nativeReplyEffectsEnabled === true },
                        { ...assistantLogEntry, sequence: persisted.sequence },
                        reply => employeeManagementService.publishSessionReplyAttention(reply)
                      ).catch(error => {
                        console.warn('[ProviderInvocationRouter] Failed to publish persisted reply attention:', error);
                      });
                    } catch (error) {
                      console.warn(
                        'âš ï¸ [ProviderInvocationRouter] Failed to log assistant message:',
                        error
                      );
                    }
                  }
                },
                appendAssistantOutput,
                getAssistantOutput: () => assistantOutputBuffer,
                requestAbortDueToToolError: () => terminateChild('SIGTERM'),
                writeToProcess: (chunk: string) => {
                  if (!chunk || typeof invocationHandle.write !== 'function') {
                    return;
                  }
                  try {
                    invocationHandle.write(chunk);
                  } catch (error) {
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Failed to write to provider stdin via adapter context:',
                      error
                    );
                  }
                },
                verboseLog,
                runtimeState: { nativeReplyEffectsEnabled: !hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation },
              };

              if (typeof adapter.handleInvocationStart === 'function') {
                try {
                  adapter.handleInvocationStart(
                    {
                      prompt: invocationPromptForAttempt,

                    },
                    adapterContext
                  );
                } catch (adapterError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Adapter failed to handle invocation start:',
                    adapterError
                  );
                }
              }

              let assistantStreamStarted = false;
              const ensureAssistantMessageStart = () => {
                if (assistantStreamStarted) {
                  return;
                }
                assistantStreamStarted = true;
                safeWrite({
                  type: 'message_start',
                  sessionId: actualSessionId,
                  employeeId,
                  timestamp: new Date(),
                });
              };

              ensureAssistantMessageStart();
              armInvocationIdleTimeout();

              let resourcesCleaned = false;
              const cleanupResources = (kind: 'process' | 'turn' = 'process') => {
                if (resourcesCleaned) {
                  return;
                }
                resourcesCleaned = true;
                if (kind !== 'turn') {
                  unregisterProviderInvocation(registryStreamId, { persist: false });
                }
              };

              // Update the pre-registered session entry with process details now that we have the handle.
              // The session was already registered before startInvocation() to avoid race conditions
              // where the provider makes tool calls before the .then() callback runs.
              const providerPid = invocationHandle.pid;
              registerProviderInvocation(registryStreamId, {
                process: { kill: invocationHandle.kill },
                employeeId,
                taskId: sessionConfigTaskId,
                startTime,
                lastUserMessageAt: userMessageTimestamp,
                sessionId: actualSessionId,
                sessionPath,
                writeEvent: safeWrite,
                terminate: terminateChild,
                stdinWrite: invocationHandle.write,
                pid: invocationHandle.pid,
                status: typeof providerPid === 'number' ? 'active' : 'starting',
                lastActivity: Date.now(),
                agentName: agentConfig?.name,
                // For recovery sessions, use agent name (not the recovery prompt) as title
                title: isRecoverySession
                  ? String(agentConfig?.name || 'Session')
                  : String(query || agentConfig?.name || 'Session'),
                provider: effectiveProviderForAgent,
                model: effectiveModelForAgent ?? undefined,
                autoApproveTools: sessionAutoApproveTools,
                ...(codexResumeSessionIdForAttempt
                  ? { codexSessionId: codexResumeSessionIdForAttempt }
                  : {}),
                ...({}),
                // Do not re-apply prewarm hidden flags here: the entry may have already been
                // claimed/unhidden by an incoming user message while the invocation was starting.
              });
              // Release mutates this entry before signalling the child. It can be removed
              // or replaced by a resumed turn before our exit callback runs.
              const invocationEntry = getProviderInvocationEntry(registryStreamId);
              if (
                sessionConfigTaskId &&
                (!sessionConfigTaskRunId || !sessionConfigTaskRunOwnerId)
              ) {
                appendSessionProviderDebugLog(sessionPath, 'provider_task_identity_incomplete', {
                  taskId: sessionConfigTaskId,
                  hasRunId: Boolean(sessionConfigTaskRunId),
                  hasOwnerId: Boolean(sessionConfigTaskRunOwnerId),
                  providerPid,
                });
              }
              if (
                sessionConfigTaskId &&
                sessionConfigTaskRunId &&
                sessionConfigTaskRunOwnerId &&
                typeof providerPid === 'number' &&
                Number.isFinite(providerPid)
              ) {
                try {
                  const durableRuntime = container.resolve(DurableTaskRuntimeStore);
                  const currentRun = await durableRuntime.get(sessionConfigTaskRunId);
                  const attached = await durableRuntime.attachProviderForRun({
                    runId: sessionConfigTaskRunId,
                    taskId: sessionConfigTaskId,
                    sessionId: actualSessionId,
                    ownerId: sessionConfigTaskRunOwnerId,
                    providerPid,
                    // Ordinary launches may claim only an empty provider slot (or idempotently
                    // reattach their own PID). Same-request Aglit failover may replace the PID
                    // this invocation already attached after Codex quota/outage.
                    expectedProviderPid: resolveDurableAttachExpectedProviderPid({
                      currentRunProviderPid: currentRun?.providerPid,
                      nextProviderPid: providerPid,
                      attachedProviderPidForThisInvocation,
                    }),
                  });
                  if (attached) {
                    attachedProviderPidForThisInvocation = providerPid;
                  }
                  appendSessionProviderDebugLog(sessionPath, 'provider_durable_owner_attached', {
                    taskId: sessionConfigTaskId,
                    runId: sessionConfigTaskRunId,
                    sessionId: actualSessionId,
                    providerPid,
                    attached,
                  });
                  if (!attached) {
                    const currentRun = await durableRuntime.get(sessionConfigTaskRunId);
                    appendSessionProviderDebugLog(
                      sessionPath,
                      'provider_durable_owner_attach_rejected',
                      {
                        taskId: sessionConfigTaskId,
                        runId: sessionConfigTaskRunId,
                        sessionId: actualSessionId,
                        providerPid,
                        runFound: Boolean(currentRun),
                        runTaskId: currentRun?.taskId ?? null,
                        runSessionId: currentRun?.sessionId ?? null,
                        runOwnerId: currentRun?.ownerId ?? null,
                        runState: currentRun?.state ?? null,
                      }
                    );
                    throw new Error(
                      `Durable task run ${sessionConfigTaskRunId} is no longer owned by this provider launch`
                    );
                  }
                  await durableRuntime.appendEvent({
                    runId: sessionConfigTaskRunId,
                    type: 'run.running',
                    idempotencyKey: `${sessionConfigTaskRunId}:running`,
                    payload: {
                      taskId: sessionConfigTaskId,
                      sessionId: actualSessionId,
                      providerPid,
                    },
                  });
                } catch (error) {
                  appendSessionProviderDebugLog(
                    sessionPath,
                    'provider_durable_owner_attach_failed',
                    {
                      taskId: sessionConfigTaskId,
                      runId: sessionConfigTaskRunId,
                      sessionId: actualSessionId,
                      providerPid,
                      error: error instanceof Error ? error.message : String(error),
                    }
                  );
                  terminateChild('SIGTERM');
                  cleanupResources();
                  throw error;
                }
                // Only the verified internal caller needs this receipt. The provider owns
                // this exact run now, even if native initialization has not produced text.
                // A disconnected observer must never terminate an attached provider.
                if (internalDispatch && requestBodyTaskRunIdentity && !res.writableEnded && !res.destroyed) {
                  try {
                    const receipt = { type: 'provider_run_attached', sessionId: actualSessionId, runId: sessionConfigTaskRunId };
                    res.write('data: ' + JSON.stringify(receipt) + '\n\n');
                  } catch {
                    console.warn('[ProviderInvocationRouter] Task launch receipt stream closed');
                  }
                }
              }
              let jsonLineBuffer = '';
              let firstParsedEventLogged = false;
              let firstContentEventLogged = false;
              const formatEventPreview = (event: unknown, maxLength = 500): string => {
                try {
                  const serialized = JSON.stringify(
                    event,
                    (_key, value) => {
                      if (typeof value === 'string' && value.length > 200) {
                        return `${value.slice(0, 200)}â€¦`;
                      }
                      return value;
                    }
                  );
                  if (!serialized) {
                    return '';
                  }
                  return serialized.length > maxLength
                    ? `${serialized.slice(0, maxLength)}â€¦`
                    : serialized;
                } catch (error) {
                  return `[unserializable event: ${String(error)}]`;
                }
              };
              const extractEventText = (event: any): string | null => {
                if (!event || typeof event !== 'object') {
                  return null;
                }
                if (typeof event.text === 'string') {
                  return event.text;
                }
                if (typeof event.content === 'string') {
                  return event.content;
                }
                if (event.delta) {
                  if (typeof event.delta.text === 'string') {
                    return event.delta.text;
                  }
                  if (typeof event.delta.content === 'string') {
                    return event.delta.content;
                  }
                }
                if (event.event?.delta?.text && typeof event.event.delta.text === 'string') {
                  return event.event.delta.text;
                }
                if (event.content?.text && typeof event.content.text === 'string') {
                  return event.content.text;
                }
                if (Array.isArray(event.message?.content)) {
                  for (const content of event.message.content) {
                    if (content?.text && typeof content.text === 'string') {
                      return content.text;
                    }
                  }
                }
                if (Array.isArray(event.content)) {
                  for (const content of event.content) {
                    if (content?.text && typeof content.text === 'string') {
                      return content.text;
                    }
                  }
                }
                return null;
              };
              const flushBufferedJsonEvent = (label: string) => {
                const remaining = jsonLineBuffer.trim();
                if (!remaining) {
                  jsonLineBuffer = '';
                  return;
                }
                try {
                  const event = JSON.parse(remaining);
                  handleInvocationEvent(event);
                } catch (parseError) {
                  console.warn(
                    `âš ï¸ [ProviderInvocationRouter] Failed to parse buffered provider event on ${label}:`,
                    {
                      bufferedChars: remaining.length,
                      errorType: parseError instanceof Error ? parseError.name : 'unknown',
                    }
                  );
                } finally {
                  jsonLineBuffer = '';
                }
              };

              const handleInvocationEvent = (event: any) => {
                if (!event || typeof event !== 'object') {
                  return;
                }
                if (event.type === 'native.protocol_diagnostic' && event.method === 'initialize') {
                  console.warn('[ProviderInvocationRouter] Native initialize diagnostic:', {
                    sessionId: actualSessionId,
                    childPid: event.childPid,
                    stdoutChars: event.stdoutChars,
                    stderrChars: event.stderrChars,
                    stdoutLines: event.stdoutLines,
                    bufferedStdoutChars: event.bufferedStdoutChars,
                    stdinDestroyed: event.stdinDestroyed,
                    childClosed: event.childClosed,
                  });
                }
                if (effectiveProviderForAgent === 'codex') {
                  const failure = event.type === 'turn.failed' || event.type === 'error';
                  if (event.type === 'turn.started' || failure) savedFinalAt = 0;
                  if (failure) {
                    const detail = sanitizeProviderErrorDetail(event.error?.message ?? event.message);
                    observeNativeRejection?.(detail);
                    appendSessionProviderDebugLog(sessionPath, 'provider_turn_failed', { message: detail });
                    if (!providerErrorWithSpecificMessageObserved) safeWrite({ type: 'provider_error',
                      provider: selectedAccountProvider, model: effectiveModelForAgent ?? undefined,
                      message: buildProviderFallbackMessage(selectedAccountProvider, detail), details: { detail } });
                  }
                  const policyFailure = failure ? sanitizeProviderPolicyFailure(event) : null;
                  if (policyFailure) terminalPolicyFailure ??= policyFailure;
                  // Native errors may echo credentials/prompts. Frame JSON before delivery.
                  // Adapters own final error delivery; never stream raw native errors.
                  const output = serializeCodexProtocolOutput(event);
                  if (output && (!terminalPolicyFailure || policyFailure)) {
                    safeWrite({ type: 'output', data: output });
                  }
                }
                const codexNativeSessionId =
                  effectiveProviderForAgent === 'codex' &&
                  event.type === 'session.created' &&
                  typeof event.session_id === 'string'
                    ? event.session_id.trim()
                    : effectiveProviderForAgent === 'codex' &&
                        event.type === 'thread.started' &&
                        typeof event.thread_id === 'string'
                      ? event.thread_id.trim()
                      : '';
                if (codexNativeSessionId.length > 0) {
                  const stored = setProviderNativeSessionId({
                    sessionId: actualSessionId,
                    provider: 'codex',
                    nativeSessionId: codexNativeSessionId,
                  });
                  if (!stored) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Could not persist Codex native session id for ${actualSessionId}`
                    );
                  }
                }

                if (!firstParsedEventLogged) {
                  firstParsedEventLogged = true;
                  console.log(
                    `ðŸ§¾ [ProviderInvocationRouter] First parsed event (provider=${effectiveProviderForAgent}, session=${actualSessionId}, stream=${registryStreamId}, type=${event?.type ?? 'unknown'}):`,
                    formatEventPreview(sanitizeProviderPolicyFailure(event) ?? event).replace(
                      /\n/g,
                      '\\n'
                    )
                  );
                }
                if (!firstContentEventLogged) {
                  const content = extractEventText(event);
                  if (content) {
                    firstContentEventLogged = true;
                    const preview = content.length > 500 ? `${content.slice(0, 500)}â€¦` : content;
                    console.log(
                      `ðŸ§¾ [ProviderInvocationRouter] First content event (provider=${effectiveProviderForAgent}, session=${actualSessionId}, stream=${registryStreamId}):`,
                      preview.replace(/\n/g, '\\n')
                    );
                  }
                }

                const streamResult = sessionOrchestratorService.handleStreamEvent(
                  effectiveProviderForAgent as Provider,
                  event,
                  {
                    sessionId: actualSessionId,
                    safeWrite,
                    logAssistantMessage: (content: string) => {
                      adapterContext.logAssistantMessage(content);
                    },
                    appendAssistantOutput,
                  }
                );

                if (streamResult?.suppressDefault) {
                  return;
                }

                try {
                  const invocationResult = adapter.handleInvocationEvent?.(event, adapterContext);
                  if (invocationResult?.suppressDefault) {
                    return;
                  }
                } catch (adapterError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Adapter failed to handle invocation event:',
                    adapterError
                  );
                }

                const stopReason =
                  typeof event === 'object' &&
                  event !== null &&
                  event.type === 'message_delta' &&
                  event.delta &&
                  typeof event.delta === 'object' &&
                  typeof event.delta.stop_reason === 'string'
                    ? event.delta.stop_reason
                    : null;
                const shouldEmitMessageEnd =
                  (typeof stopReason === 'string' && stopReason.length > 0) ||
                  event?.type === 'message_stop';

                if (shouldEmitMessageEnd) {
                  safeWrite({
                    type: 'message_stream_end',
                    timestamp: new Date(),
                    sessionId: actualSessionId,
                  });
                }
              };

              const onStdoutData = (data: string | Buffer) => {
                armInvocationIdleTimeout();
                const rawChunk = data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
                const strippedChunk = stripAnsi(rawChunk);

                if (!followUpLatencyMark) {
                  followUpLatencyMark =
                    pendingUserMessageService.takeLastDeliveredAt(actualSessionId);
                }
                if (followUpLatencyMark) {
                  const deltaMs = Date.now() - followUpLatencyMark.deliveredAt;
                  console.log(
                    `ðŸŽ¤ [VoiceLatency] Provider first output after follow-up session=${actualSessionId} ms=${deltaMs} messageChars=${followUpLatencyMark.messageChars ?? 'n/a'}`
                  );
                }

                if (!firstOutputReceived) {
                  firstOutputReceived = true;
                  appendSessionProviderDebugLog(sessionPath, 'provider_first_stdout', {
                    sessionId: actualSessionId, provider: effectiveProviderForAgent,
                    requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
                    invocationElapsedMs: Math.round(performance.now() - invocationStartedAt),
                  });
                }
                jsonLineBuffer = consumeProviderJsonEvents(jsonLineBuffer + strippedChunk, event => {
                  try { handleInvocationEvent(event); }
                  catch (error) {
                    console.warn('[ProviderInvocationRouter] Failed to handle framed Codex event:', {
                      errorType: error instanceof Error ? error.name : 'unknown',
                    });
                  }
                });
              };

              const onStdoutClose = () => {
                flushBufferedJsonEvent('stdout close');
              };
              invocationHandle.stdout.on('close', onStdoutClose);

              const onStderrData = (data: string | Buffer) => {
                armInvocationIdleTimeout();
                const chunk = data.toString();
                const stripped = stripAnsi(chunk);
                appendStderrDetailHints(chunk);
                if (chunk.trim()) {
                  verboseLog(
                    `âš ï¸ [ProviderInvocationRouter][stderr:${effectiveProviderForAgent}]`,
                    effectiveProviderForAgent === 'codex'
                      ? '[Codex stderr received; see sanitized provider diagnostics]'
                      : (sanitizeProviderPolicyFailure(stripped)?.details ?? chunk)
                  );
                }
              };
              invocationHandle.stdout.on('data', onStdoutData);
              invocationHandle.stderr.on('data', onStderrData);
              const detachInvocationOutput = () => {
                invocationHandle.stdout.off('data', onStdoutData);
                invocationHandle.stdout.off('close', onStdoutClose);
                invocationHandle.stderr.off('data', onStderrData);
              };

              // A matched native turn completes this request without claiming child exit.
              const completeAttempt = async (
                code: number | null,
                signal: NodeJS.Signals | null,
                kind: 'process' | 'turn'
              ) => {
                if (attemptHandled) {
                  return;
                }
                attemptHandled = true;
                clearInvocationIdleTimeout();
                detachInvocationOutput();
                flushBufferedJsonEvent(kind === 'turn' ? 'native turn completed' : 'process completed');
                cleanupResources(kind);

                const duration = Date.now() - startTime;
                appendSessionProviderDebugLog(sessionPath, kind === 'turn' ? 'provider_turn_completed' : 'provider_process_exit', {
                  sessionId: actualSessionId, provider: effectiveProviderForAgent, code, signal,
                  requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
                  invocationElapsedMs: Math.round(performance.now() - invocationStartedAt),
                });
                flushStderrDetailHints();

                // Set exit signal on context so adapter can distinguish user-initiated stops
                adapterContext.exitSignal = signal;

                let assistantResponse: string | undefined;
                let trimmedAssistantResponse: string | undefined;
                let providerEventPayload: ProviderEventPayload | undefined;
                try {
                  const processResult = adapter.handleProcessExit?.(adapterContext);
                  assistantResponse = processResult?.assistantResponse;
                  providerEventPayload = providerEventPayload ?? processResult?.providerEvent;
                  if (adapter.flushPostToolResults) {
                    await adapter.flushPostToolResults(adapterContext);
                  }
                } catch (adapterError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Adapter failed during process exit handling:',
                    adapterError
                  );
                }

                const policyFailure =
                  terminalPolicyFailure ??
                  sanitizeProviderPolicyFailure(
                    providerEventPayload
                  ) ??
                  sanitizeProviderPolicyFailure({ detail: providerErrorDetailHint });
                if (policyFailure) {
                  terminalPolicyFailure ??= policyFailure;
                  providerEventPayload = terminalPolicyFailure;
                  providerErrorDetailHint = null;
                  stderrLineBuffer = '';
                  stderrLineOmitted = false;
                  assistantResponse = undefined;
                }

                // Native exit status alone cannot turn a failed provider turn into success.
                const success =
                  (kind === 'turn' || code === 0) &&
                  signal == null &&
                  !providerEventPayload;
                if (success) {
                  if (switchedToAstra) persistSuccessfulModelSelection();
                  followUpDelivery?.accept();
                }

                const providerAlreadyHandedOff =
                  observedProviderSessionFinalized ||
                  wasSessionFinalized(actualSessionId) ||
                  observedProviderClarificationRequested ||
                  wasSessionClarificationRequested(actualSessionId);
                if (assistantResponse && assistantResponse.trim()) {
                  trimmedAssistantResponse = sanitizeRecoveryScaffoldContent(assistantResponse);
                  if (trimmedAssistantResponse) {
                    trimmedAssistantResponse = trimmedAssistantResponse.trim();
                  }
                }

                if (
                  trimmedAssistantResponse &&
                  trimmedAssistantResponse.trim() &&
                  !providerAlreadyHandedOff
                ) {
                  verboseLog(
                    `⏳ [ProviderInvocationRouter] Provider exited with assistant output before an audited handoff for session ${actualSessionId}; native item events own delivery`
                  );
                } else if (
                  trimmedAssistantResponse &&
                  trimmedAssistantResponse.trim() &&
                  providerAlreadyHandedOff
                ) {
                  verboseLog(
                    `⏭️ [ProviderInvocationRouter] Suppressing late assistantResponse after terminal handoff for session ${actualSessionId}`
                  );
                }

                // Node reports a direct SIGTERM with a null exit code. A pause can
                // interrupt a healthy turn before it saves a final answer. Require
                // an intentional stop so an unexpected signal still surfaces.
                let intentionalStop = false;
                if (kind === 'process' && (signal === 'SIGTERM' || code === 143) &&
                    !providerIdleTimeoutTriggered && !providerEventPayload &&
                    !providerErrorWithSpecificMessageObserved && !lastProviderErrorMessage) {
                  intentionalStop = invocationEntry?.status === 'releasing' ||
                    invocationEntry?.status === 'released' || invocationEntry?.pausedByUser === true ||
                    wasSessionUserCancelled(actualSessionId);
                  // A different runtime generation may own the pause.
                  if (!intentionalStop && sessionConfigTaskId && sessionConfigTaskRunId) {
                    const run = await container.resolve(DurableTaskRuntimeStore)
                      .get(sessionConfigTaskRunId).catch(() => null);
                    intentionalStop = run?.state === 'paused' && run.taskId === sessionConfigTaskId &&
                      run.sessionId === actualSessionId;
                  }
                }
                // Match the orchestrator's durable pause. A startup WebSocket diagnostic
                // can outlive a successful fallback and otherwise become a second, false
                // "couldn't respond" card when the waiting task releases its process.
                let repliedBeforeWaitExit = false;
                const needsFallback = !success && !providerEventPayload &&
                  !(code === 143 && !providerIdleTimeoutTriggered) &&
                  !intentionalStop && !providerErrorWithSpecificMessageObserved;
                if (needsFallback && kind === 'process' && effectiveProviderForAgent === 'codex' &&
                    !lastProviderErrorMessage && !providerIdleTimeoutTriggered &&
                    savedFinalAt && sessionConfigTaskId &&
                    hintAtFinal === providerErrorDetailHint &&
                    /codex_api::endpoint::responses_websocket: failed to connect to Responses WebSocket\b/i.test(hintAtFinal ?? '')) {
                  // Mailbox retries have no scheduler lease. Look up the current
                  // paused run only to classify this diagnostic. Never adopt its owner.
                  let replyRunId = sessionConfigTaskRunId;
                  if (!replyRunId && internalDispatch && suppressUserMessageLog === true &&
                      recordUserMessage === false && query === FOLLOW_UP_CONTINUATION_PROMPT) {
                    const task = await container.resolve(TaskService).getTask(sessionConfigTaskId).catch(() => null);
                    if (task?.status === 'paused' && task.id === sessionConfigTaskId &&
                        task.latestRunChatSessionId === actualSessionId) {
                      replyRunId = task.latestRunId;
                    }
                  }
                  const run = replyRunId ? await container.resolve(DurableTaskRuntimeStore)
                    .get(replyRunId).catch(() => null) : null;
                  const wait = run?.waitCondition;
                  repliedBeforeWaitExit = run?.state === 'paused' && run.taskId === sessionConfigTaskId &&
                    run.sessionId === actualSessionId && wait?.type === 'wait_until' &&
                    wait.session_id === actualSessionId && wait.employee_id === employeeId &&
                    typeof wait.started_at === 'number' && wait.started_at >= startTime &&
                    wait.started_at <= savedFinalAt;
                }
                if (needsFallback && !repliedBeforeWaitExit) {
                  const fallbackDetail = providerIdleTimeoutTriggered
                    ? `Provider invocation became idle for ${Math.round(invocationIdleTimeoutMs / 1000)}s`
                    : providerErrorDetailHint;
                  const fallbackMessage = buildProviderFallbackMessage(
                    selectedAccountProvider,
                    fallbackDetail
                  );
                  providerEventPayload = {
                    type: 'provider_error',
                    message: fallbackMessage,
                    details: {
                      exitCode: code,
                      signal,
                      ...(providerIdleTimeoutTriggered
                        ? {
                            idleTimeoutMs: invocationIdleTimeoutMs,
                            idleTimeoutTriggered: true,
                          }
                        : {}),
                      isUnexpectedCrash: true,
                      ...(fallbackDetail ? { detail: fallbackDetail } : {}),
                    },
                  };
                }

                // Claude has already exhausted its pool. Retry inside the same
                // launch claim, preserving the original mailbox and user turn ID.
                if (providerEventPayload && !signal && !intentionalStop && !providerAlreadyHandedOff &&
                    !attemptProducedAssistantOutput && !requestProducedAssistantOutput &&
                    effectiveProviderForAgent === 'claude' && canSwitch() &&
                    (providerEventPayload.details as { claudeAccountRefused?: boolean })?.claudeAccountRefused) {
                  markAglitProviderFailoverInProgress(actualSessionId);
                  try {
                    const route = await findAstra();
                    if (route && canSwitch() && !launchClaimReleased) {
                      const env = await buildNativeModelConnectionEnvironment();
                      const prompt = handoffPrompt();
                      // Native history and turn finalization both load the model
                      // at launch. Commit the switch before either can snapshot it.
                      let admitted = false;
                      await patchSessionConfigFile(sessionConfigPath, current => {
                        const settings = current.providerSettings as ProviderModelSettings | undefined;
                        admitted = canSwitch() && !launchClaimReleased && !current.pausedByUser &&
                          settings?.chatProvider === 'claude' && settings.chatModel === selectedModelForSession &&
                          (settings.chatEndpointId || undefined) === sessionChatEndpointId;
                        if (!admitted) return null;
                        return {
                          providerSettings: { ...settings, chatProvider: 'codex', chatModel: astraModel,
                            chatEndpointId: route.id, useModelProxy: true },
                          providerSource: 'session', modelConnectionSource: 'device',
                          updatedAt: new Date().toISOString(),
                        };
                      });
                      if (admitted && canSwitch() && !launchClaimReleased) {
                        selectAstra(route);
                        directCodexConnectionId = route.routing_connection_id ?? route.id;
                        modelConnectionEnv = env;
                        failureAccountLabel = 'Astra (' + astraModel + ')';
                        codexResumeSessionIdForAttempt = null;
                        invocationPromptForAttempt = prompt;
                        pendingUserMessageService.setNativeUserInput(actualSessionId, true);
                        resetProviderAttemptState();
                        startInvocation();
                        return;
                      }
                    }
                  } catch {
                    appendSessionProviderDebugLog(sessionPath, 'astra_handoff_unavailable', {});
                  } finally {
                    clearAglitProviderFailoverInProgress(actualSessionId);
                  }
                }

                // Keep queue acknowledgement tied to the original provider outcome.
                terminalProviderFailureObserved =
                  (!success && !intentionalStop && !repliedBeforeWaitExit) || Boolean(providerEventPayload);
                if (intentionalStop) {
                  appendSessionProviderDebugLog(sessionPath, 'provider_intentional_stop', { code, signal });
                }

                if (providerEventPayload) {
                  const emittedProviderEventMessage = providerEventPayload.message;
                  const emittedProviderEventDetails = providerEventPayload.details;
                  const emittedProvider = selectedAccountProvider;
                  const providerEvent = {
                    type: providerEventPayload.type,
                    provider: emittedProvider,
                    model: effectiveModelForAgent ?? undefined,
                    message: emittedProviderEventMessage,
                    details: emittedProviderEventDetails,
                    prewarm: isPrewarmInvocation,
                    sessionId: actualSessionId,
                    employeeId,
                  };
                  safeWrite(providerEvent);


                }

                // Native item completion owns message persistence and finalization.
                // Process exit only settles delivery and closes the transport.
                const queuedMessageStatus = shouldCompleteQueuedMessageOnProviderExit({
                  success,
                  alreadyFinalized:
                    observedProviderSessionFinalized || wasSessionFinalized(actualSessionId),
                  clarificationRequested:
                    observedProviderClarificationRequested ||
                    wasSessionClarificationRequested(actualSessionId),
                })
                  ? 'completed'
                  : 'failed';

                await finalizeQueuedMessage(queuedMessageStatus).finally(() => {
                  cleanupResources();
                  if (!res.writableEnded) {
                    res.end();
                  }
                  resolve();
                });
              };
              invocationHandle.onExit((code: number | null, signal: NodeJS.Signals | null) =>
                completeAttempt(code, signal, 'process')
              );
              // Each resident turn has its own one-shot completion channel. A
              // concurrent transcript read may temporarily prevent reuse but
              // must never discard the only completion for this request.
              invocationHandle.onTurnCompleted?.(() => completeAttempt(null, null, 'turn'));

              // Handle process error
              const onInvocationError = (error: Error) => {
                if (attemptHandled) {
                  return;
                }
                attemptHandled = true;
                clearInvocationIdleTimeout();
                detachInvocationOutput();
                console.error('âŒ [ProviderInvocationRouter] Process error:', error);
                recordProviderErrorDetailHint(sanitizeProviderErrorDetail(error.message));


                terminalProviderFailureObserved = true;
                safeWrite({
                  type:
                    extractRetryableProviderHttpStatus(error.message) === 429
                      ? 'provider_quota_exceeded'
                      : 'provider_error',
                  provider: selectedAccountProvider,
                  model: effectiveModelForAgent ?? undefined,
                  message: buildProviderFallbackMessage(
                    selectedAccountProvider,
                    sanitizeProviderErrorDetail(error.message)
                  ),
                  details: {
                    error: sanitizeProviderErrorDetail(error.message),
                    ...(extractRetryableProviderHttpStatus(error.message)
                      ? { status: extractRetryableProviderHttpStatus(error.message) }
                      : {}),
                  },
                  sessionId: actualSessionId,
                  employeeId,
                });
                terminateChild('SIGTERM');
                void finalizeQueuedMessage('failed').finally(() => {
                  unregisterProviderInvocation(registryStreamId, { persist: false });
                  cleanupResources();
                  if (!res.writableEnded) {
                    res.end();
                  }
                  resolve();
                });
              };
              invocationHandle.onError(onInvocationError);
              // Inference starts only after this request's full owner registration,
              // durable attachment and all output/completion/error subscriptions.
              if (invocationHandle.activateResidentTurn) {
                void invocationHandle.activateResidentTurn().catch(onInvocationError);
              }
            })
            .catch(err => {
              if (err?.code === 'task_reassigned') {
                // The handoff owns the source run's transition. Explicit human
                // input needs a visible outcome even if no provider could run.
                if (isExplicitUserFollowUp && !internalDispatch) {
                  handoffBlockedReply = sanitizeProviderErrorDetail(err.message) ??
                    'The task handoff prevented this message from reaching the assistant.';
                  terminalProviderFailureObserved = true;
                  safeWrite({
                    type: 'provider_error',
                    message: handoffBlockedReply,
                    sessionId: actualSessionId,
                    employeeId,
                  });
                } else {
                  safeWrite({
                    type: 'session_stop',
                    status: 'stopped',
                    reason: 'task_reassigned',
                    sessionId: actualSessionId,
                    employeeId,
                  });
                }
                void finalizeQueuedMessage('failed').finally(() => {
                  unregisterProviderInvocation(registryStreamId, { persist: false });
                  if (!res.writableEnded) res.end();
                  resolve();
                });
                return;
              }
              console.error(
                'âŒ [ProviderInvocationRouter] Failed to create provider invocation spec:',
                err
              );
              recordProviderErrorDetailHint(
                sanitizeProviderErrorDetail(err instanceof Error ? err.message : String(err))
              );


              terminalProviderFailureObserved = true;
              safeWrite({
                type:
                  extractRetryableProviderHttpStatus(
                    err instanceof Error ? err.message : String(err)
                  ) === 429
                    ? 'provider_quota_exceeded'
                    : 'provider_error',
                provider: selectedAccountProvider,
                model: effectiveModelForAgent ?? undefined,
                message: buildProviderFallbackMessage(
                  selectedAccountProvider,
                  sanitizeProviderErrorDetail(
                    err instanceof Error ? err.message : 'Failed to create invocation spec'
                  )
                ),
                details: {
                  error: sanitizeProviderErrorDetail(
                    err instanceof Error ? err.message : 'Failed to create invocation spec'
                  ),
                  ...(extractRetryableProviderHttpStatus(
                    err instanceof Error ? err.message : String(err)
                  )
                    ? {
                        status: extractRetryableProviderHttpStatus(
                          err instanceof Error ? err.message : String(err)
                        ),
                      }
                    : {}),
                },
                sessionId: actualSessionId,
                employeeId,
              });

              void finalizeQueuedMessage('failed').finally(() => {
                unregisterProviderInvocation(registryStreamId);
                if (!res.writableEnded) {
                  res.end();
                }
                resolve();
              });
            });
        };

        startInvocation();
      }).finally(() => {
        try {
          followUpDelivery?.restoreIfUnaccepted();
        } finally {
          releaseInvocationLaunchClaim();
        }
      });
    } catch (error) {
      console.error('âŒ [ProviderInvocationRouter] Handler error:', { employeeId: req.params?.employeeId,
        sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined }, error);
      terminalProviderFailureObserved = true;
      handlerFailureDetail = sanitizeProviderErrorDetail(error instanceof Error ? error.message : String(error));

      await finalizeQueuedMessage('failed');

      // Send error as SSE event
      if (!res.writableEnded) {
        try {
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              error: error instanceof Error ? error.message : 'Unknown error',
              ...(accountResolutionFailureProvider ? { provider: accountResolutionFailureProvider } : {}),
              ...(persistedProviderFailure ? {
                messageId: persistedProviderFailure.id,
                message: persistedProviderFailure.content,
                timestamp: persistedProviderFailure.timestamp,
              } : {}),
            })}\n\n`
          );
        } catch (writeError) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to send SSE error during exception handling:',
            writeError
          );
        }
      }

      if (!res.writableEnded) {
        res.end();
      }
    }
  };

  return {
    handler: executeInvocationHandler,
    processQueuedMessages: maybeProcessQueuedMessages,
  };
};
