import { readCustomerModelCatalog } from '../provider/customer-model-catalog';
import { getLocalAppAuthorizationHeaders } from '../sdk/local-sdk-authorization';
import { normalizeCodexCompatibleModel } from '../provider/codex-model-compat';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { prepareNativeHistoryExecutionHome, prepareNativeSessionHistory, persistNativeSessionHistory } from '../provider/codex-session-history';
import { SessionEventStream } from '@aglit-ai/runtime-api/provider/session-store';
import { resolveCodexDefaultSettings } from '@aglit-ai/runtime-api/provider/codex-config';
import { poolChatKey } from '@aglit-ai/runtime-api/provider/account-pool';
import { resolveNativeModelConnection, prepareNativeCodexResumeEnvironment } from '@aglit-ai/runtime-api/provider/model-connections';
import type { CodexAmbientContext } from '../provider/codex-native-ambient-context';
import { isOwnedResidentCodexProcess, idleResidentCodexHookGeneration } from '../provider/codex-native-invocation';
import { isReusedProviderPid } from './provider-process-identity';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { clearCodexTurnFailure, hasRecentCodexFailure } from '@aglit-ai/runtime-api/node/conversations/codex-failure-state';
import { usesCustomerDevelopmentCodexAccount, removeDevelopmentCodexProxyEnvironment } from '../provider/customer-development-codex-account';
import type { EventEmitter } from 'events';

import { randomUUID } from 'crypto';
import {
  INTERNAL_PROVIDER_DISPATCH_HEADER,
  registerInternalProviderDispatch,
  releaseInternalProviderDispatch,
} from '../../utils/internal-provider-dispatch';
import * as fs from 'fs';
import { appendProxyDebugLog } from '../../utils/proxy-debug-log';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { Agent } from 'undici';
import { PendingUserMessageService } from './pending-user-message-service';
import {
  clearSessionTerminalState,
  isSessionPersistentlyTerminal,
  persistSessionTerminalState,
  readSessionTerminalReason,
} from '../../runtime/desktop-conversation-lifecycle';

// Performance timing helper for provider invocation debugging
const TIMING_ENABLED = process.env.AGLIT_PROVIDER_TIMING === '1';
const SLOW_PROVIDER_STAGE_MS = 250;
function timeStart(label: string): () => void {
  const start = performance.now();
  return () => {
    const elapsed = performance.now() - start;
    if (TIMING_ENABLED || elapsed >= SLOW_PROVIDER_STAGE_MS) {
      const message = `[ProviderTiming] ${label} ${elapsed.toFixed(1)}ms`;
      if (elapsed >= SLOW_PROVIDER_STAGE_MS) {
        console.warn(message);
      } else {
        console.log(message);
      }
    }
  };
}

function appendProviderStartupStage(
  sessionPath: string,
  stage: string,
  details: Record<string, string | number | boolean | null> = {}
): void {
  try {
    fs.appendFileSync(
      path.join(sessionPath, 'provider-routing-debug.jsonl'),
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        event: 'provider_startup_stage',
        stage,
        ...details,
      })}\n`,
      'utf8'
    );
  } catch {
    // Startup diagnostics must never change provider execution behavior.
  }
}

const normalizeScopedToken = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim().replace(/^Bearer\s+/i, '') : '';
  return trimmed ? trimmed : null;
};

const isAppBundleExecutableDirectory = (directory: string): boolean => {
  const normalized = path.normalize(directory);
  const marker = `${path.sep}Contents${path.sep}MacOS`;
  return normalized.includes(`.app${marker}`) || normalized.endsWith(marker);
};

export const resolveProviderWorkingDirectoryForTest = (
  requestedWorkingDirectory: string | undefined,
  sessionPath: string
): string => {
  const fallback = path.resolve(sessionPath);
  const requested = requestedWorkingDirectory?.trim();
  if (!requested) {
    return fallback;
  }
  const resolved = path.resolve(requested);
  if (isAppBundleExecutableDirectory(resolved)) {
    console.warn(
      `[ChatOrchestratorService] Refusing app bundle executable directory as provider cwd: ${resolved}; using session path ${fallback}`
    );
    return fallback;
  }
  return resolved;
};

const normalizeRequestedProviderModel = (
  _provider: Provider | string | null | undefined,
  model: string | null | undefined
): string | null => typeof model === 'string' ? model.trim() || null : model ?? null;

import {
  ActiveSessionSnapshot,
  AgentConfig,
  isHiddenEmployeeId,
  isHiddenSessionId,
  isProviderDefaultModelSelection,
  Provider,
  ProviderReasoningEffort,
  SessionPausedAction,
  resolveProviderModelSelection,
} from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';
import { stripPastedTags } from '@aglit-ai/runtime-api/node/conversations/history-text-utils';
import {
  formatConversationHistory,
  loadConversationHistory,
} from '../tool/first-party-providers/system/tools/chat-history-service';
import { appendSessionContext, readSessionConfig } from './chat-history-service';
import {
  readRecentSessionTimelineEntries,
  type SessionTimelineLogEntry,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

import { canQueuePendingTodoFollowUp, queuePendingTodoFollowUp, readPendingTodoFollowUpState } from './pending-todo-follow-up';
import type { PendingTodo } from './pending-todo-follow-up';
import { DESKTOP_UPDATE_INTERRUPTION, recoverFailedTurn } from './failed-turn-recovery';
import { readClarificationWaitState, writeClarificationWaitState } from './clarification-wait-state';
import { ProviderDispatchResourceGuard } from './provider-dispatch-resource-guard';
type AutomaticProviderOwnership = {
  sessionIds?: readonly string[];
  taskIds?: readonly string[];
  priority?: 'p0' | 'p1' | 'p2';
};

type AutomaticProviderStartResult =
  | { accepted: true; activeCount: number; reservation: { id: string; release: () => void } }
  | { accepted: false; activeCount: number; reason: 'already_active' | 'max_concurrency' };

import {
  DesktopService,
  stopRecordingForSessionFromRegistrySync,
} from '../core/desktop-automation-service';
import { CameraCaptureService } from '../core/camera/camera-capture-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { TerminalService } from '../core/terminal/terminal-automation-service';
import { WindowRecordingService } from '../core/window/window-recording-service';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import {
  areCustomToolsEnabled,
  CUSTOM_TOOLS_DISABLED_PROMPT_SECTION,
  isCustomToolIdentifier,
} from '../tool/custom-tools-feature-flag';

import type { EmployeeManagementService } from '../agent/employee-management-service';
import { readAgentMemories } from '../agent/agent-memory-storage';
import { buildSystemPromptWithAssets } from '../agent/agent-system-prompt-service';

import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import type {
  HarnessAdapter,
  StreamEventContext,
  StreamEventResult,
} from '@aglit-ai/runtime-api/provider/contracts';
import { DesktopCodexAdapter as CodexAdapter } from '../../runtime/desktop-codex-platform';
import { ClaudeCodeAdapter } from '../provider/adapters/claude-code-adapter';
import { CLAUDE_CODE_CONNECTION_ID, spawnClaudeCodeInvocation } from '../provider/claude-code-invocation';
import { sharedClaudeBaseUrl } from '../provider/claude-shared-proxy';
import { spawnGeminiAntigravityInvocation } from '../provider/gemini-antigravity-invocation';
import { resolveCodexNativeReadBinaries } from '../provider/adapters/codex-native-read';
import {
  isSuccessfulTerminalSystemToolResult,
} from '@aglit-ai/runtime-api/node/conversations/provider-finalization-policy';
import { ProviderProcessManagerService } from '../provider/provider-process-manager-service';
import { ToolExecutionStreamingInterceptor } from '../tool/tool-execution-streaming-interceptor';


export type ProviderIdentifier = Provider;
export type { ActiveSessionSnapshot };

export interface ProviderInvocationRequest {
  provider: ProviderIdentifier;
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  prompt?: string;
  /** Stable transport identity forwarded to the native Codex user item. */
  clientUserMessageId?: string;
  /** Runtime instructions kept separate from the user's native conversation. */
  developerInstructions?: string;
  codexAmbientContext?: CodexAmbientContext;
  codexColdDeveloperInstructions?: string;
  retainCodexProcess?: boolean;
  model?: string | null;
  launchInteractiveTerminal?: boolean;
  agentConfig?: AgentConfig | null;
  providerArgs?: string[];
  additionalEnv?: Record<string, string>;
  workingDirectory?: string;
  windowsSyncedProject?: boolean;
  imageAttachment?: {
    path: string;
    mimeType: string;
  };
  /**
   * When true, disables all MCP tools for this invocation.
   * Useful for simple analysis tasks (like image analysis) where we just want
   * the provider to respond with text, not execute tools.
   */
  disableTools?: boolean;
  /** Durable task recovery: an internal sub-invocation that still runs real task work. */
  isRecoverySession?: boolean;
  /**
   * When true, this is a sub-invocation (e.g., image analysis using a different provider).
   * Sub-invocations should NOT emit session_stop events when they exit, since they share
   * the same sessionId as the main invocation but are independent processes.
   */
  isSubInvocation?: boolean;
  codexResumeSessionId?: string | null;
  geminiResumeTurnId?: string;
  /** Set only after the internal provider route verifies durable launch ownership. */
  taskRunId?: string;
  taskRunIdentity?: Readonly<{taskId:string;runId:string;ownerId:string}>;
}

export interface ProviderInvocationHandle {
  provider: ProviderIdentifier;
  stdout: EventEmitter;
  stderr: EventEmitter;
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  onTurnCompleted?: (listener: () => void | Promise<void>) => void;
  isResidentIdle?: () => boolean;
  activateResidentTurn?: () => Promise<void>;
  onError: (listener: (error: Error) => void) => void;
  kill: (signal?: NodeJS.Signals) => Promise<void> | void;
  cleanup: () => Promise<void>;
  pid?: number;
  displayCommand: string;
  requiresContainer: boolean;
  write?: (chunk: string) => void;
  resize?: (dimensions: { cols: number; rows: number }) => void;
}

interface ProviderInvocationRegistryEntry {
  process?: { kill: (signal?: NodeJS.Signals) => void };
  employeeId: string;
  startTime: number;
  lastUserMessageAt?: number;
  sessionId?: string;
  taskId?: string;
  sessionPath?: string;
  writeEvent?: (event: Record<string, unknown>) => void;
  subscribers?: Set<(event: Record<string, unknown>) => void>;
  terminate?: (signal?: NodeJS.Signals) => void;
  stdinWrite?: (chunk: string) => void;
  pid?: number;
  processObservedAt?: number;
  status?: 'starting' | 'active' | 'releasing' | 'released' | 'stopped' | 'ended';
  lastActivity?: number;
  agentName?: string;
  title?: string;
  provider?: string;
  model?: string;
  codexSessionId?: string;
  /** True if p1_system respond_to_user was called during this session */
  finalized?: boolean;
  /** True when session is waiting for user approval (tool or permission) */
  hasPendingApproval?: boolean;
  /** Full paused action payload so refresh/reconnect can rebuild approval UI */
  pausedAction?: SessionPausedAction | null;
  /** Synthetic entry created from persisted pending approval state */
  syntheticPendingApproval?: boolean;
  /** Count of assistant turns (thoughts) in this invocation */
  thinkingChainCount?: number;
  /** Maximum thinking chain length configured for this agent */
  maxThinkingChain?: number | null;
  /** Agent mode: auto-approve tools without user confirmation */
  autoApproveTools?: boolean;
  /** Count of tools executed during this session */
  toolsUsedCount?: number;
  /** Hide from active session listings until a user message is received */
  hiddenUntilUserMessage?: boolean;
  /** Prewarm invocation awaiting its first user message */
  prewarm?: boolean;
  /** Session is intentionally awaiting a durable user follow-up */
  awaitingUserMessage?: boolean;
  /** Session paused by user stop action */
  pausedByUser?: boolean;
  /** Pause reason for session (e.g. awaiting_user_message) */
  pauseReason?: string;
  /** Pause start timestamp (ms since epoch) */
  pausedAt?: number;
  /** Suppress session_stop emission on exit (pause -> resume cleanup) */
  suppressStopEvent?: boolean;
  /** Why a started turn has produced nothing yet, in plain words. */
  startupStatus?: ActiveSessionSnapshot['startupStatus'];
  /** Latest preview/proof frame for active task/session cards */
  recentPreviewFramePath?: string | null;
  previewFramePath?: string | null;
  screenshotPath?: string | null;
}

interface KillAllProviderInvocationsOptions {
  includePreservedProviders?: boolean;
}

const PRESERVED_PROVIDER_INVOCATIONS = new Set([
  'claude',
  'codex',
  'copilot',
  'gemini',
  'grok',
  'qwen',
]);

const getCurrentManagedGenerationAppPaths = async (): Promise<Set<string>> => {
  const currentDir = path.join(path.sep, 'Applications', '.aglit-deploys', 'current');
  const paths = new Set<string>();
  try {
    for (const entry of fs.readdirSync(currentDir)) {
      if (!entry.endsWith('.app-path')) {
        continue;
      }
      const appPath = fs.readFileSync(path.join(currentDir, entry), 'utf8').trim();
      if (appPath) {
        paths.add(path.resolve(appPath));
      }
    }
  } catch {
    // Non-managed/local installs do not have a current generation marker.
  }
  try {
    const parsed = await container.resolve<FileStorageManager>('StorageManager').get<{
      activeGenerationId?: unknown;
      generations?: unknown;
    }>('deploy', 'runtime-generations');
    if (!parsed) return paths;
    const activeGenerationId =
      typeof parsed.activeGenerationId === 'string' ? parsed.activeGenerationId.trim() : '';
    const generations =
      parsed.generations && typeof parsed.generations === 'object'
        ? (parsed.generations as Record<string, { appPath?: unknown }>)
        : {};
    const activeAppPath =
      activeGenerationId && generations[activeGenerationId]
        ? generations[activeGenerationId].appPath
        : null;
    if (typeof activeAppPath === 'string' && activeAppPath.trim()) {
      paths.add(path.resolve(activeAppPath.trim()));
    }
  } catch {
    // The deploy state is optional; current marker files remain the fallback.
  }
  return paths;
};

const isProcessCurrentDeployGeneration = async (): Promise<boolean> => {
  try {
    const parsed = await container.resolve<FileStorageManager>('StorageManager').get<{
      activeGenerationId?: unknown;
      generations?: unknown;
    }>('deploy', 'runtime-generations');
    if (!parsed) return false;
    const activeGenerationId =
      typeof parsed.activeGenerationId === 'string' ? parsed.activeGenerationId.trim() : '';
    const generations =
      parsed.generations && typeof parsed.generations === 'object'
        ? (parsed.generations as Record<string, { pid?: unknown }>)
        : {};
    const activePid =
      activeGenerationId && generations[activeGenerationId]
        ? generations[activeGenerationId].pid
        : null;
    return typeof activePid === 'number' && Number.isFinite(activePid) && activePid === process.pid;
  } catch {
    return false;
  }
};

const getCurrentProcessAppPath = (): string | null => {
  const managedAppPath = process.env.AGLIT_MANAGED_APP_PATH?.trim();
  if (managedAppPath) {
    return path.resolve(managedAppPath);
  }
  const marker = path.sep + 'Contents' + path.sep + 'MacOS' + path.sep;
  const markerIndex = process.execPath.indexOf(marker);
  if (markerIndex < 0) {
    return null;
  }
  return path.resolve(process.execPath.slice(0, markerIndex));
};

export const isCurrentManagedGenerationProcess = async (): Promise<boolean> => {
  if (process.env.AGLIT_TEST_BYPASS_CURRENT_GENERATION_GUARD === '1') {
    return true;
  }
  // Supervised generations may share the same app path; only the promoted PID may recover.
  if (process.env.AGLIT_SUPERVISED_GENERATION === '1') {
    return isProcessCurrentDeployGeneration();
  }
  // A migrated standalone profile can retain the previous managed deployment's
  // record. Use the same verified native ownership check as the task scheduler.
  if (await require('../task/computer-use-scheduler-owner.cjs').qualifies(PathManager.getUserDataPath())) {
    return true;
  }
  const currentAppPaths = await getCurrentManagedGenerationAppPaths();
  if (currentAppPaths.size === 0) {
    return true;
  }
  if (await isProcessCurrentDeployGeneration()) {
    return true;
  }
  const currentProcessAppPath = getCurrentProcessAppPath();
  return Boolean(currentProcessAppPath && currentAppPaths.has(currentProcessAppPath));
};

const isPreservedProviderInvocation = (
  entry: ProviderInvocationRegistryEntry | undefined
): boolean => {
  const provider = typeof entry?.provider === 'string' ? entry.provider.toLowerCase() : '';
  return PRESERVED_PROVIDER_INVOCATIONS.has(provider);
};

// ============================================================================
// HMR-SAFE STATE STORAGE
// ============================================================================
// These Maps/Sets must survive Vite HMR reloads. When HMR occurs, this module
// re-executes and would normally create fresh empty containers, losing all
// registered sessions. By storing on globalThis, we preserve state across reloads.
// ============================================================================
interface ChatOrchestratorHMRState {
  sessionEventStream?: SessionEventStream;
  activeProviderInvocations: Map<string, ProviderInvocationRegistryEntry>;
  lastToolEventSignature: Map<string, string>;
  sessionEventSubscribers: Map<string, Set<(event: Record<string, unknown>) => void>>;
  sessionAutoApproveOverrides: Map<string, boolean>;
  userCancelledSessions: Set<string>;
  finalizedSessions: Set<string>;
  naturallyYieldedSessions: Set<string>;
  clarificationSessions: Set<string>;
  pauseTimeouts: Map<string, NodeJS.Timeout>;
  activeToolCounts: Map<string, number>;
  persistedInvocationRecordsCache?: Map<string, PersistedInvocationEntry>;
  persistedInvocationRecordsCacheDirectory?: string;
  persistedInvocationRecordsCacheReady?: boolean;
  persistedInvocationRecordsDirtyFiles?: Set<string>;
  persistedInvocationRecordsFullRefreshNeeded?: boolean;
  persistedInvocationRecordsLastIncrementalRefreshAt?: number;
  persistedInvocationRecordsLastFullRefreshAt?: number;
  persistedInvocationRecordsRefreshPromise?: Promise<void>;
  persistedInvocationRecordsWatcher?: fs.FSWatcher;
}

const HMR_STATE_KEY = '__aglit_chat_orchestrator_hmr_state__';
const globalAny = globalThis as unknown as { [HMR_STATE_KEY]?: ChatOrchestratorHMRState };

// Reuse existing state from globalThis or create fresh containers
if (!globalAny[HMR_STATE_KEY]) {
  globalAny[HMR_STATE_KEY] = {
    activeProviderInvocations: new Map<string, ProviderInvocationRegistryEntry>(),
    lastToolEventSignature: new Map<string, string>(),
    sessionEventSubscribers: new Map<string, Set<(event: Record<string, unknown>) => void>>(),
    sessionAutoApproveOverrides: new Map<string, boolean>(),
    userCancelledSessions: new Set<string>(),
    finalizedSessions: new Set<string>(),
    naturallyYieldedSessions: new Set<string>(),
    clarificationSessions: new Set<string>(),
    pauseTimeouts: new Map<string, NodeJS.Timeout>(),
    activeToolCounts: new Map<string, number>(),
    persistedInvocationRecordsCache: new Map<string, PersistedInvocationEntry>(),
    persistedInvocationRecordsCacheDirectory: undefined,
    persistedInvocationRecordsCacheReady: false,
    persistedInvocationRecordsDirtyFiles: new Set<string>(),
    persistedInvocationRecordsFullRefreshNeeded: true,
    persistedInvocationRecordsLastIncrementalRefreshAt: 0,
    persistedInvocationRecordsLastFullRefreshAt: 0,
  };
}

const hmrState = globalAny[HMR_STATE_KEY];
const activeProviderInvocations = hmrState.activeProviderInvocations;
const lastToolEventSignature = hmrState.lastToolEventSignature;
const sessionEventStream = hmrState.sessionEventStream ??= new SessionEventStream({ subscribers: hmrState.sessionEventSubscribers });
const sessionEventSubscribers = sessionEventStream.subscribers;
const sessionReplayKey = (employeeId: string, sessionId: string) => JSON.stringify([employeeId, sessionId]);
export function subscribeSessionEvents(sessionId: string, subscriber: SessionEventSubscriber, cursor: string | undefined, employeeId: string) {
  return sessionEventStream.subscribe(sessionReplayKey(employeeId, sessionId), subscriber, cursor);
}
export function captureSessionEvent(employeeId: string, sessionId: string, event: Record<string, unknown>) {
  return sessionEventStream.capture(sessionReplayKey(employeeId, sessionId), event);
}
export function sessionEventReplayState(sessionId: string, cursor: string | undefined, employeeId: string) {
  return sessionEventStream.replay(sessionReplayKey(employeeId, sessionId), cursor);
}
const sessionAutoApproveOverrides = hmrState.sessionAutoApproveOverrides;

// Track sessions that were cancelled by user action (not natural completion)
// These should not trigger push notifications
const userCancelledSessions = hmrState.userCancelledSessions;

// Track sessions that were properly finalized (called p1_system respond_to_user)
// If a session exits without finalizing, we should restart it
const finalizedSessions = hmrState.finalizedSessions;
hmrState.naturallyYieldedSessions ??= new Set<string>();
const naturallyYieldedSessions = hmrState.naturallyYieldedSessions;
const clarificationSessions = hmrState.clarificationSessions;

// Older HMR state objects do not contain the persisted-registry cache fields.
hmrState.persistedInvocationRecordsCache ??= new Map<string, PersistedInvocationEntry>();
hmrState.persistedInvocationRecordsDirtyFiles ??= new Set<string>();
hmrState.persistedInvocationRecordsCacheReady ??= false;
hmrState.persistedInvocationRecordsFullRefreshNeeded ??= true;
hmrState.persistedInvocationRecordsLastIncrementalRefreshAt ??= 0;
hmrState.persistedInvocationRecordsLastFullRefreshAt ??= 0;

const pauseTimeouts = hmrState.pauseTimeouts;
const activeToolCounts = hmrState.activeToolCounts;

const readAutomaticProviderTaskIds = (
  sessionIds: readonly string[],
  explicitSessionPath?: string | null
): string[] => {
  const configPaths = new Set<string>();
  if (explicitSessionPath) {
    configPaths.add(path.join(explicitSessionPath, 'session-config.json'));
  }
  for (const sessionId of sessionIds) {
    if (!sessionId) continue;
    configPaths.add(
      path.join(PathManager.getUserDataPath(), 'sessions', sessionId, 'session-config.json')
    );
    configPaths.add(
      path.join(
        PathManager.getUserDataPath(),
        'agents',
        'aglit-agle-agent',
        'sessions',
        sessionId,
        'session-config.json'
      )
    );
  }
  const taskIds = new Set<string>();
  for (const configPath of configPaths) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
      for (const value of [parsed.taskId, parsed.ticketId]) {
        if (typeof value === 'string' && value.trim()) taskIds.add(value.trim());
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `[AutomaticProviderAdmission] Failed to read task ownership from ${configPath}:`,
          error
        );
      }
    }
  }
  return Array.from(taskIds);
};

export interface ResidentProviderInvocation {
  streamId: string;
  employeeId?: string;
  sessionId?: string;
  taskId?: string;
  sessionPath?: string;
  pid: number;
  provider?: string;
  status?: 'starting' | 'active' | 'releasing' | 'released' | 'stopped' | 'ended';
  prewarm?: boolean;
  hiddenUntilUserMessage?: boolean;
  awaitingUserMessage?: boolean;
  pausedByUser?: boolean;
  finalized?: boolean;
  hasPendingApproval?: boolean;
  releasedAt?: string;
  releaseReason?: string;
}

export const isResidentProviderCapacityBlocking = (
  invocation: ResidentProviderInvocation
): boolean =>
  (!invocation.status ||
    invocation.status === 'starting' ||
    invocation.status === 'active' ||
    invocation.status === 'releasing') &&
  invocation.prewarm !== true &&
  invocation.hiddenUntilUserMessage !== true &&
  invocation.awaitingUserMessage !== true &&
  invocation.pausedByUser !== true &&
  invocation.finalized !== true &&
  invocation.hasPendingApproval !== true;

const getActiveAutomaticProviderOwnerships = (
  p0TaskIds: ReadonlySet<string>
): AutomaticProviderOwnership[] => {
  const ownerships: AutomaticProviderOwnership[] = [];
  for (const invocation of getResidentProviderInvocations().filter(
    isResidentProviderCapacityBlocking
  )) {
    const streamId = invocation.streamId;
    const sessionIds = [invocation.sessionId, streamId]
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean);
    const taskIds = [
      ...new Set([
        ...(invocation.taskId ? [invocation.taskId] : []),
        ...readAutomaticProviderTaskIds(sessionIds, invocation.sessionPath),
      ]),
    ];
    ownerships.push({
      sessionIds,
      taskIds,
      priority: taskIds.some(taskId => p0TaskIds.has(taskId.toLowerCase())) ? 'p0' : undefined,
    });
  }
  return ownerships;
};

/** Report live provider trees. There is no provider admission or slot ceiling. */
export const getAutomaticProviderCapacity = (
  source: 'task-scheduler' | 'stale-recovery' | 'inactive-recovery' = 'task-scheduler'
): { activeCount: number; maxConcurrent: number; availableSlots: number } => {
  void source;
  return {
    activeCount: getActiveAutomaticProviderOwnerships(new Set()).length,
    maxConcurrent: Number.POSITIVE_INFINITY,
    availableSlots: Number.POSITIVE_INFINITY,
  };
};

/** Compatibility for callers that release a start reservation after dispatch. */
export const reserveAutomaticProviderStart = (options: {
  source: 'task-scheduler' | 'stale-recovery' | 'inactive-recovery';
  reservationId: string;
  sessionIds?: readonly string[];
  taskIds?: readonly string[];
  priority?: 'p0' | 'p1' | 'p2';
  p0TaskIds?: readonly string[];
  suppressRejectionLog?: boolean;
  reservationTtlMs?: number;
  releaseWhenActive?: boolean;
  interactiveUserMessage?: boolean;
}): AutomaticProviderStartResult => ({
  accepted: true,
  activeCount: getAutomaticProviderCapacity().activeCount,
  reservation: { id: options.reservationId, release: () => undefined },
});
const PAUSED_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

// Maximum entries to keep in userCancelledSessions to prevent memory leaks
const MAX_CANCELLED_SESSIONS = 1000;

// Maximum entries to keep in finalizedSessions to prevent memory leaks
const MAX_FINALIZED_SESSIONS = 1000;
const MAX_CLARIFICATION_SESSIONS = 1000;

const INTERNAL_FETCH_DISPATCHER = new Agent({ bodyTimeout: 0 });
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
const getInternalServerHost = (): string => {
  const configuredHost = (process.env.SERVER_HOST || '').trim();
  if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
    return configuredHost;
  }
  if (!(process.env.SERVER_PORT || process.env.PORT)) {
    const configuredRemoteHost = (process.env.REMOTE_ACCESS_HOST || '').trim();
    if (
      configuredRemoteHost &&
      configuredRemoteHost !== '0.0.0.0' &&
      configuredRemoteHost !== '::'
    ) {
      return configuredRemoteHost;
    }
  }
  // Prefer hostname resolution over a hardcoded IPv4 loopback. Local dev may bind
  // the API on ::1 only, and `localhost` reaches that bind while `127.0.0.1` does not.
  return 'localhost';
};
const getInternalServerUrl = (): string =>
  `http://${getInternalServerHost()}:${getInternalServerPort()}`;

// Throttle map for emitEventToSession miss logs (sessionId → last log timestamp)
const emitMissThrottle = new Map<string, number>();
type SessionEventSubscriber = (event: Record<string, unknown>) => void;

// Session maintenance is diagnostic/housekeeping only. Provider lifetime is owned by explicit
// completion, cancellation, failure, or managed promotion—not elapsed inactivity.
const IDLE_SESSION_SWEEP_INTERVAL_MS = 10 * 60 * 1000; // every 10 minutes

function parsePositiveIntOrFallback(rawValue: string | undefined, fallbackValue: number): number {
  const parsed = Number.parseInt(rawValue ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallbackValue;
  }
  return parsed;
}

const ACTIVE_INVOCATION_ACTIVITY_PERSIST_INTERVAL_MS = parsePositiveIntOrFallback(
  process.env.AGLIT_ACTIVE_INVOCATION_ACTIVITY_PERSIST_INTERVAL_MS,
  5 * 1000
); // default 5 seconds
const INVOCATION_FIRST_EVENT_TIMEOUT_MS = Math.max(
  1_000,
  Number.parseInt(process.env.AGLIT_INVOCATION_FIRST_EVENT_TIMEOUT_MS ?? '30000', 10) || 30_000
);

const SWEEP_TIMER_KEY = '__aglit_idle_session_sweep_timer__';
const sweepGlobal = globalThis as unknown as { [SWEEP_TIMER_KEY]?: NodeJS.Timeout };

const lastPersistedActivityByStreamId = new Map<string, number>();

const bumpSessionActivity = (sessionId: string, timestamp = Date.now()): void => {
  if (!sessionId) {
    return;
  }
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId !== sessionId) {
      continue;
    }
    entry.lastActivity = timestamp;
    const lastPersisted = lastPersistedActivityByStreamId.get(streamId) ?? 0;
    if (timestamp - lastPersisted >= ACTIVE_INVOCATION_ACTIVITY_PERSIST_INTERVAL_MS) {
      lastPersistedActivityByStreamId.set(streamId, timestamp);
      persistActiveInvocationRecord(streamId, entry);
    }
  }
};

const updateActiveToolCount = (sessionId: string, delta: number): void => {
  if (!sessionId || !Number.isFinite(delta)) {
    return;
  }
  const current = activeToolCounts.get(sessionId) ?? 0;
  const next = Math.max(0, current + delta);
  if (next === 0) {
    activeToolCounts.delete(sessionId);
  } else {
    activeToolCounts.set(sessionId, next);
  }
};

function sweepIdleSessions(): void {
  const now = Date.now();

  // Prune stale throttle entries older than 5 minutes
  for (const [sid, ts] of emitMissThrottle) {
    if (now - ts > 5 * 60_000) {
      emitMissThrottle.delete(sid);
    }
  }
}

