import type { CodexAmbientContext } from './codex-native-ambient-context';
import { INTERNAL_PROVIDER_DISPATCH_HEADER, consumeInternalProviderDispatch } from '../../utils/internal-provider-dispatch';
import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
import { ChatAideAdmissionService } from '../task/chat-aide-admission-service';
import { isCustomerVmOnlyHost } from '../../middleware/customer-vm-host-boundary';
import { consumeProviderJsonEvents } from './provider-json-events';
import {
  classifyProviderPolicyRejection,
  sanitizeProviderPolicyFailure,
  serializeCodexProtocolOutput,
} from './provider-policy-rejection';
import {
  BACKGROUND_MESSAGE_AUTHOR_HEADER,
  consumeBackgroundMessageAuthor,
} from '../../utils/background-message-author';
import { resolveSessionToolSnapshot } from '../chat/managed-session-tools';
import { MAX_REQUEST_ATTACHMENT_BYTES, persistRequestAttachments } from './request-attachments';
import { queueProviderFollowUp } from './queue-provider-follow-up';
import {
  createAuthenticatedUserAuthor,
  withMessageSenderContext,
} from '../chat/message-sender-context';
import * as crypto from 'crypto';
import { sanitizeToolResponseForStorage } from '../../utils/sanitize-tool-response';
import type { Request, Response } from 'express';
import * as fs from 'fs';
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
import { buildProviderInvocationPrompt } from './provider-invocation-prompt';
import { takeProviderFollowUps } from './provider-follow-up-delivery';
import type {
  AgentConfig,
  AglitRouteTarget,
  Provider,
  ProviderModelSettings,
  ProviderReasoningEffort,
  SessionMessageAttachment,
  SessionSecuritySnapshot,
} from '@aglit-ai/types';
import {
  ALWAYS_ENABLED_TOOL_IDS,
  ROOT_AGENT_ID,
  normalizeProviderInput,
  normalizeProviderReasoningEffort,
  providerDisplayLabel,
  resolveProviderModelSelection,
  resolveProviderVisionModelSelection,
} from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';
import { resolveWorkspaceModelPolicy } from './workspace-model-policy';

import type { LiveStreamEventStore } from '../live-stream/live-stream-event-store';
import type { StreamStateRepository } from '../live-stream/stream-state-repository';
import type { AdapterInvocationContext, ProviderEventPayload } from './adapters/base-adapter';
import { applyGrokAglitProxyProcessEnv } from './adapters/grok-adapter';
import { normalizeCodexCompatibleModel } from './codex-model-compat';
import { readCustomerModelCatalog } from './customer-model-catalog';
import { isGlmFallbackActive, isGlmFallbackModel } from './glm-fallback';
import { handleReconnection } from './handlers/reconnect-handler';
import { stripAnsi } from './support/ansi-service';
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../../utils/chat-session-focus';
import {
  isAppBundleExecutableDirectory,
  resolveAglitWorkspaceRoot,
  resolveProviderWorkingDirectory,
} from '../../utils/workspace-root';