// HMR-safe: clear previous interval before setting a new one. Importing this
// module in Jest must not start background runtime work or keep the worker
// alive after the test has completed.
if (sweepGlobal[SWEEP_TIMER_KEY]) {
  clearInterval(sweepGlobal[SWEEP_TIMER_KEY]);
}
if (process.env.NODE_ENV !== 'test') {
  sweepGlobal[SWEEP_TIMER_KEY] = setInterval(sweepIdleSessions, IDLE_SESSION_SWEEP_INTERVAL_MS);
  sweepGlobal[SWEEP_TIMER_KEY]?.unref?.();
}

// Callback for when active sessions change
export type ActiveSessionsChangeReason = 'session-start' | 'session-end' | 'session-refresh';

type ActiveSessionsChangeListener = (reason: ActiveSessionsChangeReason, retainedSessionId?: string) => void;
const activeSessionsChangeListeners = new Set<ActiveSessionsChangeListener>();

/**
 * Global session event subscribers - these receive ALL session events (not just session-specific).
 * Used by /chats/active to broadcast events like tool approvals to all connected clients.
 * This makes the active sessions stream the SSOT for all session events.
 */
export type GlobalSessionEventSubscriber = (
  sessionId: string,
  employeeId: string | undefined,
  event: Record<string, unknown>
) => void;

const globalSessionEventSubscribers = new Set<GlobalSessionEventSubscriber>();

/**
 * Subscribe to all session events globally (used by active sessions stream).
 */
export function subscribeToGlobalSessionEvents(subscriber: GlobalSessionEventSubscriber): void {
  globalSessionEventSubscribers.add(subscriber);
}

/**
 * Unsubscribe from global session events.
 */
export function unsubscribeFromGlobalSessionEvents(subscriber: GlobalSessionEventSubscriber): void {
  globalSessionEventSubscribers.delete(subscriber);
}

const broadcastSessionEventToSessionSubscribers = (
  sessionId: string,
  event: Record<string, unknown>,
  ownerEmployeeId?: string
): boolean => {
  if (ownerEmployeeId) return sessionEventStream.publish(sessionReplayKey(ownerEmployeeId, sessionId), event);
  // A publisher without an original owner can request a scoped reread, never disclose a payload.
  let emitted = false;
  for (const [key, subscribers] of sessionEventSubscribers) {
    let scope: unknown;
    try { scope = JSON.parse(key); } catch { continue; }
    if (!Array.isArray(scope) || scope.length !== 2 || scope[1] !== sessionId) continue;
    for (const subscriber of [...subscribers]) {
      try { subscriber({ type: 'history_refresh', sessionId }); emitted = true; } catch { subscribers.delete(subscriber); }
    }
  }
  return emitted;
};

export function addSessionEventSubscriber(
  sessionId: string,
  subscriber: SessionEventSubscriber
): boolean {
  if (!sessionId) {
    return false;
  }
  let set = sessionEventSubscribers.get(sessionId);
  if (!set) {
    set = new Set<SessionEventSubscriber>();
    sessionEventSubscribers.set(sessionId, set);
  }
  set.add(subscriber);
  return true;
}

export function removeSessionEventSubscriber(
  sessionId: string,
  subscriber: SessionEventSubscriber
): boolean {
  const set = sessionEventSubscribers.get(sessionId);
  if (!set) {
    return false;
  }
  const removed = set.delete(subscriber);
  if (set.size === 0) {
    sessionEventSubscribers.delete(sessionId);
  }
  return removed;
}

/**
 * Broadcast a session event to all global subscribers.
 * Only broadcasts "important" events that clients need to know about.
 */
export function broadcastSessionEventGlobally(
  sessionId: string,
  employeeId: string | undefined,
  event: Record<string, unknown>
): void {
  // Only broadcast certain event types that are important for global listeners
  // Note: text_delta, message_start, message_added are needed for voice mode to update dialog text
  const broadcastableEventTypes = new Set([
    'agent_learning_updated',
    'remote_camera_request',
    'session_stop',
    'session_finalized',
    'todos_updated',
    'task_update',
    'task_chat_ready',
    'chat_attention',
    'tool_started',
    'tool_start', // Both variants used
    'tool_complete',
    'tool_error',
    // Voice mode events - needed for dialog text updates
    'text_delta',
    'message_start',
    'message_added',
    'session_title_updated',
  ]);

  if (!event.type || !broadcastableEventTypes.has(event.type as string)) {
    return;
  }

  const staleSubscribers: GlobalSessionEventSubscriber[] = [];
  for (const subscriber of globalSessionEventSubscribers) {
    try {
      subscriber(sessionId, employeeId, event);
    } catch (error) {
      console.error('[GlobalSessionEvent] Subscriber error:', error);
      staleSubscribers.push(subscriber);
    }
  }
  for (const staleSubscriber of staleSubscribers) {
    globalSessionEventSubscribers.delete(staleSubscriber);
  }
}

type ElectronNotificationConstructor = typeof import('electron').Notification;
type ElectronNativeImageConstructor = typeof import('electron').nativeImage;
let cachedNotificationCtor: ElectronNotificationConstructor | null | false = null;
let cachedNativeImage: ElectronNativeImageConstructor | null = null;

const showSessionNotification = (title: string, body: string, silent = true, imageUrl?: string) => {
  if (cachedNotificationCtor === false) {
    return;
  }

  if (cachedNotificationCtor === null) {
    try {
      const electron = require('electron') as typeof import('electron');
      cachedNotificationCtor = electron.Notification;
      cachedNativeImage = electron.nativeImage;
    } catch (error) {
      console.warn('⚠️ [ChatOrchestratorService] Native notifications unavailable:', error);
      cachedNotificationCtor = false;
      return;
    }
  }

  const NotificationCtor = cachedNotificationCtor;
  if (!NotificationCtor || !NotificationCtor.isSupported()) {
    cachedNotificationCtor = false;
    return;
  }

  try {
    const normalizedTitle =
      typeof title === 'string' && title.trim().length > 0 ? title : 'Aglit AI';
    const normalizedBody =
      typeof body === 'string' && body.trim().length > 0 ? body : 'Message completed';

    // Build notification options
    const notificationOptions: Electron.NotificationConstructorOptions = {
      title: normalizedTitle,
      body: normalizedBody,
      silent,
      timeoutType: 'default',
    };

    // On macOS, we can use icon for the notification image
    // For local file URLs, convert to native image
    if (imageUrl && cachedNativeImage) {
      try {
        // If it's a local file path (starts with /), create native image from path
        if (imageUrl.startsWith('/') && require('fs').existsSync(imageUrl)) {
          const icon = cachedNativeImage.createFromPath(imageUrl);
          if (!icon.isEmpty()) {
            notificationOptions.icon = icon;
            console.log(
              `📸 [ChatOrchestratorService] Added image to notification from path: ${imageUrl}`
            );
          }
        } else if (imageUrl.startsWith('http')) {
          // For remote URLs, we can't easily add them to Electron notifications
          // The image would need to be downloaded first
          console.log(
            `📸 [ChatOrchestratorService] Remote image URL (not yet supported for desktop): ${imageUrl}`
          );
        }
      } catch (imageError) {
        console.warn(
          '⚠️ [ChatOrchestratorService] Failed to add image to notification:',
          imageError
        );
      }
    }

    const notification = new NotificationCtor(notificationOptions);
    notification.show();
  } catch (error) {
    console.warn('⚠️ [ChatOrchestratorService] Failed to display notification:', error);
  }
};

const truncateForNotification = (value: string, maxLength = 96): string => {
  if (!value || value.trim().length === 0) {
    return '';
  }
  const normalized = value.trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
};




// ---------------------------------------------------------------------------
// Desktop stream activity helpers
// ---------------------------------------------------------------------------

let cachedDesktopServiceForActivity: DesktopService | null = null;
let desktopActivityResolutionFailed = false;

const getDesktopServiceForActivity = (): DesktopService | null => {
  if (cachedDesktopServiceForActivity) {
    return cachedDesktopServiceForActivity;
  }
  if (desktopActivityResolutionFailed) {
    return null;
  }
  try {
    cachedDesktopServiceForActivity = container.resolve(DesktopService);
    return cachedDesktopServiceForActivity;
  } catch (error) {
    desktopActivityResolutionFailed = true;
    console.warn(
      '⚠️ [ChatOrchestratorService] DesktopService unavailable for stream activity tracking:',
      error
    );
    return null;
  }
};

const shouldTrackDesktopActivity = (event: Record<string, unknown>): boolean => {
  const typeValue = typeof event?.type === 'string' ? event.type.toLowerCase() : '';
  if (!typeValue) {
    return true;
  }
  return typeValue !== 'session_stop';
};

const recordDesktopActivityForSession = (
  employeeId: string | undefined,
  sessionId: string | undefined,
  eventType?: string
): void => {
  if (!employeeId || !sessionId) {
    return;
  }
  const desktopService = getDesktopServiceForActivity();
  if (!desktopService) {
    return;
  }
  try {
    desktopService.markSessionActivity(employeeId, sessionId, eventType);
  } catch (error) {
    console.warn('⚠️ [ChatOrchestratorService] Failed to record desktop stream activity:', error);
  }
};

export function setActiveSessionsChangeCallback(
  callback: ActiveSessionsChangeListener
): () => void {
  activeSessionsChangeListeners.add(callback);
  console.log(
    `🔔 [ChatOrchestratorService] Registered active sessions listener (total: ${activeSessionsChangeListeners.size})`
  );
  return () => {
    activeSessionsChangeListeners.delete(callback);
    console.log(
      `🔔 [ChatOrchestratorService] Removed active sessions listener (total: ${activeSessionsChangeListeners.size})`
    );
  };
}

export function notifyActiveSessionsChanged(
  reason: ActiveSessionsChangeReason = 'session-refresh',
  retainedSessionId?: string
): void {
  if (activeSessionsChangeListeners.size === 0) {
    return;
  }
  const staleListeners: ActiveSessionsChangeListener[] = [];
  for (const listener of activeSessionsChangeListeners) {
    try {
      listener(reason, retainedSessionId);
    } catch (error) {
      console.warn('⚠️ [ChatOrchestratorService] Active sessions callback failed:', error);
      staleListeners.push(listener);
    }
  }
  for (const staleListener of staleListeners) {
    activeSessionsChangeListeners.delete(staleListener);
  }
}

const ACTIVE_INVOCATIONS_DIR = PathManager.getActiveProviderInvocationsDir();

if (hmrState.persistedInvocationRecordsCacheDirectory !== ACTIVE_INVOCATIONS_DIR) {
  // HMR normally keeps the same userData root, but test/smoke runtimes deliberately swap roots
  // inside one process. A cache from the former directory is not valid ownership evidence for
  // the new runtime and can either suppress a real recovery or resurrect an unrelated session.
  hmrState.persistedInvocationRecordsWatcher?.close();
  hmrState.persistedInvocationRecordsWatcher = undefined;
  hmrState.persistedInvocationRecordsRefreshPromise = undefined;
  hmrState.persistedInvocationRecordsCache = new Map<string, PersistedInvocationEntry>();
  hmrState.persistedInvocationRecordsDirtyFiles = new Set<string>();
  hmrState.persistedInvocationRecordsCacheReady = false;
  hmrState.persistedInvocationRecordsFullRefreshNeeded = true;
  hmrState.persistedInvocationRecordsLastIncrementalRefreshAt = 0;
  hmrState.persistedInvocationRecordsLastFullRefreshAt = 0;
  hmrState.persistedInvocationRecordsCacheDirectory = ACTIVE_INVOCATIONS_DIR;
}

const PERSISTED_INVOCATION_INCREMENTAL_REFRESH_MIN_MS = 50;
const PERSISTED_INVOCATION_FULL_REFRESH_INTERVAL_MS = 60_000;

interface PersistedInvocationEntry {
  streamId: string;
  employeeId: string;
  sessionId?: string;
  taskId?: string;
  sessionPath?: string;
  startTime: number;
  pid?: number;
  ownerProcessPid?: number;
  status?: 'starting' | 'active' | 'releasing' | 'released' | 'stopped' | 'ended';
  provider?: string;
  model?: string;
  codexSessionId?: string;
  lastActivity?: number;
  prewarm?: boolean;
  hiddenUntilUserMessage?: boolean;
  awaitingUserMessage?: boolean;
  pausedByUser?: boolean;
  finalized?: boolean;
  hasPendingApproval?: boolean;
  releasedAt?: string;
  releaseReason?: string;
}

const sanitizeStreamIdForFilename = (streamId: string): string =>
  streamId.replace(/[^a-zA-Z0-9_-]+/g, '_');

const ensureActiveInvocationDir = () => {
  try {
    fs.mkdirSync(ACTIVE_INVOCATIONS_DIR, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to create active invocation dir:',
        error
      );
    }
  }
};

const getInvocationPath = (streamId: string): string => {
  ensureActiveInvocationDir();
  return path.join(
    ACTIVE_INVOCATIONS_DIR,
    `${sanitizeStreamIdForFilename(streamId || 'stream')}.json`
  );
};

const writeJsonFileAtomicallySync = (targetPath: string, value: unknown): void => {
  const temporaryPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  const descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(value, null, 2), 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  try {
    fs.renameSync(temporaryPath, targetPath);
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {
      // Best effort cleanup only.
    }
    throw error;
  }
};

const invocationWriteRetries = new Map<string, NodeJS.Timeout>();
const cancelInvocationWriteRetry = (streamId: string) => {
  const timer = invocationWriteRetries.get(streamId);
  if (timer) clearTimeout(timer);
  invocationWriteRetries.delete(streamId);
};

const persistActiveInvocationRecord = (
  streamId: string,
  entry: ProviderInvocationRegistryEntry,
  attempt = 0
) => {
  cancelInvocationWriteRetry(streamId);
  try {
    const record: PersistedInvocationEntry = {
      streamId,
      employeeId: entry.employeeId,
      sessionId: entry.sessionId,
      taskId: entry.taskId,
      sessionPath: entry.sessionPath,
      startTime: entry.startTime,
      pid: entry.pid,
      ownerProcessPid: process.pid,
      status: entry.status,
      provider: entry.provider,
      model: entry.model,
      codexSessionId: entry.codexSessionId,
      lastActivity: entry.lastActivity,
      prewarm: entry.prewarm,
      hiddenUntilUserMessage: entry.hiddenUntilUserMessage,
      awaitingUserMessage: entry.awaitingUserMessage,
      pausedByUser: entry.pausedByUser,
      finalized: entry.finalized,
      hasPendingApproval: entry.hasPendingApproval,
    };
    const invocationPath = getInvocationPath(streamId);
    writeJsonFileAtomicallySync(invocationPath, record);
    hmrState.persistedInvocationRecordsCache?.set(path.basename(invocationPath), record);
    hmrState.persistedInvocationRecordsCacheReady = true;
  } catch (error) {
    // Windows readers can briefly deny atomic replacement. Never sleep on the
    // main thread, unlink the destination, or replay an old snapshot after release.
    if (process.platform === 'win32' && attempt < 3 &&
        ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '') &&
        activeProviderInvocations.get(streamId) === entry) {
      const timer = setTimeout(() => {
        invocationWriteRetries.delete(streamId);
        if (activeProviderInvocations.get(streamId) === entry) {
          persistActiveInvocationRecord(streamId, entry, attempt + 1);
        }
      }, 40 * 4 ** attempt);
      timer.unref();
      invocationWriteRetries.set(streamId, timer);
      return;
    }
    console.warn('⚠️ [ProviderInvocationRegistry] Failed to persist invocation record:', error);
  }
};

const removePersistedInvocationRecord = (streamId: string) => {
  cancelInvocationWriteRetry(streamId);
  const invocationPath = getInvocationPath(streamId);
  try {
    fs.unlinkSync(invocationPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to remove persisted invocation record:',
        error
      );
    }
  } finally {
    hmrState.persistedInvocationRecordsCache?.delete(path.basename(invocationPath));
  }
};

const isProcessAlive = (pid?: number): boolean => {
  if (!pid || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      return true;
    }
    return false;
  }
};

const pruneDeadActiveProviderInvocations = (): number => {
  let removed = 0;
  const currentTime = Date.now();
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.status && entry.status !== 'active' && entry.status !== 'starting') {
      continue;
    }
    // A provider can temporarily become unobservable while an MCP/first-party tool is still
    // executing (for example during a slow network-backed tool call). The tool counter is the
    // authoritative in-process signal for that interval. Pruning the provider entry here makes
    // recent-chat serialization fall back to `completed`, even though the turn is still running.
    if (entry.sessionId && (activeToolCounts.get(entry.sessionId) ?? 0) > 0) {
      continue;
    }
    // Gemini runs in this process. Its stream's end/error handler releases the owner.
    if (entry.provider === 'gemini' && entry.process) continue;
    if (typeof entry.pid !== 'number' || !Number.isFinite(entry.pid)) {
      // Cross-generation cancellation can terminate a provider tree from the new owner while the
      // old Electron process still retains its in-memory registry entry. Keep fresh pid-less
      // entries during provider startup, but do not let a silent orphan retain an obsolete
      // generation forever after the normal provider stall window.
      const lastActivity = entry.lastActivity ?? entry.startTime;
      if (currentTime - lastActivity < INVOCATION_FIRST_EVENT_TIMEOUT_MS) {
        continue;
      }
    } else if (isProcessAlive(entry.pid)) {
      continue;
    }
    activeProviderInvocations.delete(streamId);
    lastToolEventSignature.delete(streamId);
    lastPersistedActivityByStreamId.delete(streamId);
    removePersistedInvocationRecord(streamId);
    removed += 1;
  }
  // Cross-generation leftovers keep disk records after the owning Electron process is gone.
  // In-memory prune cannot see them, and a dead pid must not keep the session "owned".
  for (const record of readPersistedInvocationRecords()) {
    if (
      record.status &&
      record.status !== 'active' &&
      record.status !== 'starting' &&
      record.status !== 'releasing'
    ) {
      continue;
    }
    if (activeProviderInvocations.has(record.streamId)) {
      continue;
    }
    if (typeof record.pid === 'number' && isProcessAlive(record.pid)) {
      continue;
    }
    removePersistedInvocationRecord(record.streamId);
    removed += 1;
  }
  if (removed > 0) {
    notifyActiveSessionsChanged('session-refresh');
  }
  return removed;
};

const markPersistedInvocationCacheForFullRefresh = (): void => {
  hmrState.persistedInvocationRecordsFullRefreshNeeded = true;
};

const ensurePersistedInvocationWatcher = (): void => {
  if (hmrState.persistedInvocationRecordsWatcher) {
    return;
  }
  try {
    hmrState.persistedInvocationRecordsWatcher = fs.watch(
      ACTIVE_INVOCATIONS_DIR,
      { persistent: false },
      (_eventType, filename) => {
        const normalizedFilename = filename ? filename.toString() : '';
        if (normalizedFilename.endsWith('.json')) {
          hmrState.persistedInvocationRecordsDirtyFiles?.add(normalizedFilename);
          return;
        }
        markPersistedInvocationCacheForFullRefresh();
      }
    );
    hmrState.persistedInvocationRecordsWatcher.on('error', error => {
      console.warn('⚠️ [ProviderInvocationRegistry] Persisted invocation watcher failed:', error);
      hmrState.persistedInvocationRecordsWatcher?.close();
      hmrState.persistedInvocationRecordsWatcher = undefined;
      markPersistedInvocationCacheForFullRefresh();
    });
  } catch (error) {
    console.warn('⚠️ [ProviderInvocationRegistry] Failed to watch persisted invocations:', error);
    markPersistedInvocationCacheForFullRefresh();
  }
};

const readPersistedInvocationFile = (filename: string): PersistedInvocationEntry | null => {
  const fullPath = path.join(ACTIVE_INVOCATIONS_DIR, filename);
  try {
    const contents = fs.readFileSync(fullPath, 'utf8');
    const parsed = JSON.parse(contents) as PersistedInvocationEntry;
    return parsed && typeof parsed.streamId === 'string' && parsed.streamId.trim().length > 0
      ? parsed
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(
        `⚠️ [ProviderInvocationRegistry] Failed to parse persisted invocation record ${filename}:`,
        error
      );
    }
    return null;
  }
};

const readPersistedInvocationFileAsync = async (
  filename: string
): Promise<PersistedInvocationEntry | null> => {
  const fullPath = path.join(ACTIVE_INVOCATIONS_DIR, filename);
  try {
    const contents = await fs.promises.readFile(fullPath, 'utf8');
    const parsed = JSON.parse(contents) as PersistedInvocationEntry;
    return parsed && typeof parsed.streamId === 'string' && parsed.streamId.trim().length > 0
      ? parsed
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(
        `⚠️ [ProviderInvocationRegistry] Failed to parse persisted invocation record ${filename}:`,
        error
      );
    }
    return null;
  }
};

const refreshAllPersistedInvocationRecords = (): Promise<void> | undefined => {
  if (hmrState.persistedInvocationRecordsRefreshPromise) {
    return hmrState.persistedInvocationRecordsRefreshPromise;
  }

  // Provider history can contain hundreds of tiny records. On pressured APFS volumes, opening
  // those files synchronously can take tens of milliseconds each and freeze Electron's main
  // thread long enough to fail runtime health, input, stream, and task requests. Refresh through
  // libuv instead; callers use the last complete snapshot while the coalesced scan is in flight.
  const refreshStartedAt = Date.now();
  const refreshDirectory = ACTIVE_INVOCATIONS_DIR;
  const refresh = (async () => {
    const files = (await fs.promises.readdir(ACTIVE_INVOCATIONS_DIR)).filter(filename =>
      filename.endsWith('.json')
    );
    const records = await Promise.all(
      files.map(async filename => ({
        filename,
        record: await readPersistedInvocationFileAsync(filename),
      }))
    );
    const nextCache = new Map<string, PersistedInvocationEntry>();
    for (const { filename, record } of records) {
      if (record) nextCache.set(filename, record);
    }

    if (hmrState.persistedInvocationRecordsCacheDirectory !== refreshDirectory) {
      return;
    }

    // Writes that raced the scan are already reflected in the in-memory cache and are also kept
    // dirty for the normal incremental refresh. Preserve that newer view when swapping snapshots.
    for (const filename of hmrState.persistedInvocationRecordsDirtyFiles ?? []) {
      const current = hmrState.persistedInvocationRecordsCache?.get(filename);
      if (current) nextCache.set(filename, current);
      else nextCache.delete(filename);
    }
    hmrState.persistedInvocationRecordsCache = nextCache;
    hmrState.persistedInvocationRecordsCacheReady = true;
    hmrState.persistedInvocationRecordsFullRefreshNeeded = false;
    hmrState.persistedInvocationRecordsLastFullRefreshAt = Date.now();
    hmrState.persistedInvocationRecordsLastIncrementalRefreshAt = refreshStartedAt;
  })()
    .catch(error => {
      hmrState.persistedInvocationRecordsFullRefreshNeeded = true;
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to refresh persisted invocation directory:',
        error
      );
    })
    .finally(() => {
      if (hmrState.persistedInvocationRecordsRefreshPromise === refresh) {
        hmrState.persistedInvocationRecordsRefreshPromise = undefined;
      }
    });
  hmrState.persistedInvocationRecordsRefreshPromise = refresh;
  return refresh;
};

const refreshChangedPersistedInvocationRecords = (now: number): void => {
  const cache = hmrState.persistedInvocationRecordsCache;
  const dirtyFiles = hmrState.persistedInvocationRecordsDirtyFiles;
  if (!cache || !dirtyFiles || dirtyFiles.size === 0) return;
  const filenames = Array.from(dirtyFiles);
  dirtyFiles.clear();
  for (const filename of filenames) {
    const record = readPersistedInvocationFile(filename);
    if (record) cache.set(filename, record);
    else cache.delete(filename);
  }
  hmrState.persistedInvocationRecordsLastIncrementalRefreshAt = now;
};

const readPersistedInvocationRecords = (): PersistedInvocationEntry[] => {
  ensureActiveInvocationDir();
  ensurePersistedInvocationWatcher();
  const now = Date.now();
  try {
    const fullRefreshDue =
      !hmrState.persistedInvocationRecordsCacheReady ||
      hmrState.persistedInvocationRecordsFullRefreshNeeded === true ||
      now - (hmrState.persistedInvocationRecordsLastFullRefreshAt ?? 0) >=
        PERSISTED_INVOCATION_FULL_REFRESH_INTERVAL_MS;
    if (fullRefreshDue) {
      refreshAllPersistedInvocationRecords();
    } else if (
      (hmrState.persistedInvocationRecordsDirtyFiles?.size ?? 0) > 0 &&
      now - (hmrState.persistedInvocationRecordsLastIncrementalRefreshAt ?? 0) >=
        PERSISTED_INVOCATION_INCREMENTAL_REFRESH_MIN_MS
    ) {
      refreshChangedPersistedInvocationRecords(now);
    }
    return Array.from(hmrState.persistedInvocationRecordsCache?.values() ?? [], record => ({
      ...record,
    }));
  } catch (error) {
    console.warn(
      '⚠️ [ProviderInvocationRegistry] Failed to read persisted invocation directory:',
      error
    );
    return Array.from(hmrState.persistedInvocationRecordsCache?.values() ?? [], record => ({
      ...record,
    }));
  }
};

export const getResidentProviderInvocations = (
  scope: 'device' | 'runtime' = 'device'
): ResidentProviderInvocation[] => {
  const residentByPid = new Map<number, ResidentProviderInvocation>();
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (!entry.pid || !isProcessAlive(entry.pid)) continue;
    residentByPid.set(entry.pid, {
      streamId,
      employeeId: entry.employeeId,
      sessionId: entry.sessionId,
      taskId: entry.taskId,
      sessionPath: entry.sessionPath,
      pid: entry.pid,
      provider: entry.provider,
      status: entry.status,
      prewarm: entry.prewarm,
      hiddenUntilUserMessage: entry.hiddenUntilUserMessage,
      awaitingUserMessage: entry.awaitingUserMessage,
      pausedByUser: entry.pausedByUser,
      finalized: entry.finalized,
      hasPendingApproval: entry.hasPendingApproval,
    });
  }
  for (const record of readPersistedInvocationRecords()) {
    // Another generation's known native owner must not hold this runtime's
    // drain open. Missing/invalid owner metadata remains conservative: its live
    // provider cannot be treated as drained merely because ownership is unknown.
    if (
      scope === 'runtime' &&
      Number.isSafeInteger(record.ownerProcessPid) &&
      (record.ownerProcessPid ?? 0) > 0 &&
      record.ownerProcessPid !== process.pid
    ) continue;
    if (!record.pid || !isProcessAlive(record.pid) || residentByPid.has(record.pid)) continue;
    residentByPid.set(record.pid, {
      streamId: record.streamId,
      employeeId: record.employeeId,
      sessionId: record.sessionId,
      taskId: record.taskId,
      sessionPath: record.sessionPath,
      pid: record.pid,
      provider: record.provider,
      status: record.status,
      prewarm: record.prewarm,
      hiddenUntilUserMessage: record.hiddenUntilUserMessage,
      awaitingUserMessage: record.awaitingUserMessage,
      pausedByUser: record.pausedByUser,
      finalized: record.finalized,
      hasPendingApproval: record.hasPendingApproval,
    });
  }
  return Array.from(residentByPid.values());
};

export async function pruneReusedInMemoryProviderPidsForSession(sessionId: string): Promise<void> {
  for (const [streamId, entry] of activeProviderInvocations) {
    const { pid, employeeId } = entry;
    const observedAt = entry.processObservedAt ?? entry.lastActivity;
    if (entry.sessionId !== sessionId || !pid || observedAt === undefined || !isProcessAlive(pid) ||
        isOwnedResidentCodexProcess(sessionId, employeeId, pid)) {
      continue;
    }
    if (await isReusedProviderPid(pid, observedAt) &&
        activeProviderInvocations.get(streamId) === entry &&
        entry.pid === pid && (entry.processObservedAt ?? entry.lastActivity) === observedAt &&
        !isOwnedResidentCodexProcess(sessionId, employeeId, pid)) {
      unregisterProviderInvocation(streamId, { persist: false });
    }
  }
}

export const removePersistedInvocationsForSession = (sessionId: string): number => {
  if (!sessionId) {
    return 0;
  }

  const records = readPersistedInvocationRecords();
  let removed = 0;

  for (const record of records) {
    if (record.sessionId === sessionId) {
      // Use unregisterProviderInvocation to remove from BOTH in-memory Map and persisted file
      // This ensures the session is fully cleaned up and doesn't appear in active sessions
      unregisterProviderInvocation(record.streamId);
      removed += 1;
    }
  }

  return removed;
};

export const isSessionProviderExplicitlyReleased = (sessionId: string): boolean => {
  const records = readPersistedInvocationRecords().filter(record => record.sessionId === sessionId);
  return (
    records.some(record => record.status === 'released' || record.status === 'releasing') &&
    !records.some(record => record.status === 'active' || record.status === 'starting')
  );
};

// Only an explicit continuation clears the release boundary. Keep live records and
// native session files intact; a failed stop must never permit a second provider.
export const clearReleasedProviderInvocationsForSession = async (
  sessionId: string
): Promise<void> => {
  // A released provider may still be shutting down when the next explicit turn arrives.
  // Give that same process a short chance to exit; never clear a live provider record.
  const exitingPids = readPersistedInvocationRecords()
    .filter(
      record =>
        record.sessionId === sessionId &&
        (record.status === 'released' || record.status === 'releasing') &&
        record.pid &&
        isProviderProcessTreeAlive(record.pid)
    )
    .map(record => record.pid as number);
  if (exitingPids.length > 0) {
    await waitForProviderTreesToExit(exitingPids, 2_000);
  }
  for (const record of readPersistedInvocationRecords()) {
    if (
      record.sessionId === sessionId &&
      (record.status === 'released' || record.status === 'releasing')
    ) {
      if (record.pid && isProviderProcessTreeAlive(record.pid)) {
        throw new Error(
          `Cannot resume session ${sessionId}: its released provider is still exiting`
        );
      }
      unregisterProviderInvocation(record.streamId);
    }
  }
};

const resolvePersistedInvocationSessionPath = (record: PersistedInvocationEntry): string | null => {
  if (typeof record.sessionPath === 'string' && record.sessionPath.trim().length > 0) {
    return record.sessionPath.trim();
  }
  if (!record.employeeId || !record.sessionId) {
    return null;
  }
  return employeeStoragePath(PathManager.getUserDataPath(), record.employeeId, 'sessions', record.sessionId);
};

const terminatePersistedInvocationPid = (
  pid?: number,
  signal: NodeJS.Signals = 'SIGTERM',
  allowExactPidFallback = false
): boolean => {
  if (!pid || pid <= 0) {
    return false;
  }
  const target = process.platform !== 'win32' ? -pid : pid;
  try {
    process.kill(target, signal);
    return true;
  } catch (error) {
    // Legacy providers may not have their own process group. Release the exact
    // validated PID when the group is absent, never when signalling was denied.
    if (
      allowExactPidFallback &&
      target !== pid &&
      (error as NodeJS.ErrnoException).code === 'ESRCH'
    ) {
      try {
        process.kill(pid, signal);
        return true;
      } catch {
        return !isProcessAlive(pid);
      }
    }
    return !isProcessAlive(pid);
  }
};

const isProviderProcessTreeAlive = (pid?: number): boolean => {
  if (!pid || pid <= 0) return false;
  if (process.platform === 'win32') return isProcessAlive(pid);
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const waitForProviderTreesToExit = async (pids: readonly number[], timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  let remaining = pids.filter(isProviderProcessTreeAlive);
  while (remaining.length > 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
    remaining = pids.filter(isProviderProcessTreeAlive);
  }
  return remaining;
};

export interface ProviderSessionReleaseResult {
  success: boolean;
  sessionId: string;
  resumable: true;
  requestedInvocations: number;
  releasedInvocations: number;
  remainingPids: number[];
  errors: string[];
  failureCode?:
    | 'pending_tool_approval'
    | 'releasing_lease_write_failed'
    | 'provider_tree_still_running'
    | 'released_lease_write_failed';
  pendingApprovalSources?: Array<'invocation_record' | 'resident_invocation' | 'paused_tool_service'>;
}

/** Leave the native owner intact until its reply result and successful turn are recorded. */
export const deferNativePendingTodoReply = async (
  sessionId: string,
  employeeId: string
): Promise<boolean> => {
  const { PausedToolService } = await import('../../runtime/desktop-approvals');
  // Read current ownership and holds after the asynchronous dependency load.
  const entry = Array.from(activeProviderInvocations.values()).find(value =>
    value.employeeId === employeeId && value.sessionId === sessionId && value.status === 'active');
  if (!entry || entry.prewarm || entry.pausedByUser || entry.awaitingUserMessage ||
    entry.hasPendingApproval || !entry.sessionPath ||
    wasSessionUserCancelled(sessionId) || wasSessionClarificationRequested(sessionId) ||
    isSessionPersistentlyTerminal(sessionId, entry.employeeId, entry.sessionPath) ||
    isSessionProviderExplicitlyReleased(sessionId)) return false;
  const mailbox = container.resolve(PendingUserMessageService);
  if (!mailbox.usesNativeUserInput(sessionId)) return false;
  const config = readSessionConfig(entry.sessionPath);
  if (config?.pausedByUser === true) return false;
  if (container.resolve(PausedToolService).hasBlockingApprovalForTurn(sessionId))
    return false;
  // The completion hook rechecks durable run ownership and stop/input state after this
  // tool finishes. This read only retains the owner; it never queues or steers a turn.
  return readPendingTodoFollowUpState(entry.sessionPath) !== null;
};

/**
 * A turn may only be left to finish by itself when it made the request: killing it
 * would truncate its own tool call. Anyone else must stop it before reporting success.
 */
export const isRequestFromOutsideSession = (
  sessionId: string,
  context?: { sessionId?: string; metadata?: unknown }
): boolean =>
  context?.sessionId !== sessionId ||
  (context.metadata as { userInitiated?: unknown } | undefined)?.userInitiated === true;

export const releaseProviderInvocationsForSession = async (
  sessionId: string,
  options: {
    reason?: string;
    disposition?: 'paused' | 'completed' | 'continuing';
    pausedByUser?: boolean;
    /** Stop the process before returning. Defaults to pausedByUser; never marks a pause. */
    stopNow?: boolean;
    /** Explicit chat stop: cancel a leftover run whose task no longer exists here. */
    cancelRunIfTaskMissing?: boolean;
    gracefulTimeoutMs?: number;
    forceTimeoutMs?: number;
  } = {}
): Promise<ProviderSessionReleaseResult> => {
  const normalizedSessionId = sessionId.trim();
  const recordsByStreamId = new Map<string, PersistedInvocationEntry>();
  for (const record of readPersistedInvocationRecords()) {
    if (record.sessionId === normalizedSessionId && record.status !== 'released') {
      recordsByStreamId.set(record.streamId, record);
    }
  }
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId !== normalizedSessionId || entry.status === 'released') continue;
    recordsByStreamId.set(streamId, {
      ...(recordsByStreamId.get(streamId) ?? {}),
      streamId,
      employeeId: entry.employeeId,
      sessionId: entry.sessionId,
      sessionPath: entry.sessionPath,
      startTime: entry.startTime,
      pid: entry.pid,
      ownerProcessPid: process.pid,
      status: entry.status,
      provider: entry.provider,
      model: entry.model,
      codexSessionId: entry.codexSessionId,
    });
  }

  const errors: string[] = [];
  const releaseReason = options.reason?.trim() || 'Provider handed off pending work';
  if (options.pausedByUser !== true) {
    const pendingApprovalSources: NonNullable<ProviderSessionReleaseResult['pendingApprovalSources']> = [];
    if (Array.from(recordsByStreamId.values()).some(record => record.hasPendingApproval === true))
      pendingApprovalSources.push('invocation_record');
    if (Array.from(activeProviderInvocations.values()).some(
      entry => entry.sessionId === normalizedSessionId && entry.hasPendingApproval === true
    )) pendingApprovalSources.push('resident_invocation');
    if (pendingApprovalSources.length === 0) {
      const { PausedToolService } = await import('../../runtime/desktop-approvals');
      if (container.resolve(PausedToolService).hasBlockingApprovalForTurn(normalizedSessionId))
        pendingApprovalSources.push('paused_tool_service');
    }
    if (pendingApprovalSources.length > 0) {
      return {
        success: false,
        sessionId: normalizedSessionId,
        resumable: true,
        requestedInvocations: recordsByStreamId.size,
        releasedInvocations: 0,
        failureCode: 'pending_tool_approval',
        pendingApprovalSources,
        remainingPids: Array.from(recordsByStreamId.values(), record => record.pid).filter(
          (pid): pid is number => typeof pid === 'number' && isProviderProcessTreeAlive(pid)
        ),
        errors: ['Pending tool approval must be resolved before releasing the provider'],
      };
    }
  }
  // Only a real pause parks the durable run. A model switch replaces the
  // provider in the same chat, so the releasing lease below protects the
  // handoff without putting the task on an explicit-resume wait.
  if (options.pausedByUser === true || (options.disposition ?? 'paused') === 'paused') {
    const { TaskExecutionService } = await import('../task/task-execution-service');
    await container
      .resolve(TaskExecutionService)
      .pauseTaskRunForProviderRelease(normalizedSessionId, releaseReason, {
        cancelRunIfTaskMissing: options.cancelRunIfTaskMissing === true,
      });
  }
  const releaseStartedAt = new Date().toISOString();
  for (const [streamId, record] of recordsByStreamId) {
    const liveEntry = activeProviderInvocations.get(streamId);
    record.status = 'releasing';
    record.releasedAt = releaseStartedAt;
    record.releaseReason = releaseReason;
    record.pausedByUser = options.pausedByUser === true;
    if (liveEntry) {
      liveEntry.status = 'releasing';
      liveEntry.pausedByUser = options.pausedByUser === true;
      liveEntry.suppressStopEvent = true;
    }
    const invocationPath = getInvocationPath(streamId);
    try {
      writeJsonFileAtomicallySync(invocationPath, record);
      hmrState.persistedInvocationRecordsCache?.set(path.basename(invocationPath), { ...record });
      hmrState.persistedInvocationRecordsCacheReady = true;
    } catch (error) {
      errors.push(`Failed to persist releasing lease ${streamId}: ${String(error)}`);
    }
  }
  if (errors.length > 0) {
    return {
      success: false,
      sessionId: normalizedSessionId,
      resumable: true,
      requestedInvocations: recordsByStreamId.size,
      releasedInvocations: 0,
      failureCode: 'releasing_lease_write_failed',
      remainingPids: Array.from(recordsByStreamId.values(), record => record.pid).filter(
        (pid): pid is number => typeof pid === 'number' && isProviderProcessTreeAlive(pid)
      ),
      errors,
    };
  }

  const pids = Array.from(
    new Set(
      Array.from(recordsByStreamId.values(), record => record.pid).filter(
        (pid): pid is number => typeof pid === 'number' && pid > 0
      )
    )
  );
  if (!(options.stopNow ?? options.pausedByUser === true)) {
    // The caller may be this provider's in-flight MCP tool. Killing it here
    // truncates native tool history and corrupts the next resume. Let the
    // native turn record the result and exit; keep its launch claim
    // and releasing record until that exit is observed. Active native goals
    // otherwise retain the resident process and start another source turn.
    const { requestDeferredCodexProviderRelease } = await import('../provider/codex-native-invocation-ownership');
    for (const record of recordsByStreamId.values()) {
      if (record.provider === 'codex' && typeof record.pid === 'number')
        requestDeferredCodexProviderRelease(normalizedSessionId, record.employeeId, record.pid);
    }
    return {
      success: true,
      sessionId: normalizedSessionId,
      resumable: true,
      requestedInvocations: recordsByStreamId.size,
      releasedInvocations: 0,
      remainingPids: pids.filter(isProviderProcessTreeAlive),
      errors: [],
    };
  }
  for (const pid of pids) terminatePersistedInvocationPid(pid, 'SIGTERM');
  const remainingPids = await waitForProviderTreesToExit(
    pids,
    (options.gracefulTimeoutMs ?? 1_500) + (options.forceTimeoutMs ?? 1_500)
  );
  if (remainingPids.length > 0) {
    errors.push(`Provider process trees did not exit: ${remainingPids.join(', ')}`);
    return {
      success: false,
      sessionId: normalizedSessionId,
      resumable: true,
      requestedInvocations: recordsByStreamId.size,
      releasedInvocations: 0,
      failureCode: 'provider_tree_still_running',
      remainingPids,
      errors,
    };
  }

  const releasedAt = new Date().toISOString();
  for (const [streamId, record] of recordsByStreamId) {
    record.status = 'released';
    record.releasedAt = releasedAt;
    const invocationPath = getInvocationPath(streamId);
    try {
      writeJsonFileAtomicallySync(invocationPath, record);
      hmrState.persistedInvocationRecordsCache?.set(path.basename(invocationPath), { ...record });
      activeProviderInvocations.delete(streamId);
      lastToolEventSignature.delete(streamId);
      lastPersistedActivityByStreamId.delete(streamId);
    } catch (error) {
      errors.push(`Failed to persist released lease ${streamId}: ${String(error)}`);
    }
  }
  if (errors.length === 0 && recordsByStreamId.size > 0) {
    notifyActiveSessionsChanged('session-end');
  }
  return {
    success: errors.length === 0,
    ...(errors.length > 0 ? { failureCode: 'released_lease_write_failed' as const } : {}),
    sessionId: normalizedSessionId,
    resumable: true,
    requestedInvocations: recordsByStreamId.size,
    releasedInvocations: errors.length === 0 ? recordsByStreamId.size : 0,
    remainingPids: [],
    errors,
  };
};

export const cleanupMissingSessionProviderInvocation = (
  record: PersistedInvocationEntry
): boolean => {
  const sessionPath = resolvePersistedInvocationSessionPath(record);
  if (!sessionPath || fs.existsSync(sessionPath)) {
    return false;
  }
  const liveEntry = activeProviderInvocations.get(record.streamId);
  const sessionId = record.sessionId?.trim() || liveEntry?.sessionId?.trim() || '';
  const hasProtectedWaitState = [record, liveEntry].some(
    entry =>
      entry?.prewarm === true ||
      entry?.hiddenUntilUserMessage === true ||
      entry?.awaitingUserMessage === true ||
      entry?.pausedByUser === true ||
      entry?.hasPendingApproval === true
  );
  if (hasProtectedWaitState || (sessionId && (activeToolCounts.get(sessionId) ?? 0) > 0)) {
    return false;
  }

  const pid = liveEntry?.pid ?? record.pid;
  if (isProcessAlive(pid)) {
    terminatePersistedInvocationPid(pid);
    console.warn(
      `[ProviderInvocationRegistry] Signaled provider with missing session path stream=${record.streamId} ` +
        `session=${sessionId || 'unknown'} pid=${pid ?? 'none'}; preserving ownership until exit`
    );
    return false;
  }
  unregisterProviderInvocation(record.streamId);
  console.warn(
    `[ProviderInvocationRegistry] Removed exited provider with missing session path stream=${record.streamId} ` +
      `session=${sessionId || 'unknown'} pid=${pid ?? 'none'}`
  );
  return true;
};

export const coldStopPersistedProviderInvocation = (
  streamId: string,
  options: { markSessionCancelled?: boolean } = {}
): boolean => {
  const current = activeProviderInvocations.get(streamId);
  const invocationPath = getInvocationPath(streamId);
  const record =
    readPersistedInvocationFile(path.basename(invocationPath)) ??
    (current
      ? ({
          streamId,
          employeeId: current.employeeId,
          sessionId: current.sessionId,
          sessionPath: current.sessionPath,
          startTime: current.startTime,
          pid: current.pid,
          provider: current.provider,
          model: current.model,
          codexSessionId: current.codexSessionId,
        } satisfies PersistedInvocationEntry)
      : null);
  if (!record) return false;
  record.status = 'stopped';
  record.pausedByUser = true;
  if (current) {
    current.status = 'stopped';
    current.pausedByUser = true;
  }
  writeJsonFileAtomicallySync(invocationPath, record);
  hmrState.persistedInvocationRecordsCache?.set(path.basename(invocationPath), record);
  hmrState.persistedInvocationRecordsCacheReady = true;
  if (record.sessionId && options.markSessionCancelled !== false) {
    markSessionAsUserCancelled(record.sessionId);
  }
  if (record.pid && isProcessAlive(record.pid)) {
    terminatePersistedInvocationPid(record.pid, 'SIGTERM');
  }
  return true;
};

export const coldStopPersistedProviderInvocationsForSession = (
  sessionId: string,
  options: { markSessionCancelled?: boolean } = {}
): number => {
  const streamIds = new Set<string>();
  for (const record of readPersistedInvocationRecords()) {
    if (record.sessionId === sessionId) streamIds.add(record.streamId);
  }
  for (const [streamId, invocation] of activeProviderInvocations.entries()) {
    if (invocation.sessionId === sessionId) streamIds.add(streamId);
  }
  let stopped = 0;
  for (const streamId of streamIds) {
    if (coldStopPersistedProviderInvocation(streamId, options)) stopped += 1;
  }
  return stopped;
};

export const hasLiveInvocationForSession = (sessionId: string): boolean => {
  pruneDeadActiveProviderInvocations();
  return Array.from(activeProviderInvocations.values()).some(
    entry => entry.sessionId === sessionId && entry.status === 'active'
  );
};

export async function canRecoverFailedTurn(employeeId: string, sessionId: string, sessionPath: string): Promise<boolean> {
  const { PausedToolService } = await import('../../runtime/desktop-approvals');
  const config = readSessionConfig(sessionPath);
  const terminalReason = readSessionTerminalReason(sessionId, employeeId, sessionPath);
  const run = typeof config?.taskRunId === 'string'
    ? await container.resolve(DurableTaskRuntimeStore).get(config.taskRunId) : null;
  const taskPause = await import('../task/task-service').then(async ({ TaskService }) => {
    const tasks = container.resolve(TaskService);
    const task = await tasks.resolveTaskBySessionId(sessionId);
    const taskId = task?.id ?? config?.taskId;
    if (typeof taskId === 'string' && taskId) {
      const { assertTaskNotReassigning } = await import('../devices/task-reassignment-state');
      assertTaskNotReassigning(PathManager.getUserDataPath(), taskId, sessionId, run?.id);
    }
    // The scheduler backs off failed one-shot runs itself. A second stream of
    // chat retries would reset its budget at each scheduled dispatch. A newer
    // user message in the same chat still owns its own recovery.
    if (task?.status === 'active' && !task.trigger?.length && task.nextRunAt &&
        Number.isFinite(Date.parse(task.nextRunAt)) && task.latestRunStatus === 'failed' &&
        run?.state === 'failed' && run.id === task.latestRunId && run.taskId === task.id &&
        run.sessionId === sessionId) {
      const [latest] = readRecentSessionTimelineEntries(sessionPath, { roles: ['user'], limit: 1 });
      const metadata = latest?.metadata;
      if (metadata && 'sourceDetail' in metadata && metadata.sourceDetail === 'background_task_execution') {
        return { terminal: false, paused: true };
      }
    }
    return { terminal: task?.status === 'completed' || task?.status === 'cancelled' || task?.status === 'ready_for_review',
      paused: task?.status === 'paused' && !tasks.isTodoReminderPaused(task, sessionId) };
  }).catch(() => ({ terminal: false, paused: true }));
  return canQueuePendingTodoFollowUp({
    userStopped: wasSessionUserCancelled(sessionId) ||
      terminalReason === 'stopped' || terminalReason === 'cancelled' ||
      taskPause.terminal,
    // A new owner (user follow-up, recovery) already has the next turn.
    released: hasProviderInvocationOwnerForSession(sessionId) ||
      isSessionProviderExplicitlyReleased(sessionId),
    paused: config?.pausedByUser === true || run?.state === 'paused' || taskPause.paused,
    awaitingInput: wasSessionClarificationRequested(sessionId),
    pendingApproval: container.resolve(PausedToolService).hasBlockingApprovalForTurn(sessionId),
    pendingTool: (activeToolCounts.get(sessionId) ?? 0) > 0,
    subInvocation: false,
  });
}

/**
 * Cross-generation ownership check used before launching a provider. During a
 * seamless deploy the old and candidate app hosts may overlap, but a chat
 * session must still have exactly one provider owner.
 */
export const hasProviderInvocationOwnerForSession = (sessionId: string): boolean => {
  pruneDeadActiveProviderInvocations();
  if (
    Array.from(activeProviderInvocations.values()).some(
      entry =>
        entry.sessionId === sessionId &&
        entry.status === 'active' &&
        entry.provider !== 'task' &&
        !entry.syntheticPendingApproval
    )
  ) {
    return true;
  }
  // This check gates whether queue_message may launch another provider. Read the exact durable
  // session record before consulting the directory cache: the fs watcher can lag an atomic rename
  // during deploy/HMR overlap, and a stale negative here forks an otherwise live Codex thread.
  const exactRecord = readJsonObjectFile(
    getInvocationPath(sessionId)
  ) as PersistedInvocationEntry | null;
  const parkedNativeOwner = (record: PersistedInvocationEntry): boolean =>
    record.sessionId === sessionId && record.provider === 'codex' && record.status === 'stopped' &&
    record.awaitingUserMessage === true && isProcessAlive(record.pid) &&
    !(record.ownerProcessPid === process.pid && typeof record.pid === 'number' &&
      isOwnedResidentCodexProcess(sessionId, record.employeeId, record.pid, true));
  // Only this process can reattach its captured original owner. A different
  // generation must explicitly release it; a parked row is never a vacant PID.
  if (exactRecord && parkedNativeOwner(exactRecord)) return true;
  if (
    exactRecord?.sessionId === sessionId &&
    exactRecord.provider !== 'task' &&
    (!exactRecord.status ||
      exactRecord.status === 'active' ||
      exactRecord.status === 'releasing') &&
    isProcessAlive(exactRecord.pid)
  ) {
    return true;
  }
  return readPersistedInvocationRecords().some(record => {
    if (parkedNativeOwner(record)) return true;
    if (
      record.sessionId !== sessionId ||
      record.provider === 'task' ||
      (record.status && record.status !== 'active' && record.status !== 'releasing')
    ) {
      return false;
    }
    return isProcessAlive(record.pid);
  });
};

/**
 * Whether queued input for this chat will actually be read. An owner only consumes the
 * mailbox while this process runs one of its turns; a parked owner (native question,
 * idle resident, pending approval) or another generation's owner does not.
 */
export const describeProviderOwnerForSession = (sessionId: string): {
  owner: boolean;
  consumingInput: boolean;
  awaitingInput: boolean;
  pendingApproval: boolean;
} => {
  const owner = hasProviderInvocationOwnerForSession(sessionId);
  const entries = Array.from(activeProviderInvocations.values()).filter(
    entry => entry.sessionId === sessionId && entry.provider !== 'task' && !entry.syntheticPendingApproval
  );
  const pendingApproval = entries.some(entry => entry.hasPendingApproval === true);
  const awaitingInput = entries.some(
    entry => entry.awaitingUserMessage === true || entry.pausedAction?.type === 'manual'
  );
  // A stopped resident can coexist with the new turn during handoff.
  // It neither consumes input nor blocks a different live consumer.
  const consumingInput =
    !pendingApproval &&
    !entries.some(entry => entry.status === 'active' &&
      (entry.awaitingUserMessage === true || entry.pausedAction?.type === 'manual')) &&
    entries.some(
      entry =>
        entry.status === 'active' &&
        entry.pausedByUser !== true &&
        entry.finalized !== true &&
        entry.prewarm !== true &&
        entry.hiddenUntilUserMessage !== true
    );
  return { owner, consumingInput, awaitingInput, pendingApproval };
};

/** Read subscriptions can follow retained providers after consolidated route authorization.
 * A supervised ready candidate can validate the same path before promotion. Draining
 * processes never relay, so an owner subscription cannot recurse through generations.
 */
export interface SessionEventOwner {
  pid: number;
  mainPort: number;
  remotePort: number;
  sessions: Array<{ employeeId: string; sessionId: string; providerPid: number }>;
}

export const getSessionEventOwners = async (): Promise<SessionEventOwner[]> => {
  // Deploy state is authoritative in StorageManager (SQLite after namespace migration).
  // Legacy deploy.json may remain on disk and must never select a retained owner.
  const state = await container
    .resolve<FileStorageManager>('StorageManager')
    .get<unknown>('deploy', 'runtime-generations');
  if (!state || typeof state !== 'object') return [];
  const generations = (state as { generations?: Record<string, unknown> }).generations;
  if (!generations || typeof generations !== 'object') return [];
  type Generation = { pid?: number; status?: string; mainPort?: number; remotePort?: number };
  const entries = Object.values(generations).filter((value): value is Generation =>
    Boolean(value && typeof value === 'object')
  );
  const current = entries.find(generation => generation.pid === process.pid);
  if (!current || (current.status !== 'ready' && current.status !== 'starting')) return [];
  const activeId = (state as { activeGenerationId?: string }).activeGenerationId;
  const active = activeId ? (generations[activeId] as Generation | undefined) : undefined;
  const validPort = (port: unknown): port is number =>
    typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535;
  const owners = new Map<number, SessionEventOwner>();
  for (const record of readPersistedInvocationRecords()) {
    if (
      !record.employeeId ||
      !record.sessionId ||
      record.provider === 'task' ||
      (record.status && record.status !== 'active' && record.status !== 'releasing') ||
      !record.ownerProcessPid ||
      record.ownerProcessPid === process.pid ||
      !isProcessAlive(record.ownerProcessPid) ||
      !isProcessAlive(record.pid)
    )
      continue;
    const generation = entries.find(candidate => candidate.pid === record.ownerProcessPid);
    if (
      !generation ||
      (generation.status !== 'draining' &&
        !(generation.status === 'ready' && generation.pid === active?.pid)) ||
      !validPort(generation.mainPort) ||
      !validPort(generation.remotePort)
    )
      continue;
    let owner = owners.get(record.ownerProcessPid);
    if (!owner) {
      owner = {
        pid: record.ownerProcessPid,
        mainPort: generation.mainPort,
        remotePort: generation.remotePort,
        sessions: [],
      };
      owners.set(record.ownerProcessPid, owner);
    }
    owner.sessions.push({
      employeeId: record.employeeId,
      sessionId: record.sessionId,
      providerPid: record.pid!,
    });
  }
  return [...owners.values()];
};

export const getSessionEventOwnerPorts = async (
  employeeId: string,
  sessionId: string
): Promise<SessionEventOwner | null> =>
  (await getSessionEventOwners()).find(owner =>
    owner.sessions.some(session => session.employeeId === employeeId && session.sessionId === sessionId)
  ) ?? null;

const readJsonObjectFile = (filePath: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`⚠️ [ChatOrchestratorService] Failed to read ${filePath}:`, error);
    }
    return null;
  }
};

/** Native Codex owns its session index; no transcript or CLI-log reconstruction. */
export const readCodexNativeSessionId = (sessionPath: string): string | null => {
  const binding = readJsonObjectFile(path.join(sessionPath, 'session-config.json'))?.nativeCodexHistory;
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null;
  const id = (binding as Record<string, unknown>).threadId;
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id) ? id : null;
};

const hasBlockingNativeApproval = (sessionId: string): boolean => {
  const { PausedToolService } = require('../../runtime/desktop-approvals') as typeof import('../../runtime/desktop-approvals');
  return container.resolve(PausedToolService).hasBlockingApprovalForTurn(sessionId);
};