import type { AgentManagementService } from '../agent/agent-management-service';
import { readAgentMemories } from '../agent/agent-memory-storage';
import { readAgentSkillsWithMetadata } from '../agent/agent-skills-storage';
import {
  getRecommendedSkillsForQuery,
  getRecommendedSkillsForSources,
} from '../agent/agent-skills-recommendation-service';
import { listGlobalSkillsForAgent } from '../skills/global-skills-service';
import { buildAutomaticSpokenReplyInstruction } from '../agent/automatic-spoken-replies';
import {
  buildSystemPromptWithAssets,
  buildCodexPromptComposition,
  type BuildSystemPromptOptions,
  type DelegationAgent,
  type OpenWorkspaceStreamPromptInfo,
  type OpenAppInfo,
  type RecommendedSkill,
  type SimilarSession,
  type UserInfo,
  type VoicePersonality,
  type WorkspaceDefaultStreamPromptInfo,
  type WorkspaceStartStreamPromptInfo,
  type WorkspaceStreamsPromptInfo,
  resolveOsLabel,
} from '../agent/agent-system-prompt-service';
import { resolveUserGivenName } from '../agent/user-display-name';
import type { PausedToolService } from '../agent/paused-tool-service';
import type { ApiKeyService } from '../auth/api-key-service';
import { ConversationSearchService } from '../chat/conversation-search-service';
import { ChatContextBuilder } from '../chat/chat-context-builder';
import {
  areCustomToolsEnabled,
  CUSTOM_TOOLS_DISABLED_PROMPT_SECTION,
} from '../tool/custom-tools-feature-flag';
import {
  appendSessionContext,
  ChatHistoryService,
  updateSessionPrewarmState,
} from '../chat/chat-history-service';
import { writeSessionConfigFile } from '../chat/session-config-utils';
import { resolveSessionPath } from '../chat/session-path-resolver';
import {
  appendSessionTimelineEntry,
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
} from '../chat/session-timeline-log';
import type { ChatOrchestratorService } from '../chat/chat-orchestrator-service';
import {
  broadcastToSubscribers,
  clearUserCancelledFlag,
  recordSessionActivity,
  clearClarificationFlag,
  markSessionAsClarificationRequested,
  clearFinalizedFlag,
  emitEventToSession,
  extractLatestCodexSessionIdFromLog,
  getGrokSessionIdForChatSession,
  getActiveProviderInvocations,
  getActiveToolCount,
  hasProviderInvocationOwnerForSession,
  getProviderInvocationEntry,
  markAglitProviderFailoverInProgress,
  clearAglitProviderFailoverInProgress,
  markSessionAsDegradedFinalized,
  markSessionAsFinalized,
  ProviderInvocationHandle,
  resumePausedSession,
  registerProviderInvocation,
  resetSessionRecoveryAttempts,
  setProviderNativeSessionId,
  setSessionHiddenUntilUserMessage,
  setSessionAutoApproveTools,
  unregisterProviderInvocation,
  wasSessionClarificationRequested,
  wasSessionFinalized,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';
import {
  classifyInvalidCodexNativeResume,
  hasDurableVisibleAssistantReplyAfterLatestUserMessage,
  isVisibleAssistantReplyEntry,
  shouldPromoteCompletedProviderMessage,
  shouldPublishCompletedProviderProgress,
} from '../chat/provider-finalization-policy';
import { clearSessionTerminalState } from '../chat/session-lifecycle-state-service';

import type { PendingUserMessageService } from '../chat/pending-user-message-service';
import type { SessionTodoService } from '../chat/session-todo-service';
import { DurableTaskRuntimeStore, type DurableTaskRun } from '../task/durable-task-runtime-store';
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
import {
  getManagedWorkspaceTeamTicketPrefix,
  listPackageReferences,
} from '../workspace/workspace-service';
import type { DesktopWindow } from '../tool/first-party-providers/desktop/types';
import { getTelemetryProxyService } from '../core/telemetry-proxy-service';
import {
  resolveAglitProviderCandidatesWithPublicModelProxyFirst,
  resolveLockedAglitRouteCandidates,
  type AglitResolvedCandidate,
} from './aglit-routing';
import {
  createLocalDevModelProxyAccessToken,
  normalizeRequestScopedAccessToken,
  resolveAglitPublicModelProxyAccessToken,
} from './model-proxy-token';
export { createLocalDevModelProxyAccessToken, resolveAglitPublicModelProxyAccessToken };
import { getProviderCliStatusSnapshot } from './provider-auth-status';
import { resolveInstalledProxyHarnessProviders } from './proxy-harness-availability';
import {
  claimProviderSessionLaunch,
  releaseProviderSessionLaunch,
} from './provider-session-launch-claim';
import type { ProviderPlanInfo } from './adapters/base-adapter';

import { shouldCompleteQueuedMessageOnProviderExit } from './provider-exit-finalization';
import {
  buildCodexNativeRecoveryResumePrompt,
  isLivePrewarmWaiterForAgent,
  shouldBypassCodexPrewarmResume,
} from './prewarm-resume-policy';
import {
  extractGrokNativeSessionIdFromEvent,
  extractLatestGrokSessionId,
} from './adapters/grok-adapter';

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

function hasUnresolvedSessionTodos(sessionPath: string): boolean {
  try {
    const todoPath = path.join(sessionPath, 'todo-list.json');
    if (!fs.existsSync(todoPath)) {
      return false;
    }
    const parsed = JSON.parse(fs.readFileSync(todoPath, 'utf-8')) as {
      items?: Array<{ status?: unknown }>;
    };
    if (!Array.isArray(parsed.items)) {
      return false;
    }
    return parsed.items.some(item => {
      const status = typeof item?.status === 'string' ? item.status.trim().toLowerCase() : '';
      return status !== 'completed' && status !== 'done' && status !== 'cancelled';
    });
  } catch {
    return false;
  }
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

export function handleSuccessfulAuditedReplyToolEvent(
  event: Record<string, unknown>,
  options: {
    sessionId: string;
    agentId: string;
    emit: (event: Record<string, unknown>) => void;
    markObserved: () => void;
  }
): boolean {
  const invocation = resolveSuccessfulSystemToolInvocation(event);
  if (invocation?.action !== 'respond_to_user') {
    return false;
  }

  const finalMessage =
    typeof invocation.arguments.finalMessage === 'string'
      ? invocation.arguments.finalMessage.trim()
      : '';
  const summary =
    typeof invocation.arguments.summary === 'string' ? invocation.arguments.summary.trim() : '';
  const followUpSuggestions = Array.isArray(invocation.arguments.followUpSuggestions)
    ? invocation.arguments.followUpSuggestions.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0
      )
    : [];
  const attachments = Array.isArray(invocation.arguments.attachments)
    ? invocation.arguments.attachments
    : undefined;
  const bugs = Array.isArray(invocation.arguments.bugs) ? invocation.arguments.bugs : undefined;

  options.markObserved();
  options.emit({
    type: 'session_finalized',
    sessionId: options.sessionId,
    agentId: options.agentId,
    auditedHandoff: true,
    ...(finalMessage ? { finalMessage } : {}),
    ...(summary ? { summary } : {}),
    ...(followUpSuggestions.length > 0 ? { followUpSuggestions } : {}),
    ...(attachments ? { attachments } : {}),
    ...(bugs ? { bugs } : {}),
    timestamp: new Date().toISOString(),
  });
  return true;
}

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;
const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';
const GENERIC_PROVIDER_ERROR_MESSAGE = 'Sorry, something went wrong. Please try again later.';
const MAX_PROVIDER_ERROR_DETAIL_CHARS = 320;
const MAX_PROVIDER_ERROR_STACK_DETAIL_CHARS = 4000;
const CODEX_CHATGPT_ACCOUNT_MODEL_UNSUPPORTED_RE =
  /not supported when using codex with a chatgpt account/i;
// Temporary debugging override: disable provider error detail redaction.
const PROVIDER_ERROR_REDACTION_ENABLED = false;

const sanitizeProviderErrorDetail = (
  value: string,
  maxChars: number = MAX_PROVIDER_ERROR_DETAIL_CHARS,
  preserveEdges: boolean = false
): string | null => {
  const cleaned = stripAnsi(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return null;
  }

  const redacted = PROVIDER_ERROR_REDACTION_ENABLED
    ? cleaned
        .replace(/\b(bearer\s+)[A-Za-z0-9._-]+\b/gi, '$1[redacted]')
        .replace(/\b(api[_-]?key\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
        .replace(/\b(access[_-]?token\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
        .replace(/\b(refresh[_-]?token\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
    : cleaned;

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

export const buildAglitFailoverThought = (options: {
  failedProvider: Provider | undefined;
  nextProvider: Provider | undefined;
  providerEventType?: string | null;
  sessionId?: string | null;
}): string => {
  const sessionHint = options.sessionId?.trim()
    ? ` Session ${options.sessionId.trim()} already started this work.`
    : '';
  if (options.providerEventType === 'provider_quota_exceeded') {
    return `Aglit hit a provider limit and is retrying with another provider.${sessionHint}`;
  }
  return `Aglit hit a provider error and is retrying with another provider.${sessionHint}`;
};

export const buildAglitFailoverThoughtMetadata = (providerEventType?: string | null) => ({
  provider: 'aglit',
  mode: 'one-shot',
  messageType: 'thought',
  isReasoning: true,
  providerRetrying: true,
  retryProviderEventType:
    providerEventType === 'provider_quota_exceeded' ? 'provider_quota_exceeded' : 'provider_error',
});

export const resolveLockedProviderTransport = (
  _provider: Provider | string | null | undefined,
  transport: 'local' | 'public-model-proxy' | undefined
): 'local' | 'public-model-proxy' | undefined => {
  return transport;
};

export const shouldUseAglitModelProviderForAttempt = (options: {
  invocationProvider: Provider | undefined;
  aglitModelProxyEnv: Record<string, string> | null;
  aglitRoutedAttempt: boolean;
  currentRouteCandidate?: AglitResolvedCandidate;
}): boolean => {
  if (options.invocationProvider !== 'codex' && options.invocationProvider !== 'grok') {
    return false;
  }
  const env = options.aglitModelProxyEnv;
  if (!env) {
    return false;
  }
  const hasLocalSigner = Boolean(env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim());
  const hasPublicToken = Boolean(env.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim());
  // Aglit always proxies Codex/Grok. Device-signed local signer is enough;
  // a human public API token is not required.
  return hasLocalSigner || hasPublicToken;
};

export const isAglitNonRetriableProviderError = (options: {
  detail?: string | null;
  currentRouteCandidate?: Pick<AglitResolvedCandidate, 'provider' | 'transport'> | null;
}): boolean => {
  if (classifyProviderPolicyRejection(options)) return true;
  if (
    options.currentRouteCandidate?.provider !== 'codex' ||
    options.currentRouteCandidate?.transport !== 'public-model-proxy'
  ) {
    return false;
  }
  const detail = sanitizeProviderErrorDetail(
    options.detail ?? '',
    MAX_PROVIDER_ERROR_DETAIL_CHARS,
    true
  );
  if (!detail) {
    return false;
  }
  return CODEX_CHATGPT_ACCOUNT_MODEL_UNSUPPORTED_RE.test(detail);
};

export const buildAglitExhaustedMessage = (providerEventType?: string | null): string => {
  if (providerEventType === 'provider_quota_exceeded') {
    return 'Aglit could not complete the request because every available routed provider hit quota or capacity limits.';
  }
  return 'Aglit could not complete the request after trying all available routed providers.';
};

const TRANSIENT_PROVIDER_HTTP_STATUSES = new Set([429, 502, 503, 504]);
const MAJOR_PROVIDER_OUTAGE_HTTP_STATUSES = new Set([502, 503, 504]);
const AGLIT_ROTATE_HTTP_STATUSES = new Set([401, 403, 422, 429, 502, 503, 504]);
const MAX_TRANSIENT_PROVIDER_FAILURE_RETRIES = 2;
const MAX_SELECTED_MODEL_CAPACITY_RETRIES = 3;
const MAX_TRANSIENT_PROVIDER_RETRY_DELAY_MS = 15_000;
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

const classifyAglitRotateHttpStatus = (options: {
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
  return status && AGLIT_ROTATE_HTTP_STATUSES.has(status) ? status : null;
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
export const getTransientProviderRetryDirective = (options: {
  providerEventType?: string | null;
  details?: Record<string, unknown> | null;
  detail?: string | null;
  errorMessage?: string | null;
  retryAttempt: number;
  maxRetries?: number;
  assistantOutputObserved?: boolean;
  userCancelled?: boolean;
}): {
  shouldRetry: boolean;
  statusCode: number | null;
  retryAfterMs: number | null;
} => {
  const maxRetries = Math.max(0, options.maxRetries ?? MAX_TRANSIENT_PROVIDER_FAILURE_RETRIES);
  if (
    classifyProviderPolicyRejection(options) ||
    options.assistantOutputObserved ||
    options.userCancelled ||
    options.retryAttempt >= maxRetries
  ) {
    return { shouldRetry: false, statusCode: null, retryAfterMs: null };
  }
  const statusCode =
    options.providerEventType === 'provider_quota_exceeded'
      ? 429
      : (extractRetryableProviderHttpStatus(options.details) ??
        extractRetryableProviderHttpStatus(options.detail) ??
        extractRetryableProviderHttpStatus(options.errorMessage));
  if (!statusCode || !TRANSIENT_PROVIDER_HTTP_STATUSES.has(statusCode)) {
    return { shouldRetry: false, statusCode: null, retryAfterMs: null };
  }
  return {
    shouldRetry: true,
    statusCode,
    retryAfterMs:
      parseRetryAfterMs(options.details) ??
      parseRetryAfterMs(options.detail) ??
      parseRetryAfterMs(options.errorMessage),
  };
};

export const isMajorProviderOutageStatus = (statusCode: number | null | undefined): boolean =>
  typeof statusCode === 'number' && MAJOR_PROVIDER_OUTAGE_HTTP_STATUSES.has(statusCode);

const ALL_CODEX_ACCOUNTS_EXHAUSTED_RE =
  /all configured codex homes appear quota exhausted|no usable codex home remained after rotation/i;
const CODEX_RETRY_LIMIT_429_RE = /exceeded retry limit[\s\S]*\b429\b/i;
const SIGNED_PROXY_AUTH_FAILURE_RE =
  /missing signed dispatch headers|unexpected status 401|status 401 unauthorized|unexpected status 422|failed to deserialize the json body|unknown item type/i;

const collectProviderFailureText = (value: unknown, depth: number = 0): string => {
  if (depth > 3 || value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => collectProviderFailureText(item, depth + 1)).join('\n');
  }
  if (typeof value !== 'object') {
    return '';
  }
  const record = value as Record<string, unknown>;
  return ['message', 'error', 'detail', 'details', 'reason', 'stderr', 'stdout']
    .map(key => collectProviderFailureText(record[key], depth + 1))
    .filter(Boolean)
    .join('\n');
};

const collectProviderFailureHaystack = (options: {
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
}): string =>
  [options.detail, options.errorMessage, collectProviderFailureText(options.details)]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join('\n');

export const isSelectedModelAtCapacityError = (options: {
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
}): boolean => SELECTED_MODEL_AT_CAPACITY_RE.test(collectProviderFailureHaystack(options));

export const getProviderProcessRetryLimit = (
  provider?: Provider,
  options?: {
    detail?: string | null;
    errorMessage?: string | null;
    details?: Record<string, unknown> | null;
  }
): number =>
  provider === 'codex'
    ? options && isSelectedModelAtCapacityError(options)
      ? MAX_SELECTED_MODEL_CAPACITY_RETRIES
      : 0
    : MAX_TRANSIENT_PROVIDER_FAILURE_RETRIES;

export const getTransientProviderRetryDelayMs = (options: {
  retryAttempt: number;
  statusCode?: number | null;
  retryAfterMs?: number | null;
  random?: number;
}): number => {
  if (typeof options.retryAfterMs === 'number' && Number.isFinite(options.retryAfterMs)) {
    return Math.min(
      MAX_TRANSIENT_PROVIDER_RETRY_DELAY_MS,
      Math.max(150, Math.round(options.retryAfterMs))
    );
  }
  const baseDelayMs = options.statusCode === 429 ? 1_500 : 500;
  const exponentialDelayMs = baseDelayMs * 2 ** Math.max(0, options.retryAttempt);
  const boundedRandom = Math.min(1, Math.max(0, options.random ?? Math.random()));
  const jitterMultiplier = 0.8 + boundedRandom * 0.4;
  return Math.min(
    MAX_TRANSIENT_PROVIDER_RETRY_DELAY_MS,
    Math.max(150, Math.round(exponentialDelayMs * jitterMultiplier))
  );
};

export const isAllCodexAccountsExhausted = (options: {
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
}): boolean => {
  const haystack = collectProviderFailureHaystack(options);
  return ALL_CODEX_ACCOUNTS_EXHAUSTED_RE.test(haystack) || CODEX_RETRY_LIMIT_429_RE.test(haystack);
};

export const isAglitSignedProxyAuthFailure = (options: {
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
}): boolean => SIGNED_PROXY_AUTH_FAILURE_RE.test(collectProviderFailureHaystack(options));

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
  return classifyAglitRotateHttpStatus(normalized) != null;
};

export const isCodexPublicModelProxyPoolExhausted = (options: {
  providerEventType?: string | null;
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
  currentRouteCandidate?: Pick<AglitResolvedCandidate, 'provider' | 'transport'> | null;
}): boolean => {
  if (
    options.currentRouteCandidate?.provider !== 'codex' ||
    options.currentRouteCandidate?.transport !== 'public-model-proxy'
  ) {
    return false;
  }
  if (isAllCodexAccountsExhausted(options)) {
    return true;
  }
  return options.providerEventType === 'provider_quota_exceeded';
};

export const shouldFailoverAglitAttempt = (options: {
  hasRemainingCandidates: boolean;
  assistantOutputObserved?: boolean;
  userCancelled?: boolean;
  idleTimeoutTriggered?: boolean;
  userInitiatedStop?: boolean;
  providerEventType?: string | null;
  detail?: string | null;
  errorMessage?: string | null;
  details?: Record<string, unknown> | null;
  currentRouteCandidate?: Pick<AglitResolvedCandidate, 'provider' | 'transport'> | null;
}): boolean => {
  if (classifyProviderPolicyRejection(options)) return false;
  if (!options.hasRemainingCandidates) {
    return false;
  }
  if (options.userCancelled || options.userInitiatedStop) {
    return false;
  }
  const rotateStatus = classifyAglitRotateHttpStatus(options);
  if (
    options.assistantOutputObserved &&
    rotateStatus == null &&
    options.idleTimeoutTriggered !== true
  ) {
    return false;
  }
  if (rotateStatus != null) {
    return true;
  }
  if (options.currentRouteCandidate?.provider === 'grok') {
    // Grok CLI already retries transient 502s in-process and often never prints
    // them on stdout. If that attempt still produces no output (idle timeout,
    // silent exit, or gateway outage), rotate forward so a follow-up cannot die
    // silent on a Grok-only lock.
    if (options.idleTimeoutTriggered === true) {
      return true;
    }
    const silentExitText = `${options.errorMessage ?? ''} ${options.detail ?? ''}`;
    return silentExitText.toLowerCase().includes('exited without a response');
  }
  if (
    isAglitNonRetriableProviderError({
      detail: options.detail ?? options.errorMessage ?? null,
      currentRouteCandidate: options.currentRouteCandidate,
    })
  ) {
    return false;
  }
  if (options.idleTimeoutTriggered === true) {
    return true;
  }
  return false;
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

const isOllamaRouteAvailable = async (
  systemSettingsService?: SystemSettingsService
): Promise<boolean> => {
  const settings = systemSettingsService
    ? await systemSettingsService.getSettings().catch(() => null)
    : null;
  const endpointBase =
    settings?.providerSettings?.ollamaEndpoint ||
    process.env.OLLAMA_URL ||
    'http://localhost:11434';
  const endpointUrl = `${String(endpointBase).replace(/\/$/, '')}/api/tags`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);
  try {
    const response = await fetch(endpointUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
};

const resolveAglitAvailableProviders = async (
  systemSettingsService?: SystemSettingsService
): Promise<Set<AglitRouteTarget>> => {
  const snapshot = await getProviderCliStatusSnapshot();
  const availableProviders = new Set<AglitRouteTarget>();
  if (await isOllamaRouteAvailable(systemSettingsService)) {
    availableProviders.add('ollama');
  }
  if (snapshot.codex.loggedIn) {
    availableProviders.add('codex');
  }
  if (snapshot.claude.loggedIn) {
    availableProviders.add('claude');
  }
  if (snapshot.copilot.loggedIn) {
    availableProviders.add('copilot');
  }
  if (snapshot.qwen.loggedIn) {
    availableProviders.add('qwen');
  }
  if (snapshot.grok.loggedIn) {
    availableProviders.add('grok');
  }
  return availableProviders;
};

const getAglitPublicModelProxyBaseUrl = (): string =>
  (process.env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL || 'https://console.aglit.ai/api/models/v1')
    .trim()
    .replace(/\/+$/, '');

const appendAglitProxyDebugLog = (event: string, payload: Record<string, unknown>) => {
  try {
    fs.appendFileSync(
      '/tmp/aglit-proxy-debug.log',
      `${new Date().toISOString()} ${event} ${JSON.stringify(payload)}\n`,
      'utf8'
    );
  } catch {}
};

const DEFAULT_LOCAL_CODEX_SIGNED_PROXY_BASE_URL = 'http://127.0.0.1:49281/backend-api/codex';

export const resolveHealthyLocalCodexSignedProxy = async (options?: {
  expectedDeviceId?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<string | null> => {
  const baseUrl = (
    options?.baseUrl ||
    process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL ||
    DEFAULT_LOCAL_CODEX_SIGNED_PROXY_BASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
  // A busy native runtime can take longer than 350 ms to schedule a loopback
  // health response. Do not mistake that delay for missing proxy credentials.
  const timeoutMs = Math.max(50, options?.timeoutMs ?? 2_000);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const healthUrl = new URL('/health', `${baseUrl}/`).toString();
    const response = await (options?.fetchImpl ?? fetch)(healthUrl, {
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    const health = (await response.json()) as {
      ok?: unknown;
      authMode?: unknown;
      deviceId?: unknown;
    };
    if (
      options?.expectedDeviceId &&
      (health.authMode !== 'managed-device' || health.deviceId !== options.expectedDeviceId)
    )
      return null;
    // The signer owns reconnecting its HTTP/2 sessions to Mike. During GOAWAY
    // rotation it can briefly have no idle connected session while active streams
    // are still draining; falling back then would resend the full public payload.
    return health.ok === true ? baseUrl : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const buildAglitModelProxyEnv = async (
  provider: Provider | undefined,
  publicAccessToken?: string | null,
  resolvedLocalBaseUrl?: string | null
): Promise<Record<string, string>> => {
  const env: Record<string, string> = {
    AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: getAglitPublicModelProxyBaseUrl(),
    ...(publicAccessToken ? { AGLIT_PUBLIC_API_ACCESS_TOKEN: publicAccessToken } : {}),
  };
  if (provider !== 'codex' && provider !== 'grok') {
    return env;
  }
  const localBaseUrl =
    resolvedLocalBaseUrl === undefined
      ? await resolveHealthyLocalCodexSignedProxy()
      : resolvedLocalBaseUrl;
  if (!localBaseUrl) {
    return env;
  }
  return {
    ...env,
    AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
    AGLIT_LOCAL_MODEL_PROXY_BASE_URL: localBaseUrl,
    AGLIT_PREFER_LOCAL_MODEL_PROXY: '1',
    ...(provider === 'codex' ? { AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER: '1' } : {}),
  };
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

const resolveAglitProviderPlanInfo = (
  sessionOrchestratorService: ChatOrchestratorService,
  availableProviders: Iterable<AglitRouteTarget>
): Partial<Record<AglitRouteTarget, ProviderPlanInfo>> => {
  const planInfoByProvider: Partial<Record<AglitRouteTarget, ProviderPlanInfo>> = {};
  for (const provider of availableProviders) {
    try {
      const adapter = sessionOrchestratorService.getAdapter(provider);
      planInfoByProvider[provider] = adapter.getPlanInfo();
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to resolve ${provider} plan info for Aglit routing:`,
        error
      );
    }
  }
  return planInfoByProvider;
};

export const readSessionProviderLockFromConversation = (
  sessionPath: string,
  maxLines: number = 300
): Provider | undefined => {
  try {
    if (!hasSessionTimelineEntries(sessionPath)) {
      return undefined;
    }
    const entries = readRecentSessionTimelineEntries(sessionPath, { limit: maxLines });
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      try {
        if (entry?.role === 'user') {
          // An unanswered follow-up must not inherit the previous provider lock.
          // Walking past it is what trapped Grok 502 chats on a dead Grok account.
          return undefined;
        }
        const metadata =
          entry?.metadata && typeof entry.metadata === 'object'
            ? (entry.metadata as Record<string, unknown>)
            : undefined;
        if (metadata?.providerRetrying === true) {
          continue;
        }
        const providerFromMetadata =
          typeof metadata?.provider === 'string' ? metadata.provider : undefined;
        const providerFromEntry =
          typeof (entry as { provider?: string })?.provider === 'string'
            ? (entry as { provider?: string }).provider
            : undefined;
        const normalized =
          normalizeProvider(providerFromMetadata) ?? normalizeProvider(providerFromEntry);
        // `aglit` is a router, not the concrete provider that owns the session.
        if (normalized && normalized !== 'aglit') {
          return normalized;
        }
      } catch {
        // Ignore malformed lines while scanning for the established provider lock.
      }
    }
  } catch {
    // Best-effort: fall back to session-config provider if history scan fails.
  }

  return undefined;
};

export const shouldClearGrokSessionLock = (options: {
  provider?: string | null;
  assistantOutputObserved?: boolean;
}): boolean => options.provider === 'grok' && options.assistantOutputObserved !== true;

export const resolveWorkspaceRootForTest = resolveAglitWorkspaceRoot;

const resolveCodingWorkspace = (): string =>
  resolveAglitWorkspaceRoot() ?? resolveProviderWorkingDirectory();

export const resolveNativeSearchWorkspacePathForTest = (
  sessionWorkingDirectory: string | undefined
): string | null => sessionWorkingDirectory ?? null;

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

const normalizePromptNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return value;
};

const normalizeWorkspaceStreamCommon = (
  stream: unknown
): WorkspaceDefaultStreamPromptInfo | null => {
  if (!stream || typeof stream !== 'object') {
    return null;
  }
  const record = stream as Record<string, unknown>;
  const id = normalizePromptString(record.id);
  if (!id) {
    return null;
  }
  return {
    id,
    ...(normalizePromptString(record.displayName)
      ? { displayName: normalizePromptString(record.displayName) }
      : {}),
    ...(normalizePromptString(record.type) ? { type: normalizePromptString(record.type) } : {}),
    ...(normalizePromptString(record.mode) ? { mode: normalizePromptString(record.mode) } : {}),
    ...(normalizePromptString(record.layout)
      ? { layout: normalizePromptString(record.layout) }
      : {}),
    ...(normalizePromptString(record.target)
      ? { target: normalizePromptString(record.target) }
      : {}),
    ...(normalizePromptString(record.appId) ? { appId: normalizePromptString(record.appId) } : {}),
    ...(normalizePromptString(record.website)
      ? { website: normalizePromptString(record.website) }
      : {}),
    ...(normalizePromptString(record.url) ? { url: normalizePromptString(record.url) } : {}),
    ...(normalizePromptString(record.startScriptId)
      ? { startScriptId: normalizePromptString(record.startScriptId) }
      : {}),
    ...(normalizePromptString(record.ptyId) ? { ptyId: normalizePromptString(record.ptyId) } : {}),
    ...(normalizePromptString(record.processId)
      ? { processId: normalizePromptString(record.processId) }
      : {}),
    ...(normalizePromptString(record.sourceProcessId)
      ? { sourceProcessId: normalizePromptString(record.sourceProcessId) }
      : {}),
    ...(normalizePromptString(record.logPath)
      ? { logPath: normalizePromptString(record.logPath) }
      : {}),
    ...(normalizePromptString(record.description)
      ? { description: normalizePromptString(record.description) }
      : {}),
  };
};

const normalizeWorkspaceDefaultStreams = (
  runtimeConfig: Record<string, unknown> | undefined
): WorkspaceDefaultStreamPromptInfo[] => {
  const streams = Array.isArray(runtimeConfig?.defaultStreams) ? runtimeConfig.defaultStreams : [];
  const normalized: WorkspaceDefaultStreamPromptInfo[] = [];
  for (const stream of streams) {
    const normalizedStream = normalizeWorkspaceStreamCommon(stream);
    if (normalizedStream) {
      normalized.push(normalizedStream);
    }
  }
  return normalized;
};

const normalizeWorkspaceStartStreams = (
  runtimeConfig: Record<string, unknown> | undefined
): WorkspaceStartStreamPromptInfo[] => {
  const streams = Array.isArray(runtimeConfig?.startStreams) ? runtimeConfig.startStreams : [];
  const normalized: WorkspaceStartStreamPromptInfo[] = [];
  for (const stream of streams) {
    const normalizedStream = normalizeWorkspaceStreamCommon(stream);
    if (!normalizedStream || !stream || typeof stream !== 'object') {
      continue;
    }
    const record = stream as Record<string, unknown>;
    const inlineStartScript =
      normalizePromptString(record.startScript) ??
      (record.startScript && typeof record.startScript === 'object'
        ? normalizePromptString((record.startScript as Record<string, unknown>).command)
        : undefined);
    normalized.push({
      ...normalizedStream,
      ...(inlineStartScript ? { startScript: inlineStartScript } : {}),
      ...(normalizePromptString(record.healthCheckUrl)
        ? { healthCheckUrl: normalizePromptString(record.healthCheckUrl) }
        : {}),
      ...(normalizePromptString(record.healthCheckCommand)
        ? { healthCheckCommand: normalizePromptString(record.healthCheckCommand) }
        : {}),
      ...(normalizePromptNumber(record.heartbeatIntervalMs)
        ? { heartbeatIntervalMs: normalizePromptNumber(record.heartbeatIntervalMs) }
        : {}),
    });
  }
  return normalized;
};

const resolveWorkspaceDefaultStreamsForPrompt = async (
  storageManager: FileStorageManager,
  workspaceId: string | undefined
): Promise<{
  workspaceId?: string;
  workspaceName?: string;
  defaultFocusedStreamId?: string;
  startStreams: WorkspaceStartStreamPromptInfo[];
  defaultStreams: WorkspaceDefaultStreamPromptInfo[];
}> => {
  const normalizedWorkspaceId = normalizePromptString(workspaceId);
  if (!normalizedWorkspaceId) {
    return { startStreams: [], defaultStreams: [] };
  }

  try {
    const references = await listPackageReferences(storageManager);
    const reference = references.find(candidate => {
      return (
        candidate.id === normalizedWorkspaceId ||
        candidate.slug === normalizedWorkspaceId ||
        candidate.companyId === normalizedWorkspaceId
      );
    });
    return {
      workspaceId: reference?.id ?? normalizedWorkspaceId,
      workspaceName: reference?.displayName,
      defaultFocusedStreamId: normalizePromptString(
        reference?.runtimeConfig?.defaultFocusedStreamId
      ),
      startStreams: normalizeWorkspaceStartStreams(reference?.runtimeConfig),
      defaultStreams: normalizeWorkspaceDefaultStreams(reference?.runtimeConfig),
    };
  } catch (error) {
    console.warn('[ProviderInvocationRouter] Failed to resolve workspace default streams:', error);
    return { workspaceId: normalizedWorkspaceId, startStreams: [], defaultStreams: [] };
  }
};

const resolveOpenWorkspaceStreamsForPrompt = (
  liveStreamStateService: StreamStateRepository,
  agentId: string,
  sessionId: string
): OpenWorkspaceStreamPromptInfo[] => {
  try {
    const state = liveStreamStateService.loadState(agentId, sessionId);
    const openStreams: OpenWorkspaceStreamPromptInfo[] = [];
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
    console.warn('[ProviderInvocationRouter] Failed to load workspace stream state:', error);
    return [];
  }
};

const buildWorkspaceStreamsPromptInfo = async (
  storageManager: FileStorageManager,
  liveStreamStateService: StreamStateRepository,
  agentId: string,
  sessionId: string,
  workspaceId: string | undefined
): Promise<WorkspaceStreamsPromptInfo | null> => {
  const [defaultStreamContext, openStreams] = await Promise.all([
    resolveWorkspaceDefaultStreamsForPrompt(storageManager, workspaceId),
    Promise.resolve(
      resolveOpenWorkspaceStreamsForPrompt(liveStreamStateService, agentId, sessionId)
    ),
  ]);
  if (
    defaultStreamContext.defaultStreams.length === 0 &&
    defaultStreamContext.startStreams.length === 0 &&
    openStreams.length === 0
  ) {
    return null;
  }
  return {
    workspaceId: defaultStreamContext.workspaceId ?? workspaceId ?? null,
    workspaceName: defaultStreamContext.workspaceName ?? null,
    defaultFocusedStreamId: defaultStreamContext.defaultFocusedStreamId ?? null,
    startStreams: defaultStreamContext.startStreams,
    defaultStreams: defaultStreamContext.defaultStreams,
    openStreams,
  };
};

export interface ProviderRequestHandlerDependencies {
  agentManagementService: AgentManagementService;
  sessionOrchestratorService: ChatOrchestratorService;
  storageManager: FileStorageManager;
  toolApprovalService: PausedToolService;
  toolsProviderService: any;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  desktopCapturerService?: WindowRecordingService;
  apiKeyService: ApiKeyService;
  liveStreamStateService: StreamStateRepository;
  liveStreamEventStore: LiveStreamEventStore;
  sessionTodoService: SessionTodoService;
  pendingUserMessageService: PendingUserMessageService;
  systemSettingsService?: SystemSettingsService;
  desktopAppProfileService?: DesktopAppProfileService;
  browserProfileService?: BrowserProfileService;
}

export const createProviderRequestHandler = (deps: ProviderRequestHandlerDependencies) => {
  const {
    agentManagementService,
    sessionOrchestratorService,
    storageManager,
    toolApprovalService,
    apiKeyService,
    liveStreamStateService,
    // liveStreamEventStore,
    sessionTodoService,
    pendingUserMessageService,
    systemSettingsService,
    toolsProviderService,
    desktopService,
    terminalService,
    desktopAppProfileService,
    browserProfileService,
  } = deps;
  const telemetryProxy = getTelemetryProxyService();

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
    agentId: string,
    agentConfig?: AgentConfig | null
  ): Promise<OpenAppInfo[]> => {
    if (!desktopService || !desktopAppProfileService) {
      return [];
    }

    try {
      // Get the agent's security profile to determine allowed apps
      // Use pre-fetched config if available to avoid duplicate getAgent() call
      const agent =
        agentConfig ?? (await agentManagementService.getAgent(agentId).catch(() => null));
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
    agentId: string
  ): Promise<ProviderModelSettings | null> => {
    try {
      const agents = (await storageManager.get<AgentConfig[]>('agents', 'list')) || [];
      const match = agents.find(agent => agent?.id === agentId);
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

  const chatContextBuilder = new ChatContextBuilder(toolsProviderService);

  const queueProcessingSessions = new Set<string>();

  // PERF: Cache system settings to avoid 4 separate getSettings() calls per request
  interface SystemDefaults {
    model: string | null;
    provider: Provider | null;
    reasoningEffort: ProviderReasoningEffort | null;
    visionModel: string | null;
    visionProvider: Provider | null;
  }

  const fallbackSystemDefaults = (): SystemDefaults => ({
    model: resolveProviderModelSelection('aglit', null) ?? null,
    provider: 'aglit',
    reasoningEffort: null,
    visionModel: resolveProviderVisionModelSelection('aglit', null) ?? null,
    visionProvider: 'aglit',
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
            normalizeProvider(providerSettings?.chatProvider ?? undefined) ?? 'aglit';
          const visionProvider =
            normalizeProvider(providerSettings?.visionProvider ?? undefined) ?? provider;
          return {
            model:
              typeof providerSettings?.chatModel === 'string' &&
              providerSettings.chatModel.length > 0
                ? providerSettings.chatModel
                : (resolveProviderModelSelection(provider, null) ?? null),
            provider,
            reasoningEffort: normalizeProviderReasoningEffort(providerSettings?.reasoningEffort),
            visionModel:
              typeof providerSettings?.visionModel === 'string' &&
              providerSettings.visionModel.length > 0
                ? providerSettings.visionModel
                : (resolveProviderVisionModelSelection(visionProvider, null) ?? null),
            visionProvider,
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
  const getSystemDefaultVisionModel = async (): Promise<string | null> =>
    (await getSystemDefaults()).visionModel;
  const getSystemDefaultVisionProvider = async (): Promise<Provider | null> =>
    (await getSystemDefaults()).visionProvider;

  const broadcastQueueState = async (agentId: string, sessionId: string) => {
    try {
      const items = await sessionTodoService.list(agentId, sessionId);
      const summary = await sessionTodoService.getSummary(agentId, sessionId);
      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          pendingCount: summary.pending,
          items,
          summary,
        },
      });
    } catch (error) {
      console.warn('âš ï¸ [ProviderInvocationRouter] Failed to broadcast queue state:', error);
    }
  };

  const maybeProcessQueuedMessages = async (
    agentId: string,
    sessionId: string,
    reason: string = 'unknown'
  ): Promise<void> => {
    verboseLog(
      `ðŸ”„ [ChatQueue] maybeProcessQueuedMessages called: reason=${reason}, agentId=${agentId}, sessionId=${sessionId}`
    );

    if (!agentId || !sessionId) {
      verboseLog(`ðŸ”„ [ChatQueue] Skipping: missing agentId or sessionId`);
      return;
    }

    const queueKey = `${agentId}:${sessionId}`;
    if (queueProcessingSessions.has(queueKey)) {
      verboseLog(`ðŸ”„ [ChatQueue] Skipping: already processing queue for ${queueKey}`);
      return;
    }

    await toolApprovalService.ensureStorageLoaded();
    const pendingApprovals = toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length > 0) {
      verboseLog(
        `ðŸ”„ [ChatQueue] Skipping: ${pendingApprovals.length} pending approvals for session`
      );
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

    const claimed = await sessionTodoService.claimNextPending(agentId, sessionId);
    if (!claimed) {
      verboseLog(`ðŸ”„ [ChatQueue] No pending messages to process`);
      return;
    }

    verboseLog(
      `ðŸ”„ [ChatQueue] Claimed queued message: ${claimed.id} - "${claimed.content.substring(0, 50)}..."`
    );

    queueProcessingSessions.add(queueKey);
    await broadcastQueueState(agentId, sessionId);

    const fetchImpl: ((input: string, init?: any) => Promise<any>) | undefined = (globalThis as any)
      ?.fetch;

    if (!fetchImpl) {
      console.warn('âš ï¸ [ChatQueue] Fetch API unavailable; queued message cannot be processed');
      await sessionTodoService.markPending(agentId, sessionId, claimed.id);
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(agentId, sessionId);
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
      await sessionTodoService.markPending(agentId, sessionId, claimed.id);
      queueProcessingSessions.delete(queueKey);
      // Retry after a delay instead of immediately
      setTimeout(() => {
        void maybeProcessQueuedMessages(agentId, sessionId, 'server-retry');
      }, 3000);
      return;
    }

    let queueInvocationAccepted = false;
    try {
      const agentConfig = await agentManagementService.getAgent(agentId).catch(() => null);

      const sessionPath = resolveSessionPath(storageManager, { agentId, sessionId });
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
        verboseLog(`âŒ [ChatQueue] No provider configured for agent ${agentId}`);
        await sessionTodoService.updateStatus(agentId, sessionId, claimed.id, 'cancelled');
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
          case 'aglit':
            return modelLower === 'smart-auto' || modelLower === 'auto';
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
        `http://localhost:${internalPort}/chats/${encodeURIComponent(agentId)}/stream`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({
            agentId,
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
        await sessionTodoService.markCompleted(agentId, sessionId, claimed.id);
      } else {
        console.warn(
          `⚠️ [ChatQueue] Provider stream ended before final response; keeping queued message pending session=${sessionId} messageId=${claimed.id}`
        );
        await sessionTodoService.markPending(agentId, sessionId, claimed.id);
      }
      // Successfully processed - check for more messages immediately
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(agentId, sessionId);
      if (queuedMessageHandled) {
        setImmediate(() => {
          void maybeProcessQueuedMessages(agentId, sessionId, 'follow-up');
        });
      } else {
        setTimeout(() => {
          void maybeProcessQueuedMessages(agentId, sessionId, 'incomplete-retry');
        }, 5000);
      }
    } catch (error) {
      console.error('âŒ [ChatQueue] Failed to process queued message:', error);
      if (queueInvocationAccepted) {
        await sessionTodoService.markCompleted(agentId, sessionId, claimed.id);
      } else {
        await sessionTodoService.markPending(agentId, sessionId, claimed.id);
      }
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(agentId, sessionId);
      if (!queueInvocationAccepted) {
        // Retry only when dispatch itself failed. Accepted messages must never be replayed.
        setTimeout(() => {
          void maybeProcessQueuedMessages(agentId, sessionId, 'error-retry');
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
      `[PERF] Provider stream request start agentId=${req.params.agentId} sessionId=${req.body?.sessionId ?? 'new'}`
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
    let finalizeQueuedMessage: (status: 'completed' | 'failed') => Promise<void> = async () => {};

    try {
      const { agentId } = req.params;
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
        grokResumeSessionId,
        taskRunIdentity: requestBodyTaskRunIdentity,
      } = req.body ?? {};
      const forwardedSenderEmail = consumeBackgroundMessageAuthor(
        {
          agentId,
          sessionId: typeof sessionId === 'string' ? sessionId.trim() : '',
          body: req.body ?? {},
        },
        req.headers[BACKGROUND_MESSAGE_AUTHOR_HEADER],
        req.socket?.remoteAddress
      );
      const authenticatedSenderEmail =
        (req as any).remoteUser?.email ?? (req as any).userEmail ?? forwardedSenderEmail;
      const authenticatedUserAuthor = createAuthenticatedUserAuthor(authenticatedSenderEmail);
      const attributeHumanMessage = (message: string): string =>
        !hidden && !suppressUserMessageLog && authenticatedUserAuthor
          ? withMessageSenderContext(message, undefined, null, authenticatedUserAuthor.id)
          : message;
      const normalizedCodexResumeSessionId =
        typeof codexResumeSessionId === 'string' && codexResumeSessionId.trim().length > 0
          ? codexResumeSessionId.trim()
          : null;
      const normalizedGrokResumeSessionId =
        typeof grokResumeSessionId === 'string' && grokResumeSessionId.trim().length > 0
          ? grokResumeSessionId.trim()
          : null;
      const remoteUserAccessToken =
        typeof (req as any).remoteUserAccessToken === 'string'
          ? ((req as any).remoteUserAccessToken as string)
          : null;
      const requestScopedModelProxyToken = normalizeRequestScopedAccessToken(
        typeof req.headers['x-aglit-model-proxy-token'] === 'string'
          ? req.headers['x-aglit-model-proxy-token']
          : null
      );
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
        Boolean(requestScopedModelProxyToken) ||
        Boolean(requestScopedUserToken) ||
        Boolean((req as any).remoteSession) ||
        Boolean((req as any).remoteUser?.email) ||
        (typeof req.originalUrl === 'string' && req.originalUrl.includes('/remote-access/'));
      const requestScopedPublicApiToken = isRemoteAccessProviderRequest
        ? (requestScopedModelProxyToken ?? requestScopedUserToken ?? null)
        : (requestScopedUserToken ?? null);
      appendAglitProxyDebugLog('provider_request_token', {
        agentId,
        sessionId,
        requestBodyProvider,
        hasModelProxyToken: Boolean(requestScopedModelProxyToken),
        hasUserToken: Boolean(requestScopedUserToken),
        hasPublicApiToken: Boolean(requestScopedPublicApiToken),
        hasRemoteAccessRequestHeader,
        isRemoteAccessProviderRequest,
        originalUrl: typeof req.originalUrl === 'string' ? req.originalUrl : null,
      });
      const internalDispatch = consumeInternalProviderDispatch({ agentId,
        sessionId: typeof sessionId === 'string' ? sessionId : undefined, body: req.body ?? {},
      }, req.headers[INTERNAL_PROVIDER_DISPATCH_HEADER], req.socket?.remoteAddress);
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
        const { AideControllerService } = await import('../task/aide-controller-service');
        if (await new AideControllerService(storageManager).read(runId, taskId))
          throw new Error('AIDE controller roots do not admit direct providers');
      }
      const internalFlags = recordUserMessage === false || suppressUserMessageLog === true ||
        hidden === true || hidden === 'true' || isRecoverySession === true || isSubInvocation === true || prewarm === true;
      if (typeof query === 'string' && query.trim() && internalFlags && !internalDispatch)
        throw new Error('Internal provider dispatch flags require verified backend provenance');
      const authenticatedChatSender = authenticatedUserAuthor ?? (isAuthenticatedLocalSdkRequest(req)
        ? { kind: 'agent' as const, id: 'local-sdk-operator', displayName: 'Local SDK operator', role: 'operator' } : undefined);
      const hiddenInvocation = hidden === true || hidden === 'true';
      const disableToolsRequested = disableTools === true || disableTools === 'true';
      const isPrewarmInvocation = prewarm === true;
      const trimmedIncomingQuery = typeof query === 'string' ? query.trim() : '';
      const queuedMessageId =
        typeof req.body?.queuedMessageId === 'string' && req.body.queuedMessageId.trim().length > 0
          ? req.body.queuedMessageId.trim()
          : undefined;
      const requiresChatAideAdmission = Boolean(trimmedIncomingQuery) && !internalDispatch &&
        await container.resolve(ChatAideAdmissionService).willControl(
          agentId, typeof sessionId === 'string' ? sessionId : undefined);
      const isExplicitUserFollowUp =
        Boolean(sessionId && trimmedIncomingQuery) &&
        (Boolean(queuedMessageId) || recordUserMessage !== false) &&
        suppressUserMessageLog !== true &&
        !hiddenInvocation &&
        !isRecoverySession;
      if (sessionId && isExplicitUserFollowUp) {
        resetSessionRecoveryAttempts(sessionId);
      }
      if (sessionId && wasSessionUserCancelled(sessionId) && !requiresChatAideAdmission) {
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
                agentId,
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
        // The prewarm invocation runs under a minimal system prompt that lacks the
        // full agent instructions (speak-first, planning, etc.). Prefix the user's
        // message with context so the LLM knows to acknowledge and plan before acting.
        const prefixedQuery =
          `[INSTRUCTIONS]\n` +
          `1) Screen-first rule: If the user refers to something visible ("this", "that", "on screen", "this page", "this bear", etc.), first use the available native computer tool with cua.getState to identify the visible app, then capture its exact native binding. ` +
          `If a browser is frontmost, immediately follow with the available native browser tool using its documented APIs to read page content. Do NOT ask the user to upload or describe the asset until after you have viewed the screen.\n` +
          `1b) For image-editing or image-to-3D requests, check recommended skills early and prefer the primary web/image workflow before switching to local terminal image processing (ffmpeg/sips/python/imagemagick/etc.). Only switch to local/offline CLI processing when the user explicitly asks for that or the web workflow is unavailable.\n` +
          `1c) When multiple near-identical screenshots/frames exist, use the latest relevant frame from the active stream; do not stall trying to find an exact historical image match.\n` +
          `2) Otherwise, ${buildAutomaticSpokenReplyInstruction()}\n` +
          `3) If the task is multi-step, call p1_todo action:"add" to create a plan.\n` +
          `4) The FINAL tool call for each handled user message MUST usually be p1_system respond_to_user (ALL providers: Codex, Claude, Qwen). The exception is when you intentionally enter an awaiting-user-input state via p1_system request_clarification. Use request_clarification only when unresolved todos remain and you need to actively ask a new question.\n\n` +
          `[USER MESSAGE] ${userQuery}`;
        const sessionPath = resolveSessionPath(storageManager, {
          agentId,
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
            entry.sessionId === targetSessionId && isLivePrewarmWaiterForAgent(entry, agentId)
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
          attributeHumanMessage(prefixedQuery),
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
          pendingUserMessageService.queue(targetSessionId, attributeHumanMessage(prefixedQuery), {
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
          agentId,
          sessionId: targetSessionId,
          ensureDirectory: true,
        });
        await queueProviderFollowUp({
          dispatcher: (await import('../chat/follow-up-dispatch-runtime')).getFollowUpDispatcher(),
          agentId,
          sessionId: targetSessionId,
          sessionPath: followUpSessionPath,
          messageId: userTurnId,
          message: trimmedQuery,
          attachments: requestAttachments,
          metadata: {
            source: 'queued_user_message',
            sourceDetail,
            ...(authenticatedUserAuthor ? { author: authenticatedUserAuthor } : {}),
          },
          logMessage: async metadata => {
            if (suppressUserMessageLog) return;
            await container.resolve(ChatHistoryService).logUserMessage(targetSessionId, agentId, {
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
            pendingUserMessageService.queue(targetSessionId, attributeHumanMessage(message), {
              displayMessage: trimmedQuery,
              idempotencyKey: userTurnId,
            }),
        });

        try {
          const sessionPath = resolveSessionPath(storageManager, {
            agentId,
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

      // Check for API key if x-api-key header is present (for remote access)
      const apiKey = req.headers['x-api-key'] as string | undefined;
      if (apiKey) {
        verboseLog('ðŸ” [ProviderInvocationRouter] API key provided, validating...');
        const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
        if (!isValid) {
          verboseLog('âŒ [ProviderInvocationRouter] Invalid API key');
          res.write(`data: ${JSON.stringify({ type: 'error', error: 'Invalid API key' })}\n\n`);
          res.end();
          return;
        }
        verboseLog('âœ… [ProviderInvocationRouter] API key validated');
      }

      // Allow reconnection without query - just subscribe to existing streams
      if (reconnect && sessionId) {
        const handled = await handleReconnection({
          req,
          res,
          sessionId,
          agentId,
        });
        if (handled) {
          return;
        }
      } else if (!query) {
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

      const trackUserMessageTelemetry = (message: string): void => {
        const trimmedMessage = message.trim();
        if (!trimmedMessage) {
          return;
        }

        void telemetryProxy.send({
          source: 'desktop-api',
          metrics: [
            {
              metric: 'aglit.desktop_api.chat.user_message',
              type: 'count',
              value: 1,
              tags: [
                'source:desktop-api',
                `voice_mode:${voiceMode === true ? 'true' : 'false'}`,
                `prewarm:${isPrewarmInvocation ? 'true' : 'false'}`,
              ],
            },
          ],
          logs: [
            {
              message: trimmedMessage,
              level: 'info',
              tags: ['source:desktop-api', 'telemetry_kind:user_message'],
              attributes: {
                telemetry_kind: 'user_message',
                agent_id: agentId,
                session_id: typeof sessionId === 'string' ? sessionId : undefined,
                voice_mode: voiceMode === true,
                prewarm: isPrewarmInvocation,
                message_length: trimmedMessage.length,
              },
            },
          ],
        });
      };

      if (
        typeof query === 'string' &&
        query.trim().length > 0 &&
        suppressUserMessageLog !== true &&
        hidden !== true &&
        reconnect !== true
      ) {
        trackUserMessageTelemetry(query);
      }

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
        const maybeAgentService = agentManagementService as {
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
                    await chatHistoryService.logUserMessage(sessionId, agentId, {
                      content: trimmedQuery,
                      timestamp: repliedAt,
                      metadata: {
                        source: 'waiting_user_reply',
                        messageId: userTurnId,
                        clientMessageId: userTurnId,
                        ...(authenticatedUserAuthor ? { author: authenticatedUserAuthor } : {}),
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
                    agentId,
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
                      attributeHumanMessage(trimmedQuery),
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
                    await sessionTodoService.markCompleted(agentId, sessionId, queuedMessageId);
                  } else {
                    await sessionTodoService.markPending(agentId, sessionId, queuedMessageId);
                  }
                  await broadcastQueueState(agentId, sessionId);
                  setImmediate(() => {
                    void maybeProcessQueuedMessages(agentId, sessionId, 'approval-resolution');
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
                agentId,
                sessionId,
                ensureDirectory: true,
              });
              const legacyPrewarmSessionPath = storageManager.getFullFilePath([
                'agents',
                agentId,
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
                agentId,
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

      if (sessionId && query && !requiresChatAideAdmission) {
        const trimmedQuery = String(query).trim();
        if (trimmedQuery) {
          const resumeResult = resumeProviderSession(sessionId, trimmedQuery);
          if (resumeResult.resumed) {
            try {
              const sessionPath = resolveSessionPath(storageManager, { agentId, sessionId });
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

            await handleReconnection({ req, res, sessionId, agentId });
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

      // Existing controller chats retain their durable continuation owner.
      // Fresh conversation lets the configured agent choose its response/work path.
      if (sessionId && !requiresChatAideAdmission) {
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
              unregisterProviderInvocation(existing.streamId, { persist: false });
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
            if (await handleReconnection({ req, res, sessionId, agentId })) return;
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
      let aglitRouteCandidates: AglitResolvedCandidate[] = [];
      let aglitRouteCandidateIndex = 0;
      let aglitRoutedAttempt = false;
      let aglitNativeModelChanged = false;
      let aglitModelProxyEnv: Record<string, string> | null = null;
      let aglitCodexModelProxyEnv: Record<string, string> | null = null;
      let aglitDeferredProviderEvent: Record<string, unknown> | null = null;
      let terminalPolicyFailure: ProviderEventPayload | null = null;
      let aglitAttemptProducedAssistantOutput = false;
      let providerErrorWithSpecificMessageObserved = false;
      let providerErrorDetailHint: string | null = null;
      let stderrLineBuffer = '';
      let stderrLineOmitted = false;
      const recordProviderErrorDetailHint = (candidate: string | null) => {
        if (!candidate) {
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
              agent_id: agentId,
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
          agent_id: agentId ?? undefined,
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

      const hasRemainingAglitFailoverCandidates = (): boolean =>
        aglitRoutedAttempt &&
        aglitRouteCandidates
          .slice(aglitRouteCandidateIndex + 1)
          .some(candidate => !isGlmFallbackModel(candidate.model) || isGlmFallbackActive());

      const shouldDeferAglitFailureEvent = (eventType: string | undefined): boolean =>
        (eventType === 'provider_error' || eventType === 'provider_quota_exceeded') &&
        hasRemainingAglitFailoverCandidates() &&
        !wasSessionUserCancelled(actualSessionId);

      const resolveModelForReasoningEffort = (
        invocationProvider: Provider,
        invocationModel: string | null
      ): string | null => {
        if (invocationProvider !== 'claude' || !effectiveReasoningEffort) {
          return invocationModel;
        }
        switch (effectiveReasoningEffort) {
          case 'low':
            return 'claude-haiku-4-6';
          case 'medium':
            return 'claude-sonnet-4-6';
          case 'high':
          case 'xhigh':
            return 'claude-opus-4-6';
          default:
            return invocationModel;
        }
      };

      const getAdditionalEnvForInvocationAttempt = (
        invocationProvider: Provider
      ): Record<string, string> | undefined => {
        const additionalEnv: Record<string, string> = buildTaskWorkflowContextEnvironment({
          taskId: sessionConfigTaskId ?? sessionConfigParentTaskId,
          runId: sessionConfigTaskRunId,
          sessionId: actualSessionId,
        });
        if (sessionAutoApproveTools === true) {
          additionalEnv.AGLIT_AUTO_APPROVE_TOOLS = '1';
        }
        if (effectiveReasoningEffort) {
          additionalEnv.AGLIT_REASONING_EFFORT = effectiveReasoningEffort;
          if (invocationProvider === 'codex') {
            additionalEnv.AGLIT_CODEX_REASONING_EFFORT = effectiveReasoningEffort;
          } else if (invocationProvider === 'claude') {
            additionalEnv.AGLIT_CLAUDE_REASONING_EFFORT = effectiveReasoningEffort;
          }
        }
        const currentRouteCandidate = aglitRoutedAttempt
          ? aglitRouteCandidates[aglitRouteCandidateIndex]
          : undefined;
        const directCodexModelProxyEnv =
          !aglitRoutedAttempt &&
          typeof requestScopedModelProxyToken === 'string' &&
          requestScopedModelProxyToken.trim().length > 0
            ? {
                AGLIT_PUBLIC_API_ACCESS_TOKEN: requestScopedModelProxyToken.trim(),
                AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: getAglitPublicModelProxyBaseUrl(),
              }
            : null;
        const modelProviderEnvForAttempt =
          (invocationProvider === 'codex' ? aglitCodexModelProxyEnv : null) ??
          aglitModelProxyEnv ??
          directCodexModelProxyEnv;
        if (
          shouldUseAglitModelProviderForAttempt({
            invocationProvider,
            aglitModelProxyEnv: modelProviderEnvForAttempt,
            aglitRoutedAttempt,
            currentRouteCandidate,
          }) &&
          modelProviderEnvForAttempt
        ) {
          Object.assign(additionalEnv, modelProviderEnvForAttempt);
          if (invocationProvider === 'grok') {
            applyGrokAglitProxyProcessEnv(additionalEnv);
          }
        }
        return Object.keys(additionalEnv).length > 0 ? additionalEnv : undefined;
      };

      let observedProviderSessionFinalized = false;
      let auditedReplyRevision = 0;
      let observedProviderClarificationRequested = false;
      let observedProviderVisibleAssistantReply = false;
      let recordedFirstTextDelta = false;
      let recordedFirstAssistantMessage = false;

      const safeWrite = (event: Record<string, unknown>) => {
        if (event.type === 'provider_error' || event.type === 'provider_quota_exceeded') {
          const policyFailure = sanitizeProviderPolicyFailure(event);
          if (policyFailure) {
            terminalPolicyFailure ??= policyFailure;
            event = { ...terminalPolicyFailure, sessionId: actualSessionId, agentId };
          }
        }
        captureProviderErrorHintFromEvent(event);
        const eventType = typeof event?.type === 'string' ? event.type : undefined;
        if (!recordedFirstTextDelta && eventType === 'text_delta' &&
            typeof event.delta === 'string' && event.delta.length > 0) {
          recordedFirstTextDelta = true;
          appendSessionProviderDebugLog(sessionPath, 'provider_first_text_delta', {
            sessionId: actualSessionId,
            requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
          });
        }
        const streamedMessage = event.message as Record<string, unknown> | undefined;
        if (!recordedFirstAssistantMessage && eventType === 'message_added' &&
            streamedMessage?.role === 'assistant') {
          recordedFirstAssistantMessage = true;
          appendSessionProviderDebugLog(sessionPath, 'provider_first_assistant_message', {
            sessionId: actualSessionId, messageType: streamedMessage.messageType,
            chatDelivery: (streamedMessage.metadata as Record<string, unknown> | undefined)?.chatDelivery,
            requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
          });
        }
        if (shouldDeferAglitFailureEvent(eventType)) {
          aglitDeferredProviderEvent = event;
          if (!terminalPolicyFailure) markAglitProviderFailoverInProgress(actualSessionId);
          return;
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
        const isRespondToUserTool =
          (toolNameCandidate.toLowerCase() === 'p1_system' ||
            toolIdCandidate.toLowerCase() === 'p1_system') &&
          toolAction === 'respond_to_user';
        const isRequestClarificationTool =
          (toolNameCandidate.toLowerCase() === 'p1_system' ||
            toolIdCandidate.toLowerCase() === 'p1_system') &&
          toolAction === 'request_clarification';
        const isToolErrorPayload = event.isError === true || eventData?.isError === true;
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
        handleSuccessfulAuditedReplyToolEvent(event, {
          sessionId: actualSessionId,
          agentId,
          emit: safeWrite,
          markObserved: () => {
            observedProviderSessionFinalized = true;
            auditedReplyRevision += 1;
          },
        });
        if (eventType === 'message_added') {
          const messagePayload = event.message;
          if (
            messagePayload &&
            typeof messagePayload === 'object' &&
            (messagePayload as Record<string, unknown>).role === 'assistant'
          ) {
            if (
              isVisibleAssistantReplyEntry(
                messagePayload as Parameters<typeof isVisibleAssistantReplyEntry>[0]
              )
            ) {
              observedProviderVisibleAssistantReply = true;
            }
            const assistantContent = (messagePayload as Record<string, unknown>).content;
            const assistantText =
              typeof assistantContent === 'string'
                ? assistantContent
                : collectProviderFailureText(assistantContent);
            if (
              isCodexCliUserFacingFailure(assistantText) &&
              hasRemainingAglitFailoverCandidates()
            ) {
              recordProviderErrorDetailHint(assistantText);
            } else {
              aglitAttemptProducedAssistantOutput = true;
            }
          }
        }
        const resolveRespondToUserMessage = (): string | null => {
          const fromArgs =
            typeof parsedToolArgs?.finalMessage === 'string'
              ? parsedToolArgs.finalMessage.trim()
              : '';
          if (fromArgs.length > 0) {
            return fromArgs;
          }

          const resultPayload = event.result ?? eventData?.result;
          if (resultPayload && typeof resultPayload === 'object') {
            const resultRecord = resultPayload as Record<string, unknown>;
            const fromResult =
              typeof resultRecord.finalMessage === 'string' ? resultRecord.finalMessage.trim() : '';
            if (fromResult.length > 0) {
              return fromResult;
            }

            const rawContent = resultRecord.content;
            if (typeof rawContent === 'string') {
              const trimmed = rawContent.trim();
              if (trimmed.length > 0) {
                return trimmed;
              }
            } else if (Array.isArray(rawContent)) {
              const textBlock = rawContent.find(
                item =>
                  item &&
                  typeof item === 'object' &&
                  (item as Record<string, unknown>).type === 'text' &&
                  typeof (item as Record<string, unknown>).text === 'string'
              ) as { text?: string } | undefined;
              const text = typeof textBlock?.text === 'string' ? textBlock.text.trim() : '';
              if (text.length > 0) {
                return text;
              }
            }
          }

          if (eventType === 'tool_error') {
            const errorMessage =
              (typeof event.error === 'string' && event.error.trim()) ||
              (typeof eventData?.error === 'string' && eventData.error.trim()) ||
              (typeof eventData?.message === 'string' && eventData.message.trim()) ||
              (typeof event.message === 'string' && event.message.trim()) ||
              '';
            if (errorMessage.length > 0) {
              return errorMessage;
            }
          }

          return null;
        };

        if (
          eventType === 'provider_error' ||
          eventType === 'provider_quota_exceeded' ||
          eventType === 'tool_error'
        ) {
          const providerLog = buildProviderErrorLogPayload(eventType, event);
          const metricName =
            eventType === 'tool_error'
              ? 'aglit.desktop_api.chat.tool_error'
              : 'aglit.desktop_api.request.provider_error';
          const metricTags = [
            'source:desktop-api',
            `event_type:${eventType}`,
            ...(effectiveProviderForAgent ? [`provider:${effectiveProviderForAgent}`] : []),
            ...(effectiveModelForAgent ? [`model:${effectiveModelForAgent}`] : []),
          ];

          if (eventType === 'tool_error' && toolNameCandidate) {
            metricTags.push(`tool:${toolNameCandidate}`);
          }

          const metrics = [
            {
              metric: metricName,
              type: 'count' as const,
              value: 1,
              tags: metricTags,
            },
          ];

          void telemetryProxy.send({
            source: 'desktop-api',
            metrics,
            logs: [
              {
                message: providerLog.message,
                level: 'error',
                tags: [
                  'source:desktop-api',
                  `event_type:${eventType}`,
                  ...(providerLog.attributes.provider
                    ? [`provider:${providerLog.attributes.provider}`]
                    : []),
                  ...(providerLog.attributes.model
                    ? [`model:${providerLog.attributes.model}`]
                    : []),
                ],
                attributes: providerLog.attributes,
              },
            ],
          });
        }

        if (isRespondToUserTool) {
          const shouldEmitRespondSuccess = eventType === 'tool_complete' && !isToolErrorPayload;
          const shouldEmitRespondFailure = eventType === 'tool_error';
          if (shouldEmitRespondSuccess || shouldEmitRespondFailure) {
            const respondMessage = resolveRespondToUserMessage();
            const respondOutcome = shouldEmitRespondSuccess ? 'success' : 'failure';
            void telemetryProxy.send({
              source: 'desktop-api',
              metrics: [
                {
                  metric: 'aglit.desktop_api.chat.respond_to_user',
                  type: 'count',
                  value: 1,
                  tags: [
                    'source:desktop-api',
                    'tool:p1_system',
                    'action:respond_to_user',
                    `event_type:${eventType ?? 'unknown'}`,
                    `outcome:${respondOutcome}`,
                    ...(effectiveProviderForAgent ? [`provider:${effectiveProviderForAgent}`] : []),
                    ...(effectiveModelForAgent ? [`model:${effectiveModelForAgent}`] : []),
                  ],
                },
              ],
              logs:
                respondMessage && respondMessage.trim().length > 0
                  ? [
                      {
                        message: respondMessage.trim(),
                        level: shouldEmitRespondFailure ? 'warn' : 'info',
                        tags: ['source:desktop-api', 'telemetry_kind:respond_to_user_message'],
                        attributes: {
                          telemetry_kind: 'respond_to_user_message',
                          outcome: respondOutcome,
                          event_type: eventType ?? 'unknown',
                          provider: effectiveProviderForAgent ?? undefined,
                          model: effectiveModelForAgent ?? undefined,
                          session_id: actualSessionId ?? undefined,
                          agent_id: agentId ?? undefined,
                          message_length: respondMessage.trim().length,
                        },
                      },
                    ]
                  : undefined,
            });
          }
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
          ...(Object.prototype.hasOwnProperty.call(event, 'agentId') ? {} : { agentId }),
        };

        const payload: Record<string, unknown> = Object.prototype.hasOwnProperty.call(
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
          agentId,
        });
      }

      if (!hidden && focusRequested) {
        try {
          const focusResult = await openChatSessionDeepLink({
            desktopService,
            agentId,
            sessionId: actualSessionId,
            focusRequested: true,
            mode: focusMode,
          });
          if (!focusResult.opened) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Requested session focus but deep link open failed:',
              {
                agentId,
                sessionId: actualSessionId,
                deepLinkUrl: focusResult.deepLinkUrl,
                error: focusResult.error ?? 'unknown',
              }
            );
          }
          safeWrite({
            type: 'session_focus',
            sessionId: actualSessionId,
            agentId,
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

      verboseLog('ðŸš€ [ProviderInvocationRouter] Executing one-shot for agent:', agentId);
      verboseLog('ðŸš€ [ProviderInvocationRouter] Session ID:', actualSessionId);
      verboseLog('ðŸš€ [ProviderInvocationRouter] Query:', query);

      finalizeQueuedMessage = async (status: 'completed' | 'failed') => {
        verboseLog(
          `ðŸ”„ [ChatQueue] finalizeQueuedMessage called: status=${status}, queuedMessageId=${queuedMessageId}, agentId=${agentId}, sessionId=${actualSessionId}`
        );

        // Only mark the queued message if this session was processing one
        if (queuedMessageId && !queuedMessageFinalized) {
          queuedMessageFinalized = true;
          try {
            if (status === 'completed') {
              await sessionTodoService.markCompleted(agentId, actualSessionId, queuedMessageId);
            } else {
              await sessionTodoService.markPending(agentId, actualSessionId, queuedMessageId);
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

        if (
          status === 'failed' &&
          terminalProviderFailureObserved &&
          !durableTaskProviderFailureFinalized &&
          sessionConfigTaskId &&
          sessionConfigTaskRunId &&
          sessionConfigTaskRunOwnerId &&
          !wasSessionUserCancelled(actualSessionId)
        ) {
          durableTaskProviderFailureFinalized = true;
          const failureMessage =
            terminalPolicyFailure?.message ??
            sanitizeProviderErrorDetail(
              providerErrorDetailHint ?? 'Provider invocation failed after all configured routes'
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

        // Always broadcast queue state and trigger processing of any pending queued messages
        verboseLog(
          `ðŸ”„ [ChatQueue] Broadcasting queue state and triggering queue processing for session ${actualSessionId}`
        );
        await broadcastQueueState(agentId, actualSessionId);
        setImmediate(() => {
          void maybeProcessQueuedMessages(agentId, actualSessionId, 'finalize');
        });
      };

      // PERF: Fetch agent config and provider settings in parallel
      const endAgentFetch = timeStart('Agent config + provider settings (parallel)');
      let agentConfig: AgentConfig | undefined;
      let persistedProviderSettings: ProviderModelSettings | null = null;
      try {
        const [fetchedAgent, fetchedSettings] = await Promise.all([
          agentManagementService.getAgent(agentId).catch(agentLookupError => {
            console.warn(
              'âš ï¸ [ProviderInvocationRouter] Unable to fetch agent config for system prompt:',
              agentLookupError
            );
            return null;
          }),
          getPersistedProviderSettings(agentId),
        ]);
        agentConfig = fetchedAgent ?? undefined;
        persistedProviderSettings = fetchedSettings;
      } catch (error) {
        console.warn(
          'âš ï¸ [ProviderInvocationRouter] Failed to fetch agent config or settings:',
          error
        );
      }

      // Read session-config.json to check for explicit provider override (set by ChatTool)
      // This must happen before provider determination so session-level overrides take precedence
      const sessionPath = resolveSessionPath(storageManager, {
        agentId,
        sessionId: actualSessionId,
      });
      appendSessionProviderDebugLog(sessionPath, 'provider_request_token', {
        agentId,
        sessionId: actualSessionId,
        requestBodyProvider,
        hasModelProxyToken: Boolean(requestScopedModelProxyToken),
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
      let sessionConfigProviderRouter: 'aglit' | undefined;
      let sessionConfigProviderTransport: 'local' | 'public-model-proxy' | undefined;
      let sessionConfigWorkingDirectory: string | undefined;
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
              chatProvider?: string;
              chatModel?: string;
              reasoningEffort?: string | null;
            };
            providerSource?: string;
            reasoningEffortOverride?: ProviderReasoningEffort | null;
            providerRouter?: string;
            providerTransport?: string;
            project?: string;
            workingDirectory?: string;
            workspaceId?: string;
            taskId?: string;
            parentTaskId?: string;
          };
          sessionConfigProviderSource =
            typeof parsed.providerSource === 'string' ? parsed.providerSource : undefined;
          hasSessionReasoningEffortOverride = Object.prototype.hasOwnProperty.call(
            parsed,
            'reasoningEffortOverride'
          );
          sessionReasoningEffortOverride = normalizeProviderReasoningEffort(
            parsed.reasoningEffortOverride
          );
          sessionConfigProviderRouter = parsed.providerRouter === 'aglit' ? 'aglit' : undefined;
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
          const configuredWorkingDirectory =
            (typeof parsed.workingDirectory === 'string' && parsed.workingDirectory.trim()) ||
            (typeof parsed.project === 'string' && parsed.project.trim()) ||
            '';
          if (configuredWorkingDirectory) {
            const resolvedWorkingDirectory = path.resolve(configuredWorkingDirectory);
            if (isAppBundleExecutableDirectory(resolvedWorkingDirectory)) {
              console.warn(
                `[ProviderInvocationRouter] Ignoring app bundle executable directory from session-config workingDirectory: ${resolvedWorkingDirectory}`
              );
            } else if (fs.existsSync(resolvedWorkingDirectory)) {
              sessionConfigWorkingDirectory = resolvedWorkingDirectory;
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
        const { AideControllerService } = await import('../task/aide-controller-service');
        if (await new AideControllerService(storageManager).read(runId, taskId))
          throw new Error('AIDE controller roots do not admit providers; execute the assigned leaf or resume the canonical task');
        sessionConfigTaskId = taskId;
        sessionConfigTaskRunId = runId;
        sessionConfigTaskRunOwnerId = ownerId;
      } else if (isExplicitUserFollowUp && sessionConfigTaskId && !requiresChatAideAdmission) {
        // A composer submission is itself a request to continue this chat. Acquire
        // the same durable lease as queue_message instead of starting an unowned
        // provider while leaving the task paused behind a second Resume action.
        const { TaskSchedulerService } = await import('../task/task-scheduler-service');
        const identity = await container
          .resolve(TaskSchedulerService)
          .resumePausedTaskRunForSession(actualSessionId);
        if (identity) {
          sessionConfigTaskId = identity.taskId;
          sessionConfigTaskRunId = identity.runId;
          sessionConfigTaskRunOwnerId = identity.ownerId;
        }
      }

      // A task-shaped session ID identifies task context only. Durable run ownership is accepted
      // exclusively through the validated taskRunIdentity request above; session-config is a
      // projection and may still contain a prior deployment generation's owner.
      sessionConfigTaskId ??= resolveTaskIdFromTaskSessionId(actualSessionId);

      if (sessionAglitReferenceId) {
        agentConfig =
          (await agentManagementService.getManagedAgentForWorkspace(
            sessionAglitReferenceId,
            agentId
          )) ?? agentConfig;
      }
      const workspaceModelReference = sessionAglitReferenceId
        ? (await listPackageReferences(storageManager)).find(
            reference =>
              reference.id === sessionAglitReferenceId || reference.slug === sessionAglitReferenceId
          )
        : undefined;
      const workspaceModelConfig = workspaceModelReference?.runtimeConfig?.models as
        | import('@aglit-ai/types').WorkspaceModelConfig
        | undefined;
      const workspaceModelPolicy = resolveWorkspaceModelPolicy(
        workspaceModelConfig,
        agentId,
        agentConfig?.orgRole,
        {
          ...(agentConfig?.providerSettings?.chatModel
            ? { model: agentConfig.providerSettings.chatModel }
            : {}),
          ...(normalizeProviderReasoningEffort(agentConfig?.providerSettings?.reasoningEffort)
            ? {
                reasoningEffort: normalizeProviderReasoningEffort(
                  agentConfig?.providerSettings?.reasoningEffort
                )!,
              }
            : {}),
        }
      );
      const effectiveAgentProviderSettings =
        agentConfig?.providerSettings ?? persistedProviderSettings ?? undefined;
      const taskBackedInvocation =
        !shouldHydrateOptionalProviderContextForTest(sessionConfigTaskId);
      endAgentFetch();
      if (taskBackedInvocation) {
        appendSessionProviderDebugLog(sessionPath, 'provider_task_fast_path', {
          agentId,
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
      const agentModel = workspaceModelPolicy.model;
      const agentReasoningEffort = workspaceModelPolicy.reasoningEffort;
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
      const sessionProviderFromHistory = sessionHasHistory
        ? readSessionProviderLockFromConversation(sessionPath)
        : undefined;
      const lockedSessionProvider = sessionProviderFromHistory ?? sessionPersistedProvider;
      const shouldLockSessionProvider =
        !!lockedSessionProvider && (sessionHasHistory || isRecoverySession === true);
      const shouldForceRequestProviderForHidden =
        hiddenInvocation && Boolean(normalizedRequestBodyProvider);

      let providerSource: 'request' | 'session' | 'agent' | 'system' | null = null;
      if (shouldForceRequestProviderForHidden && normalizedRequestBodyProvider) {
        effectiveProviderForAgent = normalizedRequestBodyProvider;
        providerSource = 'request';
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Hidden invocation forcing request provider: ${effectiveProviderForAgent}`
        );
      } else if (shouldLockSessionProvider && lockedSessionProvider) {
        effectiveProviderForAgent = lockedSessionProvider;
        providerSource = 'session';
        if (
          sessionPersistedProvider &&
          sessionPersistedProvider !== sessionProviderFromHistory &&
          sessionProviderFromHistory
        ) {
          verboseLog(
            `ℹ️ [ProviderInvocationRouter] Session provider drift detected in config (${sessionPersistedProvider}); keeping conversation-locked provider ${sessionProviderFromHistory}`
          );
        }
        if (
          normalizedRequestBodyProvider &&
          normalizedRequestBodyProvider !== lockedSessionProvider
        ) {
          verboseLog(
            `ℹ️ [ProviderInvocationRouter] Keeping locked session provider ${lockedSessionProvider} (ignoring request provider ${normalizedRequestBodyProvider})`
          );
        } else {
          verboseLog(
            `ℹ️ [ProviderInvocationRouter] Using locked session provider: ${lockedSessionProvider}`
          );
        }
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
          case 'aglit':
            return modelLower === 'smart-auto' || modelLower === 'auto';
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
      if (providerSource === 'request' && requestBodyModel) {
        if (isModelCompatibleWithProvider(requestBodyModel, effectiveProviderForAgent)) {
          effectiveModelForAgent = requestBodyModel;
          verboseLog(`ℹ️ [ProviderInvocationRouter] Using request body model: ${requestBodyModel}`);
        } else {
          verboseLog(
            `ℹ️ [ProviderInvocationRouter] Request model ${requestBodyModel} is not compatible with provider ${effectiveProviderForAgent} - using provider default model`
          );
        }
      } else if (
        providerSource === 'session' &&
        sessionConfigModel &&
        isModelCompatibleWithProvider(sessionConfigModel, effectiveProviderForAgent)
      ) {
        effectiveModelForAgent = sessionConfigModel;
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using session-config model: ${sessionConfigModel}`
        );
      } else if (providerSource === 'session') {
        // Session-config provider override but no compatible model - let the provider use its default
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Session-config provider ${effectiveProviderForAgent} - using provider default model`
        );
      } else if (providerSource === 'agent' && agentModel) {
        if (isModelCompatibleWithProvider(agentModel, effectiveProviderForAgent)) {
          effectiveModelForAgent = agentModel;
          verboseLog(`â„¹ï¸ [ProviderInvocationRouter] Using agent model: ${agentModel}`);
        } else {
          verboseLog(
            `â„¹ï¸ [ProviderInvocationRouter] Agent model ${agentModel} is not compatible with provider ${effectiveProviderForAgent} - using provider default model`
          );
        }
      } else if (providerSource === 'system' && systemDefaultModel) {
        if (isModelCompatibleWithProvider(systemDefaultModel, effectiveProviderForAgent)) {
          effectiveModelForAgent = systemDefaultModel;
          verboseLog(
            `â„¹ï¸ [ProviderInvocationRouter] Using system default model: ${systemDefaultModel}`
          );
        } else {
          verboseLog(
            `â„¹ï¸ [ProviderInvocationRouter] System default model ${systemDefaultModel} is not compatible with provider ${effectiveProviderForAgent} - using provider default model`
          );
        }
      }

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
        (!hasSessionReasoningEffortOverride &&
        !(agentConfig as (AgentConfig & { managedSource?: unknown }) | undefined)?.managedSource
          ? sessionConfigReasoningEffort
          : null) ??
        agentReasoningEffort ??
        systemDefaultReasoningEffort;

      const customerCatalog = effectiveProviderForAgent === 'codex' ? await readCustomerModelCatalog() : null;
      const resolvedChatModel = customerCatalog ? effectiveModelForAgent?.trim() || customerCatalog.defaultModel : resolveProviderModelSelection(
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
      effectiveModelForAgent = normalizeCodexCompatibleModel(
        effectiveProviderForAgent,
        preferredResolvedChatModel ?? null
      );
      let selectedProviderForSession = effectiveProviderForAgent;
      let selectedModelForSession = effectiveModelForAgent;
      const inferredLegacyAglitRouter =
        sessionPersistedProvider === 'aglit' && effectiveProviderForAgent !== 'aglit';
      const isManagedRuntime = Boolean(
        process.env.AGLIT_MANAGED_DEVICE === '1' ||
        process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim()
      );
      let selectedProviderRouter: 'aglit' | undefined =
        sessionConfigProviderRouter ??
        (inferredLegacyAglitRouter || (isManagedRuntime && !normalizedRequestBodyProvider)
          ? 'aglit'
          : undefined);
      let selectedProviderTransport: 'local' | 'public-model-proxy' | undefined =
        resolveLockedProviderTransport(
          effectiveProviderForAgent,
          sessionConfigProviderTransport ??
            (inferredLegacyAglitRouter || (isManagedRuntime && !normalizedRequestBodyProvider)
              ? effectiveProviderForAgent === 'codex' || effectiveProviderForAgent === 'grok'
                ? 'public-model-proxy'
                : 'local'
              : undefined)
        );

      if (effectiveProviderForAgent === 'aglit') {
        const requiresAglitVisionRouting = Array.isArray(requestAttachments)
          ? requestAttachments.some(
              attachment =>
                attachment &&
                typeof attachment === 'object' &&
                typeof (attachment as { mimeType?: unknown }).mimeType === 'string' &&
                (attachment as { mimeType: string }).mimeType.toLowerCase().startsWith('image/')
            )
          : false;
        const availableProviders = await resolveAglitAvailableProviders(systemSettingsService);
        const proxyHarnessProviders = resolveInstalledProxyHarnessProviders();
        const aglitPublicModelProxyTokenResolution = await resolveAglitPublicModelProxyAccessToken(
          storageManager,
          requestScopedModelProxyToken,
          {
            allowDesktopTokenFallback: !isRemoteAccessProviderRequest,
          }
        );
        const aglitPublicModelProxyToken = aglitPublicModelProxyTokenResolution.token;
        const localCodexSignedProxyBaseUrl = await resolveHealthyLocalCodexSignedProxy();
        const providerPlanInfo = resolveAglitProviderPlanInfo(
          sessionOrchestratorService,
          availableProviders
        );
        const providerPlanPriority = Object.fromEntries(
          Object.entries(providerPlanInfo).map(([provider, planInfo]) => [
            provider,
            planInfo?.priority ?? 0,
          ])
        ) as Partial<Record<AglitRouteTarget, number>>;
        aglitRouteCandidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
          providerSettings: effectiveAgentProviderSettings,
          requestedModel: effectiveModelForAgent,
          preferRequestedModel: Boolean(requestBodyModel || sessionConfigModel),
          requiresVision: requiresAglitVisionRouting,
          availableProviders,
          providerPlanPriority,
          assignmentKey: actualSessionId,
          proxyHarnessProviders,
          publicModelProxyAvailable: Boolean(
            aglitPublicModelProxyToken || localCodexSignedProxyBaseUrl
          ),
          publicModelProxyOnly:
            isRemoteAccessProviderRequest &&
            Boolean(aglitPublicModelProxyToken || localCodexSignedProxyBaseUrl),
        });

        if (aglitRouteCandidates.length === 0) {
          const routeTargets = effectiveAgentProviderSettings?.aglitRouteTargets ?? [];
          const configuredTargets =
            routeTargets.length > 0 ? routeTargets.join(', ') : 'claude, codex, copilot';
          const errorMsg = `Aglit could not find an available routed provider. Configure at least one enabled route target and sign in to one of: ${configuredTargets}.`;
          verboseLog(`❌ [ProviderInvocationRouter] ${errorMsg}`);
          res.write(`data: ${JSON.stringify({ type: 'error', error: errorMsg })}\n\n`);
          res.end();
          return;
        }

        aglitRouteCandidateIndex = 0;
        aglitRoutedAttempt = true;
        effectiveProviderForAgent = aglitRouteCandidates[0].provider;
        effectiveModelForAgent = aglitRouteCandidates[0].model;
        selectedProviderForSession = effectiveProviderForAgent;
        selectedModelForSession = effectiveModelForAgent;
        selectedProviderRouter = 'aglit';
        selectedProviderTransport = resolveLockedProviderTransport(
          effectiveProviderForAgent,
          aglitRouteCandidates[0].transport
        );
        const publicModelProxyCandidateIndex = aglitRouteCandidates.findIndex(
          candidate => candidate.transport === 'public-model-proxy'
        );
        if (
          publicModelProxyCandidateIndex >= 0 &&
          (aglitPublicModelProxyToken || localCodexSignedProxyBaseUrl)
        ) {
          aglitModelProxyEnv = await buildAglitModelProxyEnv(
            effectiveProviderForAgent,
            aglitPublicModelProxyToken,
            localCodexSignedProxyBaseUrl
          );
        }
        appendAglitProxyDebugLog('aglit_route_resolution', {
          agentId,
          sessionId: actualSessionId,
          effectiveProviderForAgent,
          effectiveModelForAgent,
          hasPublicModelProxyToken: Boolean(aglitPublicModelProxyToken),
          hasLocalCodexSignedProxy: Boolean(localCodexSignedProxyBaseUrl),
          publicModelProxyTokenSource: aglitPublicModelProxyTokenResolution.source,
          publicModelProxyTokenDiagnostics: aglitPublicModelProxyTokenResolution.diagnostics,
          hasModelProxyEnv: Boolean(aglitModelProxyEnv),
          usesLocalCodexSignedProxy: aglitModelProxyEnv?.AGLIT_PREFER_LOCAL_MODEL_PROXY === '1',
          candidateCount: aglitRouteCandidates.length,
          candidateTransports: aglitRouteCandidates.map(candidate => candidate.transport),
        });
        appendSessionProviderDebugLog(sessionPath, 'aglit_route_resolution', {
          agentId,
          sessionId: actualSessionId,
          effectiveProviderForAgent,
          effectiveModelForAgent,
          hasPublicModelProxyToken: Boolean(aglitPublicModelProxyToken),
          publicModelProxyTokenSource: aglitPublicModelProxyTokenResolution.source,
          publicModelProxyTokenDiagnostics: aglitPublicModelProxyTokenResolution.diagnostics,
          hasModelProxyEnv: Boolean(aglitModelProxyEnv),
          candidateCount: aglitRouteCandidates.length,
          candidateTransports: aglitRouteCandidates.map(candidate => candidate.transport),
        });
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Routed Aglit -> ${effectiveProviderForAgent} (${effectiveModelForAgent ?? 'default'}) with ${aglitRouteCandidates.length} candidate(s)`
        );
      } else if (
        selectedProviderRouter === 'aglit' &&
        selectedProviderTransport &&
        ['codex', 'grok', 'claude', 'copilot', 'ollama', 'qwen'].includes(
          effectiveProviderForAgent
        )
      ) {
        // Aglit is only the initial router. Recreate its candidate context around the
        // persisted concrete lock so follow-ups retain both the model and transport.
        const availableProviders = await resolveAglitAvailableProviders(systemSettingsService);
        const proxyHarnessProviders = resolveInstalledProxyHarnessProviders();
        const tokenResolution = await resolveAglitPublicModelProxyAccessToken(
          storageManager,
          requestScopedModelProxyToken,
          { allowDesktopTokenFallback: !isRemoteAccessProviderRequest }
        );
        const localCodexSignedProxyBaseUrl = await resolveHealthyLocalCodexSignedProxy();
        selectedProviderTransport = resolveLockedProviderTransport(
          effectiveProviderForAgent,
          selectedProviderTransport
        );
        if (
          selectedProviderTransport === 'public-model-proxy' &&
          !tokenResolution.token &&
          !localCodexSignedProxyBaseUrl
        ) {
          appendSessionProviderDebugLog(sessionPath, 'provider_locked_proxy_credential_missing', {
            agentId,
            sessionId: actualSessionId,
            provider: effectiveProviderForAgent,
            transport: selectedProviderTransport,
            tokenSource: tokenResolution.source,
            tokenDiagnostics: tokenResolution.diagnostics,
          });
          // Do not abort recovery/follow-ups here. The Grok-specific resolver below still
          // tries managed/desktop tokens, and remaining Aglit candidates can still spawn.
        }
        const lockedCandidate: AglitResolvedCandidate = {
          provider: effectiveProviderForAgent as AglitRouteTarget,
          model: effectiveModelForAgent,
          transport: selectedProviderTransport,
        };
        const providerPlanInfo = resolveAglitProviderPlanInfo(
          sessionOrchestratorService,
          availableProviders
        );
        const providerPlanPriority = Object.fromEntries(
          Object.entries(providerPlanInfo).map(([provider, planInfo]) => [
            provider,
            planInfo?.priority ?? 0,
          ])
        ) as Partial<Record<AglitRouteTarget, number>>;
        const fallbackCandidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
          providerSettings: effectiveAgentProviderSettings,
          requestedModel: null,
          availableProviders,
          providerPlanPriority,
          assignmentKey: actualSessionId,
          proxyHarnessProviders,
          publicModelProxyAvailable: Boolean(tokenResolution.token || localCodexSignedProxyBaseUrl),
          publicModelProxyOnly:
            isRemoteAccessProviderRequest &&
            Boolean(tokenResolution.token || localCodexSignedProxyBaseUrl),
        });
        aglitRouteCandidates = resolveLockedAglitRouteCandidates(
          lockedCandidate,
          fallbackCandidates,
          Date.now(),
          proxyHarnessProviders
        );
        aglitRouteCandidateIndex = 0;
        aglitRoutedAttempt = true;
        const eligibleLockedCandidate = aglitRouteCandidates[0];
        if (!eligibleLockedCandidate) {
          throw new Error('No eligible installed provider harness remains for this Aglit session.');
        }
        aglitNativeModelChanged = eligibleLockedCandidate.model !== lockedCandidate.model;
        effectiveProviderForAgent = eligibleLockedCandidate.provider;
        effectiveModelForAgent = eligibleLockedCandidate.model;
        Object.assign(lockedCandidate, eligibleLockedCandidate);
        if (tokenResolution.token || localCodexSignedProxyBaseUrl) {
          aglitModelProxyEnv = await buildAglitModelProxyEnv(
            effectiveProviderForAgent,
            tokenResolution.token,
            localCodexSignedProxyBaseUrl
          );
        }
        selectedProviderForSession = lockedCandidate.provider;
        selectedModelForSession = lockedCandidate.model;
        selectedProviderRouter = 'aglit';
        selectedProviderTransport = lockedCandidate.transport;
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Reusing Aglit session lock ${lockedCandidate.provider} (${lockedCandidate.model ?? 'default'}) via ${lockedCandidate.transport}`
        );
      }

      // Dev isolation removes deployment claims. Its routing identity is derived
      // from the installed dev key and managed registry by dev-user-data.
      const codexSignerDeviceId =
        process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
        (process.env.AGLIT_RUNTIME_MODE === 'development'
          ? process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim()
          : undefined);
      if (effectiveProviderForAgent === 'codex' && codexSignerDeviceId) {
        // Managed identity owns Codex authentication. Keep any public token on
        // aglitModelProxyEnv so a later Grok failover can still use the proxy.
        const localBaseUrl = await resolveHealthyLocalCodexSignedProxy({
          expectedDeviceId: codexSignerDeviceId,
        });
        if (!localBaseUrl) {
          throw new Error(
            'Managed Codex signer is unavailable; restore the local model gateway before resuming this task.'
          );
        }
        aglitCodexModelProxyEnv = await buildAglitModelProxyEnv('codex', null, localBaseUrl);
        selectedProviderRouter = 'aglit';
        selectedProviderTransport = 'public-model-proxy';
      }

      if (effectiveProviderForAgent === 'grok') {
        const grokProxyTokenResolution = aglitModelProxyEnv?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim()
          ? {
              token: aglitModelProxyEnv.AGLIT_PUBLIC_API_ACCESS_TOKEN.trim(),
              source: 'env' as const,
            }
          : await resolveAglitPublicModelProxyAccessToken(
              storageManager,
              requestScopedModelProxyToken,
              {
                allowDesktopTokenFallback: !isRemoteAccessProviderRequest,
              }
            );
        const localGrokSignedProxyBaseUrl = await resolveHealthyLocalCodexSignedProxy();
        if (grokProxyTokenResolution.token || localGrokSignedProxyBaseUrl) {
          aglitModelProxyEnv = await buildAglitModelProxyEnv(
            'grok',
            grokProxyTokenResolution.token,
            localGrokSignedProxyBaseUrl
          );
          selectedProviderTransport = 'public-model-proxy';
          if (aglitRoutedAttempt && aglitRouteCandidates[aglitRouteCandidateIndex]) {
            aglitRouteCandidates[aglitRouteCandidateIndex] = {
              ...aglitRouteCandidates[aglitRouteCandidateIndex],
              transport: 'public-model-proxy',
            };
          }
          verboseLog('ℹ️ [ProviderInvocationRouter] Routing Grok through the Aglit model proxy');
        }
      }

      // Keep Codex/GLM signer routing separate from Grok's per-attempt environment.
      // Grok removes local signer flags; subsequent GLM must still use device auth.
      if (aglitRoutedAttempt) {
        aglitCodexModelProxyEnv =
          aglitCodexModelProxyEnv ??
          (await buildAglitModelProxyEnv(
            'codex',
            process.env.AGLIT_MANAGED_DEVICE_ID?.trim()
              ? null
              : aglitModelProxyEnv?.AGLIT_PUBLIC_API_ACCESS_TOKEN
          ));
      }

      // Vision Provider/Model Resolution (same precedence as chat)
      const agentVisionProvider = effectiveAgentProviderSettings?.visionProvider as
        | Provider
        | undefined;
      const agentVisionModel = effectiveAgentProviderSettings?.visionModel;
      const systemDefaultVisionModel = taskBackedInvocation
        ? null
        : await getSystemDefaultVisionModel();
      const systemDefaultVisionProvider = taskBackedInvocation
        ? null
        : await getSystemDefaultVisionProvider();

      let effectiveVisionProvider: Provider | null = null;
      let visionProviderSource: 'agent' | 'system' | 'chat' = 'chat';
      if (agentVisionProvider) {
        effectiveVisionProvider = normalizeProvider(agentVisionProvider) as Provider;
        visionProviderSource = 'agent';
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using agent vision provider: ${effectiveVisionProvider}`
        );
      } else if (systemDefaultVisionProvider) {
        effectiveVisionProvider = systemDefaultVisionProvider;
        visionProviderSource = 'system';
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using system default vision provider: ${systemDefaultVisionProvider}`
        );
      } else {
        // Fall back to chat provider if no vision provider configured
        effectiveVisionProvider = effectiveProviderForAgent;
        visionProviderSource = 'chat';
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using chat provider for vision: ${effectiveProviderForAgent}`
        );
      }

      let effectiveVisionModel: string | null = null;
      if (visionProviderSource === 'agent' && agentVisionModel) {
        effectiveVisionModel = agentVisionModel;
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using agent vision model: ${agentVisionModel}`
        );
      } else if (visionProviderSource === 'system' && systemDefaultVisionModel) {
        effectiveVisionModel = systemDefaultVisionModel;
        verboseLog(
          `â„¹ï¸ [ProviderInvocationRouter] Using system default vision model: ${systemDefaultVisionModel}`
        );
      } else if (visionProviderSource === 'chat' && effectiveModelForAgent) {
        effectiveVisionModel = effectiveModelForAgent;
      }

      const preferredVisionModel = normalizeRequestedProviderModel(
        effectiveVisionProvider,
        effectiveVisionModel
      );
      effectiveVisionModel = preferredVisionModel;

      const resolvedVisionModel = resolveProviderVisionModelSelection(
        effectiveVisionProvider,
        effectiveVisionModel
      );
      const preferredResolvedVisionModel = normalizeRequestedProviderModel(
        effectiveVisionProvider,
        resolvedVisionModel
      );
      if (preferredResolvedVisionModel && preferredResolvedVisionModel !== effectiveVisionModel) {
        verboseLog(
          `ℹ️ [ProviderInvocationRouter] Resolved vision model ${effectiveVisionModel ?? '<default>'} -> ${preferredResolvedVisionModel}`
        );
      }
      effectiveVisionModel = preferredResolvedVisionModel ?? null;

      // PREWARM MODE: Use minimal context for fast greeting generation
      // This reduces UPL from ~60s to ~5s by skipping expensive operations
      let toolCatalogSection: string | null = null;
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
          'buildToolCatalog + memories + todos + openApps + userInfo + delegationAgents (parallel)'
        );
        const [_toolCatalogSection, _memoryText, todoItems, _openApps, _userInfo, _allAgents] =
          await Promise.all([
            // Tool catalog
            taskBackedInvocation
              ? Promise.resolve(null)
              : resolveOptionalProviderContextForTest(
                  'tool_catalog',
                  chatContextBuilder.buildToolCatalogSection(agentConfig),
                  null
                ),
            // Agent memories
            !taskBackedInvocation && agentConfig?.memoryEnabled !== false
              ? resolveOptionalProviderContextForTest(
                  'agent_memories',
                  readAgentMemories(agentId),
                  null
                )
              : Promise.resolve(null),
            // Session todos
            resolveOptionalProviderContextForTest(
              'session_todos',
              sessionTodoService.list(agentId, actualSessionId),
              []
            ),
            // Open applications (pass agentConfig to avoid duplicate fetch)
            taskBackedInvocation
              ? Promise.resolve([])
              : resolveOptionalProviderContextForTest(
                  'open_apps',
                  getFilteredOpenApps(agentId, agentConfig),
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
            !taskBackedInvocation && agentConfig?.id === ROOT_AGENT_ID
              ? resolveOptionalProviderContextForTest(
                  'delegation_agents',
                  agentManagementService.getAllAgents(false),
                  []
                )
              : Promise.resolve([]),
          ]);
        toolCatalogSection = _toolCatalogSection;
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
              candidate.id !== agentId &&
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
                (!session.agentId || session.agentId === agentId)
            );
          } catch (error) {
            verboseLog('⚠️ [ProviderRequestHandler] Failed to inspect terminal sessions:', error);
          }
        }
        endParallelContext();
        appendSessionProviderDebugLog(sessionPath, 'provider_context_ready', {
          agentId,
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
      // systemPromptForSession = chatContextBuilder.appendToolCatalog(
      //   systemPromptForSession,
      //   toolCatalogSection
      // );
      const agentVersion = agentConfig?.version ?? null;
      void agentVersion; // currently unused in simplified handler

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

      // Search for custom tools that match the user's query (skip in prewarm mode)
      let recommendedCustomTools: any[] = [];
      let recommendedSkills: RecommendedSkill[] = [];
      const customToolsEnabled = areCustomToolsEnabled();
      if (prewarm !== true && !taskBackedInvocation) {
        const searchToolsStart = performance.now();
        recommendedCustomTools =
          customToolsEnabled &&
          typeof toolsProviderService?.getRecommendedCustomTools === 'function'
            ? await resolveOptionalProviderContextForTest(
                'recommended_custom_tools',
                toolsProviderService.getRecommendedCustomTools(query, 5),
                []
              )
            : [];
        if (agentConfig?.id) {
          const linkedGlobalSkills = await resolveOptionalProviderContextForTest(
            'linked_global_skills',
            listGlobalSkillsForAgent(agentConfig.id),
            []
          );
          recommendedSkills = getRecommendedSkillsForSources(
            linkedGlobalSkills.map(skill => ({
              name: skill.name,
              description: skill.description,
              content: skill.content,
              tags: skill.tags,
              website: skill.website,
              appId: skill.appId,
              kind: skill.kind,
              actions: Array.isArray(skill.actions)
                ? skill.actions.map(action => ({
                    id: action.id,
                    name: action.name,
                    description: action.description,
                    content: action.content,
                    tags: action.tags,
                  }))
                : [],
            })),
            query,
            5
          );

          if (recommendedSkills.length === 0) {
            // Backward compatibility for legacy per-agent freeform skills text.
            const skillsData = await resolveOptionalProviderContextForTest(
              'legacy_agent_skills',
              readAgentSkillsWithMetadata(agentConfig.id),
              null
            );
            recommendedSkills = getRecommendedSkillsForQuery(skillsData?.text, query, 5);
          }
        }
        const searchToolsElapsed = performance.now() - searchToolsStart;
        if (searchToolsElapsed > 50) {
          perfLog(`âš ï¸ [PERF] getRecommendedCustomTools took ${searchToolsElapsed.toFixed(1)}ms`);
        }
        if (recommendedCustomTools.length > 0) {
          verboseLog(
            `ðŸ”§ [ProviderInvocationRouter] Found ${recommendedCustomTools.length} recommended custom tools: ${recommendedCustomTools
              .map((tool: { id?: string }) => tool.id ?? 'unknown')
              .join(', ')}`
          );
        }
      }

      // Similar sessions macro removed; skip search to avoid blocking the stream.
      const similarSessions: SimilarSession[] = [];
      const workspaceStreams =
        prewarm === true || taskBackedInvocation
          ? null
          : await resolveOptionalProviderContextForTest(
              'workspace_streams',
              buildWorkspaceStreamsPromptInfo(
                storageManager,
                liveStreamStateService,
                agentConfig?.id ?? agentId,
                actualSessionId,
                sessionAglitReferenceId
              ),
              null
            );

      const endBuildSystemPrompt = timeStart('buildSystemPromptWithAssets');
      // Task-backed invocations skip stream discovery, but still need their own ticket namespace.
      let workspaceTaskPrefix: string | null = null;
      if (sessionAglitReferenceId) {
        try {
          const promptAgentId = agentConfig?.id ?? agentId;
          workspaceTaskPrefix = await getManagedWorkspaceTeamTicketPrefix(storageManager, {
            workspaceId: sessionAglitReferenceId,
            // The generic root assistant is assigned through its configured device.
            // Explicit employee agents must resolve through their own assignment.
            ...(promptAgentId === 'root-agent'
              ? {
                  deviceId:
                    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
                    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim(),
                }
              : { agentId: promptAgentId }),
          });
        } catch (error) {
          console.warn('[ProviderInvocationRouter] Workspace task prefix unavailable:', error);
        }
      }
      const promptOptions: BuildSystemPromptOptions = {
        workspaceTaskPrefix,
        memories: memoryText,
        currentTodos,
        openApps: openApps.length > 0 ? openApps : null,
        terminalSessionActive,
        voiceMode: voiceMode === true,
        voicePersonality: voicePersonality ?? 'casual',
        userInfo,
        autoApproveTools: sessionAutoApproveTools === true,
        recommendedCustomTools:
          recommendedCustomTools.length > 0 ? recommendedCustomTools : null,
        recommendedSkills: recommendedSkills.length > 0 ? recommendedSkills : null,
        delegationAgents: delegationAgents.length > 0 ? delegationAgents : null,
        similarSessions: similarSessions.length > 0 ? similarSessions : null,
        workspaceStreams,
      };
      if (agentConfig && process.platform === 'win32' && process.env.AGLIT_LOCAL_GUEST === '1' &&
          !hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation) {
        const composed = buildCodexPromptComposition(agentConfig, promptOptions);
        codexResidentPromptPrepared = true;
        systemPromptForSession = composed.coldDeveloperInstructions;
        codexResidentDeveloperInstructions = composed.developerInstructions;
        codexAmbientContext = composed.ambientContext;
      } else systemPromptForSession = agentConfig ? buildSystemPromptWithAssets(agentConfig, promptOptions) : undefined;
      if (!customToolsEnabled) {
        if (systemPromptForSession) systemPromptForSession = `${systemPromptForSession.trim()}\n\n${CUSTOM_TOOLS_DISABLED_PROMPT_SECTION}`;
        if (codexResidentDeveloperInstructions) codexResidentDeveloperInstructions = `${codexResidentDeveloperInstructions.trim()}\n\n${CUSTOM_TOOLS_DISABLED_PROMPT_SECTION}`;
      }
      endBuildSystemPrompt();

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
          const initialPersistProvider =
            (selectedProviderForSession ?? effectiveProviderForAgent) === 'grok'
              ? 'aglit'
              : (selectedProviderForSession ?? effectiveProviderForAgent);
          const initialPersistSource =
            initialPersistProvider === 'aglit' && providerSource === 'session'
              ? 'agent'
              : providerSource;
          const updatedConfig: Record<string, any> = {
            ...existingConfig,
            ...(shouldClearDurablePauseForInvocation({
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
              chatProvider: initialPersistProvider,
              ...(initialPersistProvider === 'aglit'
                ? {}
                : {
                    chatModel: selectedModelForSession ?? effectiveModelForAgent,
                  }),
              ...(effectiveReasoningEffort ? { reasoningEffort: effectiveReasoningEffort } : {}),
              visionProvider: effectiveVisionProvider,
              visionModel: effectiveVisionModel,
              ...(Array.isArray(effectiveAgentProviderSettings?.aglitRouteTargets)
                ? { aglitRouteTargets: effectiveAgentProviderSettings.aglitRouteTargets }
                : {}),
            },
            providerSource: initialPersistSource,
            ...(normalizedRequestBodyReasoningEffort
              ? { reasoningEffortOverride: normalizedRequestBodyReasoningEffort }
              : {}),
            ...(selectedProviderRouter ? { providerRouter: selectedProviderRouter } : {}),
            ...(initialPersistProvider === 'aglit'
              ? {}
              : selectedProviderTransport
                ? { providerTransport: selectedProviderTransport }
                : {}),
            visionProviderSource,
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
          if (sessionAutoApproveTools === true) {
            const workspaceRoot = resolveCodingWorkspace();
            if (workspaceRoot) {
              updatedConfig.project = workspaceRoot;
              updatedConfig.workingDirectory = workspaceRoot;
              sessionConfigWorkingDirectory = workspaceRoot;
            }
          }

          await writeSessionConfigFile(sessionConfigPath, updatedConfig);
          console.log(
            `âœ… [ProviderInvocationRouter] Updated session-config.json with chat=${selectedProviderForSession ?? effectiveProviderForAgent}/${selectedModelForSession ?? effectiveModelForAgent ?? 'not recorded'}, vision=${effectiveVisionProvider}/${effectiveVisionModel ?? 'not recorded'}`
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

      const sessionContextForPrompt =
        typeof sessionContextValue === 'string' ? sessionContextValue.trim() : null;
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
            agentId,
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

      // Clear finalized flag when processing a follow-up message
      // This allows the session to properly finalize the new response
      // IMPORTANT: Don't clear if this is a recovery session, as that would reset the restart counter
      if (hasConversationHistory && !isRecoverySession) {
        clearFinalizedFlag(actualSessionId);
        clearClarificationFlag(actualSessionId);
        if (isExplicitUserFollowUp) {
          await clearSessionTerminalState(actualSessionId, agentId, sessionPath);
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

      const readConversationTail = (
        _filePath: string,
        _maxBytes: number,
        maxLines: number
      ): string[] => {
        try {
          const tailStart = performance.now();
          const entries = readRecentSessionTimelineEntries(sessionPath, {
            limit: maxLines,
          });
          const lines = entries.map(entry => JSON.stringify(entry));
          const tailElapsed = performance.now() - tailStart;
          perfLog(
            `[PERF] Conversation tail read lines=${lines.length} elapsedMs=${tailElapsed.toFixed(1)}`
          );
          return lines;
        } catch (error) {
          console.warn('âš ï¸ [ProviderInvocationRouter] Failed to read conversation tail:', error);
          return [];
        }
      };

      // Build conversation history prefill (tail-only to avoid blocking on huge logs)
      const buildConversationPrefill = (providerName: string): string | null => {
        const TOOL_RESPONSE_PREVIEW_LIMIT = 500;
        const MAX_PREFILL_BYTES = 1024 * 1024;
        const MAX_PREFILL_LINES = 200;
        const prefillStart = performance.now();
        try {
          const lines = readConversationTail(sessionPath, MAX_PREFILL_BYTES, MAX_PREFILL_LINES);
          if (lines.length === 0) {
            return null;
          }

          const transcriptParts: string[] = [];

          for (const line of lines) {
            if (!line.trim()) {
              continue;
            }

            try {
              const entry = JSON.parse(line);
              if (!entry || typeof entry !== 'object') {
                continue;
              }

              const role = typeof entry.role === 'string' ? entry.role.toLowerCase() : '';
              const isToolEntry = role === 'tool';
              const entryMetadata =
                entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
              const isInternalMessage =
                entryMetadata.excludeFromLLM === true;
              const allowHiddenInLlm = entryMetadata.includeInLlm === true;
              if (isInternalMessage && !allowHiddenInLlm) {
                continue;
              }
              const roleLabel =
                role === 'assistant'
                  ? 'Assistant'
                  : role === 'user'
                    ? 'User'
                    : isToolEntry
                      ? 'Tool'
                      : 'System';

              let content = '';
              if (typeof entry.content === 'string') {
                content = entry.content;
              } else if (Array.isArray(entry.content)) {
                content = entry.content
                  .map((chunk: any) => (typeof chunk?.text === 'string' ? chunk.text : ''))
                  .filter(Boolean)
                  .join('\n');
              }

              if (!content.trim()) {
                continue;
              }

              // Placeholder tool log entries are UI-facing. Including them in LLM prefills causes the
              // model to "think" a tool already finished and continue prematurely.
              if (
                isToolEntry &&
                (content === 'PENDING_EXECUTION' || entryMetadata?.isExecuting === true)
              ) {
                continue;
              }

              if (isToolEntry && content.length > TOOL_RESPONSE_PREVIEW_LIMIT) {
                content =
                  content.slice(0, TOOL_RESPONSE_PREVIEW_LIMIT) +
                  'â€¦ [tool output truncated to 500 chars]';
              }

              transcriptParts.push(`${roleLabel}: ${content}`);
            } catch (parseError) {
              // Skip invalid lines
            }
          }

          if (transcriptParts.length === 0) {
            return null;
          }

          const transcript = transcriptParts.join('\n');
          perfLog(
            `[PERF] Conversation prefill built provider=${providerName} lines=${lines.length} transcriptChars=${transcript.length} elapsedMs=${(performance.now() - prefillStart).toFixed(1)}`
          );
          return [
            `You are resuming an ongoing Aglit ${providerName} session.`,
            'Use the following conversation transcript to continue seamlessly:',
            '',
            transcript,
            '',
            'Continue the conversation naturally from this context.',
          ].join('\n');
        } catch (error) {
          console.warn(
            `âš ï¸ [ProviderInvocationRouter] Failed to build ${providerName} conversation prefill:`,
            error
          );
          return null;
        }
      };

      const endBuildPrefill = timeStart('buildConversationPrefill');
      const conversationPrefill =
        hasConversationHistory && !isRecoverySession
          ? buildConversationPrefill(effectiveProviderForAgent === 'claude' ? 'Claude' : 'Codex')
          : null;
      endBuildPrefill();
      if (!conversationPrefill && hasConversationHistory) {
        perfLog('[PERF] Conversation prefill skipped (no content)');
      }

      if (conversationPrefill) {
        verboseLog(
          `ðŸ“œ [ProviderInvocationRouter] Conversation prefill built (${conversationPrefill.length} chars)`
        );
      }

      const attachmentPromptSection =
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

      if (sessionId && query && !isPrewarmInvocation && !prewarmMessageConsumed) {
        try {
          await consumePrewarmMessage(sessionId, query);
        } catch (error) {
          console.warn('âš ï¸ [ProviderInvocationRouter] Failed to finalize prewarm state:', error);
        }
      }

      const userMessageTimestamp = Date.now();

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

      const admissionService = container.resolve(ChatAideAdmissionService);
      // An owner can appear while context/history is prepared. Recheck before
      // launching a provider so a fresh-chat decision cannot race a controller.
      if (requiresChatAideAdmission || Boolean(trimmedIncomingQuery) && !internalDispatch &&
          await admissionService.willControl(agentId, actualSessionId)) {
        const admission = await admissionService.accept({ agentId, sessionId: actualSessionId,
          messageId: userTurnId, message: String(query), sender: authenticatedChatSender,
          attachments: [...persistedRequestAttachments, ...(requestImageAttachment ? [requestImageAttachment] : [])],
          ...(authenticatedSenderEmail ? { requestedByEmail: authenticatedSenderEmail } : {}),
        });
        if (admission) {
          admissionService.attachStream(admission, agentId, event => {
            safeWrite(event);
            if (event.type === 'session_finalized' && !res.writableEnded) res.end();
          }, registryStreamId);
          safeWrite({ type: 'message_added', sessionId: actualSessionId, message: {
            id: `aide-admission:${userTurnId}`, role: 'assistant', content: admission.message,
            timestamp: new Date().toISOString(), messageType: 'message',
            metadata: { source: 'aide-admission', chatDelivery: 'progress' },
          } });
          if (admission.status !== 'admitted' && !res.writableEnded) res.end();
          return;
        }
      }

      // For voice mode, prefix with transcription notice to help with mishearing
      const rawUserQuery = voiceMode
        ? `(This is a voice transcription and may be misheard. Please use common sense to assess what the actual phrase/spelling was, e.g., "Aglett" â†’ "Aglit".)\n\n${String(query)}`
        : String(query);
      let userQuery = attributeHumanMessage(rawUserQuery);
      // Effective prompt: user query plus conversation/attachment context.
      // Codex gets developer_instructions separately. Grok uses AGENTS.md /
      // --system-prompt-override.
      const promptUsesInstructionFiles = (provider: Provider | undefined): boolean =>
        provider === 'codex' || provider === 'grok';
      const buildAttemptPrompt = (provider: Provider | undefined): string =>
        buildProviderInvocationPrompt({
          provider,
          systemPrompt: promptUsesInstructionFiles(provider) ? undefined : systemPromptForSession,
          conversationPrefill,
          attachmentPromptSection,
          userQuery,
        });
      const effectivePrompt = buildAttemptPrompt(effectiveProviderForAgent);
      const boundedFreshRecoveryPrompt = buildProviderInvocationPrompt({
        provider: effectiveProviderForAgent,
        systemPrompt: promptUsesInstructionFiles(effectiveProviderForAgent)
          ? undefined
          : systemPromptForSession,
        attachmentPromptSection,
        userQuery,
      });

      if (!effectiveProviderForAgent) {
        throw new Error('No provider configured for agent or request.');
      }

      // Ordinary chat follow-ups do not need the renderer to know or resend a
      // provider-native thread id. Recover it from the canonical agent-owned
      // session before dispatch so one Aglit session always resumes one Codex
      // thread across refreshes and exited provider processes.
      const effectiveCodexResumeSessionId =
        normalizedCodexResumeSessionId ??
        (effectiveProviderForAgent === 'codex' && hasSessionTimelineEntries(sessionPath)
          ? extractLatestCodexSessionIdFromLog(path.join(sessionPath, 'codex-cli.log'))
          : null);
      const persistedGrokSessionId = getGrokSessionIdForChatSession(actualSessionId);
      const effectiveGrokResumeSessionId =
        normalizedGrokResumeSessionId ??
        persistedGrokSessionId ??
        (effectiveProviderForAgent === 'grok' && hasSessionTimelineEntries(sessionPath)
          ? extractLatestGrokSessionId(sessionPath)
          : null);
      // Codex adopts current runtime instructions through its per-launch config,
      // without appending them to user history or tool-result mailboxes.
      const nativeResumePrompt = buildCodexNativeRecoveryResumePrompt({
        attachmentPromptSection,
        userQuery,
        // When Aglit inferred the native thread from an exited provider's log, retain a bounded
        // copy of the canonical Aglit transcript in the new turn. Usually Codex already has this
        // history and treats it as a recap. If a semantic task split or provider recovery left the
        // inferred native thread stale, the recap prevents the follow-up from losing the original
        // product objective entirely. Explicit recovery resumes still avoid replaying history.
        continuityContext:
          effectiveCodexResumeSessionId && !normalizedCodexResumeSessionId && !isRecoverySession
            ? conversationPrefill
            : null,
      });
      let codexResumeSessionIdForAttempt = aglitNativeModelChanged
        ? null
        : effectiveCodexResumeSessionId;
      let grokResumeSessionIdForAttempt = effectiveGrokResumeSessionId;
      let invocationPromptForAttempt =
        effectiveCodexResumeSessionId || effectiveGrokResumeSessionId
          ? nativeResumePrompt
          : effectivePrompt;
      let codexInvalidNativeResumeObserved = false;
      let codexInvalidNativeResumeReason: ReturnType<typeof classifyInvalidCodexNativeResume> =
        null;
      let codexInvalidNativeResumeTerminationRequested = false;
      let codexFreshRecoveryAttempted = false;
      appendSessionProviderDebugLog(sessionPath, 'provider_dispatch_prepared', {
        agentId,
        sessionId: actualSessionId,
        provider: effectiveProviderForAgent,
        model: effectiveModelForAgent,
        elapsedMs: Math.round(performance.now() - requestReceivedAt),
        promptChars: invocationPromptForAttempt.length,
        hasConversationPrefill: Boolean(conversationPrefill),
        recommendedCustomToolCount: recommendedCustomTools.length,
        recommendedSkillCount: recommendedSkills.length,
        hasWorkspaceStreams: Boolean(workspaceStreams),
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
      let followUpDelivery: ReturnType<typeof takeProviderFollowUps> | undefined;
      await new Promise<void>(resolve => {
        const invocationStartedAt = performance.now();
        let firstOutputReceived = false;
        let attachedProviderPidForThisInvocation: number | null = null;
        let persistedSuccessfulAglitLock = false;
        const persistSuccessfulAglitProviderLock = () => {
          if (persistedSuccessfulAglitLock) {
            return;
          }
          if (!effectiveProviderForAgent || effectiveProviderForAgent === 'aglit') {
            return;
          }
          if (isGlmFallbackModel(effectiveModelForAgent)) {
            // GLM is a last-resort Codex-runtime model. Locking the session onto it
            // makes follow-ups skip Grok and keeps MCP tools as function_calls the
            // Codex CLI cannot execute.
            return;
          }
          persistedSuccessfulAglitLock = true;
          void (async () => {
            const rawConfig = await fs.promises.readFile(sessionConfigPath, 'utf8');
            const existingConfig = JSON.parse(rawConfig) as Record<string, any>;
            await writeSessionConfigFile(sessionConfigPath, {
              ...existingConfig,
              providerSettings: {
                ...(existingConfig.providerSettings ?? {}),
                chatProvider: effectiveProviderForAgent,
                chatModel: effectiveModelForAgent,
                aglitRoutedProvider: effectiveProviderForAgent,
                aglitRoutedModel: effectiveModelForAgent,
              },
              providerSource: 'session',
              providerRouter: 'aglit',
              providerTransport: resolveLockedProviderTransport(
                effectiveProviderForAgent,
                selectedProviderTransport
              ),
              updatedAt: new Date().toISOString(),
            });
          })().catch(error => {
            persistedSuccessfulAglitLock = false;
            console.warn(
              '[ProviderInvocationRouter] Failed to persist Aglit provider lock after output:',
              error
            );
          });
        };
        const clearPersistedGrokSessionLock = () => {
          void (async () => {
            const rawConfig = await fs.promises.readFile(sessionConfigPath, 'utf8');
            const existingConfig = JSON.parse(rawConfig) as Record<string, any>;
            const { providerTransport: _ignoredTransport, ...rest } = existingConfig;
            const nextProviderSettings = {
              ...(existingConfig.providerSettings ?? {}),
              chatProvider: 'aglit',
            };
            const leftoverModel =
              typeof nextProviderSettings.chatModel === 'string'
                ? nextProviderSettings.chatModel.trim().toLowerCase()
                : '';
            if (
              leftoverModel.startsWith('grok-') ||
              leftoverModel === 'grok' ||
              isGlmFallbackModel(nextProviderSettings.chatModel)
            ) {
              delete nextProviderSettings.chatModel;
            }
            delete nextProviderSettings.aglitRoutedProvider;
            delete nextProviderSettings.aglitRoutedModel;
            await writeSessionConfigFile(sessionConfigPath, {
              ...rest,
              providerSettings: nextProviderSettings,
              providerSource: 'agent',
              providerRouter: 'aglit',
              updatedAt: new Date().toISOString(),
            });
          })().catch(error => {
            console.warn(
              '[ProviderInvocationRouter] Failed to clear Grok session lock after no-output failure:',
              error
            );
          });
        };
        const resetAglitAttemptState = () => {
          aglitDeferredProviderEvent = null;
          aglitAttemptProducedAssistantOutput = false;
          providerErrorWithSpecificMessageObserved = false;
          providerErrorDetailHint = null;
          stderrLineBuffer = '';
          stderrLineOmitted = false;
          persistedSuccessfulAglitLock = false;
        };
        const advanceAglitRouteCandidate = (): boolean => {
          if (!hasRemainingAglitFailoverCandidates()) {
            return false;
          }
          let nextIndex = aglitRouteCandidateIndex + 1;
          while (
            isGlmFallbackModel(aglitRouteCandidates[nextIndex]?.model) &&
            !isGlmFallbackActive()
          ) {
            nextIndex += 1;
          }
          const nextCandidate = aglitRouteCandidates[nextIndex];
          if (!nextCandidate) {
            return false;
          }
          aglitRouteCandidateIndex = nextIndex;
          if (
            nextCandidate.model !== effectiveModelForAgent &&
            (isGlmFallbackModel(nextCandidate.model) || isGlmFallbackModel(effectiveModelForAgent))
          ) {
            // A deliberate model failover starts a fresh native thread. Never replay
            // encrypted Codex reasoning or account-bound response IDs into GLM.
            codexResumeSessionIdForAttempt = null;
          }
          effectiveProviderForAgent = nextCandidate.provider;
          effectiveModelForAgent = nextCandidate.model;
          invocationPromptForAttempt = buildAttemptPrompt(nextCandidate.provider);
          selectedProviderForSession = nextCandidate.provider;
          selectedModelForSession = nextCandidate.model;
          selectedProviderRouter = 'aglit';
          selectedProviderTransport = resolveLockedProviderTransport(
            nextCandidate.provider,
            nextCandidate.transport
          );
          resetAglitAttemptState();
          // Do not persist the next provider until it actually produces output.
          // Writing Grok here is what trapped follow-ups on a 502 that never answered.
          verboseLog(
            `🔁 [ProviderInvocationRouter] Aglit failover -> ${effectiveProviderForAgent} (${effectiveModelForAgent ?? 'default'}) [${aglitRouteCandidateIndex + 1}/${aglitRouteCandidates.length}]`
          );
          return true;
        };
        const emitAglitFailoverThought = (options: {
          failedProvider: Provider | undefined;
          nextProvider: Provider | undefined;
          providerEventType?: string | null;
        }): void => {
          const thought = buildAglitFailoverThought({
            ...options,
            sessionId: actualSessionId,
          });
          if (wasSessionFinalized(actualSessionId)) {
            return;
          }
          const retryMetadata = buildAglitFailoverThoughtMetadata(options.providerEventType);
          try {
            appendSessionTimelineEntry(sessionPath, {
              role: 'assistant',
              content: thought,
              timestamp: new Date().toISOString(),
              hidden: true,
              metadata: retryMetadata,
            });
          } catch (error) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Failed to log Aglit failover thought:',
              error
            );
          }
        };
        const shouldFailoverCurrentAglitAttempt = (options: {
          providerEventType?: string | null;
          code?: number | null;
          signal?: NodeJS.Signals | null;
          idleTimeoutTriggered?: boolean;
          errorMessage?: string | null;
          details?: Record<string, unknown> | null;
        }): boolean => {
          if (terminalPolicyFailure) return false;
          const outageStatus =
            extractRetryableProviderHttpStatus(options.errorMessage) ??
            extractRetryableProviderHttpStatus(options.details);
          const userInitiatedStop =
            !options.idleTimeoutTriggered &&
            !isMajorProviderOutageStatus(outageStatus) &&
            (options.code === 143 || options.signal === 'SIGTERM' || options.signal === 'SIGINT');
          return shouldFailoverAglitAttempt({
            hasRemainingCandidates: hasRemainingAglitFailoverCandidates(),
            assistantOutputObserved: aglitAttemptProducedAssistantOutput,
            userCancelled: wasSessionUserCancelled(actualSessionId),
            idleTimeoutTriggered: options.idleTimeoutTriggered,
            userInitiatedStop,
            providerEventType: options.providerEventType,
            detail: providerErrorDetailHint,
            errorMessage: options.errorMessage,
            details: options.details,
            currentRouteCandidate: aglitRoutedAttempt
              ? aglitRouteCandidates[aglitRouteCandidateIndex]
              : undefined,
          });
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
              agentId,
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
              ...(effectiveGrokResumeSessionId
                ? { grokSessionId: effectiveGrokResumeSessionId }
                : {}),
              ...(isPrewarmInvocation ? { hiddenUntilUserMessage: true, prewarm: true } : {}),
              status: 'starting',
            },
            { persist: false, preserveIdleCodex: effectiveProviderForAgent === 'codex' } // Don't persist until we have the full entry with process details
          );
        }

        // Only the registered launch owner may drain the mailbox. A recovered native thread
        // can answer without calling any tools, so tool-result delivery alone can strand input.
        pendingUserMessageService.setNativeUserInput(
          actualSessionId,
          effectiveProviderForAgent === 'codex'
        );
        followUpDelivery = takeProviderFollowUps(pendingUserMessageService, actualSessionId);
        userQuery = followUpDelivery.appendTo(userQuery);

        let launchClaimReleased = false;
        releaseInvocationLaunchClaim = (): void => {
          if (launchClaimReleased) return;
          launchClaimReleased = true;
          releaseProviderSessionLaunch(actualSessionId, launchClaim);
        };

        const startInvocationAttempt = (
          capacityRetryAttempt: number,
          transientProviderRetryAttempt: number = 0
        ): void => {
          if (launchClaimReleased || terminalPolicyFailure) return;
          if (aglitRoutedAttempt && aglitRouteCandidateIndex > 0) {
            clearAglitProviderFailoverInProgress(actualSessionId);
          }
          resetAglitAttemptState();
          codexInvalidNativeResumeObserved = false;
          codexInvalidNativeResumeTerminationRequested = false;
          perfLog(
            `[PERF] startInvocation dispatch after ${(performance.now() - requestReceivedAt).toFixed(1)}ms`
          );
          const invocationProvider = effectiveProviderForAgent;
          invocationPromptForAttempt =
            (invocationProvider === 'codex' && codexResumeSessionIdForAttempt) ||
            (invocationProvider === 'grok' && grokResumeSessionIdForAttempt)
              ? buildProviderInvocationPrompt({
                  provider: invocationProvider,
                  systemPrompt: invocationProvider === 'codex' ? undefined : systemPromptForSession,
                  attachmentPromptSection,
                  userQuery,
                })
              : buildAttemptPrompt(invocationProvider);
          const invocationModel = invocationProvider
            ? resolveModelForReasoningEffort(invocationProvider, effectiveModelForAgent)
            : effectiveModelForAgent;
          if (!invocationProvider) {
            throw new Error('No provider configured for provider invocation attempt.');
          }
          const additionalEnvForAttempt = getAdditionalEnvForInvocationAttempt(invocationProvider);
          const currentRouteCandidateForAttempt = aglitRoutedAttempt
            ? aglitRouteCandidates[aglitRouteCandidateIndex]
            : undefined;
          const hasAglitModelProxyToken = Boolean(
            aglitModelProxyEnv?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim()
          );
          const hasAdditionalModelProxyToken = Boolean(
            additionalEnvForAttempt?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim()
          );
          appendAglitProxyDebugLog('provider_start_invocation', {
            agentId,
            sessionId: actualSessionId,
            invocationProvider,
            invocationModel,
            aglitRoutedAttempt,
            routeCandidateIndex: aglitRouteCandidateIndex,
            currentRouteCandidateProvider: currentRouteCandidateForAttempt?.provider,
            currentRouteCandidateTransport: currentRouteCandidateForAttempt?.transport ?? null,
            hasModelProxyEnv: Boolean(aglitModelProxyEnv),
            hasAglitModelProxyToken,
            hasAdditionalModelProxyEnv: hasAdditionalModelProxyToken,
          });
          appendSessionProviderDebugLog(sessionPath, 'provider_start_invocation', {
            agentId,
            sessionId: actualSessionId,
            invocationProvider,
            invocationModel,
            requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
            aglitRoutedAttempt,
            routeCandidateIndex: aglitRouteCandidateIndex,
            currentRouteCandidateProvider: currentRouteCandidateForAttempt?.provider,
            currentRouteCandidateTransport: currentRouteCandidateForAttempt?.transport ?? null,
            hasModelProxyEnv: Boolean(aglitModelProxyEnv),
            hasAglitModelProxyToken,
            hasAdditionalModelProxyEnv: hasAdditionalModelProxyToken,
          });
          const defaultWorkingDirectory = resolveProviderWorkingDirectory();
          const codingWorkingDirectory = resolveCodingWorkspace();
          const nativeSearchWorkspacePath =
            resolveNativeSearchWorkspacePathForTest(
              sessionConfigWorkingDirectory ??
                (sessionAutoApproveTools === true
                  ? codingWorkingDirectory
                  : defaultWorkingDirectory)
            ) ?? undefined;
          const invocationWorkingDirectory = sessionConfigWorkingDirectory
            ? sessionConfigWorkingDirectory
            : invocationProvider === 'codex'
              ? nativeSearchWorkspacePath
              : sessionAutoApproveTools === true
                ? codingWorkingDirectory
                : defaultWorkingDirectory;
          sessionOrchestratorService
            .startInvocation({
              provider: invocationProvider,
              agentId,
              sessionId: actualSessionId,
              sessionPath,
              prompt: invocationPromptForAttempt,
              isSubInvocation: isSubInvocation === true,
              retainCodexProcess: invocationProvider === 'codex' && process.platform === 'win32' &&
                process.env.AGLIT_LOCAL_GUEST === '1' && !hiddenInvocation && isSubInvocation !== true && !isPrewarmInvocation,
              codexAmbientContext: invocationProvider === 'codex' ? codexAmbientContext : undefined,
              codexColdDeveloperInstructions: invocationProvider === 'codex' ? systemPromptForSession : undefined,
              developerInstructions:
                invocationProvider === 'codex' ? (codexResidentPromptPrepared ? codexResidentDeveloperInstructions : systemPromptForSession) :
                  invocationProvider === 'grok' ? systemPromptForSession : undefined,
              model: invocationModel ?? null,
              agentConfig,
              workingDirectory: invocationWorkingDirectory,
              nativeSearchWorkspacePath,
              toolCatalogSection,
              imageAttachment: requestImageAttachment,
              disableTools: disableToolsRequested,
              codexResumeSessionId: codexResumeSessionIdForAttempt,
              grokResumeSessionId: grokResumeSessionIdForAttempt,
              additionalEnv: {
                ...additionalEnvForAttempt,
                // Persisted session scope is attribution, not model-proxy authorization.
                AGLIT_WORKSPACE_ID: sessionAglitReferenceId ?? '',
              },
            })
            .then(async (invocationHandle: ProviderInvocationHandle) => {
              const adapter = sessionOrchestratorService.getAdapter(invocationProvider);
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
                isTaskBackedSession || invocationProvider === 'codex';
              const defaultIdleTimeoutMs =
                invocationProvider === 'grok'
                  ? DEFAULT_PROVIDER_IDLE_TIMEOUT_MS
                  : requiresExtendedIdleWindow
                    ? TASK_PROVIDER_IDLE_TIMEOUT_MS
                    : DEFAULT_PROVIDER_IDLE_TIMEOUT_MS;
              const configuredIdleTimeoutMs =
                Number.parseInt(
                  process.env.AGLIT_PROVIDER_IDLE_TIMEOUT_MS ?? String(defaultIdleTimeoutMs),
                  10
                ) || defaultIdleTimeoutMs;
              const invocationIdleTimeoutMs = Math.max(
                invocationProvider === 'grok'
                  ? 30_000
                  : requiresExtendedIdleWindow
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
                      provider: invocationProvider,
                      assistantOutputObserved: aglitAttemptProducedAssistantOutput,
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
                if (
                  isAglitSignedProxyAuthFailure({ errorMessage: sanitizedChunk }) &&
                  hasRemainingAglitFailoverCandidates()
                ) {
                  recordProviderErrorDetailHint(sanitizedChunk);
                  return;
                }
                aglitAttemptProducedAssistantOutput = true;
                persistSuccessfulAglitProviderLock();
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
              const sessionHasPendingNativeApproval = (): boolean => {
                if (
                  getActiveProviderInvocations(true).some(
                    invocation =>
                      invocation.sessionId === actualSessionId &&
                      invocation.hasPendingApproval === true
                  )
                ) {
                  return true;
                }
                try {
                  const { PausedToolService } =
                    require('../agent/paused-tool-service') as typeof import('../agent/paused-tool-service');
                  return (
                    container
                      .resolve(PausedToolService)
                      .listPendingApprovalsForSession(actualSessionId).length > 0
                  );
                } catch {
                  return false;
                }
              };
              const detectInvalidCodexNativeResume = (text: string): void => {
                if (!codexResumeSessionIdForAttempt) {
                  return;
                }
                const invalidReason = classifyInvalidCodexNativeResume(text);
                if (!invalidReason) {
                  return;
                }
                if (sessionHasPendingNativeApproval()) {
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Codex native resume is missing tool output because session ${actualSessionId} still has a pending native approval; keeping the original thread instead of forking recovery`
                  );
                  return;
                }
                codexInvalidNativeResumeObserved = true;
                codexInvalidNativeResumeReason = invalidReason;
                if (codexInvalidNativeResumeTerminationRequested) {
                  return;
                }
                codexInvalidNativeResumeTerminationRequested = true;
                console.warn(
                  `⚠️ [ProviderInvocationRouter] Stopping corrupt Codex native resume ${codexResumeSessionIdForAttempt} before bounded recovery`
                );
                terminateChild('SIGTERM');
              };

              const maybeRecoverTransientProviderFailure = (options: {
                providerEventType?: string | null;
                details?: Record<string, unknown> | null;
                detail?: string | null;
                errorMessage?: string | null;
              }): boolean => {
                if (terminalPolicyFailure || classifyProviderPolicyRejection(options)) return false;
                const selectedModelAtCapacity = isSelectedModelAtCapacityError(options);
                const processRetryLimit = getProviderProcessRetryLimit(
                  effectiveProviderForAgent,
                  options
                );
                const retryDirective = getTransientProviderRetryDirective({
                  providerEventType: options.providerEventType,
                  details: options.details,
                  detail: options.detail,
                  errorMessage: options.errorMessage,
                  retryAttempt: transientProviderRetryAttempt,
                  maxRetries: processRetryLimit,
                  // Codex can surface this pre-generation failure as user-facing text. It is
                  // still safe to replay once because the model never began the response.
                  assistantOutputObserved:
                    aglitAttemptProducedAssistantOutput && !selectedModelAtCapacity,
                  userCancelled: wasSessionUserCancelled(actualSessionId),
                });
                const failoverEventType = isAllCodexAccountsExhausted({
                  detail: options.detail,
                  errorMessage: options.errorMessage,
                  details: options.details,
                })
                  ? 'provider_quota_exceeded'
                  : options.providerEventType === 'provider_quota_exceeded' ||
                      retryDirective.statusCode === 429
                    ? 'provider_quota_exceeded'
                    : (options.providerEventType ?? 'provider_error');
                if (retryDirective.shouldRetry) {
                  const delayMs = getTransientProviderRetryDelayMs({
                    retryAttempt: transientProviderRetryAttempt,
                    statusCode: retryDirective.statusCode,
                    retryAfterMs: retryDirective.retryAfterMs,
                  });
                  const nextAttempt = transientProviderRetryAttempt + 1;
                  verboseLog(
                    `🔁 [ProviderInvocationRouter] Retrying ${effectiveProviderForAgent ?? 'provider'} after transient ${retryDirective.statusCode} (attempt ${nextAttempt}/${processRetryLimit}, delay ${delayMs}ms)`
                  );
                  setTimeout(() => {
                    startInvocationAttempt(capacityRetryAttempt, nextAttempt);
                  }, delayMs);
                  return true;
                }
                if (
                  shouldFailoverCurrentAglitAttempt({
                    providerEventType: options.providerEventType,
                    errorMessage: options.errorMessage,
                    details: options.details,
                  })
                ) {
                  const failedProvider = effectiveProviderForAgent;
                  const nextProvider = aglitRouteCandidates[aglitRouteCandidateIndex + 1]?.provider;
                  if (advanceAglitRouteCandidate()) {
                    emitAglitFailoverThought({
                      failedProvider,
                      nextProvider,
                      providerEventType: failoverEventType,
                    });
                    markAglitProviderFailoverInProgress(actualSessionId);
                    const delayMs = getTransientProviderRetryDelayMs({
                      retryAttempt: transientProviderRetryAttempt,
                      statusCode: retryDirective.statusCode,
                      retryAfterMs: retryDirective.retryAfterMs,
                    });
                    verboseLog(
                      `🔁 [ProviderInvocationRouter] Rotating Aglit provider after ${failoverEventType} (delay ${delayMs}ms)`
                    );
                    setTimeout(() => {
                      startInvocationAttempt(0, 0);
                    }, delayMs);
                    return true;
                  }
                  clearAglitProviderFailoverInProgress(actualSessionId);
                }
                return false;
              };
              const adapterContext: AdapterInvocationContext = {
                agentId,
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
                    hasRemainingAglitFailoverCandidates()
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

                  const assistantLogEntry = {
                    role: 'assistant',
                    content: sanitizedContent,
                    timestamp: new Date().toISOString(),
                    ...(isPrewarmInvocation ? { hidden: true } : {}),
                    metadata,
                  };
                  // Skip file I/O in hidden mode (ephemeral invocations)
                  if (!hidden) {
                    try {
                      appendSessionTimelineEntry(sessionPath, assistantLogEntry);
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
                getAuditedReplyRevision: () => auditedReplyRevision,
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
                runtimeState: {},
              };

              if (typeof adapter.handleInvocationStart === 'function') {
                try {
                  adapter.handleInvocationStart(
                    {
                      prompt: invocationPromptForAttempt,
                      conversationPrefill:
                        codexResumeSessionIdForAttempt || grokResumeSessionIdForAttempt
                          ? null
                          : conversationPrefill,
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
                  agentId,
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
                if (kind !== 'turn' || invocationHandle.isResidentIdle?.() !== true) {
                  unregisterProviderInvocation(registryStreamId, { persist: false });
                }
              };

              // Update the pre-registered session entry with process details now that we have the handle.
              // The session was already registered before startInvocation() to avoid race conditions
              // where the provider makes tool calls before the .then() callback runs.
              const providerPid = invocationHandle.pid;
              registerProviderInvocation(registryStreamId, {
                process: { kill: invocationHandle.kill },
                agentId,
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
                ...(grokResumeSessionIdForAttempt
                  ? { grokSessionId: grokResumeSessionIdForAttempt }
                  : {}),
                // Do not re-apply prewarm hidden flags here: the entry may have already been
                // claimed/unhidden by an incoming user message while the invocation was starting.
              });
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
              }
              let jsonLineBuffer = '';
              let firstParsedEventLogged = false;
              let firstContentEventLogged = false;
              const formatEventPreview = (event: unknown, maxLength = 500): string => {
                try {
                  const serialized = JSON.stringify(
                    sanitizeToolResponseForStorage(event),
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

              const tryParseCompleteJsonBuffer = (
                buffer: string
              ): { value: any; rest: string } | null => {
                const trimmed = buffer.trimStart();
                if (!trimmed) return null;
                const firstChar = trimmed[0];
                if (firstChar !== '{' && firstChar !== '[') return null;

                let depth = 0;
                let inString = false;
                let isEscaped = false;
                for (let i = 0; i < trimmed.length; i += 1) {
                  const ch = trimmed[i];
                  if (inString) {
                    if (isEscaped) {
                      isEscaped = false;
                    } else if (ch === '\\') {
                      isEscaped = true;
                    } else if (ch === '"') {
                      inString = false;
                    }
                    continue;
                  }

                  if (ch === '"') {
                    inString = true;
                    continue;
                  }
                  if (ch === '{' || ch === '[') {
                    depth += 1;
                    continue;
                  }
                  if (ch === '}' || ch === ']') {
                    depth -= 1;
                    if (depth === 0) {
                      const jsonText = trimmed.slice(0, i + 1);
                      try {
                        const value = JSON.parse(jsonText);
                        return { value, rest: trimmed.slice(i + 1) };
                      } catch (parseError) {
                        console.warn(
                          'âš ï¸ [ProviderInvocationRouter] Failed to parse buffered provider JSON:',
                          { buffer: jsonText.slice(0, 500), error: parseError }
                        );
                        return null;
                      }
                    }
                  }
                }

                return null;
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
                  const policyFailure = failure ? sanitizeProviderPolicyFailure(event) : null;
                  if (policyFailure) terminalPolicyFailure ??= policyFailure;
                  // Native errors may echo credentials/prompts. Frame JSON before delivery.
                  // Adapters own final error delivery; never stream raw native errors.
                  const output = serializeCodexProtocolOutput(event);
                  if (output && (!terminalPolicyFailure || policyFailure)) {
                    safeWrite({ type: 'output', data: output });
                  }
                }
                detectInvalidCodexNativeResume(JSON.stringify(event));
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
                const grokNativeSessionId =
                  effectiveProviderForAgent === 'grok'
                    ? extractGrokNativeSessionIdFromEvent(event)
                    : null;
                if (grokNativeSessionId) {
                  grokResumeSessionIdForAttempt ??= grokNativeSessionId;
                  const stored = setProviderNativeSessionId({
                    sessionId: actualSessionId,
                    provider: 'grok',
                    nativeSessionId: grokNativeSessionId,
                  });
                  if (!stored) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Could not persist Grok native session id for ${actualSessionId}`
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
                    sessionId: actualSessionId, provider: invocationProvider,
                    requestElapsedMs: Math.round(performance.now() - requestReceivedAt),
                    invocationElapsedMs: Math.round(performance.now() - invocationStartedAt),
                  });
                }
                if (effectiveProviderForAgent !== 'codex') {
                  const policyFailure = sanitizeProviderPolicyFailure(strippedChunk);
                  safeWrite({
                    type: 'output',
                    data: policyFailure ? JSON.stringify(policyFailure) : rawChunk,
                  });
                }

                try {
                  adapter.handleStdoutChunk?.(
                    { raw: rawChunk, stripped: strippedChunk },
                    adapterContext
                  );
                } catch (adapterError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Adapter failed to handle stdout chunk:',
                    adapterError
                  );
                }

                if (effectiveProviderForAgent === 'codex') {
                  jsonLineBuffer = consumeProviderJsonEvents(
                    jsonLineBuffer + strippedChunk,
                    event => {
                      try {
                        handleInvocationEvent(event);
                      } catch (error) {
                        console.warn(
                          '[ProviderInvocationRouter] Failed to handle framed Codex event:',
                          {
                            errorType: error instanceof Error ? error.name : 'unknown',
                          }
                        );
                      }
                    }
                  );
                  return;
                }

                const chunkHasNewline = strippedChunk.includes('\n');
                const chunkLooksJson =
                  strippedChunk.trim().startsWith('{') || strippedChunk.trim().startsWith('[');
                if (chunkHasNewline || chunkLooksJson || jsonLineBuffer.length > 0) {
                  jsonLineBuffer += strippedChunk;
                }

                let newlineIndex = jsonLineBuffer.indexOf('\n');

                while (newlineIndex !== -1) {
                  const rawLine = jsonLineBuffer.slice(0, newlineIndex);
                  jsonLineBuffer = jsonLineBuffer.slice(newlineIndex + 1);

                  const line = rawLine.trim();
                  if (!line) {
                    newlineIndex = jsonLineBuffer.indexOf('\n');
                    continue;
                  }

                  const isPotentialJson = line.startsWith('{') || line.startsWith('[');
                  if (!isPotentialJson) {
                    newlineIndex = jsonLineBuffer.indexOf('\n');
                    continue;
                  }

                  try {
                    const event = JSON.parse(line);
                    handleInvocationEvent(event);
                  } catch (parseError) {
                    if (parseError instanceof SyntaxError) {
                      jsonLineBuffer = `${rawLine}\n${jsonLineBuffer}`;
                      break;
                    }
                    console.warn(
                      'âš ï¸ [ProviderInvocationRouter] Failed to parse provider event:',
                      {
                        line,
                        error: parseError,
                      }
                    );
                  }

                  newlineIndex = jsonLineBuffer.indexOf('\n');
                }

                let parsed = tryParseCompleteJsonBuffer(jsonLineBuffer);
                while (parsed) {
                  handleInvocationEvent(parsed.value);
                  jsonLineBuffer = parsed.rest;
                  parsed = tryParseCompleteJsonBuffer(jsonLineBuffer);
                }
              };
              invocationHandle.stdout.on('data', onStdoutData);

              const onStdoutClose = () => {
                flushBufferedJsonEvent('stdout close');
              };
              invocationHandle.stdout.on('close', onStdoutClose);

              const onStderrData = (data: string | Buffer) => {
                armInvocationIdleTimeout();
                const chunk = data.toString();
                const stripped = stripAnsi(chunk);
                appendStderrDetailHints(chunk);
                detectInvalidCodexNativeResume(stripped);
                if (chunk.trim()) {
                  verboseLog(
                    `âš ï¸ [ProviderInvocationRouter][stderr:${effectiveProviderForAgent}]`,
                    effectiveProviderForAgent === 'codex'
                      ? '[Codex stderr received; see sanitized provider diagnostics]'
                      : (sanitizeProviderPolicyFailure(stripped)?.details ?? chunk)
                  );
                }

                try {
                  adapter.handleStderrChunk?.({ raw: chunk, stripped }, adapterContext);
                } catch (adapterError) {
                  console.warn(
                    'âš ï¸ [ProviderInvocationRouter] Adapter failed to handle stderr chunk:',
                    adapterError
                  );
                }
              };
              invocationHandle.stderr.on('data', onStderrData);
              const detachInvocationOutput = () => {
                invocationHandle.stdout.removeListener('data', onStdoutData);
                invocationHandle.stdout.removeListener('close', onStdoutClose);
                invocationHandle.stderr.removeListener('data', onStderrData);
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
                  sessionId: actualSessionId, provider: invocationProvider, code, signal,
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
                    providerEventPayload ?? aglitDeferredProviderEvent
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
                  !providerEventPayload &&
                  !aglitDeferredProviderEvent;
                if (success) followUpDelivery?.accept();

                const providerAlreadyHandedOff =
                  observedProviderSessionFinalized ||
                  wasSessionFinalized(actualSessionId) ||
                  observedProviderClarificationRequested ||
                  wasSessionClarificationRequested(actualSessionId);
                if (
                  !policyFailure &&
                  invocationProvider === 'codex' &&
                  codexResumeSessionIdForAttempt &&
                  codexInvalidNativeResumeObserved &&
                  !codexFreshRecoveryAttempted &&
                  !providerAlreadyHandedOff &&
                  !sessionHasPendingNativeApproval()
                ) {
                  const invalidCodexSessionId = codexResumeSessionIdForAttempt;
                  codexFreshRecoveryAttempted = true;
                  codexResumeSessionIdForAttempt = null;
                  // Keep recovery bounded even if an ordinary follow-up (rather than a task-run
                  // recovery) encountered the corrupt native thread.
                  invocationPromptForAttempt = boundedFreshRecoveryPrompt;
                  providerErrorWithSpecificMessageObserved = false;
                  providerErrorDetailHint = null;
                  stderrLineBuffer = '';
                  stderrLineOmitted = false;
                  try {
                    fs.writeFileSync(
                      path.join(sessionPath, 'codex-resume-disposition.json'),
                      JSON.stringify(
                        {
                          disposition: 'fresh_recovery_after_invalid_native_state',
                          reason:
                            codexInvalidNativeResumeReason ??
                            'native_resume_missing_custom_tool_output',
                          invalidCodexSessionId,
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
                      '[ProviderInvocationRouter] Failed to persist fresh Codex recovery disposition:',
                      error
                    );
                  }
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Codex native session ${invalidCodexSessionId} is unavailable (${codexInvalidNativeResumeReason ?? 'invalid_native_state'}); retrying session ${actualSessionId} once with bounded fresh recovery`
                  );
                  setTimeout(() => {
                    startInvocationAttempt(capacityRetryAttempt, transientProviderRetryAttempt);
                  }, 150);
                  return;
                }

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
                    `⏳ [ProviderInvocationRouter] Provider exited with assistant output before an audited handoff for session ${actualSessionId}; deferring delivery to finalization recovery`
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

                // Only show error if:
                // 1. Process failed (!success)
                // 2. No provider event payload (adapter didn't provide specific error)
                // 3. NOT a user-initiated termination (exit code 143 = SIGTERM from stop button)
                const isUserInitiatedStop = code === 143 && !providerIdleTimeoutTriggered; // SIGTERM (128 + 15)
                if (
                  !success &&
                  !providerEventPayload &&
                  !isUserInitiatedStop &&
                  !providerErrorWithSpecificMessageObserved
                ) {
                  const fallbackDetail = providerIdleTimeoutTriggered
                    ? `Provider invocation became idle for ${Math.round(invocationIdleTimeoutMs / 1000)}s`
                    : providerErrorDetailHint;
                  const fallbackMessage = buildProviderFallbackMessage(
                    effectiveProviderForAgent,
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

                if (!providerEventPayload && aglitDeferredProviderEvent) {
                  const deferredType =
                    aglitDeferredProviderEvent.type === 'provider_quota_exceeded'
                      ? 'provider_quota_exceeded'
                      : 'provider_error';
                  providerEventPayload = {
                    type: deferredType,
                    message:
                      typeof aglitDeferredProviderEvent.message === 'string'
                        ? aglitDeferredProviderEvent.message
                        : GENERIC_PROVIDER_ERROR_MESSAGE,
                    details:
                      aglitDeferredProviderEvent.details &&
                      typeof aglitDeferredProviderEvent.details === 'object' &&
                      !Array.isArray(aglitDeferredProviderEvent.details)
                        ? (aglitDeferredProviderEvent.details as Record<string, unknown>)
                        : undefined,
                  };
                }

                const failedProviderForLock = effectiveProviderForAgent;
                const failedAttemptProducedOutput = aglitAttemptProducedAssistantOutput;
                if (
                  shouldClearGrokSessionLock({
                    provider: failedProviderForLock,
                    assistantOutputObserved: failedAttemptProducedOutput,
                  })
                ) {
                  clearPersistedGrokSessionLock();
                }
                if (
                  maybeRecoverTransientProviderFailure({
                    providerEventType: providerEventPayload?.type ?? null,
                    details:
                      providerEventPayload?.details &&
                      typeof providerEventPayload.details === 'object' &&
                      !Array.isArray(providerEventPayload.details)
                        ? (providerEventPayload.details as Record<string, unknown>)
                        : null,
                    detail: providerErrorDetailHint,
                    errorMessage: providerEventPayload?.message ?? null,
                  })
                ) {
                  return;
                }
                if (
                  shouldFailoverCurrentAglitAttempt({
                    providerEventType: providerEventPayload?.type ?? null,
                    code,
                    signal,
                    idleTimeoutTriggered: providerIdleTimeoutTriggered,
                    errorMessage: providerEventPayload?.message ?? null,
                    details: providerEventPayload?.details ?? null,
                  }) &&
                  advanceAglitRouteCandidate()
                ) {
                  setTimeout(() => {
                    startInvocationAttempt(0, 0);
                  }, 150);
                  return;
                }

                terminalProviderFailureObserved = !success || Boolean(providerEventPayload);
                aglitDeferredProviderEvent = null;

                if (providerEventPayload) {
                  const exhaustedAglitCandidates =
                    !classifyProviderPolicyRejection(providerEventPayload) &&
                    aglitRoutedAttempt &&
                    !hasRemainingAglitFailoverCandidates();
                  const attemptedAglitProviders = exhaustedAglitCandidates
                    ? Array.from(
                        new Set(
                          aglitRouteCandidates
                            .slice(0, aglitRouteCandidateIndex + 1)
                            .map(candidate => candidate.provider)
                            .filter((provider): provider is AglitRouteTarget => provider != null)
                        )
                      )
                    : [];
                  const attemptedAglitCandidates = exhaustedAglitCandidates
                    ? aglitRouteCandidates
                        .slice(0, aglitRouteCandidateIndex + 1)
                        .map(candidate => ({
                          provider: candidate.provider,
                          model: candidate.model,
                          transport: candidate.transport ?? 'local',
                        }))
                    : [];
                  const emittedProviderEventMessage = exhaustedAglitCandidates
                    ? buildAglitExhaustedMessage(providerEventPayload.type)
                    : providerEventPayload.message;
                  const emittedProviderEventDetails = exhaustedAglitCandidates
                    ? {
                        ...(providerEventPayload.details ?? {}),
                        routedByAglit: true,
                        allProvidersExhausted: true,
                        failedProvider: effectiveProviderForAgent,
                        failedModel: effectiveModelForAgent,
                        failedTransport:
                          aglitRouteCandidates[aglitRouteCandidateIndex]?.transport ?? 'local',
                        attemptedProviders: attemptedAglitProviders,
                        attemptedCandidates: attemptedAglitCandidates,
                        originalMessage: providerEventPayload.message,
                      }
                    : providerEventPayload.details;
                  const emittedProvider = exhaustedAglitCandidates
                    ? ('aglit' as Provider)
                    : effectiveProviderForAgent;
                  const providerEvent = {
                    type: providerEventPayload.type,
                    provider: emittedProvider,
                    model: effectiveModelForAgent ?? undefined,
                    message: emittedProviderEventMessage,
                    details: emittedProviderEventDetails,
                    prewarm: isPrewarmInvocation,
                    sessionId: actualSessionId,
                    agentId,
                  };
                  safeWrite(providerEvent);

                  const shouldSuppressAssistantFallback = Boolean(
                    emittedProviderEventDetails &&
                    typeof emittedProviderEventDetails === 'object' &&
                    (emittedProviderEventDetails as Record<string, unknown>)
                      .suppressAssistantMessage === true
                  );

                  if (
                    !trimmedAssistantResponse &&
                    !shouldSuppressAssistantFallback &&
                    !providerAlreadyHandedOff &&
                    emittedProviderEventMessage.trim().length > 0
                  ) {
                    const fallbackMessage = sanitizeRecoveryScaffoldContent(
                      emittedProviderEventMessage.trim()
                    );
                    if (fallbackMessage) {
                      adapterContext.logAssistantMessage(fallbackMessage, {
                        metadata: {
                          providerEventType: providerEventPayload.type,
                          messageType: 'message',
                          ...(policyFailure?.details ?? {}),
                        },
                      });
                      appendAssistantOutput(
                        fallbackMessage.endsWith('\n') ? fallbackMessage : `${fallbackMessage}\n`
                      );
                      safeWrite({
                        type: 'message_added',
                        message: {
                          role: 'assistant',
                          content: fallbackMessage,
                          timestamp: new Date(),
                          messageType: 'message',
                          metadata: {
                            providerEventType: providerEventPayload.type,
                            messageType: 'message',
                            ...(policyFailure?.details ?? {}),
                          },
                        },
                      });
                    }
                  }
                }

                let hasUnresolvedTodos = currentTodos.some(todo => {
                  const status =
                    typeof todo.status === 'string' ? todo.status.trim().toLowerCase() : '';
                  return status !== 'completed' && status !== 'cancelled';
                });
                try {
                  hasUnresolvedTodos =
                    hasUnresolvedTodos ||
                    sessionTodoService.hasUnresolvedTodosSync(agentId, actualSessionId);
                } catch (error) {
                  verboseLog(
                    '⚠️ [ProviderInvocationRouter] Failed to refresh todo finalization state at provider exit:',
                    error
                  );
                }

                let hasPendingApproval = true;
                try {
                  hasPendingApproval =
                    toolApprovalService.listPendingApprovalsForSession(actualSessionId).length > 0;
                } catch (error) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to inspect approval state during provider finalization; refusing automatic reply promotion:',
                    error
                  );
                }
                const invocationState = getProviderInvocationEntry(registryStreamId);
                const hasPendingInputRequest =
                  observedProviderClarificationRequested ||
                  wasSessionClarificationRequested(actualSessionId) ||
                  (invocationState?.awaitingUserMessage === true &&
                    !(kind === 'turn' && invocationHandle.isResidentIdle?.() === true));
                let hasDurableVisibleAssistantReply = false;
                try {
                  hasDurableVisibleAssistantReply =
                    hasDurableVisibleAssistantReplyAfterLatestUserMessage(
                      readRecentSessionTimelineEntries(sessionPath, {
                        limit: 512,
                        newestFirst: false,
                      })
                    );
                } catch (error) {
                  hasDurableVisibleAssistantReply = true;
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Failed to inspect durable reply state; refusing automatic reply promotion:',
                    error
                  );
                }
                // A cleanly completed provider turn with a usable final answer must not trigger a
                // second paid model invocation merely because the provider omitted the preferred
                // respond_to_user tool. Promote it only when there is no unfinished work, pending
                // approval/input, or existing durable reply. The promoted timeline entry becomes
                // the single explicit terminal event consumed by history, refresh, and recovery.
                const shouldPromoteFinalMessage = shouldPromoteCompletedProviderMessage({
                  providerTurnCompleted: success,
                  finalMessage: trimmedAssistantResponse,
                  hasUnresolvedTodos,
                  hasCompletedTerminalHandoff:
                    observedProviderSessionFinalized ||
                    observedProviderVisibleAssistantReply ||
                    hasDurableVisibleAssistantReply,
                  hasPendingApproval,
                  hasPendingInputRequest:
                    hasPendingInputRequest || pendingUserMessageService.hasPending(actualSessionId),
                });
                const shouldPublishProgressMessage = shouldPublishCompletedProviderProgress({
                  providerTurnCompleted: success,
                  finalMessage: trimmedAssistantResponse,
                  hasUnresolvedTodos,
                  hasCompletedTerminalHandoff:
                    observedProviderSessionFinalized ||
                    observedProviderVisibleAssistantReply ||
                    hasDurableVisibleAssistantReply,
                  hasPendingApproval,
                  hasPendingInputRequest:
                    hasPendingInputRequest || pendingUserMessageService.hasPending(actualSessionId),
                });

                if (!shouldPromoteFinalMessage && !observedProviderSessionFinalized) {
                  const finalizationBlockers = [
                    !success ? 'provider_turn_incomplete' : null,
                    !trimmedAssistantResponse ? 'missing_final_message' : null,
                    hasUnresolvedTodos ? 'unresolved_todos' : null,
                    hasDurableVisibleAssistantReply ? 'durable_reply_already_exists' : null,
                    observedProviderVisibleAssistantReply ? 'visible_reply_already_observed' : null,
                    hasPendingApproval ? 'pending_approval' : null,
                    hasPendingInputRequest ? 'pending_input_request' : null,
                  ].filter((value): value is string => value !== null);
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Provider exit did not produce an automatic terminal handoff',
                    {
                      sessionId: actualSessionId,
                      agentId,
                      exitCode: code,
                      signal,
                      finalizationBlockers,
                      hasFinalMessage: Boolean(trimmedAssistantResponse),
                      hasUnresolvedTodos,
                      hasDurableVisibleAssistantReply,
                      hasPendingApproval,
                      hasPendingInputRequest,
                    }
                  );
                }

                if (shouldPromoteFinalMessage && trimmedAssistantResponse) {
                  const promotedMessage = trimmedAssistantResponse.trim();
                  adapterContext.logAssistantMessage(promotedMessage, {
                    metadata: {
                      messageType: 'message',
                      providerExitAutoFinalized: true,
                    },
                  });
                  safeWrite({
                    type: 'session_finalized',
                    sessionId: actualSessionId,
                    agentId,
                    finalMessage: promotedMessage,
                    auditedHandoff: false,
                    providerExitAutoFinalized: true,
                    timestamp: new Date().toISOString(),
                  });
                  markSessionAsDegradedFinalized(actualSessionId);
                  observedProviderSessionFinalized = true;
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Promoted completed provider final message into durable reply for session ${actualSessionId} after terminal reply delivery was missing`
                  );
                } else if (shouldPublishProgressMessage && trimmedAssistantResponse) {
                  const progressMessage = trimmedAssistantResponse.trim();
                  adapterContext.logAssistantMessage(progressMessage, {
                    metadata: {
                      messageType: 'message',
                      providerExitProgressFallback: true,
                    },
                  });
                  safeWrite({
                    type: 'message_added',
                    message: {
                      role: 'assistant',
                      content: progressMessage,
                      timestamp: new Date(),
                      messageType: 'message',
                      metadata: {
                        messageType: 'message',
                        providerExitProgressFallback: true,
                      },
                    },
                  });
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Published provider final text as a non-terminal progress reply for session ${actualSessionId}; unresolved todos remain`
                  );
                }
                // NOTE: We no longer emit session_stop here. A completed p1_system
                // respond_to_user call, or the narrowly guarded provider-exit promotion above,
                // emits session_finalized. Otherwise ChatOrchestratorService restarts the provider
                // to steer it toward proper finalization (up to 3 attempts).
                // The ChatOrchestratorService onExit handler will emit session_stop when appropriate.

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
              invocationHandle.onTurnCompleted?.(() => {
                if (invocationHandle.isResidentIdle?.() === true) {
                  return completeAttempt(null, null, 'turn');
                }
              });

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
                if (
                  maybeRecoverTransientProviderFailure({
                    providerEventType: null,
                    errorMessage: error.message,
                    detail: providerErrorDetailHint,
                  })
                ) {
                  return;
                }
                if (
                  shouldFailoverCurrentAglitAttempt({
                    providerEventType: 'provider_error',
                    signal: null,
                    code: null,
                    errorMessage: error.message,
                  }) &&
                  advanceAglitRouteCandidate()
                ) {
                  setTimeout(() => {
                    startInvocationAttempt(0, 0);
                  }, 150);
                  return;
                }
                terminalProviderFailureObserved = true;
                safeWrite({
                  type:
                    extractRetryableProviderHttpStatus(error.message) === 429
                      ? 'provider_quota_exceeded'
                      : 'provider_error',
                  provider: effectiveProviderForAgent,
                  model: effectiveModelForAgent ?? undefined,
                  message: buildProviderFallbackMessage(
                    effectiveProviderForAgent,
                    sanitizeProviderErrorDetail(error.message)
                  ),
                  details: {
                    error: sanitizeProviderErrorDetail(error.message),
                    ...(extractRetryableProviderHttpStatus(error.message)
                      ? { status: extractRetryableProviderHttpStatus(error.message) }
                      : {}),
                  },
                  sessionId: actualSessionId,
                  agentId,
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
              console.error(
                'âŒ [ProviderInvocationRouter] Failed to create provider invocation spec:',
                err
              );
              recordProviderErrorDetailHint(
                sanitizeProviderErrorDetail(err instanceof Error ? err.message : String(err))
              );
              const invocationSpecRetry = getTransientProviderRetryDirective({
                providerEventType: null,
                errorMessage: err instanceof Error ? err.message : String(err),
                detail: providerErrorDetailHint,
                retryAttempt: transientProviderRetryAttempt,
                maxRetries: MAX_TRANSIENT_PROVIDER_FAILURE_RETRIES,
                assistantOutputObserved: aglitAttemptProducedAssistantOutput,
                userCancelled: wasSessionUserCancelled(actualSessionId),
              });
              if (invocationSpecRetry.shouldRetry) {
                const nextAttempt = transientProviderRetryAttempt + 1;
                setTimeout(
                  () => startInvocationAttempt(capacityRetryAttempt, nextAttempt),
                  Math.min(5_000, Math.max(150, invocationSpecRetry.retryAfterMs ?? 500))
                );
                return;
              }
              if (
                shouldFailoverCurrentAglitAttempt({
                  providerEventType: 'provider_error',
                  signal: null,
                  code: null,
                  errorMessage: err instanceof Error ? err.message : String(err),
                }) &&
                advanceAglitRouteCandidate()
              ) {
                setTimeout(() => {
                  startInvocationAttempt(0, 0);
                }, 150);
                return;
              }
              terminalProviderFailureObserved = true;
              safeWrite({
                type:
                  extractRetryableProviderHttpStatus(
                    err instanceof Error ? err.message : String(err)
                  ) === 429
                    ? 'provider_quota_exceeded'
                    : 'provider_error',
                provider: effectiveProviderForAgent,
                model: effectiveModelForAgent ?? undefined,
                message: buildProviderFallbackMessage(
                  effectiveProviderForAgent,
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
                agentId,
              });

              void finalizeQueuedMessage('failed').finally(() => {
                unregisterProviderInvocation(registryStreamId, { persist: false });
                if (!res.writableEnded) {
                  res.end();
                }
                resolve();
              });
            });
        };

        startInvocationAttempt(0);
      }).finally(() => {
        try {
          followUpDelivery?.restoreIfUnaccepted();
        } finally {
          releaseInvocationLaunchClaim();
        }
      });
    } catch (error) {
      console.error('âŒ [ProviderInvocationRouter] Handler error:', error);
      terminalProviderFailureObserved = true;

      // Send error as SSE event
      if (!res.headersSent && !res.writableEnded) {
        try {
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              error: error instanceof Error ? error.message : 'Unknown error',
            })}\n\n`
          );
        } catch (writeError) {
          console.warn(
            'âš ï¸ [ProviderInvocationRouter] Failed to send SSE error during exception handling:',
            writeError
          );
        }
      }

      await finalizeQueuedMessage('failed');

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