const getTimelineToolName = (entry: SessionTimelineLogEntry): string => {
  const raw =
    entry.toolName ??
    entry.tool_name ??
    entry.metadata?.toolUse ??
    (entry.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
  return typeof raw === 'string' ? raw.trim() : '';
};

const getTimelineToolAction = (entry: SessionTimelineLogEntry): string => {
  const args = entry.arguments;
  const raw = args && typeof args === 'object' ? args.action : undefined;
  return typeof raw === 'string' ? raw.trim() : '';
};

const isVisibleUserRequestEntry = (entry: SessionTimelineLogEntry): boolean =>
  entry.role === 'user' &&
  entry.hidden !== true &&
  typeof entry.content === 'string' &&
  entry.content.trim().length > 0;

const isExplicitChatFinishEntry = (entry: SessionTimelineLogEntry): boolean => {
  if (entry.role !== 'tool' || getTimelineToolName(entry) !== 'p1_system') {
    return false;
  }
  const action = getTimelineToolAction(entry);
  if (action !== 'respond_to_user' && action !== 'request_clarification') {
    return false;
  }
  return isSuccessfulTerminalSystemToolResult({
    content: entry.content,
    is_error: entry.is_error,
    isError: entry.isError,
    metadata: entry.metadata as Record<string, unknown> | undefined,
  });
};


export function registerProviderInvocation(
  streamId: string,
  entry: ProviderInvocationRegistryEntry,
  options: { persist?: boolean; preserveIdleCodex?: boolean } = {}
): void {
  if (!streamId) {
    return;
  }

  const existing = activeProviderInvocations.get(streamId);
  const targetSessionId = entry.sessionId ?? existing?.sessionId;
  const sameKeyOriginalCodex = Boolean(existing && targetSessionId && entry.provider === 'codex' &&
    existing.provider === 'codex' && existing.employeeId === entry.employeeId &&
    existing.sessionId === targetSessionId && typeof existing.pid === 'number' &&
    isOwnedResidentCodexProcess(targetSessionId, entry.employeeId, existing.pid));
  if (sameKeyOriginalCodex && options.preserveIdleCodex === true && !entry.pid &&
      existing?.status === 'stopped' && existing.awaitingUserMessage === true &&
      isOwnedResidentCodexProcess(targetSessionId!, entry.employeeId, existing.pid!, true)) {
    // A request without a separate stream ID shares this key. Keep the original
    // parked owner intact until the manager proves and returns its next handle.
    return;
  }
  const sameKeyOriginalTransfer = sameKeyOriginalCodex && entry.pid === existing?.pid;
  let inheritedCodexSessionId = existing?.codexSessionId;
  // A genuinely new admitted stream starts with explicit lifecycle state. Refreshes
  // retain unknown legacy fields; positive holds always survive replacement/deduplication.
  let inheritedPausedByUser = existing?.pausedByUser === true ||
    Boolean(targetSessionId && userCancelledSessions.has(targetSessionId));
  let inheritedFinalized = (!sameKeyOriginalTransfer && existing?.finalized === true) ||
    Boolean(targetSessionId && finalizedSessions.has(targetSessionId));
  if (targetSessionId) {
    for (const resident of activeProviderInvocations.values()) {
      if (resident.sessionId !== targetSessionId) continue;
      inheritedPausedByUser ||= resident.pausedByUser === true;
      const originalResident = entry.provider === 'codex' && resident.provider === 'codex' &&
        resident.employeeId === entry.employeeId && typeof resident.pid === 'number' &&
        isOwnedResidentCodexProcess(targetSessionId, entry.employeeId, resident.pid) &&
        (entry.pid === resident.pid || options.preserveIdleCodex === true &&
          isOwnedResidentCodexProcess(targetSessionId, entry.employeeId, resident.pid, true));
      if (!originalResident) inheritedFinalized ||= resident.finalized === true;
    }
  }
  let inheritedPendingApproval = existing?.hasPendingApproval === true;
  let inheritedPausedAction = existing?.pausedAction ?? null;
  const overrideAutoApprove =
    targetSessionId && sessionAutoApproveOverrides.has(targetSessionId)
      ? sessionAutoApproveOverrides.get(targetSessionId)
      : undefined;


  // Deduplicate: ensure only one resident process tree per sessionId. Unregistering alone
  // orphaned the old tree, so cold-reap it while carrying native Codex resume ownership forward.
  if (targetSessionId) {
    for (const [existingStreamId, existingEntry] of activeProviderInvocations.entries()) {
      if (existingStreamId === streamId) {
        continue;
      }
      if (existingEntry.sessionId === targetSessionId) {
        const originalCodex = existingEntry.provider === 'codex' && entry.provider === 'codex' &&
          existingEntry.employeeId === entry.employeeId && typeof existingEntry.pid === 'number' &&
          isOwnedResidentCodexProcess(targetSessionId, entry.employeeId, existingEntry.pid);
        if (originalCodex && options.preserveIdleCodex && !entry.pid && existingEntry.awaitingUserMessage === true &&
            isOwnedResidentCodexProcess(targetSessionId, entry.employeeId, existingEntry.pid!, true)) continue;
        if (originalCodex && entry.pid === existingEntry.pid) {
          inheritedCodexSessionId ??= existingEntry.codexSessionId;
          unregisterProviderInvocation(existingStreamId, {persist: false});
          continue;
        }
        inheritedCodexSessionId ??= existingEntry.codexSessionId;
        if (existingEntry.hasPendingApproval === true) {
          inheritedPendingApproval = true;
          inheritedPausedAction ??= existingEntry.pausedAction ?? null;
        }
        existingEntry.suppressStopEvent = true;
        try {
          if (typeof existingEntry.terminate === 'function') {
            existingEntry.terminate('SIGTERM');
          } else if (existingEntry.pid && process.platform !== 'win32') {
            process.kill(-existingEntry.pid, 'SIGTERM');
          } else if (existingEntry.process) {
            existingEntry.process.kill('SIGTERM');
          }
        } catch (error) {
          console.warn(
            `[ProviderInvocationRegistry] Failed to cold-reap duplicate session tree ${targetSessionId}:`,
            error
          );
        }
        unregisterProviderInvocation(existingStreamId, { persist: options.persist });
      }
    }
  }
  const entryWithStatus: ProviderInvocationRegistryEntry = {
    ...(!existing && targetSessionId ? {
      pausedByUser: inheritedPausedByUser,
      finalized: inheritedFinalized,
      hasPendingApproval: inheritedPendingApproval,
    } : {}),
    ...(existing ?? {}),
    ...entry,
    processObservedAt: entry.pid ? Date.now() : undefined,
    ...(sameKeyOriginalTransfer ? {
      awaitingUserMessage: entry.awaitingUserMessage ?? false,
      finalized: inheritedFinalized || entry.finalized === true,
    } : {}),
    codexSessionId: entry.codexSessionId ?? inheritedCodexSessionId,
    status: entry.status ?? existing?.status ?? 'active',
  };
  if (inheritedPausedByUser) entryWithStatus.pausedByUser = true;
  if (inheritedFinalized) entryWithStatus.finalized = true;
  // Provider refreshes are not authoritative approval resolutions. Preserve an
  // existing pending action until PausedToolService explicitly clears it.
  if (inheritedPendingApproval) {
    entryWithStatus.hasPendingApproval = true;
    entryWithStatus.pausedAction = inheritedPausedAction ?? entryWithStatus.pausedAction ?? null;
  }
  if (
    typeof entryWithStatus.autoApproveTools !== 'boolean' &&
    typeof overrideAutoApprove === 'boolean'
  ) {
    entryWithStatus.autoApproveTools = overrideAutoApprove;
  }
  activeProviderInvocations.set(streamId, entryWithStatus);

  // Settle releaseWhenActive startup reservations while the provider is known live.
  // A short turn can otherwise exit before the next capacity poll and leave its
  // reservation blocking recovery until the startup timeout expires.
  if (entryWithStatus.pid && isProcessAlive(entryWithStatus.pid)) {
  }

  if (options.persist !== false) {
    persistActiveInvocationRecord(streamId, entryWithStatus);
  }
  // Notify subscribers that active sessions changed
  notifyActiveSessionsChanged('session-start');
}

export function unregisterProviderInvocation(
  streamId: string,
  options: { persist?: boolean } = {}
): void {
  if (!streamId) {
    return;
  }

  const releasedSessionId = activeProviderInvocations.get(streamId)?.sessionId;
  activeProviderInvocations.delete(streamId);
  lastToolEventSignature.delete(streamId);
  lastPersistedActivityByStreamId.delete(streamId);
  if (options.persist !== false) {
    removePersistedInvocationRecord(streamId);
  }
  // Notify subscribers that active sessions changed
  notifyActiveSessionsChanged('session-end');
  // Lifecycle release closes the reply/exit/arrival race; the existing recovery sweep
  // reconciles durable intents after crashes and cross-generation handoff.
  if (releasedSessionId && process.env.NODE_ENV !== 'test') {
    void import('./follow-up-dispatch-runtime')
      .then(({ reconcilePendingFollowUps }) => reconcilePendingFollowUps(releasedSessionId))
      .catch(error => console.warn('[FollowUpDispatcher] Release reconciliation failed', error));
  }
}

export function setProviderNativeSessionId(params: {
  sessionId: string;
  provider: 'codex';
  nativeSessionId: string;
}): boolean {
  const sessionId = params.sessionId.trim();
  const nativeSessionId = params.nativeSessionId.trim();
  if (!sessionId || !nativeSessionId) {
    return false;
  }

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId !== sessionId) {
      continue;
    }
    {
      // A single Aglit session owns one native Codex thread. Recovery processes may emit a
      // different thread.started id if native resume fails and Codex creates a shell thread.
      // Never let that recovery artifact replace the durable original thread identity.
      if (entry.codexSessionId && entry.codexSessionId !== nativeSessionId) {
        console.warn(
          `[ProviderInvocationRegistry] Ignoring replacement Codex thread id for ${sessionId}; ` +
            `preserving ${entry.codexSessionId} instead of ${nativeSessionId}`
        );
      } else {
        entry.codexSessionId = nativeSessionId;
      }
    }
    entry.provider = params.provider;
    entry.lastActivity = Date.now();
    persistActiveInvocationRecord(streamId, entry);
    return true;
  }

  // turn_started can arrive before the in-memory registry entry exists. Persist onto the
  // durable session records so later Codex follow-ups can native-resume after process exit.
  let persisted = false;
  for (const record of readPersistedInvocationRecords()) {
    if (record.sessionId !== sessionId) {
      continue;
    }
    {
      if (record.codexSessionId && record.codexSessionId !== nativeSessionId) {
        continue;
      }
      record.codexSessionId = nativeSessionId;
    }
    record.provider = params.provider;
    record.lastActivity = Date.now();
    writeJsonFileAtomicallySync(getInvocationPath(record.streamId), record);
    hmrState.persistedInvocationRecordsCache?.set(
      path.basename(getInvocationPath(record.streamId)),
      {
        ...record,
      }
    );
    persisted = true;
  }
  return persisted;
}

const clearPauseTimeout = (sessionId: string): void => {
  if (!sessionId) {
    return;
  }
  const timeout = pauseTimeouts.get(sessionId);
  if (timeout) {
    clearTimeout(timeout);
    pauseTimeouts.delete(sessionId);
  }
};

const schedulePauseTimeout = (sessionId: string): void => {
  if (!sessionId) {
    return;
  }
  clearPauseTimeout(sessionId);
  const timeout = setTimeout(() => {
    void terminatePausedSession(sessionId, { reason: 'timeout' });
  }, PAUSED_SESSION_TTL_MS);
  pauseTimeouts.set(sessionId, timeout);
};

const TERMINAL_RUNNING_TITLE_PREFIX =
  /^(?:(?:\d+)?(?:st|nd|rd|th)\s+)?terminal\s+running\s*[·•-]\s*/i;
const MALFORMED_TERMINAL_RUNNING_TITLE_PREFIX = /^(?:st|nd|rd|th)\s+terminal\s+running\s*[·•-]\s*/i;
const TERMINAL_COMMAND_ONLY_TITLE = /^\/[\w./-]{1,32}(?:\s+to)?(?:\.{3}|…)?$/i;
const MAX_SESSION_TITLE_LENGTH = 160;

export function sanitizeSessionTitleCandidate(rawTitle: unknown, fallback = 'Session'): string {
  const fallbackClean = stripPastedTags(String(fallback ?? ''))
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const resolvedFallback = fallbackClean || 'Session';

  if (typeof rawTitle !== 'string') {
    return resolvedFallback;
  }

  let candidate = stripPastedTags(rawTitle)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!candidate) {
    return resolvedFallback;
  }

  let strippedTerminalPrefix = false;
  if (MALFORMED_TERMINAL_RUNNING_TITLE_PREFIX.test(candidate)) {
    candidate = candidate.replace(MALFORMED_TERMINAL_RUNNING_TITLE_PREFIX, '').trim();
    strippedTerminalPrefix = true;
  }
  if (TERMINAL_RUNNING_TITLE_PREFIX.test(candidate)) {
    candidate = candidate.replace(TERMINAL_RUNNING_TITLE_PREFIX, '').trim();
    strippedTerminalPrefix = true;
  }

  if (
    !candidate ||
    (strippedTerminalPrefix &&
      (TERMINAL_COMMAND_ONLY_TITLE.test(candidate) || candidate.toLowerCase() === 'to...'))
  ) {
    return resolvedFallback;
  }

  if (candidate.length > MAX_SESSION_TITLE_LENGTH) {
    return `${candidate.slice(0, MAX_SESSION_TITLE_LENGTH - 1).trimEnd()}…`;
  }
  return candidate;
}

export function pauseSessionById(sessionId: string, options?: { reason?: string }): boolean {
  if (!sessionId) {
    return false;
  }
  let paused = false;
  const reason = options?.reason ?? 'awaiting_user_message';
  const isAwaitingUserMessage = reason === 'awaiting_user_message';

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId !== sessionId) {
      continue;
    }
    entry.status = 'stopped';
    entry.awaitingUserMessage = isAwaitingUserMessage;
    entry.pausedByUser = isAwaitingUserMessage ? false : true;
    entry.pauseReason = isAwaitingUserMessage ? undefined : reason;
    entry.pausedAt = isAwaitingUserMessage ? undefined : Date.now();
    entry.lastActivity = Date.now();
    persistActiveInvocationRecord(streamId, entry);
    paused = true;

    if (!isAwaitingUserMessage) {
      const pid = entry.pid;
      if (pid && process.platform !== 'win32') {
        const target = -pid;
        try {
          process.kill(target, 'SIGSTOP');
        } catch (error) {
          console.warn(
            `⚠️ [ProviderInvocationRegistry] Failed to pause process for session ${sessionId}:`,
            error
          );
        }
      }
    }
  }

  if (paused) {
    if (isAwaitingUserMessage) {
      clearPauseTimeout(sessionId);
    } else {
      schedulePauseTimeout(sessionId);
    }
    notifyActiveSessionsChanged('session-refresh');
  }
  return paused;
}

export function terminatePausedSession(
  sessionId: string,
  options?: { reason?: 'resume' | 'timeout'; signal?: NodeJS.Signals }
): boolean {
  if (!sessionId) {
    return false;
  }
  clearPauseTimeout(sessionId);
  const reason = options?.reason ?? 'resume';
  const signal = options?.signal ?? 'SIGTERM';
  let terminated = false;

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId !== sessionId || !entry.pausedByUser) {
      continue;
    }
    entry.suppressStopEvent = reason === 'resume';
    entry.pausedByUser = false;
    entry.pauseReason = undefined;
    entry.pausedAt = undefined;
    persistActiveInvocationRecord(streamId, entry);
    if (reason === 'resume') {
      void clearSessionTerminalState(sessionId, entry.employeeId, entry.sessionPath);
    }

    const pid = entry.pid;
    const target = pid && process.platform !== 'win32' ? -pid : pid;
    if (typeof entry.terminate === 'function') {
      try {
        entry.terminate(signal);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationRegistry] Failed to terminate paused session:', error);
      }
    }
    if (entry.process && typeof entry.process.kill === 'function') {
      try {
        entry.process.kill(signal);
      } catch (error) {
        console.warn(
          '⚠️ [ProviderInvocationRegistry] Failed to kill paused process handle:',
          error
        );
      }
    }
    if (target) {
      try {
        process.kill(target, signal);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationRegistry] Failed to kill paused process:', error);
      }
    }
    terminated = true;
  }

  return terminated;
}

export function resumePausedSession(sessionId: string, message?: string): { resumed: boolean } {
  if (!sessionId) {
    return { resumed: false };
  }

  let resumed = false;
  const now = Date.now();

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId !== sessionId || !entry.pausedByUser) {
      continue;
    }
    resumed = true;

    entry.status = 'active';
    entry.pausedByUser = false;
    entry.pauseReason = undefined;
    entry.pausedAt = undefined;
    entry.suppressStopEvent = false;
    entry.lastActivity = now;
    if (message) {
      entry.lastUserMessageAt = now;
    }
    persistActiveInvocationRecord(streamId, entry);
    void clearSessionTerminalState(sessionId, entry.employeeId, entry.sessionPath);

    const pid = entry.pid;
    if (pid && process.platform !== 'win32') {
      const target = -pid;
      try {
        process.kill(target, 'SIGCONT');
      } catch (error) {
        console.warn(
          `⚠️ [ProviderInvocationRegistry] Failed to resume process for session ${sessionId}:`,
          error
        );
      }
    }

    // Resume messages are delivered via the pending-user-message queue path in
    // provider-request-handler. Keeping all follow-ups on that single path avoids
    // split-brain behavior where stdin-delivered messages can be missed.
  }

  if (resumed) {
    clearPauseTimeout(sessionId);
    notifyActiveSessionsChanged('session-refresh');
  }

  return { resumed };
}

export function killProviderInvocation(
  streamId: string,
  signal: NodeJS.Signals = 'SIGTERM',
  allowExactPidFallback = false
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    return false;
  }

  const { process: processHandle, employeeId, terminate } = entry;
  const pid = entry.pid;

  try {
    // Mark session as stopped in registry
    entry.status = 'stopped';
    persistActiveInvocationRecord(streamId, entry);

    // Notify SSE subscribers that session status changed
    notifyActiveSessionsChanged('session-end');

    // Send completion event to all subscribers before killing
    const completionEvent = {
      type: 'session_stop',
      reason: 'cancelled',
      message: 'Session terminated by user',
      timestamp: new Date().toISOString(),
      status: 'stopped',
    };

    // Notify primary writeEvent
    if (typeof entry.writeEvent === 'function') {
      try {
        entry.writeEvent(completionEvent);
      } catch (err) {
        console.warn(
          '⚠️ [ProviderInvocationRegistry] Failed to send completion to primary writeEvent:',
          err
        );
      }
    }

    // Notify all subscribers
    if (entry.subscribers && entry.subscribers.size > 0) {
      for (const subscriber of entry.subscribers) {
        try {
          subscriber(completionEvent);
        } catch (err) {
          console.warn(
            '⚠️ [ProviderInvocationRegistry] Failed to send completion to subscriber:',
            err
          );
        }
      }
      // Clear all subscribers
      entry.subscribers.clear();
    }

    if (typeof terminate === 'function') {
      terminate(signal);
    }

    if (processHandle && typeof processHandle.kill === 'function') {
      processHandle.kill(signal);
    }

    if (pid && pid > 0) {
      const target = process.platform !== 'win32' ? -pid : pid;
      try {
        process.kill(target, signal);
      } catch {
        // Process may have already exited
      }
    }

    // Stop all live streams (desktop, browser, terminal) for this session
    // This prevents CPU leak from capture loops continuing after session stop
    const sessionId = entry.sessionId;
    if (employeeId && sessionId) {
      void stopLiveStreamsForSession(employeeId, sessionId);
    }

    // Keep session in registry with 'stopped' status for replay purposes
    // DO NOT unregister - sessions should remain visible after stopping
    return true;
  } catch (error) {
    console.error(
      `❌ [ProviderInvocationRegistry] Failed to kill process for streamId ${streamId}:`,
      error
    );
    return false;
  }
}

/**
 * Kill all active provider invocations.
 * Used during app shutdown to ensure no orphan processes remain. CLI provider
 * invocations are preserved on configured restart paths so long-running
 * sessions can reconnect after managed generation swaps.
 */
export function killAllProviderInvocations(
  signal: NodeJS.Signals = 'SIGTERM',
  options: KillAllProviderInvocationsOptions = {}
): number {
  const { includePreservedProviders = false } = options;
  const streamIds = Array.from(activeProviderInvocations.entries())
    .filter(([, entry]) => includePreservedProviders || !isPreservedProviderInvocation(entry))
    .map(([streamId]) => streamId);
  const sessionIds = new Set<string>();
  let killedCount = 0;

  console.log(
    `🛑 [ProviderInvocationRegistry] Killing ${streamIds.length} active invocations on shutdown`
  );

  for (const streamId of streamIds) {
    const entry = activeProviderInvocations.get(streamId);
    if (entry?.sessionId) {
      sessionIds.add(entry.sessionId);
    }
  }

  for (const sessionId of sessionIds) {
    stopRecordingForSessionFromRegistrySync(sessionId);
  }

  for (const streamId of streamIds) {
    const entry = activeProviderInvocations.get(streamId);
    if (!entry) continue;

    try {
      // Mark as stopped
      entry.status = 'stopped';

      // Kill the process directly without notifications (shutdown context)
      const pid = entry.pid;
      if (pid && pid > 0) {
        const target = process.platform !== 'win32' ? -pid : pid;
        try {
          process.kill(target, signal);
          killedCount++;
        } catch {
          // Process may have already exited
        }
      }

      if (entry.process && typeof entry.process.kill === 'function') {
        try {
          entry.process.kill(signal);
          killedCount++;
        } catch {
          // Process may have already exited
        }
      }

      if (typeof entry.terminate === 'function') {
        try {
          entry.terminate(signal);
        } catch {
          // Ignore termination errors during shutdown
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRegistry] Failed to kill invocation ${streamId} during shutdown:`,
        error
      );
    }
  }

  console.log(`✅ [ProviderInvocationRegistry] Killed ${killedCount} processes during shutdown`);
  return killedCount;
}

/**
 * Stop all live streams (desktop, browser, terminal) for a session.
 * This is called when a session is terminated to prevent resource leaks.
 */
async function stopLiveStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
  try {
    // Clear pending approval indicator so UI doesn't show "pending" after stop
    setSessionPendingApproval(sessionId, false);

    // Stop desktop/app capture streams
    const desktopService = container.isRegistered(DesktopService)
      ? container.resolve(DesktopService)
      : null;

    if (desktopService) {
      try {
        await desktopService.stopDesktopStreamsForSession(employeeId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [stopLiveStreamsForSession] Failed to stop desktop streams for session ${sessionId}:`,
          error
        );
      }
    }

    const desktopCapturerService = container.isRegistered('WindowRecordingService')
      ? container.resolve<WindowRecordingService>('WindowRecordingService')
      : container.isRegistered(WindowRecordingService)
        ? container.resolve(WindowRecordingService)
        : null;
    if (desktopCapturerService) {
      try {
        await desktopCapturerService.stopCapturesForSession(sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [stopLiveStreamsForSession] Failed to stop DesktopCapturer sessions for ${sessionId}:`,
          error
        );
      }
    }

    const cameraService = container.isRegistered(CameraCaptureService)
      ? container.resolve(CameraCaptureService)
      : null;
    if (cameraService) {
      try {
        await cameraService.stopStreamsForSession(employeeId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [stopLiveStreamsForSession] Failed to stop camera streams for ${sessionId}:`,
          error
        );
      }
    }

    // Stop browser capture streams
    const employeeManagementService = container.isRegistered('EmployeeManagementService')
      ? container.resolve<EmployeeManagementService>('EmployeeManagementService')
      : null;
    if (employeeManagementService) {
      try {
        await employeeManagementService.rejectPendingApprovalsForSession(
          sessionId,
          'Session stopped before pending tool approvals were resolved.'
        );
      } catch (error) {
        console.warn(
          `⚠️ [stopLiveStreamsForSession] Failed to reject pending approvals for session ${sessionId}:`,
          error
        );
      }
    }
  } catch (error) {
    console.warn(
      `⚠️ [stopLiveStreamsForSession] Error during cleanup for session ${sessionId}:`,
      error
    );
  }
}

async function adjustDesktopCapturesForSession(
  employeeId: string,
  sessionId: string,
  shouldPause: boolean
): Promise<void> {
  try {
    const desktopService = container.isRegistered(DesktopService)
      ? container.resolve(DesktopService)
      : null;
    if (desktopService) {
      if (!shouldPause) {
        await desktopService.resumeDesktopStreamsForSession(employeeId, sessionId);
        desktopService.markSessionActivity(employeeId, sessionId, 'approval-resolved');
      }
    }
  } catch (error) {
    console.warn(
      `⚠️ [ChatOrchestratorService] Failed to ${shouldPause ? 'update' : 'resume'} desktop streams for session ${sessionId}:`,
      error
    );
  }
}

export function getActiveProviderInvocations(
  includeHidden = false,
  scope: 'device' | 'runtime' = 'device',
  attentionApprovals?: import('../../runtime/desktop-approvals').PausedToolService
): ActiveSessionSnapshot[] {
  pruneDeadActiveProviderInvocations();
  const result: ActiveSessionSnapshot[] = [];
  const projectedSessionIds = new Set<string>();
  const projectedStreamIds = new Set<string>();
  const hidden = attentionApprovals?.hasLiveToolApproval() ? new Set<string>() : undefined;

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    // Filter out hidden agents and sessions unless explicitly requested
    if (!includeHidden) {
      if (isHiddenEmployeeId(entry.employeeId) || isHiddenSessionId(entry.sessionId)) {
        continue;
      }
      if (entry.hiddenUntilUserMessage === true) {
        if (entry.sessionId) hidden?.add(entry.sessionId);
        continue;
      }
    }
    const terminalReason = entry.sessionId
      ? readSessionTerminalReason(entry.sessionId, entry.employeeId, entry.sessionPath, entry.startTime)
      : null;
    result.push({
      streamId,
      taskId: entry.taskId,
      employeeId: entry.employeeId,
      sessionId: entry.sessionId,
      startTime: entry.startTime,
      status: terminalReason
        ? 'ended'
        : entry.status === 'releasing'
          ? 'active'
          : entry.status === 'released'
            ? 'ended'
            : (entry.status ?? 'active'),
      lastActivity: entry.lastActivity,
      agentName: entry.agentName,
      title: entry.title,
      provider: entry.provider,
      // A finalized invocation no longer owns an active turn while its OS process drains.
      // Keep physical process accounting in getResidentProviderInvocations.
      providerProcessAlive:
        !terminalReason && entry.status !== 'released' && isProcessAlive(entry.pid),
      ...(entry.startupStatus && !terminalReason ? { startupStatus: entry.startupStatus } : {}),
      prewarm: entry.prewarm,
      // An idle resident Codex process is kept "awaiting a message" after every turn so the
      // next message can reuse it. That is process readiness, not a question for the user:
      // a session with a terminal reason finished its turn and waits on nobody.
      awaitingUserMessage: !terminalReason && (entry.awaitingUserMessage ?? false),
      hasPendingApproval: entry.hasPendingApproval ?? false,
      pausedAction: entry.pausedAction ?? null,
      pausedByUser: entry.pausedByUser ?? false,
      recentPreviewFramePath: entry.recentPreviewFramePath ?? null,
      previewFramePath: entry.previewFramePath ?? null,
      screenshotPath: entry.screenshotPath ?? null,
    });
    projectedStreamIds.add(streamId);
    if (entry.sessionId) {
      projectedSessionIds.add(entry.sessionId);
    }
  }

  if (scope === 'runtime') return result;

  // During a seamless deploy, the promoted runtime owns the UI/API while the retired runtime
  // deliberately keeps live provider processes until they finish. Project those durable owners
  // into the promoted runtime's active-session stream so an approval resolution or tool-start
  // transition cannot make the chat briefly appear stopped. This is presentation only; drain
  // accounting remains local to the generation that actually owns the process tree.
  for (const record of readPersistedInvocationRecords()) {
    const sessionId = record.sessionId;
    if (
      !sessionId ||
      projectedSessionIds.has(sessionId) ||
      projectedStreamIds.has(record.streamId) ||
      record.provider === 'task' ||
      (record.status && record.status !== 'active' && record.status !== 'releasing') ||
      !isProcessAlive(record.pid)
    ) {
      continue;
    }
    if (
      !includeHidden &&
      (isHiddenEmployeeId(record.employeeId) ||
        isHiddenSessionId(sessionId) ||
        record.hiddenUntilUserMessage === true)
    ) {
      hidden?.add(sessionId);
      continue;
    }
    const terminalReason = readSessionTerminalReason(
      sessionId,
      record.employeeId,
      resolvePersistedInvocationSessionPath(record),
      record.startTime
    );
    result.push({
      streamId: record.streamId,
      employeeId: record.employeeId,
      sessionId,
      startTime: record.startTime,
      status: terminalReason ? 'ended' : 'active',
      lastActivity: record.lastActivity,
      provider: record.provider,
      providerProcessAlive: !terminalReason,
      prewarm: record.prewarm,
      awaitingUserMessage: !terminalReason && (record.awaitingUserMessage ?? false),
      hasPendingApproval: record.hasPendingApproval ?? false,
      pausedAction: null,
      pausedByUser: record.pausedByUser ?? false,
      recentPreviewFramePath: null,
      previewFramePath: null,
      screenshotPath: null,
    });
    projectedStreamIds.add(record.streamId);
    projectedSessionIds.add(sessionId);
  }

  // A tool can still be waiting after its provider exits. Only the notification
  // inventory needs these chat identifiers. Do not revive a process or forward
  // the request payload. The router scopes the rows before the normal approval read.
  if (attentionApprovals && hidden) {
    for (const entry of attentionApprovals.listAllPendingApprovals()) {
      const { sessionId, employeeId } = entry;
      if (!sessionId || !employeeId || hidden.has(sessionId) ||
          isHiddenSessionId(sessionId) || isHiddenEmployeeId(employeeId) ||
          entry.pausedType === 'manual' || entry.userInputRequest ||
          !attentionApprovals.hasExecutionOwner(entry.id) || wasSessionFinalized(sessionId)) continue;
      const existing = result.find(row => row.sessionId === sessionId && row.employeeId === employeeId);
      if (existing) {
        existing.hasPendingApproval = true;
        continue;
      }
      const startTime = Date.parse(entry.requestedAt);
      if (!Number.isFinite(startTime)) continue;
      result.push({
        streamId: 'approval:' + sessionId, employeeId, sessionId, startTime,
        status: 'ended', providerProcessAlive: false, hasPendingApproval: true,
      });
    }
  }
  return result;
}

export function getActiveToolCount(sessionId: string): number {
  if (!sessionId) {
    return 0;
  }
  return activeToolCounts.get(sessionId) ?? 0;
}

export function recordSessionActivity(sessionId: string, timestamp = Date.now()): void {
  bumpSessionActivity(sessionId, timestamp);
}

/**
 * Set the hiddenUntilUserMessage flag for a session.
 *
 * CRITICAL: This operation must be atomic with the broadcast to ensure session
 * visibility timing is correct. When unhiding a prewarmed session (hidden=false),
 * the flag is cleared and broadcast happens immediately so the session appears
 * in the UI at the right moment. This is essential for sub-20ms session init latency.
 */
export function setSessionHiddenUntilUserMessage(sessionId: string, hidden: boolean): boolean {
  if (!sessionId) {
    return false;
  }

  let updated = false;
  let changed = false;
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId !== sessionId) {
      continue;
    }
    updated = true;
    const shouldUnhide = !hidden;
    const shouldClearPrewarm = shouldUnhide && entry.prewarm === true;
    // Only a prewarm waiter starts work when first revealed. Showing an ordinary
    // chat must not turn a completed request back into an active invocation.
    const shouldClearAwaiting = shouldClearPrewarm && entry.awaitingUserMessage === true;
    const shouldMarkActive = shouldClearPrewarm && entry.status !== 'active';
    if (
      entry.hiddenUntilUserMessage === hidden &&
      !shouldClearPrewarm &&
      !shouldClearAwaiting &&
      !shouldMarkActive
    ) {
      continue;
    }
    entry.hiddenUntilUserMessage = hidden;
    if (shouldClearPrewarm) {
      entry.prewarm = false;
    }
    if (shouldClearAwaiting) {
      entry.awaitingUserMessage = false;
    }
    if (shouldMarkActive) {
      entry.status = 'active';
      entry.pausedByUser = false;
      entry.pauseReason = undefined;
      entry.pausedAt = undefined;
    }
    if (shouldUnhide) {
      entry.lastActivity = Date.now();
    }
    changed = true;
  }

  // Atomic broadcast: flag is updated and broadcast happens synchronously
  // to ensure UI receives the session visibility change immediately
  if (changed) {
    notifyActiveSessionsChanged('session-refresh');
  }

  return updated;
}

export function getProviderInvocationEntry(
  streamId: string
): ProviderInvocationRegistryEntry | undefined {
  return activeProviderInvocations.get(streamId);
}

/**
 * Check if a session is currently active (not stopped).
 * Sessions waiting for approval remain "active" so interact mode stays available.
 */
export function isSessionActive(sessionId: string): boolean {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.status === 'active';
    }
  }
  return false;
}

/**
 * Returns true only while a session is actively executing at least one tool and
 * is not paused/awaiting approval.
 */
export function shouldCaptureSessionLiveStreams(sessionId: string): boolean {
  if (!sessionId) {
    return false;
  }

  const activeTools = activeToolCounts.get(sessionId) ?? 0;
  if (activeTools <= 0) {
    return false;
  }

  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId !== sessionId) {
      continue;
    }
    if (entry.status !== 'active') {
      continue;
    }
    if (entry.pausedByUser || entry.hasPendingApproval || entry.hiddenUntilUserMessage) {
      continue;
    }
    return true;
  }

  return false;
}

/**
 * Update the pending approval status for a session.
 * Called when a tool requires approval or when approval is resolved.
 */
/**
 * Update the in-memory title for an active session so the sidebar reflects the change.
 */
export function setSessionTitle(sessionId: string, title: string): boolean {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      const normalizedTitle = sanitizeSessionTitleCandidate(title, entry.title ?? 'Session');
      if (entry.title === normalizedTitle) return true;
      entry.title = normalizedTitle;
      notifyActiveSessionsChanged('session-refresh');
      return true;
    }
  }
  return false;
}

export function setSessionPendingApproval(
  sessionId: string,
  hasPendingApproval: boolean,
  options?: {
    pausedAction?: SessionPausedAction | null;
    employeeId?: string | null;
    agentName?: string | null;
    title?: string | null;
    provider?: string | null;
    startTime?: number;
    lastActivity?: number;
  }
): boolean {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      const wasWaitingForUser = entry.pausedAction?.type === 'manual';
      const nextPausedAction = hasPendingApproval
        ? (options?.pausedAction ?? entry.pausedAction ?? null)
        : null;
      const hasNativePendingApproval = hasPendingApproval && nextPausedAction?.type !== 'manual';
      if (
        entry.hasPendingApproval === hasNativePendingApproval &&
        (entry.pausedAction?.id ?? null) === (nextPausedAction?.id ?? null) &&
        (entry.pausedAction?.status ?? null) === (nextPausedAction?.status ?? null)
      ) {
        return true;
      }
      entry.hasPendingApproval = hasNativePendingApproval;
      entry.pausedAction = nextPausedAction;
      if (hasPendingApproval && nextPausedAction?.type === 'manual') {
        entry.status = 'active';
        entry.awaitingUserMessage = true;
        entry.pausedByUser = false;
      } else if (wasWaitingForUser) {
        entry.awaitingUserMessage = false;
      }
      if (!hasPendingApproval && entry.syntheticPendingApproval) {
        entry.status = 'ended';
      }
      // Broadcast the change to SSE clients
      notifyActiveSessionsChanged('session-refresh');
      if (entry.employeeId) {
        void adjustDesktopCapturesForSession(entry.employeeId, sessionId, hasNativePendingApproval);
      }
      if (!hasPendingApproval && entry.syntheticPendingApproval) {
        for (const [streamId, candidate] of activeProviderInvocations.entries()) {
          if (candidate === entry) {
            unregisterProviderInvocation(streamId);
            break;
          }
        }
      }
      return true;
    }
  }
  if (hasPendingApproval) {
    const pausedAction = options?.pausedAction ?? null;
    const syntheticEmployeeId =
      pausedAction?.employeeId ??
      (typeof options?.employeeId === 'string' && options.employeeId.trim().length > 0
        ? options.employeeId.trim()
        : 'root-agent');
    const syntheticTitle =
      (typeof options?.title === 'string' && options.title.trim().length > 0
        ? options.title.trim()
        : null) ??
      pausedAction?.tool?.presentation?.displayName ??
      'Pending approval';
    const syntheticEntry: ProviderInvocationRegistryEntry = {
      employeeId: syntheticEmployeeId,
      sessionId,
      startTime:
        options?.startTime ??
        (pausedAction?.createdAt instanceof Date ? pausedAction.createdAt.getTime() : Date.now()),
      lastActivity: options?.lastActivity ?? Date.now(),
      status: 'active',
      hasPendingApproval: pausedAction?.type !== 'manual',
      pausedAction,
      awaitingUserMessage: pausedAction?.type === 'manual',
      syntheticPendingApproval: true,
      ...(typeof options?.agentName === 'string' && options.agentName.trim().length > 0
        ? { agentName: options.agentName.trim() }
        : {}),
      ...(syntheticTitle ? { title: syntheticTitle } : {}),
      ...(typeof options?.provider === 'string' && options.provider.trim().length > 0
        ? { provider: options.provider.trim() }
        : {}),
    };
    activeProviderInvocations.set(sessionId, syntheticEntry);
    console.log(
      `ℹ️ [ChatOrchestratorService] Created synthetic pending-approval session entry for ${sessionId}`
    );
    notifyActiveSessionsChanged('session-refresh');
    if (syntheticEntry.employeeId) {
      void adjustDesktopCapturesForSession(syntheticEntry.employeeId, sessionId, true);
    }
    return true;
  }
  // Session not found in active registry (may have been closed/restarted).
  // Still broadcast the change so any UI listeners can update their state.
  // This is important for approvals that happen after app restart when the
  // session is no longer in activeProviderInvocations but the approval was persisted.
  console.log(
    `ℹ️ [ChatOrchestratorService] setSessionPendingApproval: session ${sessionId} not in active registry, broadcasting anyway`
  );
  notifyActiveSessionsChanged('session-refresh');
  return false;
}

/**
 * Set the autoApproveTools (agent mode) status for a session.
 * When true, tools are auto-executed without user approval.
 *
 * @param sessionId - The session identifier
 * @param autoApproveTools - Whether to auto-approve tools
 * @returns true if the session was found and updated
 */
export function setSessionAutoApproveTools(sessionId: string, autoApproveTools: boolean): boolean {
  sessionAutoApproveOverrides.set(sessionId, autoApproveTools);
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      if (entry.autoApproveTools === autoApproveTools) {
        return true; // No change needed
      }
      entry.autoApproveTools = autoApproveTools;
      console.log(
        `🤖 [ChatOrchestratorService] Session ${sessionId} autoApproveTools set to ${autoApproveTools}`
      );
      return true;
    }
  }
  // Session not found - may not be active yet
  console.log(
    `ℹ️ [ChatOrchestratorService] setSessionAutoApproveTools: session ${sessionId} not in active registry`
  );
  return false;
}

/**
 * Get the autoApproveTools (agent mode) status for a session.
 * Returns undefined if the session is not found in the active registry.
 *
 * @param sessionId - The session identifier
 * @returns true/false if found, undefined if session not in active registry
 */
export function getSessionAutoApproveTools(sessionId: string): boolean | undefined {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.autoApproveTools;
    }
  }
  if (sessionAutoApproveOverrides.has(sessionId)) {
    return sessionAutoApproveOverrides.get(sessionId);
  }
  return undefined;
}

export function getSessionPauseState(sessionId: string): {
  pausedByUser: boolean;
  pauseReason?: string;
  status?: ProviderInvocationRegistryEntry['status'];
} | null {
  if (!sessionId) {
    return null;
  }

  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId !== sessionId) {
      continue;
    }
    return {
      pausedByUser: entry.pausedByUser === true,
      pauseReason: entry.pauseReason,
      status: entry.status,
    };
  }

  return null;
}

/**
 * Mark a session as properly finalized (p1_system respond_to_user was called).
 * Sessions that end without being finalized may be auto-continued.
 */
export function markSessionFinalized(sessionId: string): boolean {
  let updated = false;
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      entry.finalized = true;
      entry.status = 'stopped';
      entry.pausedByUser = false;
      entry.pauseReason = undefined;
      entry.pausedAt = undefined;
      entry.lastActivity = Date.now();
      updated = true;
    }
  }

  if (updated) {
    for (const [streamId, entry] of activeProviderInvocations.entries()) {
      if (entry.sessionId === sessionId) {
        persistActiveInvocationRecord(streamId, entry);
      }
    }
    notifyActiveSessionsChanged('session-end');
  }

  return updated;
}

/**
 * Check if a session was properly finalized.
 * Used to determine if auto-continue should be triggered on exit.
 */
export function isSessionFinalized(sessionId: string): boolean {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.finalized === true;
    }
  }
  return false;
}

/**
 * Increment the thinking chain count for a session and check if it exceeds the limit.
 * Returns the new count, or null if session not found.
 * If the limit is exceeded, returns { count, exceeded: true, terminated: true } after killing the session.
 */
export function incrementThinkingChain(
  sessionId: string
): { count: number; exceeded: boolean; terminated: boolean } | null {
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      const newCount = (entry.thinkingChainCount ?? 0) + 1;
      entry.thinkingChainCount = newCount;

      const maxLimit = entry.maxThinkingChain;
      if (typeof maxLimit === 'number' && maxLimit > 0 && newCount >= maxLimit) {
        console.log(
          `⚠️ [ProviderInvocationRegistry] Session ${sessionId} exceeded max thinking chain limit (${newCount}/${maxLimit}). Terminating.`
        );

        // Emit a warning event before terminating
        const warningEvent = {
          type: 'thinking_chain_limit_exceeded',
          message: `Session terminated: exceeded maximum thinking chain limit of ${maxLimit} turns`,
          count: newCount,
          limit: maxLimit,
          timestamp: new Date().toISOString(),
        };

        if (typeof entry.writeEvent === 'function') {
          try {
            entry.writeEvent(warningEvent);
          } catch (err) {
            console.warn(
              '⚠️ [ProviderInvocationRegistry] Failed to emit thinking chain limit event:',
              err
            );
          }
        }

        // Terminate the session
        killProviderInvocation(streamId, 'SIGTERM');

        return { count: newCount, exceeded: true, terminated: true };
      }

      return { count: newCount, exceeded: false, terminated: false };
    }
  }
  return null;
}

/**
 * Get the current thinking chain count for a session.
 */
export function getThinkingChainCount(sessionId: string): number {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.thinkingChainCount ?? 0;
    }
  }
  return 0;
}

/**
 * Increment and return the tools used count for a session.
 */
export function incrementToolsUsedCount(sessionId: string): number {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      const newCount = (entry.toolsUsedCount ?? 0) + 1;
      entry.toolsUsedCount = newCount;
      return newCount;
    }
  }
  return 0;
}

/**
 * Get the current tools used count for a session.
 */
export function getToolsUsedCount(sessionId: string): number {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.toolsUsedCount ?? 0;
    }
  }
  return 0;
}

/**
 * Get the session start time (epoch ms) for a session.
 */
export function getSessionStartTime(sessionId: string): number | null {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.startTime ?? null;
    }
  }
  return null;
}

/**
 * Get the timestamp (epoch ms) of the most recent user message for a session.
 */
export function getLastUserMessageTime(sessionId: string): number | null {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      return entry.lastUserMessageAt ?? null;
    }
  }
  return null;
}

/**
 * Set the max thinking chain limit for a session (called during registration).
 */
export function setMaxThinkingChain(
  sessionId: string,
  maxLimit: number | null | undefined
): boolean {
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === sessionId) {
      entry.maxThinkingChain = maxLimit;
      return true;
    }
  }
  return false;
}

export function addSubscriber(
  streamId: string,
  subscriber: (event: Record<string, unknown>) => void
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry) {
    return false;
  }

  if (!entry.subscribers) {
    entry.subscribers = new Set();
  }

  entry.subscribers.add(subscriber);
  console.log(
    `✅ [ProviderInvocationRegistry] Added subscriber to stream: ${streamId} (total: ${entry.subscribers.size})`
  );
  return true;
}

export function removeSubscriber(
  streamId: string,
  subscriber: (event: Record<string, unknown>) => void
): boolean {
  const entry = activeProviderInvocations.get(streamId);
  if (!entry?.subscribers) {
    return false;
  }

  const removed = entry.subscribers.delete(subscriber);
  if (removed) {
    console.log(
      `🔌 [ProviderInvocationRegistry] Removed subscriber from stream: ${streamId} (remaining: ${entry.subscribers.size})`
    );
  }
  return removed;
}

/**
 * Broadcast event to ONLY subscribers (not the primary writeEvent)
 * Use this to avoid infinite loops when the caller IS the primary writeEvent
 */
export function broadcastToSubscribers(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeProviderInvocations.get(streamId);
  const eventType = event?.type;

  // Drop duplicate tool events (tool_start/tool_complete/tool_error) to avoid spamming
  if (typeof eventType === 'string' && eventType.startsWith('tool_')) {
    const data = (event as any).data ?? {};
    // Standardized: use data.id as the canonical tool execution ID
    const toolId = data.id ?? data.toolName ?? data.name ?? '';
    const status =
      typeof data.status === 'string' && data.status.length > 0
        ? data.status
        : data.isExecuting === true
          ? 'running'
          : data.isExecuting === false
            ? 'done'
            : '';
    const timestamp =
      typeof data.timestamp === 'number' || typeof data.timestamp === 'string'
        ? String(data.timestamp)
        : '';
    const signature = `${eventType}|${toolId}|${status}|${timestamp}`;
    const lastSig = lastToolEventSignature.get(streamId);
    if (signature && lastSig === signature) {
      return false;
    }
    if (signature) {
      lastToolEventSignature.set(streamId, signature);
    }
  }

  if (eventType === 'session_stop') {
    lastToolEventSignature.delete(streamId);
  }

  if (!entry) {
    return false;
  }

  if (entry.sessionId && entry.employeeId) event = sessionEventStream.capture(sessionReplayKey(entry.employeeId, entry.sessionId), event);

  // A mounted chat owns a session subscription across provider turns. An idle
  // connection may not have attached to this replacement invocation's stream yet.
  // Deliver to both sets once, using the registered owner rather than event claims.
  const subscribers = new Set([
    ...(entry.subscribers ?? []),
    ...(entry.sessionId && entry.employeeId ? (sessionEventSubscribers.get(sessionReplayKey(entry.employeeId, entry.sessionId)) ?? []) : []),
  ]);
  subscribers.delete(entry.writeEvent as SessionEventSubscriber);
  let emitted = false;
  for (const subscriber of subscribers) {
    try {
      subscriber(event);
      emitted = true;
    } catch {
      // Subscriber may have disconnected
    }
  }

  return emitted;
}

export function emitEventToProcess(streamId: string, event: Record<string, unknown>): boolean {
  let entry = activeProviderInvocations.get(streamId);

  // If not found with direct key, try with provider-invocations: prefix
  // This handles backward compatibility where sessions may be registered with the prefix
  if (!entry && !streamId.startsWith('provider-invocations:')) {
    entry = activeProviderInvocations.get(`provider-invocations:${streamId}`);
  }

  if (!entry) {
    return false;
  }

  const eventType = typeof event?.type === 'string' ? event.type : undefined;
  if (shouldTrackDesktopActivity(event) && entry.employeeId && entry.sessionId) {
    recordDesktopActivityForSession(entry.employeeId, entry.sessionId, eventType);
  }

  let emitted = false;

  // Emit to primary writeEvent (backward compatibility - original connection)
  if (typeof entry.writeEvent === 'function') {
    try {
      entry.writeEvent(event);
      emitted = true;
    } catch (error) {
      console.warn(
        '⚠️ [ProviderInvocationRegistry] Failed to emit event to primary writeEvent:',
        error
      );
    }
  }

  // Broadcast to all subscribers (reconnected connections)
  if (entry.subscribers && entry.subscribers.size > 0) {
    for (const subscriber of entry.subscribers) {
      try {
        subscriber(event);
        emitted = true;
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationRegistry] Failed to emit event to subscriber:', error);
      }
    }
  }

  return emitted;
}

/**
 * A turn that has started but shown nothing says why, through the chat's existing
 * `session_activity` event. `null` clears it once the model has replied.
 */
export function setProviderStartupStatus(
  sessionId: string,
  employeeId: string,
  status: Pick<NonNullable<ActiveSessionSnapshot['startupStatus']>, 'code' | 'text'> | null
): void {
  try {
    for (const [streamId, entry] of activeProviderInvocations) {
      if (entry.sessionId !== sessionId || entry.employeeId !== employeeId) continue;
      if ((entry.startupStatus?.text ?? null) === (status?.text ?? null)) return;
      entry.startupStatus = status ? { ...status, since: Date.now() } : undefined;
      const snapshot = getActiveProviderInvocations(true).find(item => item.streamId === streamId);
      if (snapshot) emitEventToSession(sessionId, { type: 'session_activity', sessionId, snapshot }, employeeId);
      return;
    }
  } catch {
    // A status line must never change provider execution.
  }
}

export function emitEventToSession(
  sessionId: string | undefined,
  event: Record<string, unknown>,
  ownerEmployeeId?: string
): boolean {
  if (!sessionId) {
    return false;
  }

  if (!ownerEmployeeId) {
    const owners = new Set([...activeProviderInvocations.values()]
      .filter(entry => entry.sessionId === sessionId).map(entry => entry.employeeId).filter(Boolean));
    if (owners.size > 1) return broadcastSessionEventToSessionSubscribers(sessionId, { type: 'history_refresh' });
    if (owners.size === 1) ownerEmployeeId = [...owners][0];
  }

  if (!Object.prototype.hasOwnProperty.call(event, '__serverTiming')) {
    let sourceTimestamp: number | undefined;
    const rawTimestamp = event.timestamp;
    if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
      sourceTimestamp = rawTimestamp;
    } else if (typeof rawTimestamp === 'string') {
      const parsed = Date.parse(rawTimestamp);
      if (Number.isFinite(parsed)) {
        sourceTimestamp = parsed;
      }
    }
    (event as Record<string, unknown>).__serverTiming = {
      emittedAt: Date.now(),
      ...(sourceTimestamp !== undefined ? { sourceTimestamp } : {}),
    };
  }

  // Track session_finalized events to know if the session properly finalized
  if (event.type === 'session_finalized') {
    markSessionAsFinalized(sessionId);
    markSessionFinalized(sessionId);
  }
  if (event.type === 'session_provider_released') {
    naturallyYieldedSessions.add(sessionId);
  }

  const eventType = typeof event.type === 'string' ? event.type : '';
  const toolEventData =
    event && typeof event.data === 'object' && event.data !== null
      ? (event.data as Record<string, unknown>)
      : null;
  const toolEventStatus =
    typeof toolEventData?.status === 'string' ? toolEventData.status.trim().toLowerCase() : '';
  const toolStillExecuting =
    toolEventData?.isExecuting === true ||
    toolEventStatus === 'running' ||
    toolEventStatus === 'queued' ||
    toolEventStatus === 'pending';
  if (eventType === 'tool_start' || eventType === 'tool_started') {
    updateActiveToolCount(sessionId, 1);
  } else if (
    eventType === 'tool_complete' ||
    eventType === 'tool_completed' ||
    eventType === 'tool_error' ||
    eventType === 'tool_failed'
  ) {
    // Soft-timeout completions may still be running in background.
    // Keep active tool count until we receive a real terminal completion.
    if (!toolStillExecuting) {
      updateActiveToolCount(sessionId, -1);
    }
  } else if (eventType === 'session_stop') {
    activeToolCounts.delete(sessionId);
  }

  bumpSessionActivity(sessionId);

  // Try direct lookup by sessionId as key first
  const directEntry = activeProviderInvocations.get(sessionId);
  if (directEntry && (!ownerEmployeeId || directEntry.employeeId === ownerEmployeeId)) {
    // Also broadcast to global subscribers (active sessions stream)
    broadcastSessionEventGlobally(sessionId, directEntry.employeeId, event);
    const result = emitEventToProcess(sessionId, event);
    if (event.type === 'remote_camera_request') {
      console.log(
        `📷 [emitEventToSession] Direct lookup found for ${sessionId}, emitEventToProcess returned: ${result}`
      );
    }
    return result;
  }

  // Fallback: search by entry.sessionId field
  // Note: We return after the first match to avoid emitting the same event multiple times
  // if there are multiple stream entries for the same session
  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId && (!ownerEmployeeId || entry.employeeId === ownerEmployeeId)) {
      // Also broadcast to global subscribers (active sessions stream)
      broadcastSessionEventGlobally(sessionId, entry.employeeId, event);
      const result = emitEventToProcess(streamId, event);
      if (event.type === 'remote_camera_request') {
        console.log(
          `📷 [emitEventToSession] Fallback lookup found for ${sessionId} (streamId=${streamId}), emitEventToProcess returned: ${result}`
        );
      }
      return result;
    }
  }
  if (broadcastSessionEventToSessionSubscribers(sessionId, event, ownerEmployeeId)) {
    return true;
  }
  if (event.type === 'remote_camera_request') {
    console.log(
      `📷 [emitEventToSession] No active invocation found for session ${sessionId}, event not emitted`
    );
  }

  // Even when there's no active invocation entry (for example, after restart with
  // persisted pending approvals), still publish broadcastable events so connected
  // clients can recover approval UI state.
  if (ownerEmployeeId) broadcastSessionEventGlobally(sessionId, ownerEmployeeId, event);

  // Debug: log registered sessions when lookup fails (throttled to once per 60s per session)
  const now = Date.now();
  const lastLogged = emitMissThrottle.get(sessionId) ?? 0;
  if (now - lastLogged > 60_000) {
    emitMissThrottle.set(sessionId, now);
    const registeredSessions = Array.from(activeProviderInvocations.entries()).map(
      ([sid, e]) => `${sid} (sessionId=${e.sessionId})`
    );
    console.log(
      `🔍 [emitEventToSession] Session ${sessionId} not found. Registered: [${registeredSessions.join(', ')}]`
    );
  }

  return false;
}

export function killProcessBySessionId(
  sessionId: string | undefined,
  signal: NodeJS.Signals = 'SIGTERM',
  options: { markUserCancelled?: boolean } = {}
): boolean {
  if (!sessionId) {
    return false;
  }

  stopRecordingForSessionFromRegistrySync(sessionId);

  const { markUserCancelled = true } = options;
  const matchingStreams: string[] = [];

  for (const [streamId, entry] of activeProviderInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      matchingStreams.push(streamId);
    }
  }

  if (matchingStreams.length === 0) {
    return false;
  }

  if (markUserCancelled) {
    // Track this as a user-cancelled session so we don't send push notifications
    markSessionAsUserCancelled(sessionId);
  }

  let killedAny = false;
  for (const streamId of matchingStreams) {
    const killed = killProviderInvocation(streamId, signal);
    killedAny = killedAny || killed;
  }

  if (killedAny && markUserCancelled) {
    // Chat-session task records are durable Tasks-page state. A manual provider stop used to
    // terminate the process while leaving its child task active forever, even after the session
    // directory was cleaned up. Resolve lazily to avoid making the existing task/chat module
    // cycle part of startup initialization.
    void import('../task/task-service')
      .then(({ TaskService }) =>
        container
          .resolve(TaskService)
          .applyChatSessionTaskLifecycleEvent(
            sessionId,
            'session_stopped',
            'Session stopped by user before completion.'
          )
      )
      .catch(error => {
        console.warn(
          `[ChatOrchestratorService] Failed to close the chat-session task for stopped session ${sessionId}:`,
          error
        );
      });
  }

  return killedAny;
}

/**
 * Mark a session as cancelled by user action.
 * These sessions should not trigger completion/error push notifications.
 */
export function markSessionAsUserCancelled(sessionId: string): void {
  // Prevent memory leaks by limiting the set size
  if (userCancelledSessions.size >= MAX_CANCELLED_SESSIONS) {
    // Remove oldest entries (first added)
    const iterator = userCancelledSessions.values();
    for (let i = 0; i < 100; i++) {
      const next = iterator.next();
      if (next.done) break;
      userCancelledSessions.delete(next.value);
    }
  }
  userCancelledSessions.add(sessionId);
}

/**
 * Check if a session was cancelled by user action.
 */
export function wasSessionUserCancelled(sessionId: string): boolean {
  return userCancelledSessions.has(sessionId);
}

/**
 * Clear the user-cancelled flag for a session (called after notification decision is made).
 */
export function clearUserCancelledFlag(sessionId: string): void {
  userCancelledSessions.delete(sessionId);
}

export function markSessionAsFinalized(sessionId: string): void {
  // Prevent memory leaks by limiting the set size
  if (finalizedSessions.size >= MAX_FINALIZED_SESSIONS) {
    // Remove oldest entries (first added)
    const iterator = finalizedSessions.values();
    for (let i = 0; i < 100; i++) {
      const next = iterator.next();
      if (next.done) break;
      finalizedSessions.delete(next.value);
    }
  }
  finalizedSessions.add(sessionId);
  // Clean up restart attempts since finalization was successful
  activeToolCounts.delete(sessionId);
}

/**
 * Check if a session was properly finalized.
 */
export function wasSessionFinalized(sessionId: string): boolean {
  return finalizedSessions.has(sessionId);
}

export function wasSessionNaturallyYielded(sessionId: string): boolean {
  return naturallyYieldedSessions.has(sessionId);
}

function clearFinalizationState(sessionId: string): void {
  finalizedSessions.delete(sessionId);
  naturallyYieldedSessions.delete(sessionId);
}

export function clearFinalizedFlag(sessionId: string): void {
  clearFinalizationState(sessionId);
}

/** Native-owned speech turns reuse the original registered process and lifecycle. */
export function setOwnedNativeVoiceTurnState(sessionId: string, employeeId: string, pid: number, running: boolean): void {
  if (!isOwnedResidentCodexProcess(sessionId, employeeId, pid) || wasSessionUserCancelled(sessionId))
    throw new Error('Original native voice process required');
  const matches = [...activeProviderInvocations.entries()].filter(([, entry]) =>
    entry.sessionId === sessionId && entry.employeeId === employeeId && entry.provider === 'codex' && entry.pid === pid);
  if (matches.length !== 1) throw new Error('Original registered native voice owner required');
  const [streamId, entry] = matches[0];
  clearFinalizationState(sessionId);
  entry.finalized = !running;
  entry.awaitingUserMessage = !running;
  entry.status = running ? 'active' : 'stopped';
  entry.lastActivity = Date.now();
  persistActiveInvocationRecord(streamId, entry);
  notifyActiveSessionsChanged(running ? 'session-start' : 'session-end');
}

/**
 * Mark a session as having requested clarification (p1_system request_clarification).
 * This counts as a valid handoff to the user.
 */
export function markSessionAsClarificationRequested(sessionId: string): void {
  if (!sessionId) {
    return;
  }
  if (clarificationSessions.size >= MAX_CLARIFICATION_SESSIONS) {
    const iterator = clarificationSessions.values();
    for (let i = 0; i < 100; i += 1) {
      const next = iterator.next();
      if (next.done) break;
      clarificationSessions.delete(next.value);
    }
  }
  clarificationSessions.add(sessionId);
  writeClarificationWaitState(
    resolveSessionPath(container.resolve(FileStorageManager), { sessionId }), true
  );
  activeToolCounts.delete(sessionId);
}

/**
 * Check if a session requested clarification.
 */
export function wasSessionClarificationRequested(sessionId: string): boolean {
  if (!sessionId) return false;
  return clarificationSessions.has(sessionId) || readClarificationWaitState(
    resolveSessionPath(container.resolve(FileStorageManager), { sessionId })
  );
}

/**
 * Clear clarification tracking for a session.
 */
export function clearClarificationFlag(sessionId: string): void {
  if (!sessionId) return;
  writeClarificationWaitState(
    resolveSessionPath(container.resolve(FileStorageManager), { sessionId }), false
  );
  clarificationSessions.delete(sessionId);
}

export function sendDesktopSessionCompletedNotification(
  agentName: string | undefined,
  finalMessage: string,
  imageUrl?: string,
  taskContext?: {
    taskName?: string;
    taskTicketId?: string;
    isRecurring?: boolean;
    attentionKind?: 'reply' | 'speak';
  }
): void {
  const safeAgentName = agentName?.trim() || 'Agent';
  const taskTicketId = taskContext?.taskTicketId?.trim();
  const taskName = taskContext?.taskName?.trim();
  const taskIdentity =
    taskTicketId && taskName ? `${taskTicketId}: ${taskName}` : taskTicketId || taskName;
  const title = `${safeAgentName} ${taskContext?.attentionKind === 'speak' ? 'says' : 'replied'}${taskIdentity ? ` (${taskIdentity})` : ''}`;
  const body = truncateForNotification(finalMessage, 200) || 'All done!';
  showSessionNotification(title, body, true, imageUrl);
}

export function isDesktopAppFocused(): boolean {
  try {
    const electron = require('electron') as typeof import('electron');
    const BrowserWindow = electron?.BrowserWindow;
    if (!BrowserWindow?.getAllWindows) {
      return false;
    }
    return BrowserWindow.getAllWindows().some(
      (window: Electron.BrowserWindow) =>
        !window.isDestroyed() && window.isVisible() && window.isFocused()
    );
  } catch {
    return false;
  }
}

/**
 * Options for invoking a session via the internal HTTP endpoint.
 * This ensures proper registration in activeProviderInvocations.
 *
 * Note: The provider is resolved by the handler from:
 * request body override > session-config > agent config > system default
 */
export interface InvokeSessionOptions {
  employeeId: string;
  sessionId: string;
  query: string;
  runtimeGeneratedAttribution?: boolean;
  model?: string | null;
  reasoningEffort?: ProviderReasoningEffort | null;
  /** Provider override (e.g., 'gemini', 'claude'). If not set, uses agent's default. */
  provider?: string;
  /** When true, request text-only output with all tools disabled for this invocation. */
  disableTools?: boolean;
  suppressUserMessageLog?: boolean;
  recordUserMessage?: boolean;
  prewarm?: boolean;
  isRecoverySession?: boolean;
  isSubInvocation?: boolean;
  voiceMode?: boolean;
  streamId?: string;
  imageAttachment?: {
    path: string;
    mimeType: string;
  };
  requestScopedPublicApiToken?: string | null;
  codexResumeSessionId?: string | null;
  geminiResumeTurnId?: string;
  /** The mailbox wake being dispatched. Never treat it as a new user turn. */
  followUpDispatchMessageId?: string;
  /** Durable task ownership supplied by the scheduler for an exact recovery launch. */
  taskRunIdentity?: {
    taskId: string;
    runId: string;
    ownerId: string;
  };
  /** Cancels an invocation that has not reached a usable provider stream in time. */
  signal?: AbortSignal;
  /**
   * Resolve once the internal stream emits its first accepted provider event while continuing to
   * drain that same stream in the background. Use this only for enqueue/resume acknowledgements;
   * callers that own completion must keep the default full-stream behavior.
   */
  returnAfterStart?: boolean;
  /** Hidden mode: skip file I/O, capture response from stream. Returns response in result. */
  hidden?: boolean;
}

export interface InvokeSessionResult {
  success: boolean;
  /** Captured response text (only when hidden=true) */
  response?: string;
}

/**
 * Invoke a hidden session - no files created, response captured from SSE stream.
 * Use this for ephemeral LLM calls like intent classification.
 */
export async function invokeSessionHidden(
  options: Omit<InvokeSessionOptions, 'hidden'>
): Promise<InvokeSessionResult> {
  const {
    employeeId,
    sessionId,
    query,
    model = null,
    reasoningEffort = null,
    provider,
    disableTools = true,
    suppressUserMessageLog = true,
    isSubInvocation = true,
    imageAttachment,
  } = options;

  try {
    const requestBody = {
      employeeId,
      query,
      sessionId,
      model,
      reasoningEffort,
      provider,
      disableTools,
      suppressUserMessageLog,
      recordUserMessage: false,
      isSubInvocation,
      imageAttachment,
      hidden: true, // Tell the handler to skip file I/O
    };
    const dispatchTicket = registerInternalProviderDispatch({ employeeId, sessionId, body: requestBody });
    let response: Response;
    try {
      response = await fetch(
        `${getInternalServerUrl()}/chats/${encodeURIComponent(employeeId)}/stream`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            [INTERNAL_PROVIDER_DISPATCH_HEADER]: dispatchTicket,
            ...getLocalAppAuthorizationHeaders(),
          },
          body: JSON.stringify(requestBody),
        }
      );
    } finally {
      releaseInternalProviderDispatch(dispatchTicket);
    }

    if (!response.ok || !response.body) {
      console.error(`[invokeSessionHidden] Failed with status ${response.status}`);
      return { success: false };
    }

    // Parse SSE stream and capture assistant messages
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let capturedResponse = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Parse SSE events
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // Keep incomplete line in buffer

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          try {
            const data = JSON.parse(line.slice(6));
            // Capture assistant message content
            if (data.type === 'message_added' && data.message?.role === 'assistant') {
              capturedResponse = data.message.content || '';
            }
            // Also capture streaming text chunks
            if (data.type === 'text' && data.text) {
              capturedResponse += data.text;
            }
          } catch {
            // Ignore parse errors
          }
        }
      }
    }

    return { success: true, response: capturedResponse.trim() };
  } catch (error) {
    console.error('[invokeSessionHidden] Error:', error);
    return { success: false };
  }
}

const drainSseStream = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  options: {
    stopOnEventTypes?: string[];
    stopOnSystemToolActions?: string[];
    onEvent?: (event: Record<string, unknown>) => void;
  } = {}
): Promise<{ stopped: boolean }> => {
  const decoder = new TextDecoder();
  let buffer = '';

  const stopOnEventTypes = new Set(options.stopOnEventTypes ?? []);
  const stopOnSystemToolActions = new Set(options.stopOnSystemToolActions ?? []);
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;

  let stopped = false;

  // eslint-disable-next-line no-labels
  streamLoop: while (true) {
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
      if (onEvent) {
        try {
          onEvent(event);
        } catch {
          // Ignore callback errors to keep draining the stream.
        }
      }
      const type = typeof event?.type === 'string' ? event.type : null;
      if (type && stopOnEventTypes.has(type)) {
        stopped = true;
        // eslint-disable-next-line no-labels
        break streamLoop;
      }
      const systemToolEvent = (() => {
        if (!type) {
          return null;
        }
        const normalizedType = type.trim().toLowerCase();
        const isStartEvent = normalizedType === 'tool_start' || normalizedType === 'tool_started';
        const isTerminalEvent =
          normalizedType === 'tool_complete' ||
          normalizedType === 'tool_completed' ||
          normalizedType === 'tool_error' ||
          normalizedType === 'tool_failed';
        if (!isStartEvent && !isTerminalEvent) {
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
        if (!toolName) {
          return null;
        }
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
        if (typeof action !== 'string' || action.trim().length === 0) {
          return null;
        }
        return {
          action: action.trim(),
          isStartEvent,
        };
      })();
      if (systemToolEvent && stopOnSystemToolActions.has(systemToolEvent.action)) {
        // Wait for respond_to_user completion before stopping; canceling on tool_start can
        // interrupt finalization and drop the final assistant output.
        const shouldStop =
          systemToolEvent.action === 'respond_to_user' ? !systemToolEvent.isStartEvent : true;
        if (shouldStop) {
          stopped = true;
          // eslint-disable-next-line no-labels
          break streamLoop;
        }
      }
    }
  }

  return { stopped };
};

/**
 * Invoke a session via the internal HTTP endpoint.
 * This ensures the invocation goes through provider-request-handler which:
 * 1. Registers the process in activeProviderInvocations
 * 2. Sets up proper event handling
 * 3. Emits all the correct SSE events
 *
 * Use this instead of calling startInvocation directly to ensure proper registration.
 */
export async function invokeSession(options: InvokeSessionOptions): Promise<boolean> {
  const {
    employeeId,
    sessionId,
    query,
    runtimeGeneratedAttribution,
    model = null,
    reasoningEffort = null,
    provider,
    suppressUserMessageLog = false,
    recordUserMessage = true,
    isRecoverySession = false,
    isSubInvocation = false,
    voiceMode = false,
    streamId,
    imageAttachment,
    prewarm = false,
    requestScopedPublicApiToken = null,
    codexResumeSessionId = null,
    geminiResumeTurnId,

    taskRunIdentity,
    signal,
    returnAfterStart = false,
  } = options;

  if (
    isRecoverySession &&
    (isSessionPersistentlyTerminal(sessionId, employeeId) ||
      isSessionProviderExplicitlyReleased(sessionId))
  ) {
    console.log(
      `[ChatOrchestratorService] Skipping recovery dispatch for terminal session ${sessionId}`
    );
    return false;
  }

  try {
    const resolvedUserToken = normalizeScopedToken(requestScopedPublicApiToken);
    appendAglitProxyDebugLog('invoke_session', {
      employeeId,
      sessionId,
      provider,
      hasRequestScopedUserToken: Boolean(resolvedUserToken),
      model,
      reasoningEffort,
      isSubInvocation,
      isRecoverySession,
      hasCodexResumeSessionId: Boolean(codexResumeSessionId),
      hasTaskRunIdentity: Boolean(taskRunIdentity),
    });
    const requestBody = {
      employeeId,
      query,
      ...(runtimeGeneratedAttribution === true ? { runtimeGeneratedAttribution: true } : {}),
      sessionId,
      streamId,
      model,
      reasoningEffort,
      provider,
      suppressUserMessageLog,
      recordUserMessage,
      isRecoverySession,
      isSubInvocation,
      voiceMode,
      prewarm,
      codexResumeSessionId,
      geminiResumeTurnId,

      taskRunIdentity,
      ...(options.followUpDispatchMessageId ? { followUpDispatchMessageId: options.followUpDispatchMessageId } : {}),
      imageAttachment: imageAttachment
        ? {
            path: imageAttachment.path,
            mimeType: imageAttachment.mimeType,
          }
        : undefined,
    };
    const dispatchTicket = registerInternalProviderDispatch({ employeeId, sessionId, body: requestBody });
    let response: Response;
    try {
      response = await fetch(
        `${getInternalServerUrl()}/chats/${encodeURIComponent(employeeId)}/stream`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            [INTERNAL_PROVIDER_DISPATCH_HEADER]: dispatchTicket,
            ...getLocalAppAuthorizationHeaders(),
            ...(resolvedUserToken ? { 'x-aglit-user-token': resolvedUserToken } : {}),
          },
          dispatcher: INTERNAL_FETCH_DISPATCHER,
          signal,
          body: JSON.stringify(requestBody),
        } as RequestInit
      );
    } finally {
      releaseInternalProviderDispatch(dispatchTicket);
    }

    if (!response.ok || !response.body) {
      console.error(`[invokeSession] Failed with status ${response.status}`);
      return false;
    }

    // Drain the SSE stream - events are handled by the SSE endpoint
    const reader = response.body.getReader();

    const stopOnSystemToolActions = ['respond_to_user', 'request_clarification'];
    // `start` / `session_focus` are written before the launch-claim and
    // cross-generation owner checks. Treating them as "provider started"
    // makes queue_message report a resume while spawn is then skipped.
    const preLaunchStreamEvents = new Set(['start', 'session_focus']);

    let firstEventResolve: (() => void) | null = null;
    let launchDeferred = false;
    let launchRejected = false;
    const firstEventPromise = new Promise<void>(resolve => {
      firstEventResolve = resolve;
    });
    let firstEventTimeout: NodeJS.Timeout | null = null;
    // Cold task preparation can outlast the ordinary 30s chat deadline.
    // Keep an explicit operator timeout and the caller's abort signal authoritative.
    const startupTimeoutMs = taskRunIdentity && !process.env.AGLIT_INVOCATION_FIRST_EVENT_TIMEOUT_MS
      ? 120_000
      : INVOCATION_FIRST_EVENT_TIMEOUT_MS;
    const firstEventTimeoutPromise = new Promise<'timeout'>(resolve => {
      firstEventTimeout = setTimeout(() => resolve('timeout'), startupTimeoutMs);
    });
    const drainPromise = drainSseStream(reader, {
      stopOnEventTypes: ['session_stop', 'session_finalized'],
      stopOnSystemToolActions,
      onEvent: event => {
        if (event.type === 'provider_run_attached' &&
            (!taskRunIdentity || event.runId !== taskRunIdentity.runId || event.sessionId !== sessionId)) {
          return;
        }
        if (event.type === 'provider_invocation_launch_deferred') {
          launchDeferred = true;
        }
        if (
          event.type === 'provider_error' ||
          event.type === 'error' ||
          event.type === 'provider_invocation_in_progress'
        ) {
          launchRejected = true;
        }
        if (typeof event.type === 'string' && preLaunchStreamEvents.has(event.type)) {
          return;
        }
        firstEventResolve?.();
        firstEventResolve = null;
      },
    });
    const startupResult = await Promise.race([
      drainPromise.then(() => 'ended' as const),
      firstEventPromise.then(() => 'event' as const),
      firstEventTimeoutPromise,
    ]);
    if (firstEventTimeout) clearTimeout(firstEventTimeout);
    if (launchDeferred) {
      console.warn(
        `[invokeSession] Provider launch was deferred because another launch claim is active for session ${sessionId}`
      );
      void drainPromise.catch(() => undefined);
      return false;
    }
    if (launchRejected) {
      console.warn(
        `[invokeSession] Provider rejected or reused the requested launch for session ${sessionId}`
      );
      void drainPromise.catch(() => undefined);
      return false;
    }
    if (startupResult !== 'event') {
      console.error(
        `[invokeSession] Provider stream ${startupResult === 'timeout' ? `emitted no event within ${startupTimeoutMs}ms` : 'ended before its first event'} for session ${sessionId}`
      );
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation errors while recovering an unresponsive invocation.
      }
      void drainPromise.catch(() => undefined);
      return false;
    }
    if (returnAfterStart) {
      void drainPromise
        .then(async drainResult => {
          if (!drainResult.stopped) {
            return;
          }
          try {
            await reader.cancel();
          } catch {
            // The provider may close the stream between the terminal event and cancellation.
          }
        })
        .catch(error => {
          console.warn(
            `[invokeSession] Background stream drain failed for started session ${sessionId}:`,
            error
          );
        });
      return true;
    }
    const drainResult = await drainPromise;
    if (launchRejected) {
      console.warn(
        `[invokeSession] Provider rejected or reused the requested launch for session ${sessionId}`
      );
      return false;
    }
    if (drainResult.stopped) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel errors (connection may already be closed).
      }
    }

    return true;
  } catch (error) {
    console.error('[invokeSession] Error:', error);
    return false;
  }
}

const aglitProviderFailoverSessionIds = new Set<string>();

export function markAglitProviderFailoverInProgress(sessionId: string): void {
  const normalized = sessionId.trim();
  if (!normalized) {
    return;
  }
  aglitProviderFailoverSessionIds.add(normalized);
  for (const entry of activeProviderInvocations.values()) {
    if (entry.sessionId === normalized) {
      entry.suppressStopEvent = true;
    }
  }
}

export function clearAglitProviderFailoverInProgress(sessionId: string): void {
  aglitProviderFailoverSessionIds.delete(sessionId.trim());
}

export function isAglitProviderFailoverInProgress(sessionId: string): boolean {
  return aglitProviderFailoverSessionIds.has(sessionId.trim());
}

const CODEX_QUOTA_RECOVERY_COOLDOWN_MS = parsePositiveIntOrFallback(
  process.env.AGLIT_CODEX_QUOTA_RECOVERY_COOLDOWN_MS, 30 * 60 * 1000
);
function hasRecentCodexQuotaFailure(sessionId: string, sessionPath?: string | null): boolean {
  return hasRecentCodexFailure(sessionPath ?? resolveSessionPath(container.resolve<FileStorageManager>('StorageManager'), { sessionId }), 'quota', CODEX_QUOTA_RECOVERY_COOLDOWN_MS);
}
export function hasRecentCodexAuthFailure(sessionId: string, sessionPath?: string | null): boolean {
  return hasRecentCodexFailure(sessionPath ?? resolveSessionPath(container.resolve<FileStorageManager>('StorageManager'), { sessionId }), 'auth', CODEX_QUOTA_RECOVERY_COOLDOWN_MS);
}

/**
 * A hint's turn ended with no todo progress: park the task as paused with a reason (the
 * same state a clarification request leaves), so it shows under attention and a reply resumes it.
 */
async function escalateStalledTaskTodos(employeeId: string, sessionId: string, input: {
  todos: PendingTodo[]; reason: string; claimEscalation: () => Promise<boolean>;
}): Promise<void> {
  const { TaskService } = await import('../task/task-service');
  const tasks = container.resolve(TaskService);
  const task = await tasks.resolveTaskBySessionId(sessionId);
  if (!task || !(await tasks.pauseTaskForTodoReminder(task, sessionId, input.reason, input.claimEscalation))) return;
  console.warn(`[PendingTodoFollowUp] ${task.ticketId ?? task.id}: no progress after a reminder (${input.todos.length} open); paused for direction`);
  const { EmployeeManagementService } = await import('../agent/employee-management-service');
  await container.resolve(EmployeeManagementService)
    .sendTaskClarificationRequiredPushNotification(employeeId, '', sessionId, input.reason, undefined, undefined, 'stalled');
}

// A follow-up often runs after its original run finished, or before the chat
// has a run. The wait tool can attach either case via attachDurableWaitRun.
// Resolve the binding without creating, claiming or resuming a run here.
async function readReminderTaskContext(sessionId: string) {
  const { TaskService } = await import('../task/task-service');
  const task = await container.resolve(TaskService).resolveTaskBySessionId(sessionId);
  if (!task) return { canScheduleWait: false };
  if (task.status !== 'active' || task.waitingCondition || task.waitingResourceKey ||
      task.delegatedExecution?.role === 'manager' || task.reassignment?.status === 'completed' ||
      (task.chatSessionId && task.chatSessionId !== sessionId)) return null;
  return { canScheduleWait: true, blocker: task.attentionReason };
}

export function hasExplicitSessionFinishToolCall(sessionPath: string): boolean {
  try {
    // A previous turn's completion cannot finish a newer user/manager request.
    // Select the latest conversational boundary, even across long tool runs.
    const [latestBoundary] = readRecentSessionTimelineEntries(sessionPath, {
      limit: 1,
      newestFirst: true,
      predicate: entry => isVisibleUserRequestEntry(entry) || isExplicitChatFinishEntry(entry),
    });
    return latestBoundary !== undefined && isExplicitChatFinishEntry(latestBoundary);
  } catch (error) {
    console.warn(
      `[ProviderInvocationRegistry] Failed to inspect terminal timeline evidence at ${sessionPath}:`,
      error
    );
    return false;
  }
}

function hasStructuredCodexTerminalCompletion(sessionId: string, sessionPath: string): boolean {
  return (
    wasSessionFinalized(sessionId) ||
    hasExplicitSessionFinishToolCall(sessionPath)
  );
}

export async function waitForSessionCompletion(
  sessionId: string | undefined,
  timeoutMs = 8000
): Promise<boolean> {
  if (!sessionId) {
    return true;
  }

  const start = Date.now();
  const describeActiveInvocations = () => {
    const matches: string[] = [];
    for (const [streamId, entry] of activeProviderInvocations.entries()) {
      if (entry.sessionId === sessionId) {
        const statusLabel =
          entry.status && entry.status.length > 0 ? ` status=${entry.status}` : '';
        const providerLabel = entry.provider ? ` (${entry.provider})` : '';
        const pidLabel = entry.pid ? ` pid=${entry.pid}` : '';
        matches.push(`${streamId}${providerLabel}${statusLabel}${pidLabel}`);
      }
    }
    return matches;
  };

  const initialMatches = describeActiveInvocations();
  if (initialMatches.length > 0) {
    console.log(
      `⏱️ [ProviderInvocationRegistry] Waiting up to ${timeoutMs}ms for session ${sessionId} to finish pending provider invocations: ${initialMatches.join(
        ', '
      )}`
    );
  }

  const hasActiveInvocation = () => {
    for (const entry of activeProviderInvocations.values()) {
      if (entry.sessionId !== sessionId) {
        continue;
      }

      if (entry.status === 'ended') {
        continue;
      }

      if (entry.pid && !isProcessAlive(entry.pid)) {
        continue;
      }

      return true;
    }
    return false;
  };

  while (Date.now() - start < timeoutMs) {
    if (!hasActiveInvocation()) {
      console.log(
        `✅ [ProviderInvocationRegistry] Session ${sessionId} finished all provider invocations during grace period`
      );
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  const stillActive = describeActiveInvocations();
  if (stillActive.length > 0) {
    console.log(
      `⚠️ [ProviderInvocationRegistry] Session ${sessionId} still has active provider invocations after ${timeoutMs}ms: ${stillActive.join(
        ', '
      )}`
    );
  }

  return stillActive.length === 0;
}

@singleton()
export class ChatOrchestratorService {
  private readonly codexAdapter: CodexAdapter;
  private readonly claudeCodeAdapter = new ClaudeCodeAdapter();

  constructor(
    @inject('EmployeeManagementService')
    private readonly employeeManagementService: EmployeeManagementService,
    @inject(ProviderProcessManagerService)
    private readonly providerProcessManager: ProviderProcessManagerService
  ) {
    this.codexAdapter = new CodexAdapter();
  }

  private getProviderAdapter(provider: ProviderIdentifier): HarnessAdapter {
    // Claude models of "Claude Code on this computer" run through Anthropic's own CLI as the agent loop.
    if (provider === 'claude') return this.claudeCodeAdapter;
    // Gemini uses the same stream shape as Claude Code; Antigravity supplies the model reply.
    if (provider === 'gemini') return this.claudeCodeAdapter;
    if (provider !== 'codex') throw new Error('Only the Codex, Claude Code and Gemini execution harnesses are supported');
    return this.codexAdapter;
  }

  getAdapter(provider: ProviderIdentifier): HarnessAdapter {
    return this.getProviderAdapter(provider);
  }

  handleStreamEvent(
    provider: ProviderIdentifier,
    event: any,
    context: StreamEventContext
  ): StreamEventResult | null {
    const adapter = this.getProviderAdapter(provider);
    if (typeof adapter.handleStreamEvent !== 'function') {
      return null;
    }

    try {
      return adapter.handleStreamEvent(event, context) ?? null;
    } catch (error) {
      console.warn(
        `⚠️ [ChatOrchestratorService] handleStreamEvent error for provider ${provider}:`,
        error
      );
      return null;
    }
  }

  /**
   * @internal Low-level method that spawns a provider process.
   *
   * ⚠️ WARNING: This method does NOT register the process in activeProviderInvocations!
   * Unregistered processes become orphans that continue polling for tools indefinitely.
   *
   * For most use cases, use the `invokeSession()` helper function instead, which:
   * - Goes through the HTTP endpoint and handles registration automatically
   * - Sets up proper event handling
   * - Emits all correct SSE events
   *
   * Only use this method directly if you're:
   * 1. The provider-request-handler (which handles registration separately)
   * 2. Creating short-lived analysis processes that don't need tracking
   *
   * If you must use this directly, call registerProviderInvocation() afterward!
   */
  async startInvocation(request: ProviderInvocationRequest): Promise<ProviderInvocationHandle> {
    this.getProviderAdapter(request.provider);
    const endTotalTiming = timeStart(`startInvocation (${request.provider})`);
    const { employeeId, sessionId, sessionPath, workingDirectory, additionalEnv } = request;
    PathManager.assertRuntimeOwnedSessionPath(sessionPath);
    if (request.provider === 'claude') {
      // Claude Code keeps its own conversation history and sign-in; none of the Codex
      // history, home or broker preparation below applies to it.
      if (!fsExistsSync(sessionPath)) throw new Error(`Session path does not exist: ${sessionPath}`);
      if (typeof request.prompt !== 'string' || !request.prompt.trim()) throw new Error('Claude Code needs the turn text');
      appendProviderStartupStage(sessionPath, 'start_invocation_entered', { provider: request.provider, sessionId });
      try {
        // A Claude account shared by another computer: Claude Code runs here and its
        // requests go through the loopback broker to that computer (full proxy).
        const sharedConnectionId = request.additionalEnv?.AGLIT_MODEL_CONNECTION_ID;
        let sharedAccount: { baseUrl: string; token: string } | undefined;
        if (sharedConnectionId && sharedConnectionId !== CLAUDE_CODE_CONNECTION_ID) {
          if (!request.model) throw new Error('A shared Claude account needs the chat\'s model');
          const broker = resolveNativeModelConnection(process.env);
          sharedAccount = { baseUrl: sharedClaudeBaseUrl(broker.baseUrl, sharedConnectionId, request.model), token: broker.token };
        }
        const handle = await spawnClaudeCodeInvocation({
          sharedAccount,
          employeeId,
          aglitSessionId: sessionId,
          sessionPath,
          autoCompactTokens: readSessionConfig(sessionPath)?.providerSettings?.autoCompactTokens,
          workingDirectory: resolveProviderWorkingDirectoryForTest(workingDirectory, sessionPath),
          prompt: request.prompt,
          appendSystemPrompt: request.developerInstructions,
          model: request.model,
          // Durable task recovery is a sub-invocation too, but it resumes real work and must
          // keep the Aglit tools: without them a resumed Claude turn can only reply in text.
          mcpServer: request.disableTools ||
            (request.isSubInvocation && !request.isRecoverySession && !request.taskRunId)
            ? undefined : await this.prepareClaudeCodeMcp(request),
        });
        appendProviderStartupStage(sessionPath, 'start_invocation_finished', { hasPid: typeof handle.pid === 'number' });
        endTotalTiming();
        return handle;
      } catch (error) {
        appendProviderStartupStage(sessionPath, 'start_invocation_failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }
    if (request.provider === 'gemini') {
      const connectionId = request.additionalEnv?.AGLIT_MODEL_CONNECTION_ID;
      if (!connectionId || !request.model) throw new Error('Gemini needs its signed-in Google account and model');
      if (!fsExistsSync(sessionPath)) throw new Error(`Session path does not exist: ${sessionPath}`);
      appendProviderStartupStage(sessionPath, 'start_invocation_entered', { provider: request.provider, sessionId });
      try {
        const handle = await spawnGeminiAntigravityInvocation({
          sessionPath, resumeTurnId: request.geminiResumeTurnId,
          storage: container.resolve<FileStorageManager>('StorageManager'),
          connectionId,
          model: request.model,
          prompt: request.prompt ?? '',
          instructions: request.developerInstructions,
        });
        appendProviderStartupStage(sessionPath, 'start_invocation_finished', { hasPid: false });
        endTotalTiming();
        return handle;
      } catch (error) {
        appendProviderStartupStage(sessionPath, 'start_invocation_failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }
    const nativeHistoryStorage = container.resolve<FileStorageManager>('StorageManager');
    const { assertSessionNotReassigning } = await import('../devices/task-reassignment-state');
    assertSessionNotReassigning(nativeHistoryStorage.userDataPath, sessionPath, request.taskRunId);
    const visibleStart = request.isSubInvocation !== true;
    if (visibleStart) setProviderStartupStatus(sessionId, employeeId, { code: 'starting', text: 'Starting…' });
    const historyAdmissionStartedAt = Date.now();
    const nativeHistory = await prepareNativeSessionHistory(nativeHistoryStorage, employeeId, sessionId, request.codexResumeSessionId, {
      // This read belongs to a turn: it goes ahead of reads that only show a chat.
      turnStart: true,
      onWait: ahead => {
        appendProviderStartupStage(sessionPath, 'history_reader_wait_started', { ahead });
        if (visibleStart) setProviderStartupStatus(sessionId, employeeId, { code: 'waiting_history',
          text: ahead > 0 ? `Waiting to open this chat’s history (${ahead} ahead)` : 'Waiting to open this chat’s history' });
      },
      onWaited: waitedMs => appendProviderStartupStage(sessionPath, 'history_reader_wait_finished', { waitedMs }),
    });
    request.codexResumeSessionId = nativeHistory.binding?.threadId ?? null;
    appendProviderStartupStage(sessionPath, 'native_history_admitted', {
      elapsedMs: Date.now() - historyAdmissionStartedAt,
      deviceNativeExecution: nativeHistory.scope.nativeExecution === true,
      sourceSessionId: nativeHistory.scope.sourceSessionId,
      hasOriginalRollout: Boolean(nativeHistory.binding?.rolloutPath),
    });
    appendProviderStartupStage(sessionPath, 'start_invocation_entered', {
      provider: request.provider,
      sessionId,
    });
    const resourceDecision = container.resolve(ProviderDispatchResourceGuard).evaluate();
    if (resourceDecision.shouldAlert) {
      console.warn(
        `⚠️ [ProviderDispatchResourceGuard] ${resourceDecision.message} mode=${resourceDecision.mode}; session=${sessionId}; provider=${request.provider}`
      );
    }
    if (resourceDecision.shouldBlock) {
      const error = new Error(
        `Provider dispatch blocked by host resource guard: ${resourceDecision.message}`
      ) as Error & { code?: string; resourcePressure?: typeof resourceDecision };
      error.code = 'HOST_RESOURCE_PRESSURE';
      error.resourcePressure = resourceDecision;
      throw error;
    }

    const endFetchAgent = timeStart('safeFetchAgent');
    const agentConfig = request.agentConfig ?? (await this.safeFetchAgent(employeeId));
    endFetchAgent();

    const agentProvider = agentConfig?.providerSettings?.chatProvider as
      | ProviderIdentifier
      | undefined;

    if (agentProvider && agentProvider !== request.provider) {
      console.log(
        `🔄 [ChatOrchestratorService] Agent ${employeeId} configured to use provider: ${agentProvider}, but using requested provider: ${request.provider} (CLI/API takes precedence)`
      );
    }

    const cwd = resolveProviderWorkingDirectoryForTest(workingDirectory, sessionPath);

    if (!fsExistsSync(sessionPath)) {
      throw new Error(`Session path does not exist: ${sessionPath}`);
    }

    const endBuildBaseEnv = timeStart('buildBaseEnv');
    let baseEnv = this.buildBaseEnv(sessionPath, sessionId, additionalEnv);
    if (request.provider === 'codex') {
      baseEnv = prepareNativeCodexResumeEnvironment(baseEnv, nativeHistory.scope.nativeModelProvider);
      if (nativeHistory.scope.nativeModelProvider === 'model_connection' && usesCustomerDevelopmentCodexAccount())
        throw new Error('Original native model broker required');
    }
    if (request.provider === 'codex' && usesCustomerDevelopmentCodexAccount()) {
      removeDevelopmentCodexProxyEnvironment(baseEnv);
    } else if (request.provider === 'codex') {
      // Both direct accounts and proxy selections use the admitted native broker.
      // A public API bearer must never authorize provider inference.
      resolveNativeModelConnection(baseEnv);
    }
    if (process.env.AGLIT_DEBUG_CLI === '1') {
      baseEnv.RUST_BACKTRACE = baseEnv.RUST_BACKTRACE || '1';
    }
    endBuildBaseEnv();

    const endGetPaths = timeStart('getNodeExecutable + getAppPath');
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const appPath = PathManager.getAppInstallationPath();
    endGetPaths();

    const endEnsureMCP = timeStart('ensureMCPStandalonePath');
    appendProviderStartupStage(sessionPath, 'ensure_mcp_started');
    const mcpStandalonePath = await this.ensureMCPStandalonePath();
    appendProviderStartupStage(sessionPath, 'ensure_mcp_finished');
    endEnsureMCP();

    try {
      const result = await this.startHostInvocation({
        request,
        agentConfig,
        cwd,
        baseEnv,
        nodeExecutable,
        appPath,
        mcpStandalonePath,
        nativeHistoryScope: nativeHistory.scope,
        nativeHistoryRolloutPath: nativeHistory.scope.nativeExecution ? nativeHistory.binding?.rolloutPath : undefined,
        onHistoryBinding: async (threadId, rolloutPath) => {
          await persistNativeSessionHistory(nativeHistoryStorage, nativeHistory.scope, {
            version: 1, originalDeviceId: nativeHistory.scope.originalDeviceId, employeeId,
            accountNamespace: nativeHistory.scope.accountNamespace,
            originalCodexHome: nativeHistory.scope.originalCodexHome, threadId,
            ...(rolloutPath ? { rolloutPath } : {}),
          });
        },
      });
      appendProviderStartupStage(sessionPath, 'start_invocation_finished', {
        hasPid: typeof result.pid === 'number',
      });
      endTotalTiming();
      return result;
    } catch (error) {
      appendProviderStartupStage(sessionPath, 'start_invocation_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async startHostInvocation(params: {
    request: ProviderInvocationRequest;
    agentConfig: AgentConfig | null | undefined;
    cwd: string;
    baseEnv: NodeJS.ProcessEnv;
    nodeExecutable: string;
    appPath: string;
    mcpStandalonePath: string;
    nativeHistoryScope: Awaited<ReturnType<typeof prepareNativeSessionHistory>>['scope'];
    nativeHistoryRolloutPath?: string;
    onHistoryBinding(threadId: string, rolloutPath?: string): Promise<void>;
  }): Promise<ProviderInvocationHandle> {
    const { request, cwd, baseEnv, nodeExecutable, appPath, mcpStandalonePath, agentConfig } =
      params;
    const customToolsEnabled = areCustomToolsEnabled();
    const effectiveAgentConfig = customToolsEnabled
      ? agentConfig
      : this.withCustomToolsDisabled(agentConfig);

    const { provider, employeeId, sessionId, sessionPath, prompt } = request;
    const rawRequestedModel =
      typeof request.model === 'string' && request.model.trim().length > 0
        ? request.model.trim()
        : null;
    // The router has already pinned the execution model. Discovery must not
    // become a second availability gate immediately before launching Codex.
    const pinnedCodexModel = provider === 'codex' && rawRequestedModel &&
      !isProviderDefaultModelSelection(rawRequestedModel) &&
      /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(rawRequestedModel);
    const customerCatalog = provider === 'codex' && !pinnedCodexModel
      ? await readCustomerModelCatalog(baseEnv.AGLIT_MODEL_CONNECTION_ID)
      : null;
    const preferredRequestedModel = normalizeRequestedProviderModel(provider, rawRequestedModel);
    const requestedModel = pinnedCodexModel || customerCatalog ? rawRequestedModel : preferredRequestedModel
      ? normalizeRequestedProviderModel(
          provider,
          resolveProviderModelSelection(provider, preferredRequestedModel) ??
            preferredRequestedModel
        )
      : null;
    const adapter = this.getProviderAdapter(provider);

    console.log(
      `🚀 [ChatOrchestratorService] Starting provider invocation for ${sessionId} using ${provider} (host execution)`
    );

    const hostHomeDir = os.homedir();
    const terminateCallbacks: Array<(signal?: NodeJS.Signals) => Promise<void>> = [];

    let effectivePrompt = prompt;

    const sessionConfig = readSessionConfig(sessionPath);
    const sessionContext =
      typeof sessionConfig?.context === 'string' ? sessionConfig.context : null;
    const sessionAutoApproveOverride = getSessionAutoApproveTools(sessionId);
    const autoApproveToolsEnabled =
      sessionAutoApproveOverride === true ||
      sessionConfig?.autoApproveTools === true ||
      baseEnv.AGLIT_AUTO_APPROVE_TOOLS === '1';

    let rawSystemPrompt: string | undefined;

    if (!prompt && effectiveAgentConfig) {
      let memoryText: string | null = null;
      if (effectiveAgentConfig.memoryEnabled !== false) {
        try {
          memoryText = await readAgentMemories(effectiveAgentConfig.id);
        } catch (error) {
          console.warn(
            `⚠️ [ChatOrchestratorService] Failed to load memories for agent ${effectiveAgentConfig.id}:`,
            error
          );
        }
      }

      rawSystemPrompt = buildSystemPromptWithAssets(effectiveAgentConfig, {memories:memoryText});

      const containsSelfAutomation =
        rawSystemPrompt?.includes('aglit-self') ||
        rawSystemPrompt?.includes('electron-automation');
      const versionLabel = effectiveAgentConfig.version ? `v${effectiveAgentConfig.version}` : 'v?';
      console.log(
        `📋 [ChatOrchestratorService] Built system prompt for agent ${effectiveAgentConfig.id} (${versionLabel}) — self-automation hint: ${containsSelfAutomation ? 'present' : 'absent'}`
      );
    }

    rawSystemPrompt = appendSessionContext(rawSystemPrompt, sessionContext);
    if (!customToolsEnabled) {
      if (typeof prompt === 'string' && prompt.length > 0) {
        const basePrompt =
          typeof effectivePrompt === 'string' && effectivePrompt.length > 0
            ? effectivePrompt
            : prompt;
        effectivePrompt = this.appendPromptSection(
          basePrompt,
          CUSTOM_TOOLS_DISABLED_PROMPT_SECTION
        );
      } else {
        rawSystemPrompt = this.appendPromptSection(
          rawSystemPrompt,
          CUSTOM_TOOLS_DISABLED_PROMPT_SECTION
        );
      }
    }

    const allowedToolIds = Array.isArray(effectiveAgentConfig?.toolIds)
      ? effectiveAgentConfig.toolIds
      : undefined;
    const providerGuardrail =
      typeof adapter.getProviderToolGuardrail === 'function'
        ? adapter.getProviderToolGuardrail({
            agentConfig: effectiveAgentConfig,
            allowedToolIds,
            disableTools: request.disableTools ?? false,
          })
        : null;

    if (providerGuardrail && providerGuardrail.trim().length > 0) {
      if (typeof prompt === 'string' && prompt.length > 0) {
        const basePrompt =
          typeof effectivePrompt === 'string' && effectivePrompt.length > 0
            ? effectivePrompt
            : prompt;
        effectivePrompt = this.appendPromptSection(basePrompt, providerGuardrail);
      } else {
        rawSystemPrompt = this.appendPromptSection(rawSystemPrompt, providerGuardrail);
      }
    }

    const baseProviderArgs = request.providerArgs ?? [];
    const normalizedProviderArgs =
      requestedModel && !this.argsContainModel(baseProviderArgs)
        ? [...baseProviderArgs, '--model', requestedModel]
        : baseProviderArgs;

    // Keep execution inside the registry's existing approval/audit boundary.
    // Direct native tools stay disabled until their approval integration is qualified.
    const codexRegistryControlEnabled = true;
    const codexFileWriteEnabled =
      this.hasWritableP1FileAccess(effectiveAgentConfig, request.disableTools === true);
    // Read-only native mode: Codex's own view_image plus a read-guarded shell replace
    // p1_file search. It needs the authority of unrestricted, auto-approved p1_file reads.
    const codexNativeReadEnabled = provider === 'codex' && autoApproveToolsEnabled &&
      process.env.AGLIT_ENABLE_CODEX_NATIVE_READ_TOOLS !== '0' &&
      this.hasToolAccess(effectiveAgentConfig, 'p1_file', request.disableTools === true) &&
      this.hasUnrestrictedNativeToolContext(effectiveAgentConfig, 'p1_file') &&
      resolveCodexNativeReadBinaries() !== null;
    const codexComputerUseEnabled =
      !codexRegistryControlEnabled &&
      process.env.AGLIT_ENABLE_CODEX_CUA !== '0' &&
      autoApproveToolsEnabled &&
      this.hasUnrestrictedNativeControlAccess(effectiveAgentConfig, request.disableTools === true) &&
      this.hasUnrestrictedNativeToolContext(effectiveAgentConfig, 'p1_terminal') &&
      await this.hasNativeControlProfiles(effectiveAgentConfig);
    // Registry wrappers retain the existing approval and original-result stream path.
    baseEnv.AGLIT_CODEX_COMPUTER_USE_ENABLED = codexComputerUseEnabled ? '1' : '0';
    const codexNativeIoEnabled = !codexRegistryControlEnabled && autoApproveToolsEnabled &&
      request.disableTools !== true && ['p1_terminal', 'p1_file'].every(
      id => this.hasToolAccess(effectiveAgentConfig, id, request.disableTools === true) &&
        this.hasUnrestrictedNativeToolContext(effectiveAgentConfig, id));
    // The provider reads image inputs and saves results directly in the session.
    // Require the same unrestricted file authority as those operations.
    baseEnv.AGLIT_CODEX_IMAGE_GENERATION_ENABLED = provider === 'codex' &&
      codexFileWriteEnabled && this.hasUnrestrictedNativeToolContext(effectiveAgentConfig, 'p1_file')
      ? '1' : '0';
    baseEnv.AGLIT_CODEX_NATIVE_IO_ENABLED = codexNativeIoEnabled ? '1' : '0';
    baseEnv.AGLIT_CODEX_NATIVE_LIFECYCLE = '0';
    baseEnv.AGLIT_CODEX_NATIVE_READ_ENABLED = codexNativeReadEnabled ? '1' : '0';
    baseEnv.AGLIT_CODEX_HOOK_GENERATION = provider === 'codex' && request.isSubInvocation !== true && request.retainCodexProcess === true
      ? idleResidentCodexHookGeneration(sessionId, employeeId, path.join(sessionPath, '.codex-home', '.codex')) ?? randomUUID()
      : randomUUID();
    let providerArgs = this.computeProviderArgs(provider, normalizedProviderArgs, {
      codexSandboxMode: codexFileWriteEnabled ? 'workspace-write' : 'read-only',
      codexBypassApprovals: autoApproveToolsEnabled,
      codexComputerUseEnabled,
      codexNativeReadEnabled,
    });
    {
      providerArgs = providerArgs.filter(arg => arg !== '--aglit-enable-native-edit-tools');
      providerArgs = providerArgs.filter(arg => arg !== '--aglit-enable-native-read-tools');
      if (!codexRegistryControlEnabled && codexFileWriteEnabled && process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS !== '0') {
        providerArgs.push('--aglit-enable-native-edit-tools');
      }
      if (codexNativeReadEnabled) providerArgs.push('--aglit-enable-native-read-tools');
    }


    const endWritePromptDebug = timeStart('writePromptDebugEntry');
    this.writePromptDebugEntry(sessionPath, {
      timestamp: new Date().toISOString(),
      provider,
      employeeId,
      sessionId,
      mode: prompt ? 'one-shot' : 'interactive',
      prompt: effectivePrompt,
      systemPrefill: null,
    });
    endWritePromptDebug();

    // If disableTools is requested, inject provider-specific args to disable tools
    // This allows simple analysis tasks to get text responses without tool calls
    let finalProviderArgs = providerArgs;
    if (request.disableTools) {
      finalProviderArgs = [...providerArgs];
      finalProviderArgs = finalProviderArgs.filter(arg => arg !== '--aglit-disable-tools');
      finalProviderArgs.push('--aglit-disable-tools');
    }

    const endSanitizeArgs = timeStart(`adapter.sanitizeArgs (${provider})`);
    // Keep user text out of command arguments; app-server receives native turn input.
    const useStdinForPrompt =
      typeof prompt === 'string' &&
      prompt.length > 0;
    let sanitized = adapter.sanitizeArgs(finalProviderArgs, prompt, {
      codexNativeIoEnabled,
      codexComputerUseEnabled,
      normalizeCodexModel: model => normalizeCodexCompatibleModel(provider, model, customerCatalog),
      reasoningEffort: request.additionalEnv?.AGLIT_REASONING_EFFORT,
      autoCompactTokens: readSessionConfig(sessionPath)?.providerSettings?.autoCompactTokens,
      useStdinForPrompt,
      codexResumeSessionId: request.codexResumeSessionId,
    });
    endSanitizeArgs();

    // Handle image attachment if provided
    if (request.imageAttachment) {
      const endAttachImage = timeStart('adapter.attachImage');
      sanitized = adapter.attachImage(
        request.imageAttachment.path,
        request.imageAttachment.mimeType,
        sanitized
      );
      endAttachImage();
    }

    const endGetCommandSpec = timeStart(`adapter.getCommandSpec (${provider})`);
    const commandSpec = await adapter.getCommandSpec(nodeExecutable, sanitized);
    endGetCommandSpec();
    const { commandExecutable, commandArgs } = commandSpec;
    const nativeInput = commandSpec.codexNativeInput;
    if (!nativeInput) throw new Error('Codex app-server input is required');

    const invocationEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
    };
    delete invocationEnv.AGLIT_USE_PUBLIC_MODEL_PROXY;

    const appNodeModules = path.join(appPath, 'node_modules');
    if (!invocationEnv.NODE_PATH && fsExistsSync(appNodeModules)) {
      invocationEnv.NODE_PATH = appNodeModules;
    }


    if (requestedModel) {
      invocationEnv.AGLIT_MODEL = requestedModel;
      {
invocationEnv.OPENAI_MODEL = requestedModel;
}
    }

    const displayCommand = `${commandExecutable} ${this.stringifyArgs(commandArgs)}`;
    const hostEnv: NodeJS.ProcessEnv = {
      ...invocationEnv,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_PATH_HOST: sessionPath,
      PWD: cwd,
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
    };
    delete hostEnv.AGLIT_USE_PUBLIC_MODEL_PROXY;

    const nodeBinaryDir = path.dirname(nodeExecutable);
    if (nodeBinaryDir && nodeBinaryDir.length > 0) {
      const existingPathEntries = (hostEnv.PATH || '').split(path.delimiter).filter(Boolean);
      if (!existingPathEntries.includes(nodeBinaryDir)) {
        hostEnv.PATH = [nodeBinaryDir, ...existingPathEntries].filter(Boolean).join(path.delimiter);
      }
    }

    const endBuildEnv = timeStart(`adapter.buildEnvironment (${provider})`);
    const providerEnv = adapter.buildEnvironment({
      sessionPath,
      sessionId,
      employeeId,
      workingDirectory: cwd,
    });
    // Provider subprocesses and their MCP stdio bridges know exactly one localhost address.
    // Generation ports are private supervisor implementation details and must never be written
    // into provider config or inherited by a long-running native session.
    // Supervised generations use their stable owner endpoint, never a candidate port.
    // Unsupervised bundled Windows hosts and dev APIs own their local tool endpoint.
    const stableSupervisorPort =
      process.env.AGLIT_SUPERVISED_GENERATION === '1'
        ? process.env.AGLIT_RUNTIME_SUPERVISOR_PORT?.trim()
        : process.env.SERVER_PORT?.trim() ||
          process.env.PORT?.trim() ||
          (PathManager.isDevMode() ? '49217' : '49117');
    if (!stableSupervisorPort) {
      throw new Error('Supervised provider invocation requires its stable owner port');
    }
    providerEnv.NODE_ENV = PathManager.isDevMode() ? 'development' : 'production';
    providerEnv.AGLIT_USER_DATA_PATH = PathManager.getUserDataPath();
    providerEnv.AGLIT_RUNTIME_SUPERVISOR_PORT = stableSupervisorPort;
    providerEnv.SERVER_PORT = stableSupervisorPort;
    providerEnv.AGLIT_SDK_TRANSPORT = 'http';
    providerEnv.AGLIT_SDK_BYPASS_XPC = '1';
    providerEnv.AGLIT_SDK_ALLOW_SOCKET_FALLBACK = '0';
    providerEnv.AGLIT_SDK_HTTP_BASE_URL = `http://${getInternalServerHost()}:${stableSupervisorPort}`;
    Object.assign(hostEnv, providerEnv);

    endBuildEnv();

    let codexHomeOverride: { homeDir: string; codexDir: string; codexConfigDir: string } | null =
      null;
    let shareCodexHistoryIndex = false;
    const guestPool = provider === 'codex' && process.env.AGLIT_LOCAL_GUEST === '1' &&
      baseEnv.AGLIT_MODEL_CONNECTION_ID === 'local:aglit-account-pool';
    const historyProvider = guestPool ? 'model_connection' : params.nativeHistoryScope.nativeModelProvider;
    if (provider === 'codex') {
      codexHomeOverride = this.prepareCodexSessionHome(sessionPath, hostHomeDir, employeeId, sessionId);
      const historyIndexHome = await prepareNativeHistoryExecutionHome(params.nativeHistoryScope, codexHomeOverride.codexDir);
      hostEnv.ORIG_HOME = hostHomeDir;
      hostEnv.HOME = hostHomeDir;
      hostEnv.CODEX_HOME = codexHomeOverride.codexDir;
      hostEnv.AGLIT_CODEX_HISTORY_HOME = params.nativeHistoryScope.originalCodexHome;
      // Native Codex indexes these original rollouts for the desktop app. Its
      // settings and Aglit's per-chat tools continue to have separate owners.
      const sqliteHome = historyIndexHome ?? codexHomeOverride.codexDir;
      hostEnv.CODEX_SQLITE_HOME = process.platform === 'win32'
        && path.win32.join(sqliteHome, 'thread_history_1.sqlite-journal').length >= 260
        ? PathManager.getShortPath(sqliteHome)
        : sqliteHome;
      shareCodexHistoryIndex = Boolean(historyIndexHome) && !params.nativeHistoryScope.nativeExecution && !guestPool;
      if (guestPool) {
        if (usesCustomerDevelopmentCodexAccount() || baseEnv.AGLIT_NATIVE_CODEX_OAUTH === '1')
          throw new Error('Guest pool requires the authenticated model connection');
        const broker = new URL(resolveNativeModelConnection(baseEnv).baseUrl);
        broker.pathname = '/v1';
        baseEnv.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = broker.href;
      }
      if ((shareCodexHistoryIndex || historyProvider === 'openai') && !usesCustomerDevelopmentCodexAccount() && baseEnv.AGLIT_NATIVE_CODEX_OAUTH !== '1') {
        const brokerUrl = new URL(baseEnv.AGLIT_LOCAL_MODEL_PROXY_BASE_URL || '');
        if (brokerUrl.protocol !== 'http:' || brokerUrl.hostname !== '127.0.0.1' || !baseEnv.AGLIT_PROXY_DUMMY_TOKEN)
          throw new Error('Original local model broker required for native history');
        const connectionId = baseEnv.AGLIT_MODEL_CONNECTION_ID;
        if ((connectionId && !/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId)) || (!connectionId && !shareCodexHistoryIndex))
          throw new Error('Selected model connection required for native history');
        brokerUrl.pathname = connectionId ? '/connections/' + encodeURIComponent(connectionId) + '/v1' : '/v1';
        hostEnv.OPENAI_BASE_URL = brokerUrl.href;
      }
      hostEnv.CODEX_HOME_DIR = codexHomeOverride.codexDir;
      hostEnv.CODEX_CONFIG_DIR = codexHomeOverride.codexConfigDir;
      hostEnv.CODEX_XDG_CONFIG_DIR = codexHomeOverride.codexConfigDir;
      hostEnv.XDG_CONFIG_HOME = path.dirname(codexHomeOverride.codexConfigDir);
    }



    hostEnv.CI = hostEnv.CI || '1';
    hostEnv.CLAUDE_DISABLE_TUI = '1';

    const endPrepareSession = timeStart(`adapter.prepareSession (${provider})`);
    appendProviderStartupStage(sessionPath, 'prepare_session_started', { provider });
    const preparationTiming: Record<string, number> = {};
    await adapter.prepareSession(employeeId, sessionId, sessionPath, cwd, {
      env: baseEnv,
      recordTiming: (stage, elapsedMs) => { preparationTiming[stage] = elapsedMs; },
    });
    appendProviderStartupStage(sessionPath, 'prepare_session_finished', { provider, ...preparationTiming });
    endPrepareSession();

    const configEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(providerEnv)) {
      if (typeof value === 'string') {
        configEnv[key] = value;
      }
    }
    for (const key of [
      'AGLIT_PUBLIC_MODEL_PROXY_BASE_URL',
      'AGLIT_PUBLIC_API_ACCESS_TOKEN',
      'AGLIT_PROXY_DUMMY_TOKEN',
      'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
      'AGLIT_MODEL_CONNECTION_ID',
      'AGLIT_NATIVE_CODEX_OAUTH',
      'AGLIT_NATIVE_CODEX_MODEL',
      'AGLIT_PREFER_LOCAL_MODEL_PROXY',
      'AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER',
    ]) {
      const value = baseEnv[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        configEnv[key] = value;
      }
    }
    // A process-global user token may exist for the desktop shell, but model-provider auth is
    // invocation-scoped. Keep Codex config and subprocess env aligned: if this launch did not
    // receive the token explicitly, neither may reference it.
    if (!request.additionalEnv?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim()) {
      delete configEnv.AGLIT_PUBLIC_API_ACCESS_TOKEN;
      delete configEnv.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL;
    }

    {
      configEnv.AGLIT_CODEX_NATIVE_IO_ENABLED = baseEnv.AGLIT_CODEX_NATIVE_IO_ENABLED!;
      configEnv.AGLIT_CODEX_NATIVE_LIFECYCLE = baseEnv.AGLIT_CODEX_NATIVE_LIFECYCLE!;
      configEnv.AGLIT_CODEX_HOOK_GENERATION = baseEnv.AGLIT_CODEX_HOOK_GENERATION!;
      configEnv.AGLIT_CODEX_COMPUTER_USE_ENABLED = codexComputerUseEnabled ? '1' : '0';
      configEnv.AGLIT_CODEX_NATIVE_READ_ENABLED = codexNativeReadEnabled ? '1' : '0';
    }
    // Pass agent config to MCP server to skip ~1 second SDK fetch
    // Use file-based approach to avoid Windows ENAMETOOLONG error with large env vars
    if (effectiveAgentConfig) {
      try {
        const minimalConfig = {
          id: effectiveAgentConfig.id,
          displayName: effectiveAgentConfig.name,
          toolIds: effectiveAgentConfig.toolIds,
          toolIdToAgentSpecificToolContext: effectiveAgentConfig.toolIdToAgentSpecificToolContext,
        };
        const configJson = JSON.stringify(minimalConfig);

        // Write config to a temp file instead of passing via env var
        // This avoids Windows' ~32KB command line limit (ENAMETOOLONG)
        const configDir = path.join(os.tmpdir(), 'aglit-agent-configs');
        fs.mkdirSync(configDir, { recursive: true });
        const configFilePath = path.join(configDir, `${sessionId}.json`);
        fs.writeFileSync(configFilePath, configJson, 'utf8');
        configEnv.AGLIT_AGENT_CONFIG_FILE = configFilePath;

        console.log(
          `⏱️ [ChatOrchestratorService:TIMING] AGLIT_AGENT_CONFIG_FILE set (${configJson.length} chars, ${minimalConfig.toolIds?.length ?? 0} tools) -> ${configFilePath}`
        );
      } catch (e) {
        console.warn('⚠️ [ChatOrchestratorService] Failed to write agent config file:', e);
      }
    }
    if (requestedModel) {
      configEnv.AGLIT_MODEL = requestedModel;
      {
configEnv.OPENAI_MODEL = requestedModel;
}
    }
    if (autoApproveToolsEnabled) {
      configEnv.AGLIT_AUTO_APPROVE_TOOLS = '1';
    }

    const configHomeDirs =
      new Set<string>([
            codexHomeOverride?.homeDir ||
              (typeof hostEnv.HOME === 'string' && hostEnv.HOME.trim().length > 0
                ? hostEnv.HOME.trim()
                : hostHomeDir),
          ]);


    const endWriteConfigLoop = timeStart(
      `adapter.writeConfigToHost loop (${provider}, ${configHomeDirs.size} dirs)`
    );
    appendProviderStartupStage(sessionPath, 'write_config_started', {
      provider,
      configHomeCount: configHomeDirs.size,
    });
    // Aglit registers dynamic tools on thread/start. Learning the model from
    // that live thread on turn two must not add a second server to its config.
    const coldConfigWriters: Array<() => void> = [];
    const reuseDynamicTools = !!historyProvider && !guestPool && !params.nativeHistoryScope.nativeExecution &&
      !params.nativeHistoryScope.deviceNative && request.isSubInvocation !== true &&
      request.retainCodexProcess === true && !!codexHomeOverride &&
      this.providerProcessManager.hasResidentDynamicTools(
        codexHomeOverride.codexDir, employeeId, request.codexResumeSessionId
      );
    for (const homeDir of configHomeDirs) {
      if (!homeDir) {
        continue;
      }
      adapter.writeConfigToHost({
        shareCodexHistoryIndex,
        nativeHistoryModelProvider: historyProvider,
        onColdResumeConfig: reuseDynamicTools
          ? restore => { coldConfigWriters.push(restore); }
          : undefined,
        nativeHistoryModelBaseUrl: shareCodexHistoryIndex || historyProvider === 'openai' ? hostEnv.OPENAI_BASE_URL : undefined,
        developerInstructions: request.developerInstructions ?? rawSystemPrompt,
        employeeId,
        sessionId,
        sessionPath,
        mcpStandalonePath,
        appPath,
        hostHomeDir: homeDir,
        env: configEnv,
      });
    }
    // Keep the built-in provider's environment override aligned with its
    // config. Only the authenticated local model broker accepts this path.
    if ((shareCodexHistoryIndex || historyProvider === 'openai') && hostEnv.OPENAI_BASE_URL &&
        !usesCustomerDevelopmentCodexAccount() && baseEnv.AGLIT_NATIVE_CODEX_OAUTH !== '1') {
      const key = poolChatKey(sessionPath, sessionId);
      if (key) {
        const broker = new URL(hostEnv.OPENAI_BASE_URL);
        if (broker.protocol !== 'http:' || broker.hostname !== '127.0.0.1') throw Error('Original local model broker required');
        broker.pathname = '/pool-chats/' + key + broker.pathname;
        hostEnv.OPENAI_BASE_URL = broker.href;
      }
    }
    appendProviderStartupStage(sessionPath, 'write_config_finished', { provider });
    endWriteConfigLoop();

    const debugSpawnPath =
      process.env.AGLIT_DEBUG_CLI === '1' ? path.join(sessionPath, '.spawn-debug.json') : null;
    if (debugSpawnPath) {
      try {
        fs.writeFileSync(
          debugSpawnPath,
          JSON.stringify(
            {
              command: commandExecutable,
              args: commandArgs,
              env: hostEnv,
              cwd,
              generatedAt: new Date().toISOString(),
            },
            null,
            2
          ),
          'utf8'
        );
      } catch (error) {
        console.warn('⚠️ [ChatOrchestratorService] Failed to write spawn debug info:', error);
      }
    }

    const endSpawnInvocation = timeStart(`providerProcessManager.spawnInvocation (${provider})`);
    const providerStartedAt = Date.now();
    appendProviderStartupStage(sessionPath, 'spawn_invocation_started', { provider });
    const visibleSpawn = request.isSubInvocation !== true;
    // Past a few seconds the launch is waiting for this chat's history to be released.
    const slowSpawnNotice = setTimeout(() => {
      if (visibleSpawn) setProviderStartupStatus(sessionId, employeeId, { code: 'waiting_history',
        text: 'Waiting for this chat’s history to be free' });
    }, 5000);
    slowSpawnNotice.unref?.();
    if (commandSpec.codexNativeInput) {
      commandSpec.codexNativeInput.developerInstructions = request.developerInstructions ?? '';
      commandSpec.codexNativeInput.clientUserMessageId = request.clientUserMessageId;
      commandSpec.codexNativeInput.resumeRolloutPath = params.nativeHistoryRolloutPath;
      commandSpec.codexNativeInput.nativeModelProvider = historyProvider ?? (shareCodexHistoryIndex ? 'openai' : undefined);
      commandSpec.codexNativeInput.deviceNativeExecution = params.nativeHistoryScope.nativeExecution === true;
      appendProviderStartupStage(sessionPath, 'native_resume_prepared', {
        hasOriginalRollout: Boolean(nativeInput.resumeRolloutPath),
        deviceNativeExecution: params.nativeHistoryScope.nativeExecution === true,
        retainCodexProcess: request.retainCodexProcess === true,
      });
      // The request handler admits installed Desktop Voice preparation explicitly.
      // Its trusted retention decision must survive the transport boundary.
      if (request.isSubInvocation !== true && request.retainCodexProcess === true) {
        commandSpec.codexNativeInput.ambientContext = request.codexAmbientContext;
        commandSpec.codexNativeInput.coldDeveloperInstructions = request.codexColdDeveloperInstructions ?? request.developerInstructions ?? '';
      }
      container.resolve(PendingUserMessageService).setNativeUserInput(sessionId, true);
    }
    const handle: ProviderInvocationHandle = await this.providerProcessManager.spawnInvocation({
      provider,
      restoreColdResumeConfig: coldConfigWriters.length
        ? () => { for (const write of coldConfigWriters) write(); }
        : undefined,
      command: commandExecutable,
      args: commandArgs,
      env: hostEnv,
      cwd,
      displayCommand,
      codexNative: {
        processDirectory: request.windowsSyncedProject ? sessionPath : undefined,
        onProtocolTiming: (stage, elapsedMs, detail) => {
          // What the model provider said, without account identifiers.
          const said = (detail ?? '').replace(/\b(?:org|acct|user|proj|key|sk)[-_][A-Za-z0-9_-]{6,}/g, '[id]')
            .replace(/[^\s@]+@[^\s@]+/g, '[address]').replace(/\s+/g, ' ').trim().slice(0, 160);
          // Launch waits, thread resume and the first model reply are recorded on every
          // computer: a slow start hides in one of them. Voice stages stay development-only.
          if ([
            'runtime-tools', 'native-guard', 'resident-fingerprint', 'resident-miss',
            'previous-process-close', 'history-home-reserve', 'resident-reattach',
            'native-auth-mode', 'resident-end',
            'native-child-binding', 'initialize', 'thread/start', 'thread/resume', 'thread-ready',
            'account/login/start', 'hooks/list', 'config/batchWrite', 'config/value/write', 'plugin/install',
            'native-history-binding', 'connector-catalogue',
            'turn-submit', 'turn/start', 'turn-started', 'turn-first-model-text', 'model-retry',
          ].includes(stage) || process.env.NODE_ENV === 'development' && [
            'voice-start-submit', 'voice-start-ack', 'voice-sdp-answer',
          ].includes(stage)) {
            appendProviderStartupStage(sessionPath, stage, { elapsedMs, ...(said ? { detail: said } : {}) });
          }
          if (!visibleSpawn) return;
          if (stage === 'turn-started') setProviderStartupStatus(sessionId, employeeId, { code: 'waiting_model', text: 'Waiting for the model’s first reply…' });
          else if (stage === 'model-retry') setProviderStartupStatus(sessionId, employeeId, { code: 'model_retry',
            text: said ? `The model provider answered: ${said} Retrying…` : 'Model unavailable, retrying…' });
          else if (stage === 'turn-first-model-text') setProviderStartupStatus(sessionId, employeeId, null);
        },
        onHistoryBinding: params.onHistoryBinding,
              sessionId,
              employeeId,
              taskRunIdentity: request.taskRunIdentity,
              resident: !params.nativeHistoryScope.nativeExecution && request.isSubInvocation !== true && request.retainCodexProcess === true,
              canCloseResident: async () => {
                const entry = Array.from(activeProviderInvocations.values()).find(value =>
                  value.sessionId === sessionId && value.employeeId === employeeId && value.pid === handle.pid);
                return Boolean(entry && entry.status === 'stopped' && entry.awaitingUserMessage === true &&
                  !entry.pausedByUser && !entry.hasPendingApproval && (activeToolCounts.get(sessionId) ?? 0) === 0 &&
                  !hasBlockingNativeApproval(sessionId));
              },
              assertResidentTurnAuthorized: async () => {
                const entry = Array.from(activeProviderInvocations.values()).find(value =>
                  value.sessionId === sessionId && value.employeeId === employeeId && value.pid === handle.pid);
                if (!entry || entry.status !== 'active' || entry.pausedByUser || entry.awaitingUserMessage || entry.hasPendingApproval ||
                    wasSessionUserCancelled(sessionId) || isSessionProviderExplicitlyReleased(sessionId))
                  throw new Error('Fresh registered native turn authority required');
                const runId = request.taskRunId;
                const run = runId ? await container.resolve(DurableTaskRuntimeStore).get(runId) : null;
                // The task lookup yields. Recheck the same registered owner and
                // current dispatch scope immediately before granting submission.
                const currentEntry = Array.from(activeProviderInvocations.values()).find(value =>
                  value.sessionId === sessionId && value.employeeId === employeeId && value.pid === handle.pid);
                const currentConfig = readSessionConfig(sessionPath);
                if (!currentEntry || currentEntry !== entry || currentEntry.status !== 'active' || currentEntry.pausedByUser ||
                    currentEntry.awaitingUserMessage || currentEntry.hasPendingApproval ||
                    wasSessionUserCancelled(sessionId) || isSessionProviderExplicitlyReleased(sessionId) ||
                    hasBlockingNativeApproval(sessionId) || currentConfig?.pausedByUser === true)
                  throw new Error('Fresh registered native turn authority required');
                if (runId && (!run || run.sessionId !== sessionId ||
                    run.state !== 'running' || run.providerPid !== handle.pid ||
                    run.leaseExpiresAt !== null && run.leaseExpiresAt <= Date.now()))
                  throw new Error('Current native task owner required before turn submission');
              },
              input: {
                ...nativeInput,
                turnModel: {
                  model: requestedModel ?? undefined,
                  effort: resolveCodexDefaultSettings({
                    AGLIT_CODEX_REASONING_EFFORT: request.additionalEnv?.AGLIT_REASONING_EFFORT ?? process.env.AGLIT_CODEX_REASONING_EFFORT,
                  }).reasoningEffort,
                },
              },
              mailbox: container.resolve(PendingUserMessageService),
              onTurnCompleted: async () => {
                setProviderStartupStatus(sessionId, employeeId, null);
                clearCodexTurnFailure(sessionPath);
                const { getFollowUpDispatcher } = await import('./follow-up-dispatch-runtime');
                await queuePendingTodoFollowUp({ employeeId, sessionId, sessionPath,
                  mailbox: container.resolve(PendingUserMessageService),
                  dispatcher: getFollowUpDispatcher(),
                  readTaskContext: () => readReminderTaskContext(sessionId),
                  escalate: input => escalateStalledTaskTodos(employeeId, sessionId, input),
                  canContinue: async () => {
                    const { PausedToolService } = await import('../../runtime/desktop-approvals');
                    // Re-read stop/pause state after asynchronous inspection, immediately before queueing.
                    const config = readSessionConfig(sessionPath);
                    const entry = Array.from(activeProviderInvocations.values()).find(value =>
                      value.employeeId === employeeId && value.sessionId === sessionId && value.pid === handle.pid);
                    // Inspect approvals directly before queueing a new native input turn.
                    const pendingApproval = container.resolve(PausedToolService).hasBlockingApprovalForTurn(sessionId);
                    return canQueuePendingTodoFollowUp({
                      userStopped: wasSessionUserCancelled(sessionId) ||
                        isSessionPersistentlyTerminal(sessionId, employeeId, sessionPath),
                      released: entry?.status !== 'active' || isSessionProviderExplicitlyReleased(sessionId),
                      paused: config?.pausedByUser === true || entry?.pausedByUser === true,
                      awaitingInput: entry?.awaitingUserMessage === true ||
                        wasSessionClarificationRequested(sessionId),
                      pendingApproval: pendingApproval || entry?.hasPendingApproval === true,
                      pendingTool: (activeToolCounts.get(sessionId) ?? 0) > 0,
                      subInvocation: request.isSubInvocation === true || entry?.prewarm === true,
                    });
                  },
                  emit: event => emitEventToSession(sessionId, event),
                });
              },
      },
      cleanupFn: async () => {},
      terminateFn: async (signal?: NodeJS.Signals) => {
        for (const terminateCallback of terminateCallbacks) {
          await terminateCallback(signal);
        }
      },
    }).finally(() => clearTimeout(slowSpawnNotice));
    if (visibleSpawn) setProviderStartupStatus(sessionId, employeeId, { code: 'starting', text: 'Starting the assistant…' });
    appendProviderStartupStage(sessionPath, 'spawn_invocation_finished', {
      provider,
      hasPid: typeof handle.pid === 'number',
    });
    endSpawnInvocation();

    let nativeTurnCompletedAt: number | null = null;
    const describeExit = (code: number | null, signal: NodeJS.Signals | null) =>
      signal === 'SIGKILL' && this.providerProcessManager.requestedUpdateStop(handle.pid)
        ? DESKTOP_UPDATE_INTERRUPTION
        : signal ? `Terminated by signal: ${signal}` : code === null ? 'Exited without a status' : `Exited with code: ${code}`;
    // After the failed owner is released: retry transient model failures with backoff,
    // otherwise send the rate-limited pending-todo hint. Never for sub-invocations.
    const recoverAfterFailedTurn = (unexpectedExit?: { since: number; reason: string }) => {
      if (request.isSubInvocation === true ||
          !container.resolve(PendingUserMessageService).usesNativeUserInput(sessionId)) return;
      if (Array.from(activeProviderInvocations.values()).some(entry =>
        entry.sessionId === sessionId && entry.pid !== handle.pid && entry.status === 'active')) return;
      try {
        recoverFailedTurn({ employeeId, sessionId, sessionPath,
          unexpectedExit,
          mailbox: container.resolve(PendingUserMessageService),
          dispatcher: async () => (await import('./follow-up-dispatch-runtime')).getFollowUpDispatcher(),
          readTaskContext: () => readReminderTaskContext(sessionId),
          escalate: input => escalateStalledTaskTodos(employeeId, sessionId, input),
          emit: event => emitEventToSession(sessionId, event),
          canContinue: () => canRecoverFailedTurn(employeeId, sessionId, sessionPath),
        });
      } catch (error) {
        console.warn(`[ChatOrchestratorService] Failed-turn recovery skipped for ${sessionId}:`, error);
      }
    };
    const handleProviderCompletion = async (code: number | null, signal: NodeJS.Signals | null, turnCompletion = false) => {
      // Sub-invocations (e.g., image analysis using a different provider) should NOT
      // emit session_stop or affect session lifecycle. They share the same sessionId
      // as the main invocation but are independent short-lived processes.
      if (request.isSubInvocation) {
        return;
      }

      if (isAglitProviderFailoverInProgress(sessionId)) {
        const failoverExitEntry = Array.from(activeProviderInvocations.entries()).find(
          ([, entry]) => entry.sessionId === sessionId && entry.pid === handle.pid
        );
        if (failoverExitEntry) {
          failoverExitEntry[1].suppressStopEvent = true;
          unregisterProviderInvocation(failoverExitEntry[0]);
        }
        return;
      }

      const exitEntry = Array.from(activeProviderInvocations.entries()).find(
        ([, entry]) => entry.sessionId === sessionId && entry.pid === handle.pid
      );
      const hasReplacementInvocation =
        handle.pid !== undefined &&
        Array.from(activeProviderInvocations.entries()).some(([streamId, entry]) => {
          if (entry.sessionId !== sessionId) {
            return false;
          }
          if (exitEntry && streamId === exitEntry[0]) {
            return false;
          }
          if (!entry.pid) {
            return false;
          }
          return entry.pid !== handle.pid;
        });
      if (hasReplacementInvocation) {
        if (exitEntry) {
          unregisterProviderInvocation(exitEntry[0]);
        }
        return;
      }
      // A resident native Codex process stays alive after its turn completes and remains the
      // process manager's owner for this chat. Its registry entry must stay as the idle resident
      // (stopped, awaiting a message) rather than be unregistered; otherwise canCloseResident finds
      // no entry, every later turn fails with "Original native owner retains active work" and the
      // chat retries forever. A durable-wait self-pause takes both branches below (EFTO-406).
      const retainIdleResident = (streamId: string, entry: NonNullable<typeof exitEntry>[1]) => {
        entry.status = 'stopped';
        entry.awaitingUserMessage = true;
        entry.suppressStopEvent = false;
        entry.pausedByUser = false;
        entry.pauseReason = undefined;
        entry.pausedAt = undefined;
        entry.lastActivity = Date.now();
        persistActiveInvocationRecord(streamId, entry);
        clearPauseTimeout(sessionId);
      };
      if (exitEntry?.[1]?.suppressStopEvent) {
        const [streamId, entry] = exitEntry;
        if (turnCompletion) {
          retainIdleResident(streamId, entry);
          return;
        }
        const released = entry.status === 'releasing' || entry.status === 'released';
        if (released) entry.status = 'released';
        entry.suppressStopEvent = false;
        entry.pausedByUser = false;
        entry.pauseReason = undefined;
        entry.pausedAt = undefined;
        persistActiveInvocationRecord(streamId, entry);
        clearPauseTimeout(sessionId);
        // Cleanly unregister without emitting session_stop.
        unregisterProviderInvocation(streamId, { persist: !released });
        return;
      }

      // The handoff may have run in a newer generation. Its durable paused row
      // outranks this owner's stale in-memory finalization flags and retry policy.
      const exitSessionConfig = readSessionConfig(sessionPath);
      const taskRunId =
        typeof exitSessionConfig?.taskRunId === 'string' ? exitSessionConfig.taskRunId : null;
      const durableRun = taskRunId
        ? await container.resolve(DurableTaskRuntimeStore).get(taskRunId)
        : null;
      if (durableRun?.sessionId === sessionId && durableRun.state === 'paused') {
        if (exitEntry) {
          if (turnCompletion) {
            retainIdleResident(exitEntry[0], exitEntry[1]);
            return;
          }
          exitEntry[1].status = 'released';
          persistActiveInvocationRecord(exitEntry[0], exitEntry[1]);
          unregisterProviderInvocation(exitEntry[0], { persist: false });
        }
        return;
      }

      const hasStructuredTerminalCompletion = hasStructuredCodexTerminalCompletion(
        sessionId,
        sessionPath
      );
      if (hasStructuredTerminalCompletion) {
        markSessionAsFinalized(sessionId);
      }
      const isFinalized = hasStructuredTerminalCompletion;
      const clarificationRequested = wasSessionClarificationRequested(sessionId);
      // Provider prose is never an audited handoff, even after every todo is resolved.
      // Only a completed respond_to_user or an explicit clarification can close the run.
      const hasQueuedFollowUps = container.resolve(PendingUserMessageService).hasPending(sessionId);
      if (hasQueuedFollowUps) {
        // A queued authored message keeps this conversation open for its next native turn.
        finalizedSessions.delete(sessionId);
        naturallyYieldedSessions.delete(sessionId);
        clearClarificationFlag(sessionId);
      }
      const hasSafeHandoff = !hasQueuedFollowUps && (isFinalized || clarificationRequested);
      const terminalReason = readSessionTerminalReason(sessionId, employeeId, sessionPath);
      const userCancelled =
        wasSessionUserCancelled(sessionId) ||
        terminalReason === 'stopped' ||
        terminalReason === 'cancelled';
      const hasProviderQuotaFailure = hasRecentCodexQuotaFailure(sessionId, sessionPath);
      const hasProviderAuthFailure = hasRecentCodexAuthFailure(sessionId, sessionPath);

      // Publish the terminal event before unregistering the live stream.
      const doUnregister = () => {
        for (const [streamId, entry] of activeProviderInvocations.entries()) {
          if (entry.sessionId === sessionId || (handle.pid && entry.pid === handle.pid)) {
            if (turnCompletion) {
              entry.status = 'stopped'; entry.awaitingUserMessage = true; entry.lastActivity = Date.now();
              persistActiveInvocationRecord(streamId, entry);
            } else unregisterProviderInvocation(streamId);
          }
        }
      };

      if (hasProviderQuotaFailure) {
        console.warn(
          `⚠️ [ChatOrchestratorService] Session ${sessionId} hit provider quota/rate limits; not restarting recovery until the cooldown elapses`
        );
        emitEventToSession(sessionId, {
          type: 'session_stop',
          success: false,
          reason: 'Provider quota or rate limit reached',
          providerEventType: 'provider_quota_exceeded',
          sessionId,
          employeeId,
        });
        doUnregister();
        return;
      }

      if (hasProviderAuthFailure) {
        console.warn(
          `⚠️ [ChatOrchestratorService] Session ${sessionId} hit expired Codex authentication; not restarting until auth is repaired`
        );
        emitEventToSession(sessionId, {
          type: 'session_stop',
          success: false,
          reason: 'Codex authentication expired. Sign in again before continuing this task.',
          providerEventType: 'provider_auth_expired',
          sessionId,
          employeeId,
        });
        doUnregister();
        return;
      }

      const success = hasSafeHandoff || ((turnCompletion || code === 0) && signal === null && !userCancelled);
      if (success && !hasSafeHandoff) {
        // A native yield closes this invocation, not the owning Aglit task.
        await persistSessionTerminalState(sessionId, 'completed', { employeeId });
      }
      emitEventToSession(sessionId, {
        type: 'session_stop',
        success,
        sessionId,
        employeeId,
        exitCode: code,
        signal,
        reason: hasSafeHandoff ? undefined : userCancelled ? 'Cancelled by user' :
          success ? 'Provider turn ended' : describeExit(code, signal),
      });
      if (!hasSafeHandoff) clearFinalizationState(sessionId);
      doUnregister();
      if (!success && !userCancelled) {
        recoverAfterFailedTurn(turnCompletion ? undefined : { since: providerStartedAt, reason: describeExit(code, signal) });
      }
    };

    handle.onTurnCompleted?.(() => {
      // The native turn channel settles once, after the mailbox and tool
      // work drain. The process manager separately checks readiness for reuse.
      nativeTurnCompletedAt = Date.now();
      const entry = Array.from(activeProviderInvocations.entries()).find(([, value]) =>
        value.sessionId === sessionId && value.employeeId === employeeId && value.pid === handle.pid);
      if (entry) {
        entry[1].status = 'stopped'; entry[1].awaitingUserMessage = true; entry[1].lastActivity = Date.now();
        persistActiveInvocationRecord(entry[0], entry[1]);
      }
      return handleProviderCompletion(null, null, true).then(() => {
        if (entry && entry[1].provider === 'codex' && entry[1].status === 'stopped' &&
            activeProviderInvocations.get(entry[0]) === entry[1] && entry[1].awaitingUserMessage) {
          // A retained process has no unregister event. Give the normal dispatcher
          // the same opportunity to reconcile its mailbox before waking task recovery.
          // Don't await a new turn from inside the previous turn's completion.
          void import('./follow-up-dispatch-runtime')
            .then(({ reconcilePendingFollowUps }) => reconcilePendingFollowUps(sessionId))
            .then(() => notifyActiveSessionsChanged('session-end', sessionId))
            .catch(error => console.warn('[FollowUpDispatcher] Idle reconciliation failed', error));
        }
      });
    });
    handle.onExit((code, signal) => {
      if (nativeTurnCompletedAt !== null) {
        // A real later exit retires only the original dead native owner, without
        // reporting a second task completion or a fabricated process exit.
        let interruptedTurn = false;
        for (const [streamId, entry] of activeProviderInvocations.entries()) {
          if (entry.pid !== handle.pid || entry.sessionId !== sessionId) continue;
          interruptedTurn ||= entry.status === 'active' && !entry.awaitingUserMessage &&
            !entry.pausedByUser && !entry.suppressStopEvent;
          unregisterProviderInvocation(streamId);
        }
        // A resident owner's later turn can fail after an earlier one completed.
        if (!wasSessionUserCancelled(sessionId)) {
          recoverAfterFailedTurn(interruptedTurn ? {
            since: nativeTurnCompletedAt, reason: describeExit(code, signal),
          } : undefined);
        }
      } else void handleProviderCompletion(code, signal);
    });



    return handle;
  }

  private prepareCodexSessionHome(
    sessionPath: string,
    hostHomeDir: string,
    employeeId: string,
    sessionId: string
  ): { homeDir: string; codexDir: string; codexConfigDir: string } {
    const root = path.join(sessionPath, '.codex-home');
    const codexDir = path.join(root, '.codex');
    const codexConfigDir = path.join(root, '.config', 'codex');

    fs.mkdirSync(codexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(codexConfigDir, { recursive: true, mode: 0o700 });

    const preserveResidentState =
      idleResidentCodexHookGeneration(sessionId, employeeId, codexDir) !== null;
    const sourceCodexDir = path.join(hostHomeDir, '.codex');

    const copyIfExists = (relativePath: string) => {
      const source = path.join(sourceCodexDir, relativePath);
      const target = path.join(codexDir, relativePath);
      if (!fs.existsSync(source)) {
        return;
      }
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.copyFileSync(source, target);
      } catch (error) {
        console.warn(
          `⚠️ [ChatOrchestratorService] Failed to copy Codex credential ${relativePath}:`,
          error
        );
      }
    };

    // Reuse the account through the provider's credential owner. Recopying its
    // refresh token here overwrites session refreshes and races the original home.
    // The Codex adapter owns explicit development-account preparation.
    if (!preserveResidentState) {
      copyIfExists('version.json');
      copyIfExists('installation_id');
      copyIfExists('models_cache.json');
    }
    // Keep Codex native storage across launches.

    return {
      homeDir: root,
      codexDir,
      codexConfigDir,
    };
  }

  private argsContainModel(args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
      const current = args[i];
      if (typeof current !== 'string') {
        continue;
      }
      if (current === '--model' || current === '-m') {
        return true;
      }
      if (current.startsWith('--model=') || current.startsWith('-m=')) {
        return true;
      }
    }
    return false;
  }

  private hasWritableP1FileAccess(
    agentConfig: AgentConfig | null | undefined,
    disableTools: boolean
  ): boolean {
    if (!this.hasToolAccess(agentConfig, 'p1_file', disableTools)) {
      return false;
    }

    const context = (
      agentConfig?.toolIdToAgentSpecificToolContext as Record<string, unknown> | undefined
    )?.p1_file as Record<string, unknown> | undefined;
    const rawAllowedActions = context?.allowedActions;
    if (!Array.isArray(rawAllowedActions) || rawAllowedActions.length === 0) {
      return true;
    }

    const normalizedAllowedActions = rawAllowedActions
      .filter((action): action is string => typeof action === 'string')
      .map(action => action.trim().toLowerCase())
      .filter(action => action.length > 0);
    if (normalizedAllowedActions.length === 0) {
      return true;
    }
    if (normalizedAllowedActions.includes('*')) {
      return true;
    }

    const writableActions = new Set([
      'write',
      'update',
      'patch',
      'delete',
      'create',
      'append',
      'prepend',
      'copy',
      'move',
      'rename',
      'mkdir',
    ]);
    return normalizedAllowedActions.some(action => writableActions.has(action));
  }

  private async hasNativeControlProfiles(agent: AgentConfig | null | undefined): Promise<boolean> {
    const { BrowserProfileService } = await import('../profile/browser-profile-service');
    const { DesktopAppProfileService } = await import('../profile/desktop-app-profile-service');
    const { DEFAULT_BROWSER_PROFILE_IDS, DEFAULT_DESKTOP_APP_PROFILE_IDS } = await import('@aglit-ai/types');
    const security = agent?.securityConfig ?? (agent as any)?.security;
    const [browser, desktop] = await Promise.all([
      container.resolve(BrowserProfileService).getProfile(security?.browserProfileId ?? DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX),
      container.resolve(DesktopAppProfileService).getProfile(security?.desktopAppProfileId ?? DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP),
    ]);
    return Boolean(browser && desktop &&
      !(browser.settings.securitySettings?.allowedOrigins?.length) &&
      !(browser.settings.networkAccessControls?.allowedDomains?.length) &&
      browser.settings.networkAccessControls?.allowAllByDefault !== false &&
      desktop.settings.securitySettings.allowedAppIds.includes('*'));
  }

  private hasUnrestrictedNativeToolContext(agent: AgentConfig | null | undefined, id: string): boolean {
    const context = (agent?.toolIdToAgentSpecificToolContext as Record<string, unknown> | undefined)?.[id];
    if (context == null) return true;
    if (typeof context !== 'object' || Array.isArray(context)) return false;
    return Object.entries(context).every(([key, value]) => key === 'allowedActions' &&
      Array.isArray(value) && value.length === 1 && value[0] === '*');
  }

  private hasUnrestrictedNativeControlAccess(
    agentConfig: AgentConfig | null | undefined,
    disableTools: boolean
  ): boolean {
    const contexts = agentConfig?.toolIdToAgentSpecificToolContext as
      Record<string, unknown> | undefined;
    return [['p1_browser_use', 'p1_browser', 'p1_codex_browser'], ['p1_computer_use', 'p1_desktop', 'p1_codex_computer']].every(([toolId, legacyId, codexLegacyId]) => {
      if (!this.hasToolAccess(agentConfig, toolId, disableTools)) return false;
      return [toolId, legacyId, codexLegacyId].every(id => {
        const context = contexts?.[id];
        if (context == null) return true;
        if (typeof context !== 'object' || Array.isArray(context)) return false;
        // Native execution cannot carry domain, app, action or other tool-specific limits.
        // Only an empty context or explicit unrestricted action set is equivalent.
        const entries = Object.entries(context as Record<string, unknown>);
        return entries.every(([key, value]) => key === 'allowedActions' &&
          Array.isArray(value) && value.length === 1 && value[0] === '*');
      });
    });
  }

  private hasToolAccess(
    agentConfig: AgentConfig | null | undefined,
    toolId: string,
    disableTools: boolean
  ): boolean {
    if (disableTools) {
      return false;
    }
    if (!agentConfig || !Array.isArray(agentConfig.toolIds)) {
      return false;
    }

    const toolIdSet = new Set(agentConfig.toolIds.map(configToolId => String(configToolId)));
    return toolIdSet.has(toolId);
  }

  private withCustomToolsDisabled(
    agentConfig: AgentConfig | null | undefined
  ): AgentConfig | null | undefined {
    if (!agentConfig || !Array.isArray(agentConfig.toolIds)) {
      return agentConfig;
    }

    return {
      ...agentConfig,
      toolIds: agentConfig.toolIds.filter(toolId => !isCustomToolIdentifier(String(toolId))),
    };
  }

  private computeProviderArgs(
    provider: ProviderIdentifier,
    baseArgs: string[],
    options?: {
      codexSandboxMode?: 'read-only' | 'workspace-write';
      codexBypassApprovals?: boolean;
      codexComputerUseEnabled?: boolean;
      codexNativeReadEnabled?: boolean;
    }
  ): string[] {
    const args = [...baseArgs];
    const enforceMcpOnly = options?.codexNativeReadEnabled !== true;

    {
      const ensureConfigOverride = (key: string, value: string) => {
        const directMatch = args.some(arg => arg.startsWith('--config=') || arg.startsWith('-c='));
        if (directMatch) {
          for (const arg of args) {
            if ((arg.startsWith('--config=') || arg.startsWith('-c=')) && arg.includes(`${key}=`)) {
              return;
            }
          }
        }

        for (let i = 0; i < args.length; i++) {
          const current = args[i];
          if (current === '--config' || current === '-c') {
            const next = args[i + 1];
            if (typeof next === 'string' && next.startsWith(`${key}=`)) {
              return;
            }
            i += 1;
          }
        }

        args.push('--config', `${key}=${value}`);
      };

      if (enforceMcpOnly) {
        ensureConfigOverride('experimental_use_exec_command_tool', 'false');
        ensureConfigOverride('tools.command.enabled', 'false');
        ensureConfigOverride('tools.exec.enabled', 'false');
        ensureConfigOverride('tools.bash.enabled', 'false');
        ensureConfigOverride('exec_command.enabled', 'false');
        ensureConfigOverride('shell.enabled', 'false');
        ensureConfigOverride('features.shell_tool', 'false');
        ensureConfigOverride(
          'features.computer_use',
          options?.codexComputerUseEnabled === true ? 'true' : 'false'
        );
        ensureConfigOverride('web_search', '"disabled"');
        ensureConfigOverride('tools_view_image', 'true');
        ensureConfigOverride('shell_environment_policy.inherit', '"none"');
      } else {
        ensureConfigOverride('experimental_use_exec_command_tool', 'true');
        ensureConfigOverride('tools.command.enabled', 'true');
        ensureConfigOverride('tools.exec.enabled', 'true');
        ensureConfigOverride('tools.bash.enabled', 'true');
        ensureConfigOverride('exec_command.enabled', 'true');
        ensureConfigOverride('shell.enabled', 'true');
        ensureConfigOverride('features.shell_tool', 'true');
        ensureConfigOverride('features.hooks', 'true');
        ensureConfigOverride('approval_policy', '"never"');
        ensureConfigOverride('allow_login_shell', 'false');
        ensureConfigOverride('sandbox_workspace_write.network_access', 'false');
      }

      const codexSandboxMode = options?.codexSandboxMode ?? 'read-only';
      ensureConfigOverride('sandbox_mode', `"${codexSandboxMode}"`);
      if (options?.codexBypassApprovals !== false) {
        const bypassFlag = '--dangerously-bypass-approvals-and-sandbox';
        if (!args.includes(bypassFlag)) {
          args.push(bypassFlag);
        }
      }

      return args;
    }

    // Other providers manage their own flags inside their adapters.
    return args;
  }

  private resolveOptionalService<T>(
    token: string,
    ctor?: new (...args: any[]) => T
  ): T | undefined {
    try {
      return container.resolve<T>(token as any);
    } catch {
      if (ctor) {
        try {
          return container.resolve<T>(ctor as any);
        } catch {
          return undefined;
        }
      }
      return undefined;
    }
  }

  /**
   * Stop all live streams (desktop, browser, terminal) for a session.
   * Called when a session is terminated to clean up resources.
   */
  async stopStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
    console.log(
      `🛑 [ChatOrchestratorService] stopStreamsForSession called for agent=${employeeId}, session=${sessionId}`
    );

    let liveStreamController: LiveStreamControllerService | undefined;
    try {
      liveStreamController = container.resolve(LiveStreamControllerService);
    } catch (error) {
      console.warn(
        '⚠️ [ChatOrchestratorService] Unable to resolve LiveStreamControllerService:',
        error
      );
      return;
    }

    const storageManager =
      this.resolveOptionalService<FileStorageManager>('StorageManager') ??
      this.resolveOptionalService<FileStorageManager>('FileStorageManager', FileStorageManager);

    if (!storageManager) {
      console.warn(
        '⚠️ [ChatOrchestratorService] StorageManager unavailable; skipping stream finalization'
      );
      return;
    }

    const desktopService = this.resolveOptionalService<DesktopService>(
      'DesktopService',
      DesktopService
    );

    if (desktopService) {
      try {
        await desktopService.stopDesktopStreamsForSession(employeeId, sessionId);
      } catch {
        // Desktop service may not be available
      }
    }

    const cameraService = this.resolveOptionalService<CameraCaptureService>(
      'CameraCaptureService',
      CameraCaptureService
    );
    if (cameraService) {
      try {
        await cameraService.stopStreamsForSession(employeeId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [ChatOrchestratorService] Failed to stop camera streams for session ${sessionId}:`,
          error
        );
      }
    }

    // Clear the streaming interceptor's active keys so streams can restart after session restart
    try {
      const streamingInterceptor = container.resolve(ToolExecutionStreamingInterceptor);
      await streamingInterceptor.stopStreamingForSession(sessionId);
    } catch {
      // Streaming interceptor may not be available
    }

    try {
      await liveStreamController.finalizeSessionBeforeCancel({
        sessionId,
        employeeId,
        desktopService,
        desktopCapturerService: this.resolveOptionalService<WindowRecordingService>(
          'WindowRecordingService',
          WindowRecordingService
        ),
        terminalService: this.resolveOptionalService<TerminalService>(
          'TerminalService',
          TerminalService
        ),
        storageManager,
      });
    } catch (error) {
      console.warn(
        `⚠️ [ChatOrchestratorService] Failed to finalize live streams for session ${sessionId}:`,
        error
      );
    }
  }

  private async safeFetchAgent(employeeId: string): Promise<AgentConfig | null> {
    try {
      return await this.employeeManagementService.getAgent(employeeId);
    } catch (error) {
      console.warn('⚠️ [ChatOrchestratorService] Failed to fetch agent config:', error);
      return null;
    }
  }

  private writePromptDebugEntry(
    sessionPath: string,
    entry: {
      timestamp: string;
      provider: ProviderIdentifier;
      employeeId: string;
      sessionId: string;
      mode: 'one-shot' | 'interactive';
      prompt?: string | null;
      systemPrefill?: string | null;
    }
  ): void {
    if (process.env.AGLIT_PROMPT_DEBUG_LOGS !== '1') {
      return;
    }
    try {
      const logPath = path.join(sessionPath, 'prompt-debug.jsonl');
      const payload = JSON.stringify(entry);
      fs.appendFileSync(logPath, `${payload}\n`, 'utf8');
    } catch (error) {
      console.warn('⚠️ [ChatOrchestratorService] Failed to write prompt debug entry:', error);
    }
  }

  private appendPromptSection(
    base: string | null | undefined,
    addition: string | null | undefined
  ): string {
    const trimmedAddition = addition?.trim();
    if (!trimmedAddition) {
      return typeof base === 'string' ? base : '';
    }

    if (!base || base.trim().length === 0) {
      return trimmedAddition;
    }

    return `${base}\n\n${trimmedAddition}`;
  }

  private buildBaseEnv(
    sessionPath: string,
    sessionId: string,
    additionalEnv?: Record<string, string>
  ): NodeJS.ProcessEnv {
    const base: Record<string, string> = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_AI_PATH: PathManager.getAppInstallationPath(),
      AGLIT_CLI_EMBEDDED: '1',
      IS_AGLIT_DESKTOP_APP_SESSION: 'true',
      PYTHONUNBUFFERED: '1',
      NODE_NO_READLINE: '1',
    };
    // Workflow context is invocation-scoped. Never inherit a task's temporary process-global
    // value into an unrelated or concurrently launched provider.
    delete base.AGLIT_WORKFLOW_CONTEXT;
    const logDir = PathManager.getDesktopLogDirectory();
    if (logDir) {
      base.AGLIT_DESKTOP_LOG_DIR = logDir;
    }

    if (!base.TERM) {
      base.TERM = 'dumb';
    }
    if (!base.AGLIT_SUPPRESS_STORAGE_LOGS) {
      base.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    }

    if (additionalEnv) {
      for (const [key, value] of Object.entries(additionalEnv)) {
        if (typeof value === 'string') {
          base[key] = value;
        }
      }
    }

    const invocationModelProviderToken = additionalEnv?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
    if (!invocationModelProviderToken) {
      delete base.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL;
      delete base.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    }

    return base;
  }

  private stringifyArgs(args: string[]): string {
    return args.map(arg => (arg.includes(' ') ? this.escapeShellArg(arg) : arg)).join(' ');
  }

  private escapeShellArg(value: string): string {
    if (process.platform === 'win32') {
      return `"${value.replace(/"/g, '""')}"`;
    }
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  private async ensureMCPStandalonePath(): Promise<string> {
    // Resolve for this invocation and pin symlinks to the owner's immutable generation.
    // An existing cached path can still point at a different runtime after handoff.
    return fs.realpathSync(PathManager.getMCPStandalonePath());
  }

  private async prepareClaudeCodeMcp({ employeeId, sessionId, sessionPath }: ProviderInvocationRequest) {
    const port = process.env.AGLIT_SUPERVISED_GENERATION === '1'
      ? process.env.AGLIT_RUNTIME_SUPERVISOR_PORT?.trim()
      : getInternalServerPort();
    if (!port) throw new Error('Claude Code tool execution requires the stable runtime port');

    const userDataPath = PathManager.getUserDataPath();
    const nodePath = process.env.NODE_PATH?.trim();
    return {
      command: fs.realpathSync(PathManager.getNodeExecutablePath()),
      args: [await this.ensureMCPStandalonePath(), '--employee-id', employeeId, '--session-id', sessionId,
        '--session-path', sessionPath, '--use-desktop-approvals', '--use-chat-tool-registry'],
      env: {
        ...(nodePath ? { NODE_PATH: nodePath } : {}),
        AGLIT_CLI_EMBEDDED: '1',
        AGLIT_SESSION_ID: sessionId,
        AGLIT_USER_DATA_PATH: userDataPath,
        AGLIT_SDK_IPC_CONFIG_PATH: path.join(userDataPath, 'ipc', 'sdk-ipc.json'),
        AGLIT_SDK_HTTP_BASE_URL: `http://localhost:${port}`,
        AGLIT_SDK_TRANSPORT: 'http',
        AGLIT_SDK_BYPASS_XPC: '1',
        AGLIT_SDK_ALLOW_SOCKET_FALLBACK: '0',
        AGLIT_SUPPRESS_STDIO_LOGS: '1',
      },
    };
  }
}

function fsExistsSync(target: string): boolean {
  try {
    fs.accessSync(target, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
const appendAglitProxyDebugLog = appendProxyDebugLog;
