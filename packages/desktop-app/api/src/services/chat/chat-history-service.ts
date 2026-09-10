import { readTaskAssignmentPresentation } from './task-assignment-presentation';
import { canProjectHiddenTaskLaunch } from './hidden-user-message-projection';
import {
  AgentConfig,
  ConversationLogEntry,
  HIDDEN_SESSION_ID,
  isHiddenAgentId,
  isNativeApprovalPausedAction,
  ProviderModelSettings,
  SessionBugReport,
  SessionConversation,
  SessionContext,
  SessionHistoryQuery,
  SessionHistoryResponse,
  SessionMessage,
  SessionMessageAttachment,
  SessionMetadata,
  SessionPausedAction,
  SessionSceneState,
  SessionSecuritySnapshot,
  SubsessionSummary,
  ToolExecutionRecord,
  createToolPresentation,
  getToolSchema,
  mergeToolPresentation,
  normalizeParticipantEmails,
  normalizeProviderInput,
  sanitizeBugReports,
} from '@aglit-ai/types';
import type { LiveStream } from '@aglit-ai/types';
import type { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../config/app-scheme';
import { DefaultAgentService } from '../agent/default-agent-service';
import {
  isSlugDerivedAgentDisplayName,
  resolveEnterpriseAgentDisplayName,
} from '../agent/enterprise-agent-display-name';
import { PausedToolService } from '../agent/paused-tool-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { PerformanceMetricsService } from '../core/performance-metrics-service';
import { WarmSessionManager } from '../core/warm-session-manager';
import { TaskService } from '../task/task-service';
import { resolveCanonicalToolAppIcon } from '../tool/tool-presentation-icon';
import { stripPastedTags } from '../../utils/text-utils';
import { sanitizeToolResponseForStorage } from '../../utils/sanitize-tool-response';
import {
  parseSessionConfigPayload,
  repairSessionConfigFileSync,
  writeSessionConfigFile,
} from './session-config-utils';
import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  getSessionTimelineRoleCountsAsync,
  getSessionTimelineLastModified,
  hasSessionTimelineEntries,
  readAllSessionTimelineEntriesAsync,
  readFirstSessionTimelineEntriesAsync,
  readFirstSessionTimelineMatchesAsync,
  readRecentSessionTimelineEntriesAsync,
  type SessionTimelineLogEntry,
} from './session-timeline-log';
import { readSessionAgentIdFromPath, resolveSessionPath } from './session-path-resolver';
import {
  emitEventToSession,
  isSessionActive,
  wasSessionFinalized,
} from './chat-orchestrator-service';
import { isSuccessfulTerminalSystemToolResult } from './provider-finalization-policy';
import { getManagedRemoteAccessDeviceOverrides } from '../remote/remote-access-service';
import { projectToolExecutionsForChat } from './tool-execution-projection';
import { resolveTaskIdentityFromToolExecutions } from './chat-task-identity';
import {
  isCompletionProofVerifierAgentId,
  isCompletionProofVerifierSessionId,
} from './recent-conversation-summary';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};
const MAX_FINALIZE_FOLLOW_UPS = 6;
const RECENT_PREVIEW_TEXT_LIMIT = 200;
const TOOL_USE_PREVIEW_SCAN_LIMIT = 40;
const LIVE_STREAM_SNAPSHOT_FRAME_LIMIT = 12;
const SESSION_DETAIL_TOOL_STATE_SCAN_LIMIT = 200;
const DEFAULT_FULL_TOOL_DATA_TOOL_EXECUTION_LIMIT = 40;
const LLM_INFO_TIMELINE_SCAN_LIMIT = 80;

const normalizeApprovalArgumentsForComparison = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(normalizeApprovalArgumentsForComparison);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    if (key.startsWith('x_aglit_') || key.startsWith('__')) {
      continue;
    }
    normalized[key] = normalizeApprovalArgumentsForComparison(
      (value as Record<string, unknown>)[key]
    );
  }
  return normalized;
};

const buildApprovalExecutionSignature = (execution: ToolExecutionRecord): string | null => {
  const toolName =
    (typeof execution.toolId === 'string' && execution.toolId.trim()) ||
    (typeof execution.toolName === 'string' && execution.toolName.trim()) ||
    '';
  if (!toolName || !execution.arguments || typeof execution.arguments !== 'object') {
    return null;
  }
  return `${toolName}:${JSON.stringify(
    normalizeApprovalArgumentsForComparison(execution.arguments)
  )}`;
};

const isResolvedSuccessfulToolExecution = (execution: ToolExecutionRecord): boolean => {
  if (execution.isError === true) {
    return false;
  }
  const approvalStatus =
    typeof execution.approvalStatus === 'string'
      ? execution.approvalStatus.trim().toLowerCase()
      : '';
  if (approvalStatus === 'approved') {
    return true;
  }
  const metadataApprovalStatus =
    typeof execution.metadata?.approvalStatus === 'string'
      ? execution.metadata.approvalStatus.trim().toLowerCase()
      : '';
  if (metadataApprovalStatus === 'approved' || metadataApprovalStatus === 'not_required') {
    return true;
  }
  const result = typeof execution.result === 'string' ? execution.result.trim() : '';
  return result.length > 0 && result !== 'PENDING_APPROVAL' && result !== 'PENDING_EXECUTION';
};
const UPL_PRESSURE_FAST_RECENTS_ENABLED = process.env.AGLIT_UPL_PRESSURE_FAST_RECENTS !== '0';
const UPL_PRESSURE_LOAD_RATIO = Number.parseFloat(
  process.env.AGLIT_UPL_PRESSURE_LOAD_RATIO || '0.75'
);
const UPL_PRESSURE_MIN_FREE_MEM_MB = Number.parseFloat(
  process.env.AGLIT_UPL_PRESSURE_MIN_FREE_MEM_MB || '768'
);
const UPL_RECENT_RESPONSE_CACHE_MS = Number.parseInt(
  process.env.AGLIT_UPL_RECENT_RESPONSE_CACHE_MS || '120000',
  10
);
const RECENT_LIVE_REVALIDATE_MS = Number.parseInt(
  process.env.AGLIT_RECENT_LIVE_REVALIDATE_MS || '1000',
  10
);
const UPL_RECENT_SLOW_RESPONSE_MS = Number.parseInt(
  process.env.AGLIT_UPL_RECENT_SLOW_RESPONSE_MS || '900',
  10
);
const UPL_RECENT_SLOW_COOLDOWN_MS = Number.parseInt(
  process.env.AGLIT_UPL_RECENT_SLOW_COOLDOWN_MS || '30000',
  10
);
const RECENT_PERSISTED_RESPONSE_CACHE_MS = Number.parseInt(
  // This snapshot is only the immediate stale-while-revalidate response; canonical session
  // files are still scanned in the background. Keep it across normal runtime restarts so opening
  // recents never blocks on statting a large historical session archive.
  process.env.AGLIT_RECENT_PERSISTED_RESPONSE_CACHE_MS || '86400000',
  10
);
const RECENT_PERSISTED_RESPONSE_CACHE_MAX_LIMIT = 100;
const RECENT_PERSISTED_RESPONSE_CACHE_MAX_ENTRIES = 20;
const RECENT_SESSION_DIRECTORY_SELECTION_CACHE_MS = Number.parseInt(
  process.env.AGLIT_RECENT_SESSION_DIRECTORY_SELECTION_CACHE_MS || '60000',
  10
);
const RECENT_SESSION_DIRECTORY_SELECTION_CACHE_MAX_SIZE = 64;
const LIGHTWEIGHT_TIMELINE_SCAN_LIMIT = Number.parseInt(
  process.env.AGLIT_LIGHTWEIGHT_TIMELINE_SCAN_LIMIT || '240',
  10
);
const PREVIEW_IMAGE_EXTENSION_REGEX = /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i;
const PREVIEW_NON_IMAGE_HINTS = [
  '/terminal-assets/',
  '/terminals/',
  '.ansi',
  '.txt',
  '.log',
  '.json',
  '.md',
  '.html',
  '.pdf',
];
const RECOVERY_SCAFFOLD_MARKERS = [
  '[Session Recovery - Previous Conversation Context]',
  '[Current Task]',
  'INTERNAL RECOVERY CONTEXT',
  'TASK TO COMPLETE:',
  'When responding to the user, do not mention recovery, retries, or internal scaffolding.',
];

const SYNTHETIC_CHAT_HISTORY_REPLAY_PREFIX =
  'You are continuing an existing chat triggered via `p1_system_chat`. Use the history below to stay consistent with prior context.';

const isSyntheticChatHistoryReplay = (entry: ConversationLogEntry): boolean =>
  entry.role === 'user' &&
  typeof entry.content === 'string' &&
  entry.content.trimStart().startsWith(SYNTHETIC_CHAT_HISTORY_REPLAY_PREFIX);

const readTodoSummaryContext = async (
  sessionPath: string
): Promise<Record<string, unknown> | null> => {
  const todoPath = path.join(sessionPath, 'todo-list.json');
  try {
    const raw = await fs.promises.readFile(todoPath, 'utf8');
    const parsed = JSON.parse(raw) as
      | { items?: Array<{ id?: string; type?: string; status?: string }> }
      | Array<{ id?: string; type?: string; status?: string }>;
    const rawItems = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.items)
        ? parsed.items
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
      if (status === 'pending') {
        counts.pending += 1;
      } else if (status === 'in_progress') {
        counts.inProgress += 1;
      } else if (status === 'processing') {
        counts.processing += 1;
      } else if (status === 'completed') {
        counts.completed += 1;
      } else if (status === 'cancelled') {
        counts.cancelled += 1;
      }
      if (status === 'pending' || status === 'in_progress' || status === 'processing') {
        unresolvedIds.push(typeof item.id === 'string' ? item.id : '');
      }
    }
    const unresolved = counts.pending + counts.inProgress + counts.processing;
    return {
      total: todoItems.length,
      ...counts,
      unresolved,
      allResolved: unresolved === 0,
      unresolvedIds: unresolvedIds.filter(Boolean),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('⚠️ [ChatHistoryService] Failed to read todo summary:', error);
    }
    return null;
  }
};

type RecentSessionMetadata = SessionMetadata & {
  workspaceId?: string;
  remoteAuth?: SessionContext['remoteAuth'];
};

const resolveCanonicalAgentName = (
  agentId: string | undefined,
  agentName: string | null | undefined
): string | null => {
  const enterpriseDisplayName = resolveEnterpriseAgentDisplayName(agentId);
  if (enterpriseDisplayName) {
    return enterpriseDisplayName;
  }

  if (typeof agentName !== 'string') {
    return null;
  }
  const trimmed = agentName.trim();
  if (!trimmed) {
    return null;
  }
  if (isSlugDerivedAgentDisplayName(agentId, trimmed)) {
    return resolveEnterpriseAgentDisplayName(agentId) ?? null;
  }
  return trimmed;
};

const getLatestVisualFramePathFromLiveStream = (
  stream: LiveStream | null | undefined
): string | null => {
  const streamRecord =
    stream && typeof stream === 'object' ? (stream as unknown as Record<string, unknown>) : null;
  const pickFramePath = (value: unknown): string | null => {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.type === 'string' && record.type !== 'visual') {
      return null;
    }
    return (
      pickNonEmptyString(record.sessionAssetUri, record.path, record.url, record.localUri) ?? null
    );
  };
  for (const candidate of [
    streamRecord?.recentPreviewFramePath,
    streamRecord?.latestFramePath,
    streamRecord?.previewFramePath,
    streamRecord?.latestFrame,
    streamRecord?.lastFrame,
    streamRecord?.previewFrame,
    streamRecord?.currentFrame,
  ]) {
    const candidatePath = pickFramePath(candidate);
    if (candidatePath) {
      return candidatePath;
    }
  }
  const frames = Array.isArray(stream?.frames) ? stream.frames : [];
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const candidatePath = pickFramePath(frames[index]);
    if (candidatePath) {
      return candidatePath;
    }
  }
  return null;
};

const isRenderablePreviewFramePath = (value?: string | null): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (/^data:image\//i.test(trimmed)) {
    return true;
  }
  const normalized = trimmed.split('#')[0]?.split('?')[0]?.toLowerCase() ?? trimmed.toLowerCase();
  if (!normalized) {
    return false;
  }
  if (PREVIEW_IMAGE_EXTENSION_REGEX.test(normalized)) {
    return true;
  }
  if (PREVIEW_NON_IMAGE_HINTS.some(hint => normalized.includes(hint))) {
    return false;
  }
  return (
    normalized.includes('/live-stream/') &&
    (normalized.includes('/frame') || normalized.includes('/frames/'))
  );
};

const decodeUriComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const extractToolProofFramePath = (
  record: Record<string, unknown> | null | undefined
): string | undefined => {
  if (!record) {
    return undefined;
  }
  const afterFrame = asRecord(record.afterFrame);
  const latestFrame = asRecord(record.latestFrame);
  const frame = asRecord(record.frame);
  const visualFrame = asRecord(record.visualFrame);
  const screenshot = asRecord(record.screenshot);
  const screenshotMetadata = asRecord(screenshot?.metadata);

  return pickNonEmptyString(
    record.proofThumbnailPath,
    record.proofFramePath,
    afterFrame?.path,
    afterFrame?.sessionAssetUri,
    afterFrame?.url,
    afterFrame?.localUri,
    latestFrame?.path,
    latestFrame?.sessionAssetUri,
    latestFrame?.url,
    latestFrame?.localUri,
    frame?.path,
    frame?.sessionAssetUri,
    visualFrame?.path,
    visualFrame?.sessionAssetUri,
    screenshot?.screenshotPath,
    screenshot?.sessionAssetUri,
    screenshotMetadata?.screenshotPath,
    screenshotMetadata?.sessionAssetUri,
    record.latestFramePath,
    record.framePath,
    record.previewFramePath,
    record.recentPreviewFramePath,
    record.screenshotPath,
    record.capturePath,
    record.thumbnailPath,
    record.screenshotSessionAssetUri,
    record.sessionAssetUri
  );
};

const resolveSessionPathBaseRoot = (sessionPath: string): string | undefined => {
  const normalized = path.resolve(sessionPath).split(path.sep).join('/');
  const legacyMatch = normalized.match(/^(.*)\/agents\/[^/]+\/sessions\/[^/]+$/);
  if (legacyMatch?.[1]) {
    return legacyMatch[1];
  }
  const canonicalMatch = normalized.match(/^(.*)\/sessions\/[^/]+$/);
  return canonicalMatch?.[1];
};

const resolveSessionIdentityFromSessionPath = (
  sessionPath: string
): { agentId: string; sessionId: string } | null => {
  const normalized = path.resolve(sessionPath).split(path.sep).join('/');
  const legacyMatch = normalized.match(/\/agents\/([^/]+)\/sessions\/([^/]+)$/);
  if (legacyMatch?.[1] && legacyMatch?.[2]) {
    return {
      agentId: decodeUriComponentSafe(legacyMatch[1]),
      sessionId: decodeUriComponentSafe(legacyMatch[2]),
    };
  }

  const canonicalMatch = normalized.match(/\/sessions\/([^/]+)$/);
  const sessionId = canonicalMatch?.[1] ? decodeUriComponentSafe(canonicalMatch[1]) : '';
  if (!sessionId) {
    return null;
  }
  const agentId = readSessionAgentIdFromPath(sessionPath);
  return agentId ? { agentId, sessionId } : null;
};

const ensureSessionConfigAgentId = (sessionPath: string, agentId: string): void => {
  const normalizedAgentId = agentId.trim();
  if (!normalizedAgentId) {
    return;
  }
  const configPath = path.join(sessionPath, 'session-config.json');
  const config = readSessionConfig(sessionPath) ?? {};
  if (typeof config.agentId === 'string' && config.agentId.trim().length > 0) {
    return;
  }
  try {
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({ ...config, agentId: normalizedAgentId }, null, 2),
      'utf-8'
    );
  } catch (error) {
    console.warn('[SessionHistoryService] Failed to persist session agentId:', sessionPath, error);
  }
};

const resolvePreviewCandidateToLocalPath = (
  rawPath: string,
  sessionPath: string
): string | undefined => {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith('/session-assets/')) {
    const sessionScopedMatch = trimmed.match(/^\/session-assets\/sessions\/([^/]+)\/(.+)$/);
    if (sessionScopedMatch) {
      const [, encodedSessionId, encodedRestWithQuery] = sessionScopedMatch;
      const baseRoot = resolveSessionPathBaseRoot(sessionPath);
      if (!baseRoot) {
        return undefined;
      }
      if (encodedRestWithQuery.startsWith('host-file?')) {
        try {
          const parsed = new URL(trimmed, 'http://aglit.local');
          const hostPath = parsed.searchParams.get('path');
          return hostPath && path.isAbsolute(hostPath) ? hostPath : undefined;
        } catch {
          return undefined;
        }
      }
      const restSegments = encodedRestWithQuery
        .split('?')[0]
        .split('/')
        .filter(Boolean)
        .map(segment => decodeUriComponentSafe(segment));
      return path.join(
        baseRoot,
        'sessions',
        decodeUriComponentSafe(encodedSessionId),
        ...restSegments
      );
    }
    const sessionAssetsMatch = trimmed.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!sessionAssetsMatch) {
      return undefined;
    }
    const [, encodedAgentId, encodedSessionId, encodedRest] = sessionAssetsMatch;
    const baseRoot = resolveSessionPathBaseRoot(sessionPath);
    if (!baseRoot) {
      return undefined;
    }
    const restSegments = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decodeUriComponentSafe(segment));
    return path.join(
      baseRoot,
      'agents',
      decodeUriComponentSafe(encodedAgentId),
      'sessions',
      decodeUriComponentSafe(encodedSessionId),
      ...restSegments
    );
  }

  if (isAnySessionAssetUri(trimmed)) {
    const stripped = stripAnySessionAssetScheme(trimmed);
    if (!stripped) {
      return undefined;
    }
    const sessionScopedMatch = stripped.match(/^sessions\/([^/]+)\/(.+)$/);
    if (sessionScopedMatch) {
      const [, encodedSessionId, encodedRest] = sessionScopedMatch;
      const baseRoot = resolveSessionPathBaseRoot(sessionPath);
      if (!baseRoot) {
        return undefined;
      }
      const restSegments = encodedRest
        .split('/')
        .filter(Boolean)
        .map(segment => decodeUriComponentSafe(segment));
      return path.join(
        baseRoot,
        'sessions',
        decodeUriComponentSafe(encodedSessionId),
        ...restSegments
      );
    }
    const uriMatch = stripped.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
    if (!uriMatch) {
      return undefined;
    }
    const [, encodedAgentId, encodedSessionId, encodedRest] = uriMatch;
    const baseRoot = resolveSessionPathBaseRoot(sessionPath);
    if (!baseRoot) {
      return undefined;
    }
    const restSegments = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decodeUriComponentSafe(segment));
    return path.join(
      baseRoot,
      'agents',
      decodeUriComponentSafe(encodedAgentId),
      'sessions',
      decodeUriComponentSafe(encodedSessionId),
      ...restSegments
    );
  }

  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }

  if (!trimmed.startsWith('/')) {
    return path.join(sessionPath, trimmed.replace(/^\.?\/*/, ''));
  }

  return undefined;
};

const buildSessionHostFileUri = (sessionPath: string, absolutePath: string): string | undefined => {
  if (!path.isAbsolute(absolutePath)) {
    return undefined;
  }
  const sessionIdentity = resolveSessionIdentityFromSessionPath(sessionPath);
  if (!sessionIdentity) {
    return undefined;
  }
  return `/session-assets/sessions/${encodeURIComponent(
    sessionIdentity.sessionId
  )}/host-file?path=${encodeURIComponent(absolutePath)}`;
};

const sanitizeRecoveryScaffoldContent = (value: string): string => {
  if (!value) {
    return value;
  }
  const inlineStripped = RECOVERY_SCAFFOLD_MARKERS.reduce(
    (acc, marker) => acc.split(marker).join(''),
    value
  );
  return inlineStripped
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
};

const INTERNAL_TASK_INSTRUCTION_LINE =
  /^\s*(?:BACKGROUND TASK EXECUTION|PROOF RECOVERY|CLARIFICATION POLICY|IMPORTANT TASK EXECUTION INSTRUCTION):[^\r\n]*(?:\r?\n|$)/gim;

const TASK_LAUNCH_BOILERPLATE_LINE =
  /^(?:you are being invoked(?: via)?|you are continuing an existing chat|answer the request below|respond with the best possible answer|continue the conversation naturally|use this task title, description|please complete this task end to end|this message is the actual user task|do not merely acknowledge readiness|attached context files:|task tags:|use a clear title)/i;

const sanitizeInternalTaskUserMessage = (value: string): string =>
  value.replace(INTERNAL_TASK_INSTRUCTION_LINE, '').replace(/^\s+/, '').trimEnd();

const truncateDisplayUserRequestText = (value: string, maxLength = 800): string => {
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return '';
  }
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3).trim()}...` : cleaned;
};

type ExtractedLLMInfo = {
  providerSettings: ProviderModelSettings;
  workspaceId?: string;
  taskId?: string;
  ticketId?: string;
  ticketNumber?: number;
  parentTaskId?: string;
  blockedByTaskIds?: string[];
  agentVersion?: number;
  title?: string | null;
  source?: string;
  profiles?: {
    browserProfileId?: string;
    terminalProfileId?: string;
    desktopAppProfileId?: string;
  };
  toolIds?: string[];
  securitySnapshot?: SessionSecuritySnapshot;
  remoteAuth?: SessionContext['remoteAuth'];
  requestedByEmail?: string;
  channel?: 'task';
  contextText?: string | null;
  autoApproveTools?: boolean;
  voiceMode?: boolean;
  sceneState?: SessionSceneState;
  lastDialogContent?: string | null;
  lastDialogAudioPath?: string | null;
  lastDialogKind?: SessionConversation['sessionContext']['lastDialogKind'];
  lastDialogUpdatedAt?: number;
  hiddenUntilUserMessage?: boolean;
  awaitingUserMessage?: boolean;
  prewarmStateUpdatedAtMs?: number;
  prewarmGreeting?: string | null;
  prewarmExamplePhrases?: string[];
  participantEmails?: string[];
};

type ConversationHydrationOptions = {
  includeMessages: boolean;
  includeToolExecutions: boolean;
  includeFullToolData: boolean;
  messageLimit?: number;
  messageOffset?: number;
  toolExecutionLimit?: number;
  toolExecutionOffset?: number;
};

type LightweightPreviewCandidate = {
  text: string;
  timestamp: number;
  kind: string;
  isReasoning: boolean;
};

type RecentConversationResponseCacheEntry = {
  response: SessionHistoryResponse;
  timestamp: number;
  elapsedMs: number;
};

const recentConversationPersistentCacheKey = (cacheKey: string): string =>
  `recent:v2:${createHash('sha256').update(cacheKey).digest('hex')}`;

const toNonNegativeInt = (value: unknown, fallback = 0): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const normalized = Math.trunc(value);
  return normalized >= 0 ? normalized : fallback;
};

const buildScopedSessionKey = (agentId: string, sessionId: string): string =>
  `${agentId}:${sessionId}`;

const buildRecentConversationCacheKey = (query: SessionHistoryQuery = {}): string =>
  JSON.stringify({
    agentId: query.agentId ?? null,
    limit: query.limit ?? 20,
    offset: query.offset ?? 0,
    sortBy: query.sortBy ?? 'lastActivity',
    sortOrder: query.sortOrder ?? 'desc',
    includeHidden: query.includeHidden === true,
    workspaceId: query.workspaceId ?? null,
    remoteAuthApiKey: query.remoteAuthApiKey ?? null,
    remoteAuthUserEmail: query.remoteAuthUserEmail ?? null,
  });

const positiveNumberOr = (value: number, fallback: number): number =>
  Number.isFinite(value) && value > 0 ? value : fallback;

const RECENT_CHAT_HISTORY_DEBUG = process.env.AGLIT_DEBUG_RECENT_CHAT === '1';

const logRecentChatHistoryDebug = (message: string, payload?: Record<string, unknown>): void => {
  if (!RECENT_CHAT_HISTORY_DEBUG) {
    return;
  }
  if (!payload) {
    console.log(`[RecentChatDebug][HistoryService] ${message}`);
    return;
  }

  try {
    console.log(`[RecentChatDebug][HistoryService] ${message} ${JSON.stringify(payload)}`);
  } catch (error) {
    console.log(`[RecentChatDebug][HistoryService] ${message}`, payload, error);
  }
};

const ROOT_AGENT_ID = 'root-agent';

const messageIdentityKey = (message: SessionMessage): string => {
  if (typeof message.id === 'string' && message.id.trim().length > 0) {
    return `id:${message.id.trim()}`;
  }
  const timestamp =
    message.timestamp instanceof Date ? message.timestamp.toISOString() : String(message.timestamp);
  const content =
    typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? null);
  const messageType = typeof message.messageType === 'string' ? message.messageType : '';
  const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
  const hidden = message.hidden === true ? 'hidden' : 'visible';
  return `${timestamp}::${message.role}::${messageType}::${toolUseId}::${hidden}::${content}`;
};

const toolExecutionIdentityKey = (execution: ToolExecutionRecord): string => {
  if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
    return `id:${execution.id.trim()}`;
  }
  const timestamp =
    execution.timestamp instanceof Date
      ? execution.timestamp.toISOString()
      : String(execution.timestamp);
  return `${timestamp}::${execution.toolName}::${JSON.stringify(execution.arguments ?? {})}`;
};

const isTimelineReasoningMessage = (message: SessionMessage): boolean => {
  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : {};
  const metadataMessageType =
    typeof metadata.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
  return (
    message.role === 'assistant' &&
    (message.messageType === 'thought' ||
      metadataMessageType === 'thought' ||
      metadata.isReasoning === true)
  );
};

const isTimelinePrimaryCard = (message: SessionMessage): boolean => {
  if (message.hidden === true) {
    return false;
  }
  if (message.role === 'user') {
    return true;
  }
  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : {};
  if (
    metadata.fromTodoCompletedTool === true ||
    metadata.source === 'todo_completed' ||
    metadata.fromRespondToUserTool === true ||
    metadata.fromRequestClarificationTool === true ||
    metadata.fromSpeakTool === true ||
    metadata.source === 'respond_to_user' ||
    metadata.source === 'request_clarification' ||
    metadata.source === 'speak'
  ) {
    return true;
  }
  if (isTimelineReasoningMessage(message)) {
    return false;
  }
  return message.role === 'assistant' && message.messageType === 'message';
};

const paginateFromNewest = <T>(
  items: T[],
  options: { limit?: number; offset?: number }
): { items: T[]; hasOlder: boolean; nextOffset: number } => {
  const offset = toNonNegativeInt(options.offset, 0);
  const requestedLimit =
    options.limit === undefined ? null : Math.max(0, toNonNegativeInt(options.limit, 0));
  const total = items.length;
  const effectiveEnd = Math.max(0, total - offset);

  if (requestedLimit !== null && requestedLimit === 0) {
    return { items: [], hasOlder: effectiveEnd > 0, nextOffset: offset };
  }

  const start =
    requestedLimit === null
      ? 0
      : Math.max(0, Math.min(effectiveEnd, effectiveEnd - requestedLimit));
  const pagedItems = items.slice(start, effectiveEnd);
  const hasOlder = start > 0;

  return {
    items: pagedItems,
    hasOlder,
    nextOffset: offset + pagedItems.length,
  };
};

const paginatePrimaryTimelineMessages = (
  messages: SessionMessage[],
  options: { limit?: number; offset?: number }
): { items: SessionMessage[]; hasOlder: boolean; nextOffset: number; totalPrimary: number } => {
  const primaryMessages = messages.filter(isTimelinePrimaryCard);
  return { ...paginateFromNewest(primaryMessages, options), totalPrimary: primaryMessages.length };
};

const deriveChannelFromContext = (contextText?: string | null): 'task' | undefined => {
  if (!contextText) {
    return undefined;
  }
  const normalized = contextText.toLowerCase();
  if (normalized.includes('task_builder')) {
    return 'task';
  }
  return undefined;
};

const normalizeRemoteAuthMetadata = (value: unknown): SessionContext['remoteAuth'] | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const authModeRaw = pickNonEmptyString(record.authMode);
  const authMode =
    authModeRaw === 'api_key' || authModeRaw === 'email' || authModeRaw === 'user'
      ? authModeRaw
      : undefined;
  const apiKeyId = pickNonEmptyString(record.apiKeyId);
  const apiKeyName = pickNonEmptyString(record.apiKeyName);
  const apiKeyHint = pickNonEmptyString(record.apiKeyHint);
  const userEmailRaw = pickNonEmptyString(record.userEmail);
  const userEmail = userEmailRaw ? userEmailRaw.toLowerCase() : undefined;

  if (!authMode && !apiKeyId && !apiKeyName && !apiKeyHint && !userEmail) {
    return undefined;
  }

  return {
    ...(authMode ? { authMode } : {}),
    ...(apiKeyId ? { apiKeyId } : {}),
    ...(apiKeyName ? { apiKeyName } : {}),
    ...(apiKeyHint ? { apiKeyHint } : {}),
    ...(userEmail ? { userEmail } : {}),
  };
};

const normalizeDisplayName = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveDisplayName = (...candidates: Array<unknown>): string | null => {
  for (const candidate of candidates) {
    const normalized = normalizeDisplayName(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return null;
};

const resolvePresentationFromExecutionRecords = (params: {
  toolName: string;
  displayName?: unknown;
  metadata?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
  resultMetadata?: Record<string, unknown> | null;
}): ToolExecutionRecord['presentation'] => {
  const { toolName, displayName, metadata, meta, resultMetadata } = params;
  const appId =
    (typeof metadata?.appId === 'string' ? metadata.appId : null) ??
    (typeof meta?.appId === 'string' ? meta.appId : null) ??
    (typeof resultMetadata?.appId === 'string' ? resultMetadata.appId : null);
  const appIcon = resolveCanonicalToolAppIcon(
    appId,
    (typeof metadata?.appIcon === 'string' ? metadata.appIcon : null) ??
      (typeof meta?.appIcon === 'string' ? meta.appIcon : null) ??
      (typeof resultMetadata?.appIcon === 'string' ? resultMetadata.appIcon : null)
  );
  return createToolPresentation({
    toolName,
    resolvedToolId:
      (typeof metadata?.resolvedToolId === 'string' ? metadata.resolvedToolId : null) ??
      (typeof meta?.resolvedToolId === 'string' ? meta.resolvedToolId : null) ??
      (typeof resultMetadata?.resolvedToolId === 'string' ? resultMetadata.resolvedToolId : null) ??
      toolName,
    displayName:
      resolveDisplayName(
        displayName,
        metadata?.displayName,
        meta?.displayName,
        resultMetadata?.displayName
      ) ?? toolName,
    actionLabel:
      (typeof metadata?.actionLabel === 'string' ? metadata.actionLabel : null) ??
      (typeof meta?.actionLabel === 'string' ? meta.actionLabel : null) ??
      (typeof resultMetadata?.actionLabel === 'string' ? resultMetadata.actionLabel : null),
    appIcon,
    appId,
  });
};

/**
 * Service for scanning filesystem session directories and reconstructing
 * conversation history from tool execution logs and chunked session timeline files.
 */
@singleton()
export class ChatHistoryService {
  private lastScanTime: Date | null = null;
  private agentNameCache: Map<string, string> = new Map();
  private userAgentCacheLoaded = false;
  private recentConversationResponseCache: Map<string, RecentConversationResponseCacheEntry> =
    new Map();
  private recentConversationCacheGeneration = 0;
  private recentConversationSlowUntil = 0;

  // Session metadata cache with TTL to avoid repeated filesystem scans
  private sessionMetadataCache: {
    allAgents: { data: SessionMetadata[]; timestamp: number } | null;
    allAgentsLightweight: { data: SessionMetadata[]; timestamp: number } | null;
    byAgent: Map<string, { data: SessionMetadata[]; timestamp: number }>;
    byAgentLightweight: Map<string, { data: SessionMetadata[]; timestamp: number }>;
  } = {
    allAgents: null,
    allAgentsLightweight: null,
    byAgent: new Map(),
    byAgentLightweight: new Map(),
  };
  private static readonly SESSION_CACHE_TTL_MS = 15000; // 15 second cache

  // Conversation summary cache - stores lightweight summaries keyed by sessionId
  // Cache is invalidated when file mtime changes
  private conversationSummaryCache: Map<
    string,
    {
      summary: {
        title: string;
        messageCount: number;
        toolExecutionCount: number;
        hasErrors: boolean;
        lastActivity: Date;
        providerSettings?: ProviderModelSettings;
      };
      mtime: number; // File modification time for cache invalidation
    }
  > = new Map();

  // Full conversation cache - stores reconstructed conversations for fast repeated access
  private conversationCache: Map<
    string,
    {
      conversation: SessionConversation;
      mtime: number; // File modification time for cache invalidation
      version: number; // Cache schema/version for invalidating stale in-memory entries
      includesMessages: boolean;
      includesToolExecutions: boolean;
      includesFullToolData: boolean;
    }
  > = new Map();
  private static readonly CONVERSATION_CACHE_MAX_SIZE = 100;
  private static readonly CONVERSATION_CACHE_VERSION = 2;
  private readonly recentConversationInFlight = new Map<string, Promise<SessionHistoryResponse>>();
  private readonly conversationDetailInFlight = new Map<
    string,
    Promise<SessionConversation | null>
  >();
  private readonly recentConversationPreviewRefreshInFlight = new Set<string>();
  private readonly recentSessionDirectorySelectionCache = new Map<
    string,
    { directoryCount: number; names: string[]; knownNames: string[]; timestamp: number }
  >();

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject('LiveStreamControllerService')
    private liveStreamController: LiveStreamControllerService,
    @inject(PausedToolService) private pausedToolService: PausedToolService,
    @inject(TaskService) private taskService: TaskService,
    @inject('WarmSessionManager') private warmSessionManager?: WarmSessionManager,
    @inject(PerformanceMetricsService) private performanceMetrics?: PerformanceMetricsService
  ) {}

  /**
   * Get recent conversations across all agents
   */
  async getRecentConversations(query: SessionHistoryQuery = {}): Promise<SessionHistoryResponse> {
    const cacheKey = buildRecentConversationCacheKey(query);
    const cached = this.getPressureFallbackRecentConversationResponse(query, cacheKey);
    if (cached) {
      return await this.refreshCachedRecentPreviewFrames(cached);
    }

    const persisted = await this.loadPersistedRecentConversationResponse(query, cacheKey);
    if (persisted) {
      this.recentConversationResponseCache.set(cacheKey, persisted);
      this.refreshRecentConversationResponseInBackground(query, cacheKey);
      this.refreshCachedRecentPreviewFramesInBackground(cacheKey, persisted.response);
      return persisted.response;
    }

    const inFlight = this.recentConversationInFlight.get(cacheKey);
    if (inFlight) {
      return await inFlight;
    }

    const startedAt = Date.now();
    const cacheGeneration = this.recentConversationCacheGeneration;
    const requestHolder: { promise?: Promise<SessionHistoryResponse> } = {};
    const request = (async (): Promise<SessionHistoryResponse> => {
      try {
        const response =
          (await this.performanceMetrics?.time(
            'ChatHistoryService.getRecentConversations',
            async () => this._getRecentConversationsImpl(query),
            { agentId: query.agentId, limit: query.limit }
          )) ?? (await this._getRecentConversationsImpl(query));
        const elapsedMs = Date.now() - startedAt;
        if (cacheGeneration === this.recentConversationCacheGeneration) {
          this.rememberRecentConversationResponse(query, cacheKey, response, elapsedMs);
        }
        return response;
      } catch (error) {
        const fallback = this.getRecentConversationResponseFromCache(query, cacheKey);
        if (fallback) {
          console.warn('[SessionHistoryService] Serving stale recent conversations after error', {
            cacheKey,
            error: error instanceof Error ? error.message : String(error),
          });
          return fallback;
        }
        throw error;
      } finally {
        if (this.recentConversationInFlight.get(cacheKey) === requestHolder.promise) {
          this.recentConversationInFlight.delete(cacheKey);
        }
      }
    })();
    requestHolder.promise = request;
    this.recentConversationInFlight.set(cacheKey, request);
    return await request;
  }

  private isCacheableRecentConversationQuery(query: SessionHistoryQuery = {}): boolean {
    return (
      query.includeMessages !== true &&
      query.includeToolExecutions !== true &&
      toNonNegativeInt(query.offset, 0) === 0
    );
  }

  private isPersistableRecentConversationQuery(query: SessionHistoryQuery = {}): boolean {
    return (
      this.isCacheableRecentConversationQuery(query) &&
      toNonNegativeInt(query.limit, 20) <= RECENT_PERSISTED_RESPONSE_CACHE_MAX_LIMIT
    );
  }

  private isUnderUplPressure(): boolean {
    if (process.env.NODE_ENV === 'test' && process.env.AGLIT_FORCE_UPL_PRESSURE !== '1') {
      return false;
    }
    if (!UPL_PRESSURE_FAST_RECENTS_ENABLED) {
      return false;
    }
    const cpuCount = Math.max(1, os.cpus().length);
    const loadRatio = os.loadavg()[0] / cpuCount;
    const freeMemMb = os.freemem() / 1024 / 1024;
    return (
      (Number.isFinite(UPL_PRESSURE_LOAD_RATIO) && loadRatio >= UPL_PRESSURE_LOAD_RATIO) ||
      (Number.isFinite(UPL_PRESSURE_MIN_FREE_MEM_MB) && freeMemMb < UPL_PRESSURE_MIN_FREE_MEM_MB)
    );
  }

  private getRecentConversationResponseFromCache(
    query: SessionHistoryQuery,
    cacheKey: string
  ): SessionHistoryResponse | null {
    if (!this.isCacheableRecentConversationQuery(query)) {
      return null;
    }
    const cached = this.recentConversationResponseCache.get(cacheKey);
    if (!cached) {
      return null;
    }
    const maxAgeMs = Math.max(0, positiveNumberOr(UPL_RECENT_RESPONSE_CACHE_MS, 120000));
    if (maxAgeMs > 0 && Date.now() - cached.timestamp > maxAgeMs) {
      this.recentConversationResponseCache.delete(cacheKey);
      return null;
    }
    return cached.response;
  }

  private getPressureFallbackRecentConversationResponse(
    query: SessionHistoryQuery,
    cacheKey: string
  ): SessionHistoryResponse | null {
    const cached = this.getRecentConversationResponseFromCache(query, cacheKey);
    if (!cached) {
      return null;
    }
    const entry = this.recentConversationResponseCache.get(cacheKey);
    const ageMs = entry ? Date.now() - entry.timestamp : Number.POSITIVE_INFINITY;
    const pressureFallbackActive =
      this.isUnderUplPressure() || Date.now() < this.recentConversationSlowUntil;
    if (
      !pressureFallbackActive &&
      ageMs >= Math.max(250, positiveNumberOr(RECENT_LIVE_REVALIDATE_MS, 1000))
    ) {
      // Serve the bounded projection immediately, but revalidate it after one short freshness
      // window. The prior implementation returned this cache for up to two minutes without ever
      // starting a refresh, leaving finished approvals and new chat turns stale across reloads.
      this.refreshRecentConversationResponseInBackground(query, cacheKey);
    }
    return cached;
  }

  private refreshCachedRecentPreviewFramesInBackground(
    cacheKey: string,
    response: SessionHistoryResponse
  ): void {
    if (this.recentConversationPreviewRefreshInFlight.has(cacheKey)) return;
    this.recentConversationPreviewRefreshInFlight.add(cacheKey);
    void this.refreshCachedRecentPreviewFrames(response)
      .catch(error => {
        console.warn('[SessionHistoryService] Background recent preview refresh failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        this.recentConversationPreviewRefreshInFlight.delete(cacheKey);
      });
  }

  private async loadPersistedRecentConversationResponse(
    query: SessionHistoryQuery,
    cacheKey: string
  ): Promise<RecentConversationResponseCacheEntry | null> {
    if (!this.isPersistableRecentConversationQuery(query)) return null;
    try {
      const stored = await this.storageManager.get<RecentConversationResponseCacheEntry>(
        'chat-history-cache',
        recentConversationPersistentCacheKey(cacheKey)
      );
      const maxAgeMs = Math.max(0, positiveNumberOr(RECENT_PERSISTED_RESPONSE_CACHE_MS, 30_000));
      if (
        !stored ||
        !Number.isFinite(stored.timestamp) ||
        Date.now() - stored.timestamp > maxAgeMs
      ) {
        return null;
      }
      const response = stored.response;
      if (!response || !Array.isArray(response.conversations)) return null;
      const conversations = response.conversations as SessionConversation[];
      return {
        timestamp: stored.timestamp,
        elapsedMs: Number.isFinite(stored.elapsedMs) ? stored.elapsedMs : 0,
        response: {
          ...response,
          lastScanTime: response.lastScanTime
            ? new Date(response.lastScanTime)
            : new Date(stored.timestamp),
          conversations: conversations.map(conversation => ({
            ...conversation,
            startTime: new Date(conversation.startTime),
            lastActivity: new Date(conversation.lastActivity),
            messages: (conversation.messages ?? []).map(message => ({
              ...message,
              timestamp: new Date(message.timestamp),
            })),
            toolExecutions: (conversation.toolExecutions ?? []).map(execution => ({
              ...execution,
              timestamp: new Date(execution.timestamp),
            })),
          })),
        },
      };
    } catch (error) {
      console.warn('[SessionHistoryService] Failed to load persisted recent conversations', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async refreshCachedRecentPreviewFrames(
    response: SessionHistoryResponse
  ): Promise<SessionHistoryResponse> {
    await Promise.all(
      response.conversations.map(async conversation => {
        if (!('sessionPath' in conversation) || typeof conversation.sessionPath !== 'string') {
          return;
        }
        const snapshots = await this.loadLiveStreamSnapshots(
          conversation.sessionPath,
          conversation.agentId,
          conversation.id
        );
        const recentPreviewFramePath = await this.resolveRecentPreviewFramePath(
          snapshots,
          conversation.sessionPath,
          // The cached response already contains the latest persisted tool proof found during
          // reconstruction. Re-scanning every session's growing tool-use directory on each
          // recents request makes opening a new chat progressively slower. Only live-stream
          // state can change without invalidating the cached conversation summary.
          { allowToolUseFallback: false }
        );
        if (!recentPreviewFramePath) return;
        conversation.sessionContext = {
          ...(conversation.sessionContext ?? {}),
          recentPreviewFramePath,
        } as SessionContext;
        if (Object.keys(snapshots).length > 0) {
          conversation.liveStreamSnapshots = snapshots;
        }
      })
    );
    return response;
  }

  private refreshRecentConversationResponseInBackground(
    query: SessionHistoryQuery,
    cacheKey: string
  ): void {
    if (this.recentConversationInFlight.has(cacheKey)) return;
    const cacheGeneration = this.recentConversationCacheGeneration;
    const request = this._getRecentConversationsImpl(query)
      .then(response => {
        if (cacheGeneration === this.recentConversationCacheGeneration) {
          this.rememberRecentConversationResponse(query, cacheKey, response, 0);
        }
        return response;
      })
      .catch(error => {
        console.warn('[SessionHistoryService] Background recent conversation refresh failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return this.recentConversationResponseCache.get(cacheKey)
          ?.response as SessionHistoryResponse;
      })
      .finally(() => {
        if (this.recentConversationInFlight.get(cacheKey) === request) {
          this.recentConversationInFlight.delete(cacheKey);
        }
      });
    this.recentConversationInFlight.set(cacheKey, request);
  }

  private rememberRecentConversationResponse(
    query: SessionHistoryQuery,
    cacheKey: string,
    response: SessionHistoryResponse,
    elapsedMs: number
  ): void {
    if (!this.isCacheableRecentConversationQuery(query) || response.conversations.length === 0) {
      return;
    }
    const entry = {
      response,
      timestamp: Date.now(),
      elapsedMs,
    } satisfies RecentConversationResponseCacheEntry;
    this.recentConversationResponseCache.set(cacheKey, entry);
    if (this.isPersistableRecentConversationQuery(query)) {
      void this.persistRecentConversationResponse(cacheKey, entry).catch(error => {
        console.warn('[SessionHistoryService] Failed to persist recent conversations', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    if (this.recentConversationResponseCache.size > 20) {
      const oldestKey = this.recentConversationResponseCache.keys().next().value;
      if (oldestKey) {
        this.recentConversationResponseCache.delete(oldestKey);
      }
    }
    if (elapsedMs >= UPL_RECENT_SLOW_RESPONSE_MS) {
      this.recentConversationSlowUntil =
        Date.now() + Math.max(0, positiveNumberOr(UPL_RECENT_SLOW_COOLDOWN_MS, 30000));
    }
  }

  private async persistRecentConversationResponse(
    cacheKey: string,
    entry: RecentConversationResponseCacheEntry
  ): Promise<void> {
    const database = 'chat-history-cache';
    const persistentKey = recentConversationPersistentCacheKey(cacheKey);
    await this.storageManager.put(database, persistentKey, entry);

    // Query shape (agent, workspace, auth scope, limit) can vary indefinitely. Keep the durable
    // restart cache bounded; it is only an accelerator and canonical session files remain the
    // source of truth. SQLite makes this list/delete pruning incremental instead of rewriting all
    // cached responses.
    const keys = await this.storageManager.list(database, 'recent:v2:');
    const excessKeys = keys
      .filter(key => key !== persistentKey)
      .slice(0, Math.max(0, keys.length - RECENT_PERSISTED_RESPONSE_CACHE_MAX_ENTRIES));
    await Promise.all(excessKeys.map(key => this.storageManager.delete(database, key)));
  }

  private async _getRecentConversationsImpl(
    query: SessionHistoryQuery = {}
  ): Promise<SessionHistoryResponse> {
    const startTotal = Date.now();
    const {
      agentId,
      limit = 20,
      offset = 0,
      sortBy = 'lastActivity',
      sortOrder = 'desc',
      includeMessages = false,
      includeToolExecutions = false,
      includeHidden = false,
      workspaceId,
      remoteAuthApiKey,
      remoteAuthUserEmail,
    } = query;
    const normalizedWorkspaceId =
      typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : '';
    const normalizedRemoteAuthApiKey =
      typeof remoteAuthApiKey === 'string' && remoteAuthApiKey.trim().length > 0
        ? remoteAuthApiKey.trim().toLowerCase()
        : '';
    const normalizedRemoteAuthUserEmail =
      typeof remoteAuthUserEmail === 'string' && remoteAuthUserEmail.trim().length > 0
        ? remoteAuthUserEmail.trim().toLowerCase()
        : '';
    // Identity filtering is opt-in. The default workspace history query omits these values so
    // local and task-created sessions without remoteAuth metadata remain visible.
    const hasRemoteAuthFilter =
      normalizedRemoteAuthApiKey.length > 0 || normalizedRemoteAuthUserEmail.length > 0;

    // Scan all sessions and group same-session records across participating agents.
    const startScan = Date.now();
    const recentCandidateLimit = Math.min(
      1_000,
      Math.max(100, (Math.max(0, toNonNegativeInt(offset, 0)) + Math.max(1, limit) + 1) * 5)
    );
    const metadataGroupsMatchingFilters = (
      await this.collectRecentSessionMetadataGroups(agentId, includeHidden, recentCandidateLimit)
    ).filter(metadataGroup =>
      this.matchesRecentMetadataFilters(metadataGroup, {
        workspaceId: normalizedWorkspaceId,
        apiKeyFilter: normalizedRemoteAuthApiKey,
        userEmailFilter: normalizedRemoteAuthUserEmail,
      })
    );
    const sessionMetadataGroups = metadataGroupsMatchingFilters;
    const scanTime = Date.now() - startScan;

    // Sort metadata by file mtime first (fast), then reconstruct limited set
    const orderedMetadataGroups = sessionMetadataGroups.sort((leftGroup, rightGroup) => {
      const left = this.pickPrimaryMetadataForRecentGroup(leftGroup, agentId);
      const right = this.pickPrimaryMetadataForRecentGroup(rightGroup, agentId);
      const aValue = sortBy === 'startTime' ? left.createdAt : left.lastActivity;
      const bValue = sortBy === 'startTime' ? right.createdAt : right.lastActivity;
      const comparison = aValue.getTime() - bValue.getTime();
      return sortOrder === 'asc' ? comparison : -comparison;
    });

    // Reconstruct conversations in parallel for better performance
    const startReconstruct = Date.now();
    const PARALLEL_BATCH_SIZE = 10;
    const conversations: SessionConversation[] = [];
    const normalizedOffset = Math.max(0, toNonNegativeInt(offset, 0));
    const targetMatchCount = normalizedOffset + Math.max(0, limit) + 1;
    let matchedConversationCount = 0;

    for (
      let i = 0;
      i < orderedMetadataGroups.length && matchedConversationCount < targetMatchCount;
      i += PARALLEL_BATCH_SIZE
    ) {
      const batch = orderedMetadataGroups.slice(i, i + PARALLEL_BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async metadataGroup => {
          const preferredAgentId = (
            agentId ?? this.pickPrimaryMetadataForRecentGroup(metadataGroup, agentId).agentId
          ).trim();
          try {
            return await this.reconstructConversationGroup(metadataGroup, preferredAgentId, {
              includeMessages,
              includeToolExecutions,
              includeFullToolData: false,
            });
          } catch (error) {
            console.warn(
              `⚠️  [SessionHistoryService] Failed to reconstruct conversation for session ${
                metadataGroup[0]?.sessionId ?? 'unknown'
              }:`,
              error
            );
            return null;
          }
        })
      );

      for (const conversation of batchResults) {
        if (!conversation) {
          continue;
        }
        const isHiddenOrEmptyShellConversation =
          this.isHiddenSessionConversation(conversation) ||
          this.isEmptyShellConversationForRecents(conversation);
        const lacksRealUserMessage = !this.hasRealUserMessageForRecents(conversation);
        const isTaskLinkedConversation = this.isTaskLinkedConversationForRecents(conversation);
        if (
          (!includeHidden && isHiddenOrEmptyShellConversation) ||
          (lacksRealUserMessage && !isTaskLinkedConversation)
        ) {
          const sessionContext =
            conversation.sessionContext && typeof conversation.sessionContext === 'object'
              ? (conversation.sessionContext as Record<string, unknown>)
              : undefined;
          const participantAgentIds = Array.isArray(sessionContext?.participantAgentIds)
            ? sessionContext.participantAgentIds.filter(
                value => typeof value === 'string' && value.trim().length > 0
              )
            : [];
          const recentPreviewFramePath =
            typeof sessionContext?.recentPreviewFramePath === 'string'
              ? sessionContext.recentPreviewFramePath.trim()
              : '';
          if (participantAgentIds.length > 1 || recentPreviewFramePath.length > 0) {
            logRecentChatHistoryDebug('recent conversation filtered after merge', {
              sessionId: conversation.id,
              agentId: conversation.agentId,
              participantAgentIds,
              recentPreviewFramePath: recentPreviewFramePath || null,
              totalMessages:
                typeof sessionContext?.totalMessages === 'number'
                  ? sessionContext.totalMessages
                  : null,
              totalToolCalls:
                typeof sessionContext?.totalToolCalls === 'number'
                  ? sessionContext.totalToolCalls
                  : null,
            });
          }
          continue;
        }
        if (
          hasRemoteAuthFilter &&
          !this.matchesRemoteAuthFilters(conversation, {
            apiKeyFilter: normalizedRemoteAuthApiKey,
            userEmailFilter: normalizedRemoteAuthUserEmail,
          })
        ) {
          continue;
        }
        matchedConversationCount += 1;
        if (matchedConversationCount <= normalizedOffset) {
          continue;
        }

        if (conversations.length < limit) {
          conversations.push(this.withTaskLinkedRecentTitle(conversation));
        }
      }
    }
    const reconstructTime = Date.now() - startReconstruct;
    const hasMore = matchedConversationCount > normalizedOffset + conversations.length;

    console.log(
      `⏱️  [ChatHistory] getRecentConversations: scan=${scanTime}ms, reconstruct=${reconstructTime}ms (${conversations.length} sessions, offset=${normalizedOffset}), total=${Date.now() - startTotal}ms`
    );

    // Re-sort by reconstructed lastActivity to ensure consistency with displayed values
    conversations.sort((a, b) => {
      const aValue = sortBy === 'startTime' ? a.startTime : a.lastActivity;
      const bValue = sortBy === 'startTime' ? b.startTime : b.lastActivity;
      const aTime = aValue instanceof Date ? aValue.getTime() : new Date(aValue).getTime();
      const bTime = bValue instanceof Date ? bValue.getTime() : new Date(bValue).getTime();
      const comparison = aTime - bTime;
      return sortOrder === 'asc' ? comparison : -comparison;
    });

    this.lastScanTime = new Date();

    return {
      conversations,
      totalCount: hasRemoteAuthFilter ? matchedConversationCount : sessionMetadataGroups.length,
      hasMore,
      scannedPaths: sessionMetadataGroups.flatMap(group =>
        group.map(metadata => metadata.sessionPath)
      ),
      lastScanTime: this.lastScanTime,
    };
  }

  private pickPrimaryMetadataForRecentGroup(
    metadataGroup: RecentSessionMetadata[],
    requestedAgentId?: string
  ): RecentSessionMetadata {
    const normalizedRequestedAgentId = requestedAgentId?.trim();
    if (normalizedRequestedAgentId) {
      const requestedMatch = metadataGroup.find(
        metadata => metadata.agentId === normalizedRequestedAgentId
      );
      if (requestedMatch && normalizedRequestedAgentId !== ROOT_AGENT_ID) {
        return requestedMatch;
      }
    }

    const sortedNonRoot = metadataGroup
      .filter(metadata => metadata.agentId !== ROOT_AGENT_ID)
      .sort((left, right) => right.lastActivity.getTime() - left.lastActivity.getTime());
    if (sortedNonRoot.length > 0) {
      return sortedNonRoot[0]!;
    }

    if (normalizedRequestedAgentId) {
      const requestedMatch = metadataGroup.find(
        metadata => metadata.agentId === normalizedRequestedAgentId
      );
      if (requestedMatch) {
        return requestedMatch;
      }
    }

    return (
      metadataGroup
        .slice()
        .sort((left, right) => right.lastActivity.getTime() - left.lastActivity.getTime())[0] ??
      metadataGroup[0]
    );
  }

  private async collectRecentSessionMetadataGroups(
    requestedAgentId?: string,
    includeHidden: boolean = false,
    candidateLimit?: number
  ): Promise<RecentSessionMetadata[][]> {
    const baseMetadata = await this.scanAllSessions(requestedAgentId, includeHidden, {
      lightweight: true,
      candidateLimit,
    });
    const metadataGroups = new Map<string, RecentSessionMetadata[]>();

    const addMetadata = (metadata: RecentSessionMetadata) => {
      const existing = metadataGroups.get(metadata.sessionId) ?? [];
      const existingIndex = existing.findIndex(item => item.agentId === metadata.agentId);
      if (existingIndex >= 0) {
        existing[existingIndex] = metadata;
      } else {
        existing.push(metadata);
      }
      metadataGroups.set(metadata.sessionId, existing);
    };

    baseMetadata.forEach(addMetadata);

    return Array.from(metadataGroups.values());
  }

  private isEmptyShellConversationForRecents(conversation: SessionConversation): boolean {
    const sessionContext =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : undefined;
    const messages = conversation.messages ?? [];
    const toolExecutions = conversation.toolExecutions ?? [];
    const totalMessages =
      typeof sessionContext?.totalMessages === 'number' &&
      Number.isFinite(sessionContext.totalMessages)
        ? sessionContext.totalMessages
        : messages.length;
    const totalToolCalls =
      typeof sessionContext?.totalToolCalls === 'number' &&
      Number.isFinite(sessionContext.totalToolCalls)
        ? sessionContext.totalToolCalls
        : toolExecutions.length;
    const hasPreviewText = [
      sessionContext?.firstUserMessage,
      sessionContext?.recentPreviewFirstMessage,
      sessionContext?.recentPreviewLatestMessage,
    ].some(value => typeof value === 'string' && value.trim().length > 0);
    const hasPreviewFrame =
      typeof sessionContext?.recentPreviewFramePath === 'string' &&
      sessionContext.recentPreviewFramePath.trim().length > 0;

    return totalMessages <= 0 && totalToolCalls <= 0 && !hasPreviewText && !hasPreviewFrame;
  }

  private async loadLinkedTaskTitle(taskId?: string | null): Promise<string | undefined> {
    const normalizedTaskId = typeof taskId === 'string' ? taskId.trim() : '';
    if (!normalizedTaskId) {
      return undefined;
    }
    const task = await this.taskService.getTask(normalizedTaskId).catch(() => null);
    const name = typeof task?.name === 'string' ? task.name.trim() : '';
    return name || undefined;
  }

  private getTaskLinkedConversationIdentity(conversation: SessionConversation): {
    taskId: string;
    ticketId: string;
  } {
    const sessionContext =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : undefined;
    const contextTask = asRecord(sessionContext?.task);
    return {
      taskId:
        pickNonEmptyString(
          conversation.taskId,
          sessionContext?.taskId,
          sessionContext?.task_id,
          contextTask?.id,
          contextTask?.taskId
        ) ?? '',
      ticketId:
        pickNonEmptyString(
          sessionContext?.ticketId,
          sessionContext?.ticket_id,
          contextTask?.ticketId,
          contextTask?.ticket_id
        ) ?? '',
    };
  }

  private isTaskLinkedConversationForRecents(conversation: SessionConversation): boolean {
    const identity = this.getTaskLinkedConversationIdentity(conversation);
    return identity.taskId.length > 0 || identity.ticketId.length > 0;
  }

  private withTaskLinkedRecentTitle(conversation: SessionConversation): SessionConversation {
    const { ticketId } = this.getTaskLinkedConversationIdentity(conversation);
    const title = stripPastedTags(conversation.title ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!ticketId || !title) {
      return conversation;
    }
    const prefix = `${ticketId}:`;
    if (title.toLowerCase().startsWith(prefix.toLowerCase())) {
      return conversation;
    }
    return {
      ...conversation,
      title: `${ticketId}: ${title}`,
    };
  }

  private hasRealUserMessageForRecents(conversation: SessionConversation): boolean {
    const sessionContext =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : undefined;

    if (
      (conversation.messages ?? []).some(
        message => message.role === 'user' && message.hidden !== true
      )
    ) {
      return true;
    }

    const firstUserMessage =
      typeof sessionContext?.firstUserMessage === 'string'
        ? sessionContext.firstUserMessage.trim()
        : '';
    if (firstUserMessage.length > 0) {
      return true;
    }

    const recentPreviewFirstMessage =
      typeof sessionContext?.recentPreviewFirstMessage === 'string'
        ? sessionContext.recentPreviewFirstMessage.trim()
        : '';
    if (recentPreviewFirstMessage.length > 0) {
      return true;
    }

    const recentPreviewLatestMessage =
      typeof sessionContext?.recentPreviewLatestMessage === 'string'
        ? sessionContext.recentPreviewLatestMessage.trim()
        : '';
    if (recentPreviewLatestMessage.length > 0) {
      return true;
    }

    const hasRecordedMessageCount =
      typeof sessionContext?.totalMessages === 'number' &&
      Number.isFinite(sessionContext.totalMessages) &&
      sessionContext.totalMessages > 0;
    if (hasRecordedMessageCount) {
      return true;
    }

    const hasLastMessageActivity =
      typeof sessionContext?.lastMessageActivity === 'number'
        ? Number.isFinite(sessionContext.lastMessageActivity)
        : typeof sessionContext?.lastMessageActivity === 'string'
          ? Number.isFinite(Date.parse(sessionContext.lastMessageActivity))
          : false;
    if (hasLastMessageActivity) {
      return true;
    }

    if (
      sessionContext?.hiddenUntilUserMessage === true ||
      sessionContext?.awaitingUserMessage === true
    ) {
      return false;
    }

    return false;
  }

  private matchesRemoteAuthFilters(
    conversation: SessionConversation,
    filters: {
      apiKeyFilter: string;
      userEmailFilter: string;
    }
  ): boolean {
    const sessionContext =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : undefined;
    let remoteAuth =
      sessionContext?.remoteAuth && typeof sessionContext.remoteAuth === 'object'
        ? (sessionContext.remoteAuth as Record<string, unknown>)
        : undefined;
    if (!remoteAuth && typeof conversation.sessionPath === 'string' && conversation.sessionPath) {
      const configRemoteAuth = normalizeRemoteAuthMetadata(
        readSessionConfig(conversation.sessionPath)?.remoteAuth
      );
      remoteAuth =
        configRemoteAuth && typeof configRemoteAuth === 'object'
          ? (configRemoteAuth as Record<string, unknown>)
          : undefined;
    }

    if (!remoteAuth) {
      return false;
    }

    const hasApiKeyFilter = filters.apiKeyFilter.length > 0;
    const hasUserEmailFilter = filters.userEmailFilter.length > 0;

    let apiKeyMatches = false;
    let userEmailMatches = false;

    if (filters.apiKeyFilter) {
      const apiKeyCandidates = [
        pickNonEmptyString(remoteAuth.apiKeyId),
        pickNonEmptyString(remoteAuth.apiKeyName),
        pickNonEmptyString(remoteAuth.apiKeyHint),
      ]
        .filter((value): value is string => Boolean(value))
        .map(value => value.toLowerCase());
      apiKeyMatches = apiKeyCandidates.some(value => value.includes(filters.apiKeyFilter));
    }

    if (filters.userEmailFilter) {
      const remoteAuthUserEmail = pickNonEmptyString(remoteAuth.userEmail)?.toLowerCase() ?? '';
      userEmailMatches =
        remoteAuthUserEmail.length > 0 && remoteAuthUserEmail === filters.userEmailFilter;
    }

    if (hasApiKeyFilter && hasUserEmailFilter) {
      return apiKeyMatches || userEmailMatches;
    }

    if (hasApiKeyFilter) {
      return apiKeyMatches;
    }

    if (hasUserEmailFilter) {
      return userEmailMatches;
    }

    return true;
  }

  private matchesRecentMetadataFilters(
    metadataGroup: RecentSessionMetadata[],
    filters: {
      workspaceId: string;
      apiKeyFilter: string;
      userEmailFilter: string;
    }
  ): boolean {
    if (filters.workspaceId) {
      const workspaceMatches = metadataGroup.some(
        metadata => metadata.workspaceId?.trim() === filters.workspaceId
      );
      if (!workspaceMatches) {
        return false;
      }
    }

    if (!filters.apiKeyFilter && !filters.userEmailFilter) {
      return true;
    }

    return metadataGroup.some(metadata => {
      const remoteAuth =
        metadata.remoteAuth && typeof metadata.remoteAuth === 'object'
          ? (metadata.remoteAuth as Record<string, unknown>)
          : null;
      if (!remoteAuth) {
        return false;
      }

      let apiKeyMatches = false;
      let userEmailMatches = false;
      if (filters.apiKeyFilter) {
        const apiKeyCandidates = [
          pickNonEmptyString(remoteAuth.apiKeyId),
          pickNonEmptyString(remoteAuth.apiKeyName),
          pickNonEmptyString(remoteAuth.apiKeyHint),
        ]
          .filter((value): value is string => Boolean(value))
          .map(value => value.toLowerCase());
        apiKeyMatches = apiKeyCandidates.some(value => value.includes(filters.apiKeyFilter));
      }

      if (filters.userEmailFilter) {
        const remoteAuthUserEmail = pickNonEmptyString(remoteAuth.userEmail)?.toLowerCase() ?? '';
        userEmailMatches =
          remoteAuthUserEmail.length > 0 && remoteAuthUserEmail === filters.userEmailFilter;
      }

      if (filters.apiKeyFilter && filters.userEmailFilter) {
        return apiKeyMatches || userEmailMatches;
      }
      return filters.apiKeyFilter ? apiKeyMatches : userEmailMatches;
    });
  }

  private isHiddenSessionConversation(conversation: SessionConversation): boolean {
    if (
      isCompletionProofVerifierSessionId(conversation.id) ||
      isCompletionProofVerifierAgentId(conversation.agentId)
    ) {
      return true;
    }
    const sessionContext =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : undefined;
    if (sessionContext?.hidden === true) {
      return true;
    }

    const sessionPath =
      typeof conversation.sessionPath === 'string' ? conversation.sessionPath : '';
    if (!sessionPath) {
      return false;
    }

    const hiddenToken = `${path.sep}hidden${path.sep}`;
    return sessionPath.includes(hiddenToken) || sessionPath.endsWith(`${path.sep}hidden`);
  }

  private discoverAgentCandidatesForSession(requestedAgentId: string, sessionId: string): string[] {
    const normalizedRequestedAgentId = requestedAgentId.trim();
    const candidates: string[] = [];
    const pushCandidate = (agentId: string) => {
      const normalized = agentId.trim();
      if (!normalized || candidates.includes(normalized)) {
        return;
      }
      const sessionPath = this.storageManager.getFullFilePath([
        'agents',
        normalized,
        'sessions',
        sessionId,
      ]);
      if (fs.existsSync(sessionPath)) {
        candidates.push(normalized);
      }
    };

    pushCandidate(normalizedRequestedAgentId);
    if (normalizedRequestedAgentId !== ROOT_AGENT_ID) {
      pushCandidate(ROOT_AGENT_ID);
    }

    return candidates;
  }

  private mergeConversationsAcrossAgents(
    requestedAgentId: string,
    conversations: SessionConversation[]
  ): SessionConversation | null {
    if (conversations.length === 0) {
      return null;
    }
    if (conversations.length === 1) {
      return conversations[0] ?? null;
    }

    const hasVisibleUserMessage = (conversation: SessionConversation): boolean =>
      (conversation.messages ?? []).some(
        message => message.role === 'user' && message.hidden !== true
      );

    const contentfulConversations = conversations.filter(hasVisibleUserMessage);
    const sortedContentfulNonRootConversations = contentfulConversations
      .filter(conversation => conversation.agentId && conversation.agentId !== ROOT_AGENT_ID)
      .sort((left, right) => right.lastActivity.getTime() - left.lastActivity.getTime());
    const sortedNonRootConversations = conversations
      .filter(conversation => conversation.agentId && conversation.agentId !== ROOT_AGENT_ID)
      .sort((left, right) => right.lastActivity.getTime() - left.lastActivity.getTime());
    // The requested agent's slice owns the session metadata even when its timeline is empty.
    // Follow-up turns can be persisted in a collaborating/root slice; choosing that contentful
    // slice as primary would replace an explicit title and original first message.
    const primaryConversation =
      (requestedAgentId !== ROOT_AGENT_ID
        ? conversations.find(conversation => conversation.agentId === requestedAgentId)
        : null) ??
      sortedContentfulNonRootConversations[0] ??
      contentfulConversations.find(conversation => conversation.agentId === ROOT_AGENT_ID) ??
      sortedNonRootConversations[0] ??
      conversations.find(conversation => conversation.agentId === ROOT_AGENT_ID) ??
      conversations[0];
    if (!primaryConversation) {
      return null;
    }

    const mergedMessages: SessionMessage[] = [];
    const seenMessageKeys = new Set<string>();
    const mergedToolExecutions: ToolExecutionRecord[] = [];
    const toolExecutionIndexByKey = new Map<string, number>();
    const mergedLiveStreamSnapshots: Record<string, LiveStream> = {};
    let lastActivity = primaryConversation.lastActivity;
    let pausedAction = primaryConversation.pausedAction ?? null;
    let followUpSuggestions = primaryConversation.followUpSuggestions;
    let bugs = primaryConversation.bugs;

    for (const conversation of conversations) {
      if (conversation.lastActivity > lastActivity) {
        lastActivity = conversation.lastActivity;
      }
      if (!pausedAction && conversation.pausedAction) {
        pausedAction = conversation.pausedAction;
      }
      if (
        (!followUpSuggestions || followUpSuggestions.length === 0) &&
        conversation.followUpSuggestions
      ) {
        followUpSuggestions = conversation.followUpSuggestions;
      }
      if ((!bugs || bugs.length === 0) && conversation.bugs) {
        bugs = conversation.bugs;
      }

      for (const message of conversation.messages ?? []) {
        const key = messageIdentityKey(message);
        if (seenMessageKeys.has(key)) {
          continue;
        }
        seenMessageKeys.add(key);
        mergedMessages.push(message);
      }

      for (const toolExecution of conversation.toolExecutions ?? []) {
        const key = toolExecutionIdentityKey(toolExecution);
        const existingIndex = toolExecutionIndexByKey.get(key);
        if (existingIndex === undefined) {
          toolExecutionIndexByKey.set(key, mergedToolExecutions.length);
          mergedToolExecutions.push(toolExecution);
          continue;
        }
        const existing = mergedToolExecutions[existingIndex];
        mergedToolExecutions[existingIndex] = {
          ...existing,
          ...toolExecution,
          metadata: {
            ...(existing.metadata as Record<string, any> | undefined),
            ...(toolExecution.metadata as Record<string, any> | undefined),
          },
        } as ToolExecutionRecord;
      }

      for (const [streamId, snapshot] of Object.entries(conversation.liveStreamSnapshots ?? {})) {
        if (!mergedLiveStreamSnapshots[streamId]) {
          mergedLiveStreamSnapshots[streamId] = snapshot;
        }
      }
    }

    mergedMessages.sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime());
    mergedToolExecutions.sort(
      (left, right) => left.timestamp.getTime() - right.timestamp.getTime()
    );

    const mergedSessionContext = this.mergeSessionContextAcrossAgents(
      primaryConversation,
      conversations,
      mergedMessages,
      mergedToolExecutions,
      pausedAction
    );
    const canonicalSessionPath = resolveSessionPath(this.storageManager, {
      sessionId: primaryConversation.id,
    });
    const canonicalConversation = conversations.find(
      conversation => path.resolve(conversation.sessionPath) === path.resolve(canonicalSessionPath)
    );
    const pickNonGenericTitle = (
      ...titles: Array<string | null | undefined>
    ): string | undefined => {
      for (const title of titles) {
        const trimmed = title?.trim();
        if (trimmed && !this.isGenericConversationTitle(trimmed)) {
          return trimmed;
        }
      }
      return undefined;
    };
    const mergedTitle = pickNonGenericTitle(
      canonicalConversation?.title,
      primaryConversation.title,
      ...conversations.map(conversation => conversation.title)
    );

    return {
      ...primaryConversation,
      ...(mergedTitle ? { title: mergedTitle } : {}),
      agentId: primaryConversation.agentId || requestedAgentId,
      lastActivity,
      messages: mergedMessages,
      toolExecutions: mergedToolExecutions,
      pausedAction,
      sessionContext: mergedSessionContext,
      ...(Object.keys(mergedLiveStreamSnapshots).length > 0
        ? { liveStreamSnapshots: mergedLiveStreamSnapshots }
        : {}),
      ...(followUpSuggestions ? { followUpSuggestions } : {}),
      ...(bugs ? { bugs } : {}),
    };
  }

  private mergeSessionContextAcrossAgents(
    primaryConversation: SessionConversation,
    conversations: SessionConversation[],
    mergedMessages: SessionMessage[],
    mergedToolExecutions: ToolExecutionRecord[],
    pausedAction: SessionConversation['pausedAction']
  ): SessionConversation['sessionContext'] {
    const primaryContext = {
      ...(primaryConversation.sessionContext ?? {}),
    } as SessionConversation['sessionContext'] & Record<string, unknown>;

    const participantAgentIds: string[] = [];
    const participantAgentNames: string[] = [];
    const seenAgentIds = new Set<string>();
    let mergedLastMessageActivity: number | undefined;
    let aggregatedTotalMessages = 0;
    let hasAggregatedTotalMessages = false;
    let aggregatedLoadedMessageCount = 0;
    let hasAggregatedLoadedMessageCount = false;
    let aggregatedTotalToolCalls = 0;
    let hasAggregatedTotalToolCalls = false;
    let aggregatedLoadedToolExecutionCount = 0;
    let hasAggregatedLoadedToolExecutionCount = false;
    let aggregatedHasOlderMessages = false;
    let aggregatedHasOlderToolExecutions = false;
    let aggregatedNextMessageOffset = 0;
    let aggregatedNextToolExecutionOffset = 0;
    let aggregatedHasError = false;
    let aggregatedHasPendingApproval = isNativeApprovalPausedAction(pausedAction);
    let bestPreviewFramePath: string | undefined;
    let bestPreviewPriority = Number.NEGATIVE_INFINITY;
    const isGenericUserPreview = (value?: string | null): boolean =>
      !value?.trim() || this.isGenericConversationTitle(value);
    let mergedFirstUserMessage =
      typeof primaryContext.firstUserMessage === 'string' &&
      !isGenericUserPreview(primaryContext.firstUserMessage)
        ? primaryContext.firstUserMessage.trim()
        : undefined;
    let mergedRecentPreviewFirstMessage =
      typeof primaryContext.recentPreviewFirstMessage === 'string' &&
      !isGenericUserPreview(primaryContext.recentPreviewFirstMessage)
        ? primaryContext.recentPreviewFirstMessage.trim()
        : undefined;
    let bestPreviewLatestMessage: string | undefined;
    let bestPreviewLatestKind: string | undefined;
    let bestPreviewLatestIsReasoning: boolean | undefined;

    for (const conversation of conversations) {
      if (conversation.agentId && !seenAgentIds.has(conversation.agentId)) {
        seenAgentIds.add(conversation.agentId);
        participantAgentIds.push(conversation.agentId);
        participantAgentNames.push(conversation.agentName);
      }

      const context =
        conversation.sessionContext && typeof conversation.sessionContext === 'object'
          ? (conversation.sessionContext as Record<string, unknown>)
          : undefined;
      const lastMessageActivity =
        typeof context?.lastMessageActivity === 'number' &&
        Number.isFinite(context.lastMessageActivity)
          ? context.lastMessageActivity
          : undefined;
      if (
        typeof lastMessageActivity === 'number' &&
        (mergedLastMessageActivity === undefined || lastMessageActivity > mergedLastMessageActivity)
      ) {
        mergedLastMessageActivity = lastMessageActivity;
      }
      if (typeof context?.totalMessages === 'number' && Number.isFinite(context.totalMessages)) {
        aggregatedTotalMessages += context.totalMessages;
        hasAggregatedTotalMessages = true;
      }
      if (
        typeof context?.loadedMessageCount === 'number' &&
        Number.isFinite(context.loadedMessageCount)
      ) {
        aggregatedLoadedMessageCount += context.loadedMessageCount;
        hasAggregatedLoadedMessageCount = true;
      }
      if (typeof context?.totalToolCalls === 'number' && Number.isFinite(context.totalToolCalls)) {
        aggregatedTotalToolCalls += context.totalToolCalls;
        hasAggregatedTotalToolCalls = true;
      }
      if (
        typeof context?.loadedToolExecutionCount === 'number' &&
        Number.isFinite(context.loadedToolExecutionCount)
      ) {
        aggregatedLoadedToolExecutionCount += context.loadedToolExecutionCount;
        hasAggregatedLoadedToolExecutionCount = true;
      }
      if (context?.hasOlderMessages === true) {
        aggregatedHasOlderMessages = true;
      }
      if (context?.hasOlderToolExecutions === true) {
        aggregatedHasOlderToolExecutions = true;
      }
      if (
        typeof context?.nextMessageOffset === 'number' &&
        Number.isFinite(context.nextMessageOffset)
      ) {
        aggregatedNextMessageOffset = Math.max(
          aggregatedNextMessageOffset,
          context.nextMessageOffset
        );
      }
      if (
        typeof context?.nextToolExecutionOffset === 'number' &&
        Number.isFinite(context.nextToolExecutionOffset)
      ) {
        aggregatedNextToolExecutionOffset = Math.max(
          aggregatedNextToolExecutionOffset,
          context.nextToolExecutionOffset
        );
      }
      if (context?.hasError === true) {
        aggregatedHasError = true;
      }
      if (context?.hasPendingApproval === true) {
        aggregatedHasPendingApproval = true;
      }
      if (!mergedFirstUserMessage || isGenericUserPreview(mergedFirstUserMessage)) {
        const firstUserMessage =
          typeof context?.firstUserMessage === 'string' &&
          !isGenericUserPreview(context.firstUserMessage)
            ? context.firstUserMessage.trim()
            : undefined;
        if (firstUserMessage) {
          mergedFirstUserMessage = firstUserMessage;
        }
      }
      if (
        !mergedRecentPreviewFirstMessage ||
        isGenericUserPreview(mergedRecentPreviewFirstMessage)
      ) {
        const recentPreviewFirstMessage =
          typeof context?.recentPreviewFirstMessage === 'string' &&
          !isGenericUserPreview(context.recentPreviewFirstMessage)
            ? context.recentPreviewFirstMessage.trim()
            : undefined;
        if (recentPreviewFirstMessage) {
          mergedRecentPreviewFirstMessage = recentPreviewFirstMessage;
        }
      }

      const previewFramePath =
        typeof context?.recentPreviewFramePath === 'string' &&
        context.recentPreviewFramePath.trim().length > 0
          ? context.recentPreviewFramePath.trim()
          : undefined;
      if (previewFramePath) {
        const previewPriority = lastMessageActivity ?? conversation.lastActivity.getTime();
        if (previewPriority >= bestPreviewPriority) {
          bestPreviewPriority = previewPriority;
          bestPreviewFramePath = previewFramePath;
          bestPreviewLatestMessage =
            typeof context?.recentPreviewLatestMessage === 'string' &&
            context.recentPreviewLatestMessage.trim().length > 0
              ? context.recentPreviewLatestMessage.trim()
              : bestPreviewLatestMessage;
          bestPreviewLatestKind =
            typeof context?.recentPreviewLatestKind === 'string' &&
            context.recentPreviewLatestKind.trim().length > 0
              ? context.recentPreviewLatestKind.trim()
              : bestPreviewLatestKind;
          bestPreviewLatestIsReasoning =
            typeof context?.recentPreviewLatestIsReasoning === 'boolean'
              ? context.recentPreviewLatestIsReasoning
              : bestPreviewLatestIsReasoning;
        }
      }
    }

    if (RECENT_CHAT_HISTORY_DEBUG && conversations.length > 1) {
      const previewCandidates = conversations.map(conversation => {
        const context =
          conversation.sessionContext && typeof conversation.sessionContext === 'object'
            ? (conversation.sessionContext as Record<string, unknown>)
            : undefined;
        return {
          agentId: conversation.agentId,
          agentName: conversation.agentName,
          recentPreviewFramePath:
            typeof context?.recentPreviewFramePath === 'string'
              ? context.recentPreviewFramePath
              : null,
          recentPreviewLatestMessage:
            typeof context?.recentPreviewLatestMessage === 'string'
              ? context.recentPreviewLatestMessage
              : null,
          totalMessages: typeof context?.totalMessages === 'number' ? context.totalMessages : null,
          totalToolCalls:
            typeof context?.totalToolCalls === 'number' ? context.totalToolCalls : null,
        };
      });
      logRecentChatHistoryDebug('cross-agent recent preview merge', {
        sessionId: primaryConversation.id,
        requestedAgentId: primaryConversation.agentId,
        participants: participantAgentIds,
        selectedPreviewFramePath: bestPreviewFramePath ?? null,
        previewCandidates,
      });
    }

    return {
      ...primaryContext,
      totalMessages:
        mergedMessages.length > 0
          ? mergedMessages.length
          : hasAggregatedTotalMessages
            ? aggregatedTotalMessages
            : primaryContext.totalMessages,
      loadedMessageCount:
        mergedMessages.length > 0
          ? mergedMessages.length
          : hasAggregatedLoadedMessageCount
            ? aggregatedLoadedMessageCount
            : primaryContext.loadedMessageCount,
      hasOlderMessages: aggregatedHasOlderMessages || primaryContext.hasOlderMessages === true,
      nextMessageOffset: Math.max(
        aggregatedNextMessageOffset,
        typeof primaryContext.nextMessageOffset === 'number' ? primaryContext.nextMessageOffset : 0
      ),
      totalToolCalls:
        mergedToolExecutions.length > 0
          ? mergedToolExecutions.length
          : hasAggregatedTotalToolCalls
            ? aggregatedTotalToolCalls
            : primaryContext.totalToolCalls,
      loadedToolExecutionCount:
        mergedToolExecutions.length > 0
          ? mergedToolExecutions.length
          : hasAggregatedLoadedToolExecutionCount
            ? aggregatedLoadedToolExecutionCount
            : primaryContext.loadedToolExecutionCount,
      hasOlderToolExecutions:
        aggregatedHasOlderToolExecutions || primaryContext.hasOlderToolExecutions === true,
      nextToolExecutionOffset: Math.max(
        aggregatedNextToolExecutionOffset,
        typeof primaryContext.nextToolExecutionOffset === 'number'
          ? primaryContext.nextToolExecutionOffset
          : 0
      ),
      hasError:
        aggregatedHasError ||
        mergedToolExecutions.some(toolExecution => toolExecution.isError) ||
        primaryContext.hasError === true,
      hasPendingApproval: aggregatedHasPendingApproval,
      ...(mergedLastMessageActivity !== undefined
        ? { lastMessageActivity: mergedLastMessageActivity }
        : {}),
      ...(mergedFirstUserMessage ? { firstUserMessage: mergedFirstUserMessage } : {}),
      ...(mergedRecentPreviewFirstMessage
        ? { recentPreviewFirstMessage: mergedRecentPreviewFirstMessage }
        : {}),
      ...(bestPreviewFramePath ? { recentPreviewFramePath: bestPreviewFramePath } : {}),
      ...(bestPreviewLatestMessage ? { recentPreviewLatestMessage: bestPreviewLatestMessage } : {}),
      ...(bestPreviewLatestKind ? { recentPreviewLatestKind: bestPreviewLatestKind } : {}),
      ...(typeof bestPreviewLatestIsReasoning === 'boolean'
        ? { recentPreviewLatestIsReasoning: bestPreviewLatestIsReasoning }
        : {}),
      ...(participantAgentIds.length > 0 ? { participantAgentIds } : {}),
      ...(participantAgentNames.length > 0 ? { participantAgentNames } : {}),
    };
  }

  private pinOriginalUserAskIfMissing(
    messages: SessionMessage[],
    originalUserAsk: SessionMessage | null | undefined
  ): SessionMessage[] {
    if (!originalUserAsk) {
      return messages;
    }
    if (
      messages.some(message => messageIdentityKey(message) === messageIdentityKey(originalUserAsk))
    ) {
      return messages;
    }
    return [originalUserAsk, ...messages];
  }

  private async loadOriginalVisibleUserAsk(
    metadataGroup: SessionMetadata[]
  ): Promise<SessionMessage | null> {
    const candidates = (
      await Promise.all(
        metadataGroup.map(async metadata => {
          const [originalUserAsk] = await this.loadConversationMessages(metadata.sessionPath, [], {
            readLimit: 1,
            onlyUserMessages: true,
            fromOldest: true,
          });
          return originalUserAsk ?? null;
        })
      )
    ).filter((message): message is SessionMessage => Boolean(message));
    if (candidates.length === 0) {
      return null;
    }
    candidates.sort(
      (left, right) => new Date(left.timestamp).getTime() - new Date(right.timestamp).getTime()
    );
    return candidates[0] ?? null;
  }

  private async reconstructConversationGroup(
    metadataGroup: SessionMetadata[],
    requestedAgentId: string,
    options: ConversationHydrationOptions
  ): Promise<SessionConversation | null> {
    if (metadataGroup.length === 0) {
      return null;
    }
    if (metadataGroup.length === 1) {
      return this.reconstructConversation(metadataGroup[0], options);
    }

    // Each agent owns a distinct timeline slice for shared sessions. Fetch a bounded
    // global-window candidate from every slice, merge chronologically, then apply the
    // requested offset exactly once. Passing the caller's offset into every slice and
    // projecting again after merge double-applies pagination and can turn a non-empty
    // older page into an empty terminal page.
    const messageOffset = toNonNegativeInt(options.messageOffset, 0);
    const toolExecutionOffset = toNonNegativeInt(options.toolExecutionOffset, 0);
    const groupedHydrationOptions: ConversationHydrationOptions = {
      ...options,
      messageOffset: 0,
      toolExecutionOffset: 0,
      ...(options.messageLimit !== undefined
        ? { messageLimit: messageOffset + Math.max(0, options.messageLimit) + 1 }
        : {}),
      ...(options.toolExecutionLimit !== undefined
        ? {
            toolExecutionLimit: toolExecutionOffset + Math.max(0, options.toolExecutionLimit) + 1,
          }
        : {}),
    };
    const conversations = await Promise.all(
      metadataGroup.map(metadata => this.reconstructConversation(metadata, groupedHydrationOptions))
    );
    const mergedConversation = this.mergeConversationsAcrossAgents(
      requestedAgentId,
      conversations.filter((conversation): conversation is SessionConversation =>
        Boolean(conversation)
      )
    );
    if (!mergedConversation) {
      return null;
    }
    const mergedHasOlderMessages = mergedConversation.sessionContext?.hasOlderMessages === true;
    const mergedHasOlderToolExecutions =
      mergedConversation.sessionContext?.hasOlderToolExecutions === true;
    const projected = this.projectConversationForOptions(mergedConversation, options, {
      // These are honest bounded lower bounds. One extra unseen item is enough to
      // retain the continuation signal without scanning complete shared histories.
      totalMessages: mergedConversation.messages.length + (mergedHasOlderMessages ? 1 : 0),
      totalToolExecutions:
        mergedConversation.toolExecutions.length + (mergedHasOlderToolExecutions ? 1 : 0),
    });
    // reconstructConversation pins the original ask onto each slice, but the grouped
    // newest-page projection then drops that oldest message. Re-pin after projection so
    // shared Agle task chats still have a user turn at the top of the first page.
    if (options.includeMessages && messageOffset === 0 && projected.messages.length > 0) {
      const originalUserAsk = await this.loadOriginalVisibleUserAsk(metadataGroup);
      return {
        ...projected,
        messages: this.pinOriginalUserAskIfMissing(projected.messages, originalUserAsk),
      };
    }
    return projected;
  }

  /**
   * Get a specific conversation by session ID
   */
  async getConversationById(
    sessionId: string,
    agentId?: string | null,
    options: Partial<ConversationHydrationOptions> = {}
  ): Promise<SessionConversation | null> {
    // All clients requesting the same page share its file hydration. Authorization remains at
    // each caller's boundary; scope, projection and invalidation generation are part of identity.
    // Keep only unfinished work so an external runtime's updates are visible on the next read.
    const key = JSON.stringify([
      this.recentConversationCacheGeneration,
      sessionId,
      agentId?.trim() || null,
      options.includeMessages ?? true,
      options.includeToolExecutions ?? true,
      options.includeFullToolData ?? false,
      options.messageLimit,
      options.messageOffset,
      options.toolExecutionLimit,
      options.toolExecutionOffset,
    ]);
    let request = this.conversationDetailInFlight.get(key);
    if (!request) {
      const pending = Promise.resolve()
        .then(() => this.loadConversationById(sessionId, agentId, options))
        .finally(() => {
          if (this.conversationDetailInFlight.get(key) === pending) {
            this.conversationDetailInFlight.delete(key);
          }
        });
      this.conversationDetailInFlight.set(key, pending);
      request = pending;
    }
    // Routers enrich/filter their response. Never let one client mutate another client's page.
    return structuredClone(await request);
  }

  private async loadConversationById(
    sessionId: string,
    agentId?: string | null,
    options: Partial<ConversationHydrationOptions> = {}
  ): Promise<SessionConversation | null> {
    const includeToolExecutions = options.includeToolExecutions ?? true;
    const includeFullToolData = options.includeFullToolData ?? false;
    const toolExecutionLimit =
      includeToolExecutions &&
      includeFullToolData &&
      options.toolExecutionLimit === undefined &&
      options.toolExecutionOffset === undefined
        ? DEFAULT_FULL_TOOL_DATA_TOOL_EXECUTION_LIMIT
        : options.toolExecutionLimit;
    const hydrationOptions: ConversationHydrationOptions = {
      includeMessages: options.includeMessages ?? true,
      includeToolExecutions,
      includeFullToolData,
      messageLimit: options.messageLimit,
      messageOffset: options.messageOffset,
      toolExecutionLimit,
      toolExecutionOffset: options.toolExecutionOffset,
    };
    const requestedAgentId = agentId?.trim() || null;
    const canonicalSessionPath = this.storageManager.getFullFilePath(['sessions', sessionId], {
      ensureParent: false,
    });
    const canonicalAgentId = fs.existsSync(canonicalSessionPath)
      ? readSessionAgentIdFromPath(canonicalSessionPath)
      : null;
    // A stale workspace default can leave an empty directory under another agent.
    // That lookup hint must not replace the owner recorded by the canonical session.
    const ownerAgentId = canonicalAgentId ?? requestedAgentId;
    let sessionPath = resolveSessionPath(this.storageManager, {
      sessionId,
      ...(ownerAgentId ? { agentId: ownerAgentId } : {}),
    });
    if (!fs.existsSync(sessionPath) && canonicalAgentId) {
      // An agent id is only a lookup hint. Migrated/canonical sessions remain addressable by
      // their stable session id even when a stale caller supplies the wrong agent scope.
      sessionPath = canonicalSessionPath;
    }
    const resolvedAgentId =
      canonicalAgentId ?? readSessionAgentIdFromPath(sessionPath) ?? requestedAgentId;

    logRecentChatHistoryDebug('getConversationById request', {
      sessionId,
      agentId: requestedAgentId,
      resolvedAgentId,
      sessionPath,
      includeMessages: hydrationOptions.includeMessages,
      includeToolExecutions: hydrationOptions.includeToolExecutions,
      includeFullToolData: hydrationOptions.includeFullToolData,
      messageLimit: hydrationOptions.messageLimit ?? null,
      messageOffset: hydrationOptions.messageOffset ?? 0,
      toolExecutionLimit: hydrationOptions.toolExecutionLimit ?? null,
      toolExecutionOffset: hydrationOptions.toolExecutionOffset ?? 0,
    });

    if (!fs.existsSync(sessionPath) || !resolvedAgentId) {
      console.warn('[SessionHistoryService] Session not found:', sessionPath);
      return null;
    }

    const canonicalSessionsPath = this.storageManager.getFullFilePath(['sessions'], {
      ensureParent: false,
    });
    const isCanonicalSession = path.dirname(sessionPath) === canonicalSessionsPath;
    let metadataGroup: SessionMetadata[];
    if (isCanonicalSession) {
      metadataGroup = [
        await this.parseSessionMetadataAsync(sessionPath, resolvedAgentId, sessionId),
      ];
    } else {
      const candidateAgentIds = this.discoverAgentCandidatesForSession(resolvedAgentId, sessionId);
      const metadataCandidates = candidateAgentIds.map(candidateAgentId => ({
        agentId: candidateAgentId,
        sessionPath: this.storageManager.getFullFilePath([
          'agents',
          candidateAgentId,
          'sessions',
          sessionId,
        ]),
      }));
      // Some active task sessions still persist audited user/assistant handoffs in the canonical
      // session tree while provider/tool activity remains in the agent-owned tree. When the
      // canonical record proves the same owner, merge it as another timeline slice so neither
      // side of the conversation disappears during remote hydration.
      if (
        canonicalSessionPath !== sessionPath &&
        canonicalAgentId === resolvedAgentId &&
        hasSessionTimelineEntries(canonicalSessionPath)
      ) {
        metadataCandidates.push({
          agentId: canonicalAgentId,
          sessionPath: canonicalSessionPath,
        });
      }
      metadataGroup = await Promise.all(
        metadataCandidates.map(candidate =>
          this.parseSessionMetadataAsync(candidate.sessionPath, candidate.agentId, sessionId)
        )
      );
    }
    const conversation = await this.reconstructConversationGroup(
      metadataGroup,
      resolvedAgentId,
      hydrationOptions
    );

    if (conversation) {
      if (!hydrationOptions.includeMessages && !hydrationOptions.includeToolExecutions) {
        if (this.conversationCache.size >= ChatHistoryService.CONVERSATION_CACHE_MAX_SIZE) {
          const firstKey = this.conversationCache.keys().next().value;
          if (firstKey) {
            this.conversationCache.delete(firstKey);
          }
        }
        this.conversationCache.set(buildScopedSessionKey(conversation.agentId, sessionId), {
          conversation,
          mtime: this.getSessionLastModified(conversation.sessionPath),
          version: ChatHistoryService.CONVERSATION_CACHE_VERSION,
          includesMessages: false,
          includesToolExecutions: false,
          includesFullToolData: false,
        });
      }
      logRecentChatHistoryDebug('getConversationById response', {
        sessionId,
        agentId: conversation.agentId,
        messageCount: conversation.messages?.length ?? 0,
        toolExecutionCount: conversation.toolExecutions?.length ?? 0,
        loadedMessages: conversation.sessionContext?.loadedMessageCount ?? null,
        totalMessages: conversation.sessionContext?.totalMessages ?? null,
        hasOlderMessages: conversation.sessionContext?.hasOlderMessages ?? null,
        loadedToolExecutions: conversation.sessionContext?.loadedToolExecutionCount ?? null,
        totalToolExecutions: conversation.sessionContext?.totalToolCalls ?? null,
        hasOlderToolExecutions: conversation.sessionContext?.hasOlderToolExecutions ?? null,
      });
      return conversation;
    }

    logRecentChatHistoryDebug('getConversationById response null', {
      sessionId,
      agentId: requestedAgentId,
      resolvedAgentId,
    });
    return null;
  }

  /**
   * Scan canonical session directories under userData/sessions.
   * Recents must not walk leftover agents/<agentId>/sessions archives.
   */
  private async scanAllSessions(
    agentId?: string,
    includeHidden: boolean = false,
    options?: { lightweight?: boolean; candidateLimit?: number }
  ): Promise<SessionMetadata[]> {
    const now = Date.now();
    const lightweight = options?.lightweight === true;
    const candidateLimit =
      typeof options?.candidateLimit === 'number' && options.candidateLimit > 0
        ? Math.max(1, Math.floor(options.candidateLimit))
        : undefined;

    if (!candidateLimit && agentId) {
      const cached = lightweight
        ? this.sessionMetadataCache.byAgentLightweight.get(agentId)
        : this.sessionMetadataCache.byAgent.get(agentId);
      if (cached && now - cached.timestamp < ChatHistoryService.SESSION_CACHE_TTL_MS) {
        return cached.data;
      }
    } else if (!candidateLimit) {
      const cached = lightweight
        ? this.sessionMetadataCache.allAgentsLightweight
        : this.sessionMetadataCache.allAgents;
      if (cached && now - cached.timestamp < ChatHistoryService.SESSION_CACHE_TTL_MS) {
        return cached.data;
      }
    }

    const sessionsPath = this.storageManager.getFullFilePath(['sessions'], { ensureParent: false });
    let entries: fs.Dirent[] = [];
    try {
      entries = await fsPromises.readdir(sessionsPath, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const sessionDirs = await this.selectRecentSessionDirectoryNames(
      sessionsPath,
      entries.filter(
        entry =>
          entry.isDirectory() &&
          (includeHidden ||
            (entry.name !== HIDDEN_SESSION_ID && !isCompletionProofVerifierSessionId(entry.name)))
      ),
      candidateLimit
    );

    const parseSessionDir = async (
      sessionPath: string,
      sessionDir: string,
      fallbackAgentId?: string
    ): Promise<SessionMetadata | null> => {
      try {
        const sessionConfig = await readSessionConfigAsync(sessionPath);
        const resolvedAgentId =
          typeof sessionConfig?.agentId === 'string' && sessionConfig.agentId.trim().length > 0
            ? sessionConfig.agentId.trim()
            : fallbackAgentId?.trim() || '';
        if (!resolvedAgentId || (agentId && resolvedAgentId !== agentId)) {
          return null;
        }
        if (
          !includeHidden &&
          (isHiddenAgentId(resolvedAgentId) || isCompletionProofVerifierAgentId(resolvedAgentId))
        ) {
          return null;
        }
        return await this.parseSessionMetadataAsync(sessionPath, resolvedAgentId, sessionDir, {
          lightweight,
          sessionConfig,
        });
      } catch (error) {
        console.warn('[SessionHistoryService] Failed to parse session:', sessionDir, error);
        return null;
      }
    };

    const parseDirectories = async (parent: string, names: string[], owner?: string) => {
      const results: Array<SessionMetadata | null> = [];
      // Avoid a thousand simultaneous filesystem operations starving auth and stream setup.
      for (let start = 0; start < names.length; start += 16) {
        results.push(
          ...(await Promise.all(
            names
              .slice(start, start + 16)
              .map(name => parseSessionDir(path.join(parent, name), name, owner))
          ))
        );
      }
      return results;
    };
    const sessionResults = await parseDirectories(sessionsPath, sessionDirs);

    let ownedSessionResults: Array<SessionMetadata | null> = [];
    if (agentId) {
      const ownedSessionsPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions'],
        { ensureParent: false }
      );
      try {
        const ownedEntries = await fsPromises.readdir(ownedSessionsPath, { withFileTypes: true });
        const ownedDirs = await this.selectRecentSessionDirectoryNames(
          ownedSessionsPath,
          ownedEntries.filter(
            entry =>
              entry.isDirectory() &&
              (includeHidden ||
                (entry.name !== HIDDEN_SESSION_ID &&
                  !isCompletionProofVerifierSessionId(entry.name)))
          ),
          candidateLimit
        );
        ownedSessionResults = await parseDirectories(ownedSessionsPath, ownedDirs, agentId);
      } catch {
        ownedSessionResults = [];
      }
    }

    const metadataByIdentity = new Map<string, SessionMetadata>();
    for (const session of [...sessionResults, ...ownedSessionResults]) {
      if (!session) {
        continue;
      }
      metadataByIdentity.set(`${session.agentId}\u0000${session.sessionId}`, session);
    }
    const result = [...metadataByIdentity.values()];

    if (!candidateLimit && agentId) {
      if (lightweight) {
        this.sessionMetadataCache.byAgentLightweight.set(agentId, { data: result, timestamp: now });
      } else {
        this.sessionMetadataCache.byAgent.set(agentId, { data: result, timestamp: now });
      }
    } else if (!candidateLimit) {
      if (lightweight) {
        this.sessionMetadataCache.allAgentsLightweight = { data: result, timestamp: now };
      } else {
        this.sessionMetadataCache.allAgents = { data: result, timestamp: now };
      }
    }

    return result;
  }

  /**
   * Select a bounded recent candidate window before parsing session configs. Readdir is cheap,
   * while parsing every historical session config creates hundreds of megabytes of short-lived
   * objects and blocks health/WebRTC traffic. Directory stats are processed in small batches so
   * a large archive never queues thousands of filesystem requests at once.
   */
  private async selectRecentSessionDirectoryNames(
    parentPath: string,
    entries: fs.Dirent[],
    limit?: number
  ): Promise<string[]> {
    if (!limit || entries.length <= limit) {
      return entries.map(entry => entry.name);
    }

    // Bounded recent-history requests used to rank every historical session directory on every
    // poll. A device with thousands of sessions consequently queued thousands of stat calls and
    // could starve health, WebRTC signalling, and chat dispatch. Directory membership changes
    // whenever a session is added or removed, so count + a short TTL gives new sessions prompt
    // visibility without repeatedly resolving the whole archive.
    const normalizedCacheMs = Math.max(
      0,
      Number.isFinite(RECENT_SESSION_DIRECTORY_SELECTION_CACHE_MS)
        ? RECENT_SESSION_DIRECTORY_SELECTION_CACHE_MS
        : 60_000
    );
    const cacheKey = `${parentPath}\u0000${limit}`;
    const cached = this.recentSessionDirectorySelectionCache.get(cacheKey);
    const now = Date.now();
    if (
      cached &&
      cached.directoryCount === entries.length &&
      normalizedCacheMs > 0 &&
      now - cached.timestamp < normalizedCacheMs
    ) {
      return cached.names;
    }

    const currentNames = entries.map(entry => entry.name);
    const currentNameSet = new Set(currentNames);
    const previousTop = (cached?.names ?? []).filter(name => currentNameSet.has(name));
    const previouslySeen = new Set(cached?.knownNames ?? cached?.names ?? []);
    const addedNames = currentNames.filter(name => !previouslySeen.has(name));
    const namesToStat = cached ? [...new Set([...addedNames, ...previousTop])] : currentNames;

    const ranked: Array<{ name: string; mtimeMs: number }> = [];
    const STAT_BATCH_SIZE = 32;
    for (let index = 0; index < namesToStat.length; index += STAT_BATCH_SIZE) {
      const batch = namesToStat.slice(index, index + STAT_BATCH_SIZE);
      const batchStats = await Promise.all(
        batch.map(async name => ({
          name,
          mtimeMs: await fsPromises
            .stat(path.join(parentPath, name))
            .then(stat => stat.mtimeMs)
            .catch(() => 0),
        }))
      );
      ranked.push(...batchStats);
    }

    const names = ranked
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
      .slice(0, limit)
      .map(entry => entry.name);
    this.recentSessionDirectorySelectionCache.set(cacheKey, {
      directoryCount: entries.length,
      names,
      knownNames: currentNames,
      timestamp: now,
    });
    while (
      this.recentSessionDirectorySelectionCache.size >
      RECENT_SESSION_DIRECTORY_SELECTION_CACHE_MAX_SIZE
    ) {
      const oldestKey = this.recentSessionDirectorySelectionCache.keys().next().value;
      if (!oldestKey) break;
      this.recentSessionDirectorySelectionCache.delete(oldestKey);
    }
    return names;
  }

  /**
   * Parse metadata from a session directory using async I/O
   */
  private async parseSessionMetadataAsync(
    sessionPath: string,
    agentId: string,
    sessionId: string,
    options?: { lightweight?: boolean; sessionConfig?: SessionConfigPayload | null }
  ): Promise<RecentSessionMetadata> {
    const lightweight = options?.lightweight === true;
    const sessionConfig =
      options?.sessionConfig !== undefined
        ? options.sessionConfig
        : await readSessionConfigAsync(sessionPath);
    const remoteAuth = normalizeRemoteAuthMetadata(sessionConfig?.remoteAuth);
    const workspaceId =
      typeof sessionConfig?.workspaceId === 'string' && sessionConfig.workspaceId.trim().length > 0
        ? sessionConfig.workspaceId.trim()
        : undefined;
    const taskId =
      typeof sessionConfig?.taskId === 'string' && sessionConfig.taskId.trim().length > 0
        ? sessionConfig.taskId.trim()
        : undefined;
    const ticketId =
      typeof sessionConfig?.ticketId === 'string' && sessionConfig.ticketId.trim().length > 0
        ? sessionConfig.ticketId.trim()
        : undefined;
    const ticketNumber =
      typeof sessionConfig?.ticketNumber === 'number' &&
      Number.isInteger(sessionConfig.ticketNumber) &&
      sessionConfig.ticketNumber > 0
        ? sessionConfig.ticketNumber
        : undefined;
    const parentTaskId =
      typeof sessionConfig?.parentTaskId === 'string' &&
      sessionConfig.parentTaskId.trim().length > 0
        ? sessionConfig.parentTaskId.trim()
        : undefined;
    const blockedByTaskIds = Array.isArray(sessionConfig?.blockedByTaskIds)
      ? Array.from(
          new Set(
            sessionConfig.blockedByTaskIds
              .filter((id: unknown): id is string => typeof id === 'string')
              .map(id => id.trim())
              .filter(Boolean)
          )
        )
      : undefined;
    if (lightweight) {
      const sessionStat = await fsPromises.stat(sessionPath);
      const inferredLastActivity = new Date(sessionStat.mtimeMs || sessionStat.mtime);

      return {
        sessionId,
        agentId,
        sessionPath,
        createdAt: sessionStat.birthtime,
        lastActivity: inferredLastActivity,
        hasBrowserData: false,
        hasTerminalData: false,
        hasToolUseData: false,
        hasConversationLog: hasSessionTimelineEntries(sessionPath),
        ...(workspaceId ? { workspaceId } : {}),
        ...(remoteAuth ? { remoteAuth } : {}),
      };
    }

    const toolUsePath = path.join(sessionPath, 'tool-use');

    // Run all stat operations in parallel
    const [
      sessionStat,
      browserExists,
      terminalExists,
      toolUseExists,
      conversationExists,
      lastModifiedMs,
    ] = await Promise.all([
      fsPromises.stat(sessionPath),
      fsPromises
        .access(path.join(sessionPath, 'browser'))
        .then(() => true)
        .catch(() => false),
      fsPromises
        .access(path.join(sessionPath, 'terminal'))
        .then(() => true)
        .catch(() => false),
      fsPromises
        .readdir(toolUsePath, { withFileTypes: true })
        .then(entries => entries.some(entry => entry.isFile()))
        .catch(() => false),
      Promise.resolve(hasSessionTimelineEntries(sessionPath)),
      this.getSessionLastModifiedAsync(sessionPath),
    ]);

    const inferredLastActivity =
      lastModifiedMs > 0
        ? new Date(lastModifiedMs)
        : new Date(sessionStat.mtimeMs || sessionStat.mtime);

    return {
      sessionId,
      agentId,
      sessionPath,
      createdAt: sessionStat.birthtime,
      lastActivity: inferredLastActivity,
      hasBrowserData: browserExists,
      hasTerminalData: terminalExists,
      hasToolUseData: toolUseExists,
      hasConversationLog: conversationExists,
      ...(workspaceId ? { workspaceId } : {}),
      ...(remoteAuth ? { remoteAuth } : {}),
    };
  }

  private async getSessionLastModifiedAsync(sessionPath: string): Promise<number> {
    const toolUsePath = path.join(sessionPath, 'tool-use');
    const liveStreamsPath = path.join(sessionPath, 'live-streams');
    const legacyLiveStreamPath = path.join(sessionPath, 'live-stream');

    // Check all paths in parallel
    const [
      sessionMtime,
      sessionConfigMtime,
      conversationMtime,
      toolUseMtime,
      liveStreamsDirMtime,
      liveStreamsStateMtime,
      liveStreamsEventsMtime,
      legacyLiveStreamDirMtime,
      legacyLiveStreamStateMtime,
      legacyLiveStreamEventsMtime,
    ] = await Promise.all([
      fsPromises
        .stat(sessionPath)
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(path.join(sessionPath, 'session-config.json'))
        .then(s => s.mtimeMs)
        .catch(() => 0),
      Promise.resolve(getSessionTimelineLastModified(sessionPath)),
      fsPromises
        .stat(toolUsePath)
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(liveStreamsPath)
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(path.join(liveStreamsPath, 'state.json'))
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(path.join(liveStreamsPath, 'events.jsonl'))
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(legacyLiveStreamPath)
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(path.join(legacyLiveStreamPath, 'state.json'))
        .then(s => s.mtimeMs)
        .catch(() => 0),
      fsPromises
        .stat(path.join(legacyLiveStreamPath, 'events.jsonl'))
        .then(s => s.mtimeMs)
        .catch(() => 0),
    ]);

    return Math.max(
      sessionMtime,
      sessionConfigMtime,
      conversationMtime,
      toolUseMtime,
      liveStreamsDirMtime,
      liveStreamsStateMtime,
      liveStreamsEventsMtime,
      legacyLiveStreamDirMtime,
      legacyLiveStreamStateMtime,
      legacyLiveStreamEventsMtime
    );
  }

  // Keep sync versions for backwards compatibility where needed
  private getSessionLastModified(sessionPath: string): number {
    // Use session directory mtime as a fast approximation.
    // Previously this scanned all tool-use/* files which was O(n) per session,
    // causing ~4000 stat calls for 200 sessions. Now it's O(1) per session.
    // The directory mtime updates when files are added/removed, which covers
    // most activity. For more precision, we also check the session timeline
    // since that's frequently updated during active sessions.
    let lastModified = 0;

    try {
      const sessionStat = fs.statSync(sessionPath);
      lastModified = Math.max(lastModified, sessionStat.mtimeMs);
    } catch (_) {
      // Ignore errors; lastModified will remain 0
    }

    try {
      const sessionConfigStat = fs.statSync(path.join(sessionPath, 'session-config.json'));
      lastModified = Math.max(lastModified, sessionConfigStat.mtimeMs);
    } catch (_) {
      // Ignore missing session-config; title/name updates still need this mtime when present.
    }

    lastModified = Math.max(lastModified, getSessionTimelineLastModified(sessionPath));

    // Check tool-use directory mtime (updated when files are added)
    const toolUsePath = path.join(sessionPath, 'tool-use');
    try {
      if (fs.existsSync(toolUsePath)) {
        const toolUseStat = fs.statSync(toolUsePath);
        lastModified = Math.max(lastModified, toolUseStat.mtimeMs);
      }
    } catch (_) {
      // Ignore directory stat errors
    }

    // Include live stream snapshot/event files so preview frame updates invalidate cache
    const liveStreamCandidates = [
      path.join(sessionPath, 'live-streams'),
      path.join(sessionPath, 'live-stream'),
    ];
    for (const liveStreamPath of liveStreamCandidates) {
      try {
        if (!fs.existsSync(liveStreamPath)) {
          continue;
        }
        const liveStreamStat = fs.statSync(liveStreamPath);
        lastModified = Math.max(lastModified, liveStreamStat.mtimeMs);
      } catch (_) {
        // Ignore directory stat errors
      }

      for (const fileName of ['state.json', 'events.jsonl']) {
        try {
          const filePath = path.join(liveStreamPath, fileName);
          if (!fs.existsSync(filePath)) {
            continue;
          }
          const fileStat = fs.statSync(filePath);
          lastModified = Math.max(lastModified, fileStat.mtimeMs);
        } catch (_) {
          // Ignore file stat errors
        }
      }
    }

    return lastModified;
  }

  /**
   * Reconstruct a conversation from session metadata
   */
  private async reconstructConversation(
    metadata: SessionMetadata,
    options: ConversationHydrationOptions
  ): Promise<SessionConversation | null> {
    const startTime = Date.now();
    let phaseStartedAt = startTime;
    const recordPhase = (phase: string): void => {
      const now = Date.now();
      this.performanceMetrics?.recordMetric(`chat.hydration.${phase}`, now - phaseStartedAt);
      phaseStartedAt = now;
    };
    const {
      sessionId,
      agentId,
      sessionPath,
      createdAt,
      hasToolUseData,
      hasTerminalData,
      lastActivity: metadataLastActivity,
    } = metadata;
    const hasPagedRequest =
      options.messageLimit !== undefined ||
      toNonNegativeInt(options.messageOffset, 0) > 0 ||
      options.toolExecutionLimit !== undefined ||
      toNonNegativeInt(options.toolExecutionOffset, 0) > 0;

    // Check conversation cache first (based on file mtime)
    const currentMtime =
      !options.includeMessages && !options.includeToolExecutions
        ? await this.getSessionLastModifiedAsync(sessionPath)
        : 0;
    const cacheKey = buildScopedSessionKey(agentId, sessionId);
    const cached = this.conversationCache.get(cacheKey);
    if (
      cached &&
      cached.version === ChatHistoryService.CONVERSATION_CACHE_VERSION &&
      cached.mtime === currentMtime
    ) {
      const canServeMessages = !options.includeMessages || cached.includesMessages;
      const canServeToolExecutions =
        !options.includeToolExecutions || cached.includesToolExecutions;
      const canServeFullToolData =
        !options.includeToolExecutions ||
        !options.includeFullToolData ||
        cached.includesFullToolData;

      if (canServeMessages && canServeToolExecutions && canServeFullToolData) {
        return this.projectConversationForOptions(cached.conversation, options, {
          totalMessages: cached.conversation.messages.length,
          totalToolExecutions: cached.conversation.toolExecutions.length,
        });
      }
    }

    // Extract provider/model/agentVersion early so we can use it for external MCP session detection
    const t1 = Date.now();
    const extractedInfo = await this.extractLLMInfo(sessionPath);
    const extractTime = Date.now() - t1;
    recordPhase('configuration');
    const {
      providerSettings,
      agentVersion,
      profiles,
      title: titleOverride,
      toolIds,
      securitySnapshot,
      autoApproveTools,
      voiceMode,
      sceneState,
      lastDialogContent,
      lastDialogAudioPath,
      lastDialogKind,
      lastDialogUpdatedAt,
    } = extractedInfo;

    if (!options.includeMessages && !options.includeToolExecutions) {
      // Lightweight reconstruction path for summaries.
      const logScan = await this.scanConversationLogLight(sessionPath);
      const fallbackTitleFromFirstUserMessage = this.buildTitleFromUserMessage(
        logScan.firstUserMessage
      );
      const extractedConfigTitle =
        typeof extractedInfo.title === 'string' && extractedInfo.title.trim().length > 0
          ? extractedInfo.title.trim()
          : '';
      const linkedTaskTitle = await this.loadLinkedTaskTitle(extractedInfo.taskId);
      const preferredTitle =
        (linkedTaskTitle && !this.isGenericConversationTitle(linkedTaskTitle)
          ? linkedTaskTitle
          : '') ||
        (extractedConfigTitle && !this.isGenericConversationTitle(extractedConfigTitle)
          ? extractedConfigTitle
          : '') ||
        logScan.taskTitle ||
        fallbackTitleFromFirstUserMessage;
      const baseTitle = preferredTitle || `Session ${sessionId.split('-').pop()}`;
      const titleSource: SessionConversation['sessionContext']['titleSource'] =
        linkedTaskTitle && !this.isGenericConversationTitle(linkedTaskTitle)
          ? 'explicit'
          : extractedConfigTitle && !this.isGenericConversationTitle(extractedConfigTitle)
            ? 'explicit'
            : logScan.taskTitle || fallbackTitleFromFirstUserMessage
              ? 'first_message'
              : 'session_id';
      const title =
        stripPastedTags(baseTitle).trim() ||
        logScan.taskTitle ||
        fallbackTitleFromFirstUserMessage ||
        `Session ${sessionId.split('-').pop()}`;
      recordPhase('projection');
      const agentName = await this.loadAgentName(sessionPath, agentId);
      const awaitingUserMessage = extractedInfo.awaitingUserMessage === true;
      const hiddenUntilUserMessage =
        extractedInfo.hiddenUntilUserMessage === true || awaitingUserMessage;
      const liveStreamSnapshots = await this.loadLiveStreamSnapshots(
        sessionPath,
        agentId,
        sessionId
      );
      const recentPreviewFramePath = await this.resolveRecentPreviewFramePath(
        liveStreamSnapshots,
        sessionPath
      );
      if (
        RECENT_CHAT_HISTORY_DEBUG &&
        (Object.keys(liveStreamSnapshots).length > 0 || recentPreviewFramePath)
      ) {
        logRecentChatHistoryDebug('lightweight recent preview resolution', {
          sessionId,
          agentId,
          liveStreamCount: Object.keys(liveStreamSnapshots).length,
          recentPreviewFramePath: recentPreviewFramePath ?? null,
          sampleStreamIds: Object.keys(liveStreamSnapshots).slice(0, 4),
        });
      }
      recordPhase('preview');
      const todoSummaryContext = await readTodoSummaryContext(sessionPath);
      const sessionContext = {
        titleSource,
        totalToolCalls: logScan.totalToolCalls,
        hasError: logScan.hasToolError,
        providerSettings,
        ...(todoSummaryContext ? { todoSummary: todoSummaryContext } : {}),
        ...(agentVersion ? { agentVersion } : {}),
        ...(extractedInfo.workspaceId ? { workspaceId: extractedInfo.workspaceId } : {}),
        ...(extractedInfo.taskId ? { taskId: extractedInfo.taskId } : {}),
        ...(extractedInfo.ticketId ? { ticketId: extractedInfo.ticketId } : {}),
        ...(extractedInfo.ticketNumber ? { ticketNumber: extractedInfo.ticketNumber } : {}),
        ...(linkedTaskTitle
          ? {
              taskTitle: linkedTaskTitle,
              taskName: linkedTaskTitle,
              task: { name: linkedTaskTitle, title: linkedTaskTitle },
            }
          : {}),
        ...(extractedInfo.parentTaskId ? { parentTaskId: extractedInfo.parentTaskId } : {}),
        ...(extractedInfo.blockedByTaskIds && extractedInfo.blockedByTaskIds.length > 0
          ? { blockedByTaskIds: extractedInfo.blockedByTaskIds }
          : {}),
        ...(extractedInfo.remoteAuth ? { remoteAuth: extractedInfo.remoteAuth } : {}),
        ...(extractedInfo.requestedByEmail
          ? { requestedByEmail: extractedInfo.requestedByEmail }
          : {}),
        ...(extractedInfo.participantEmails && extractedInfo.participantEmails.length > 0
          ? { participantEmails: extractedInfo.participantEmails }
          : {}),
        ...(profiles ? { profiles } : {}),
        ...(toolIds ? { toolIds } : {}),
        ...(securitySnapshot ? { securitySnapshot } : {}),
        ...(autoApproveTools !== undefined ? { autoApproveTools } : {}),
        ...(voiceMode !== undefined ? { voiceMode } : {}),
        ...(sceneState ? { sceneState } : {}),
        ...(logScan.firstUserMessage ? { firstUserMessage: logScan.firstUserMessage } : {}),
        ...(logScan.firstUserMessage
          ? { recentPreviewFirstMessage: logScan.firstUserMessage }
          : {}),
        ...(logScan.recentPreviewLatestMessage
          ? { recentPreviewLatestMessage: logScan.recentPreviewLatestMessage }
          : {}),
        ...(logScan.recentPreviewLatestKind
          ? { recentPreviewLatestKind: logScan.recentPreviewLatestKind }
          : {}),
        ...(typeof logScan.recentPreviewLatestIsReasoning === 'boolean'
          ? { recentPreviewLatestIsReasoning: logScan.recentPreviewLatestIsReasoning }
          : {}),
        ...(logScan.lastMessageActivityMs !== null
          ? { lastMessageActivity: logScan.lastMessageActivityMs }
          : {}),
        ...(lastDialogContent ? { lastDialogContent } : {}),
        ...(lastDialogAudioPath ? { lastDialogAudioPath } : {}),
        ...(lastDialogKind ? { lastDialogKind } : {}),
        ...(lastDialogUpdatedAt !== undefined ? { lastDialogUpdatedAt } : {}),
        ...(recentPreviewFramePath ? { recentPreviewFramePath } : {}),
        ...(logScan.hasHiddenPrewarmGreeting && !logScan.hasUserMessage
          ? { hiddenUntilUserMessage: true }
          : {}),
        ...(hiddenUntilUserMessage ? { hiddenUntilUserMessage: true } : {}),
        ...(awaitingUserMessage ? { awaitingUserMessage: true } : {}),
        ...(extractedInfo.prewarmGreeting
          ? { prewarmGreeting: extractedInfo.prewarmGreeting }
          : {}),
        ...(extractedInfo.prewarmExamplePhrases && extractedInfo.prewarmExamplePhrases.length > 0
          ? { prewarmExamplePhrases: extractedInfo.prewarmExamplePhrases }
          : {}),
      };
      const preview = logScan.recentPreviewLatestMessage ?? logScan.firstUserMessage ?? undefined;
      return {
        id: sessionId,
        agentId,
        agentName,
        sessionPath,
        startTime: createdAt,
        lastActivity: metadata.lastActivity,
        title,
        messages: [],
        toolExecutions: [],
        pausedAction: null,
        sessionContext,
        ...(preview ? { preview } : {}),
        messageCount: logScan.messageCount,
        toolExecutionCount: logScan.totalToolCalls,
      } as SessionConversation;
    }

    // For paged window requests, avoid parsing history that's not requested.
    // Message-only projections still need lightweight tool execution state so
    // pausedAction/hasPendingApproval are deterministic after refresh/reload.
    const shouldLoadMessages = !hasPagedRequest || options.includeMessages;
    const shouldLoadToolExecutions =
      !hasPagedRequest || options.includeToolExecutions || hasToolUseData;

    let allMessages: SessionMessage[] = [];
    let allToolExecutions: ToolExecutionRecord[] = [];
    let msgTime = 0;
    let toolTime = 0;
    const timelineRoleCounts = await getSessionTimelineRoleCountsAsync(sessionPath);
    const toolExecutionCountEstimate = timelineRoleCounts.tool;
    const messageWindowLimit =
      hasPagedRequest && options.includeMessages && options.messageLimit !== undefined
        ? toNonNegativeInt(options.messageOffset, 0) + Math.max(0, options.messageLimit) + 1
        : undefined;
    const toolExecutionOffset = toNonNegativeInt(options.toolExecutionOffset, 0);
    // Read enough raw entries for the requested unique-tool window. Expand only
    // when repeated pending/completed records leave the projected window short.
    let toolExecutionWindowLimit =
      hasPagedRequest &&
      (options.includeToolExecutions || hasToolUseData) &&
      options.toolExecutionLimit !== undefined
        ? (toolExecutionOffset + Math.max(0, options.toolExecutionLimit) + 1) * 2
        : hasPagedRequest && !options.includeToolExecutions && hasToolUseData
          ? SESSION_DETAIL_TOOL_STATE_SCAN_LIMIT
          : undefined;

    if (shouldLoadMessages) {
      const t2 = Date.now();
      allMessages = await this.loadConversationMessages(sessionPath, [], {
        readLimit: messageWindowLimit,
        primaryCardsOnly: messageWindowLimit !== undefined,
      });
      msgTime = Date.now() - t2;
    }

    if (shouldLoadToolExecutions) {
      const t3 = Date.now();
      do {
        allToolExecutions = await this.loadToolExecutions(sessionPath, {
          includeFullToolData: options.includeToolExecutions && options.includeFullToolData,
          readLimit: toolExecutionWindowLimit,
        });
        const requiredUniqueTools = toolExecutionOffset + (options.toolExecutionLimit ?? 0) + 1;
        if (
          toolExecutionWindowLimit === undefined ||
          !options.includeToolExecutions ||
          allToolExecutions.length >= requiredUniqueTools ||
          toolExecutionWindowLimit >= toolExecutionCountEstimate
        )
          break;
        toolExecutionWindowLimit = Math.min(
          toolExecutionCountEstimate,
          toolExecutionWindowLimit * 2
        );
      } while (
        toolExecutionWindowLimit !== undefined &&
        toolExecutionWindowLimit <= toolExecutionCountEstimate
      );
      toolTime = Date.now() - t3;
    }

    recordPhase('timeline');
    const totalTime = Date.now() - startTime;
    const persistedTerminalApprovalById = new Map<string, 'approved' | 'rejected'>();
    const approvalCandidateIds = new Set(
      allToolExecutions
        .filter(
          execution =>
            execution.approvalStatus === 'pending' ||
            execution.requiresApproval === true ||
            execution.result === 'PENDING_APPROVAL'
        )
        .map(execution => execution.id)
    );
    if (approvalCandidateIds.size > 0) {
      const toolUseDirectory = path.join(sessionPath, 'tool-use');
      try {
        const files = (await fs.promises.readdir(toolUseDirectory))
          .filter(fileName => fileName.endsWith('.json'))
          .sort()
          .reverse();
        for (const fileName of files) {
          const separatorIndex = fileName.indexOf('_');
          const executionId =
            separatorIndex >= 0 ? fileName.slice(separatorIndex + 1, -'.json'.length) : '';
          if (
            !approvalCandidateIds.has(executionId) ||
            persistedTerminalApprovalById.has(executionId)
          ) {
            continue;
          }
          try {
            const persisted = JSON.parse(
              await fs.promises.readFile(path.join(toolUseDirectory, fileName), 'utf8')
            ) as Record<string, any>;
            const metadataApprovalStatus =
              typeof persisted.metadata?.approvalStatus === 'string'
                ? persisted.metadata.approvalStatus.trim().toLowerCase()
                : '';
            const responseStatus =
              typeof persisted.response?.status === 'string'
                ? persisted.response.status.trim().toLowerCase()
                : '';
            if (metadataApprovalStatus === 'approved') {
              persistedTerminalApprovalById.set(executionId, 'approved');
            } else if (metadataApprovalStatus === 'rejected' || responseStatus === 'rejected') {
              persistedTerminalApprovalById.set(executionId, 'rejected');
            }
          } catch {
            // Ignore a malformed historical record and continue to an older copy.
          }
        }
      } catch {
        // Sessions without a readable tool-use directory rely on timeline state only.
      }
    }
    // Resolution is persisted to one of the tool-use records, but the original
    // timeline event is intentionally immutable and can still carry top-level `pending`.
    // Normalize that split-brain state before deriving pausedAction so a refresh
    // cannot revive an already approved/rejected request.
    allToolExecutions = allToolExecutions.map(execution => {
      const metadataApprovalStatus =
        typeof execution.metadata?.approvalStatus === 'string'
          ? execution.metadata.approvalStatus.trim().toLowerCase()
          : '';
      const terminalApprovalStatus =
        persistedTerminalApprovalById.get(execution.id) ||
        (metadataApprovalStatus === 'approved' || metadataApprovalStatus === 'rejected'
          ? metadataApprovalStatus
          : null);
      if (!terminalApprovalStatus) {
        return execution;
      }
      return {
        ...execution,
        approvalStatus: terminalApprovalStatus,
        requiresApproval: false,
        metadata: {
          ...(execution.metadata ?? {}),
          approvalStatus: terminalApprovalStatus,
          ...(terminalApprovalStatus === 'rejected' ? { status: 'rejected' } : {}),
        },
      };
    });
    recordPhase('approval-records');
    if (totalTime > 50) {
      console.log(
        `⏱️  [ChatHistory] reconstructConversation ${sessionId.slice(0, 8)}: extract=${extractTime}ms, msgs=${msgTime}ms (${allMessages.length}), tools=${toolTime}ms (${allToolExecutions.length}), total=${totalTime}ms`
      );
    }

    if (
      allMessages.length === 0 &&
      allToolExecutions.length === 0 &&
      !hasToolUseData &&
      !hasTerminalData &&
      extractedInfo.hiddenUntilUserMessage !== true &&
      extractedInfo.awaitingUserMessage !== true
    ) {
      return null;
    }

    const hasUserMessages = shouldLoadMessages
      ? allMessages.some(message => message.role === 'user')
      : extractedInfo.hiddenUntilUserMessage !== true;
    const lastActivityTimestamp = (() => {
      let latest: number | null = null;
      for (const tool of allToolExecutions) {
        const toolTime = tool.timestamp instanceof Date ? tool.timestamp.getTime() : null;
        if (toolTime !== null && (latest === null || toolTime > latest)) {
          latest = toolTime;
        }
      }
      for (const msg of allMessages) {
        const msgTime = msg.timestamp instanceof Date ? msg.timestamp.getTime() : null;
        if (msgTime !== null && (latest === null || msgTime > latest)) {
          latest = msgTime;
        }
      }
      return latest;
    })();
    const lastRespondToUserTimestamp = (() => {
      let latest: number | null = null;
      for (const execution of allToolExecutions) {
        const toolId = execution.toolId || execution.toolName || '';
        if (toolId !== 'p1_system') {
          continue;
        }
        const args = execution.arguments as Record<string, unknown> | undefined;
        const action = typeof args?.action === 'string' ? args.action : '';
        const hasFinalMessage = typeof args?.finalMessage === 'string';
        if (action !== 'respond_to_user' && !hasFinalMessage) {
          continue;
        }
        const timestamp =
          execution.timestamp instanceof Date ? execution.timestamp.getTime() : null;
        if (timestamp !== null && (latest === null || timestamp > latest)) {
          latest = timestamp;
        }
      }
      return latest;
    })();
    const lastClarificationRequestTimestamp = (() => {
      let latest: number | null = null;
      for (const execution of allToolExecutions) {
        if (execution.toolName !== 'p1_system' || execution.isError === true) {
          continue;
        }
        const args =
          execution.arguments && typeof execution.arguments === 'object'
            ? (execution.arguments as Record<string, unknown>)
            : {};
        if (args.action !== 'request_clarification') {
          continue;
        }
        const timestamp =
          execution.timestamp instanceof Date ? execution.timestamp.getTime() : null;
        if (timestamp !== null && (latest === null || timestamp > latest)) {
          latest = timestamp;
        }
      }
      return latest;
    })();
    const lastUserMessageTimestamp = (() => {
      let latest: number | null = null;
      for (const msg of allMessages) {
        if (msg.role !== 'user') {
          continue;
        }
        const msgTime = msg.timestamp instanceof Date ? msg.timestamp.getTime() : null;
        if (msgTime !== null && (latest === null || msgTime > latest)) {
          latest = msgTime;
        }
      }
      return latest;
    })();
    const lastResolvedWaitTimestamp = (() => {
      let latest: number | null = null;
      for (const execution of allToolExecutions) {
        if (execution.toolName !== 'p1_system' || execution.isError === true) {
          continue;
        }
        const args =
          execution.arguments && typeof execution.arguments === 'object'
            ? (execution.arguments as Record<string, unknown>)
            : {};
        const action = typeof args.action === 'string' ? args.action : '';
        if (action !== 'request_clarification') {
          continue;
        }
        const content = typeof execution.content === 'string' ? execution.content : '';
        const resolved =
          content.includes('[USER MESSAGE]') ||
          content.toLowerCase().includes('user message received');
        if (!resolved) {
          continue;
        }
        const timestamp =
          execution.timestamp instanceof Date ? execution.timestamp.getTime() : null;
        if (timestamp !== null && (latest === null || timestamp > latest)) {
          latest = timestamp;
        }
      }
      return latest;
    })();
    let effectiveHiddenUntilUserMessage = extractedInfo.hiddenUntilUserMessage === true;
    let effectiveAwaitingUserMessage = extractedInfo.awaitingUserMessage === true;
    if (effectiveHiddenUntilUserMessage && hasUserMessages) {
      effectiveHiddenUntilUserMessage = false;
    }
    if (effectiveAwaitingUserMessage && !hasUserMessages) {
      effectiveHiddenUntilUserMessage = true;
    }
    if (
      effectiveAwaitingUserMessage &&
      lastRespondToUserTimestamp !== null &&
      (lastClarificationRequestTimestamp === null ||
        lastRespondToUserTimestamp >= lastClarificationRequestTimestamp)
    ) {
      // Legacy respond_to_user registered a synthetic waiter and then persisted the session as
      // awaiting another message. The ordered lifecycle events are authoritative: a later final
      // response closes the turn, while only a newer request_clarification may keep it waiting.
      effectiveAwaitingUserMessage = false;
      effectiveHiddenUntilUserMessage = false;
    }
    if (
      effectiveAwaitingUserMessage &&
      lastRespondToUserTimestamp !== null &&
      lastUserMessageTimestamp !== null &&
      lastUserMessageTimestamp > lastRespondToUserTimestamp
    ) {
      effectiveAwaitingUserMessage = false;
    }
    if (
      effectiveAwaitingUserMessage &&
      lastResolvedWaitTimestamp !== null &&
      (extractedInfo.prewarmStateUpdatedAtMs ?? Number.NEGATIVE_INFINITY) <=
        lastResolvedWaitTimestamp
    ) {
      effectiveAwaitingUserMessage = false;
    }
    if (
      effectiveHiddenUntilUserMessage !== extractedInfo.hiddenUntilUserMessage ||
      effectiveAwaitingUserMessage !== extractedInfo.awaitingUserMessage
    ) {
      void updateSessionPrewarmState(sessionPath, {
        hiddenUntilUserMessage: effectiveHiddenUntilUserMessage,
        awaitingUserMessage: effectiveAwaitingUserMessage,
      });
    }
    // Always check allToolExecutions for paused action, even when not including full tool data
    // This ensures status is accurate for summary views that don't need full tool execution details
    let pausedAction: SessionPausedAction | null = null;
    const livePausedAction = this.pausedToolService.getSessionPausedAction(sessionId);
    const resolvedApprovalTargetIds = new Set<string>();
    const supersededPendingApprovalIds = new Set<string>();
    if (allToolExecutions.length > 0) {
      for (const execution of allToolExecutions) {
        if (execution.toolName !== 'p1_approvals') {
          continue;
        }
        const approvalArgs =
          execution.arguments && typeof execution.arguments === 'object'
            ? (execution.arguments as Record<string, unknown>)
            : null;
        const targetToolExecutionId =
          approvalArgs && typeof approvalArgs.toolExecutionId === 'string'
            ? approvalArgs.toolExecutionId.trim()
            : '';
        if (!targetToolExecutionId) {
          continue;
        }
        const approvalResult =
          execution.result && typeof execution.result === 'object'
            ? (execution.result as Record<string, any>)
            : execution.fullToolData?.response?._meta?.result;
        const approvalSucceeded =
          approvalResult?.success === true || approvalResult?.alreadyResolved === true;
        const approvalAction =
          typeof approvalResult?.action === 'string' ? approvalResult.action : '';
        if (approvalSucceeded && (approvalAction === 'approve' || approvalAction === 'reject')) {
          resolvedApprovalTargetIds.add(targetToolExecutionId);
        }
      }

      for (let index = 0; index < allToolExecutions.length; index += 1) {
        const execution = allToolExecutions[index];
        if (execution.approvalStatus !== 'pending') {
          continue;
        }
        const signature = buildApprovalExecutionSignature(execution);
        if (!signature) {
          continue;
        }
        const executionTime =
          execution.timestamp instanceof Date ? execution.timestamp.getTime() : 0;
        const hasNewerResolvedEquivalent = allToolExecutions.some(candidate => {
          if (candidate.id === execution.id || !isResolvedSuccessfulToolExecution(candidate)) {
            return false;
          }
          const candidateTime =
            candidate.timestamp instanceof Date ? candidate.timestamp.getTime() : 0;
          return (
            candidateTime > executionTime &&
            buildApprovalExecutionSignature(candidate) === signature
          );
        });
        if (hasNewerResolvedEquivalent) {
          supersededPendingApprovalIds.add(execution.id);
        }
      }

      for (let index = allToolExecutions.length - 1; index >= 0; index -= 1) {
        const execution = allToolExecutions[index];
        if (
          resolvedApprovalTargetIds.has(execution.id) ||
          supersededPendingApprovalIds.has(execution.id)
        ) {
          continue;
        }
        if (execution.approvalStatus === 'pending') {
          const executionResult = typeof execution.result === 'string' ? execution.result : '';
          if (executionResult === 'PENDING_APPROVAL' || executionResult === '') {
            const metadata = execution.metadata as Record<string, any> | undefined;
            const message =
              metadata && typeof metadata.message === 'string' ? metadata.message : undefined;
            const approvalRequest =
              execution.arguments &&
              typeof execution.arguments === 'object' &&
              typeof (execution.arguments as Record<string, unknown>)
                .x_aglit_ai_approval_request === 'string'
                ? (
                    (execution.arguments as Record<string, unknown>)
                      .x_aglit_ai_approval_request as string
                  ).trim()
                : undefined;
            const presentation = execution.presentation;
            const appIcon = presentation.appIcon ?? undefined;
            const preview =
              metadata &&
              (metadata.previewPayload || metadata.preview) &&
              typeof (metadata.previewPayload || metadata.preview) === 'object' &&
              !Array.isArray(metadata.previewPayload || metadata.preview)
                ? ((metadata.previewPayload || metadata.preview) as Record<string, unknown>)
                : undefined;
            const pausedTool: NonNullable<SessionPausedAction['tool']> = {
              name: presentation.resolvedToolId || execution.toolName || 'Tool',
              presentation,
              arguments: execution.arguments || {},
            };
            const pausedToolMetadata: Record<string, unknown> = {
              displayName: presentation.displayName,
              resolvedToolId: presentation.resolvedToolId,
              ...(presentation.actionLabel ? { actionLabel: presentation.actionLabel } : {}),
              ...(appIcon ? { appIcon } : {}),
              ...(preview ? { preview } : {}),
            };
            if (Object.keys(pausedToolMetadata).length > 0) {
              pausedTool.metadata = pausedToolMetadata;
            }
            pausedAction = {
              id: execution.id,
              type: 'tool',
              status: 'pending',
              createdAt: execution.timestamp,
              agentId,
              sessionId,
              tool: pausedTool,
              message,
              approvalRequest: approvalRequest || undefined,
              ...(appIcon ? { appIcon } : {}),
            };
            break;
          }
        }
      }
    }

    const livePausedActionIsStale =
      livePausedAction != null &&
      allToolExecutions.some(execution => {
        if (execution.id !== livePausedAction.id) {
          return false;
        }
        const metadataStatus =
          typeof execution.metadata?.status === 'string'
            ? execution.metadata.status.trim().toLowerCase()
            : '';
        const metadataApprovalStatus =
          typeof execution.metadata?.approvalStatus === 'string'
            ? execution.metadata.approvalStatus.trim().toLowerCase()
            : '';
        const responseStatus =
          typeof execution.fullToolData?.response?.status === 'string'
            ? execution.fullToolData.response.status.trim().toLowerCase()
            : '';
        const executionResult = typeof execution.result === 'string' ? execution.result : '';
        return (
          metadataStatus === 'completed' ||
          metadataStatus === 'error' ||
          metadataApprovalStatus === 'approved' ||
          metadataApprovalStatus === 'rejected' ||
          responseStatus === 'completed' ||
          responseStatus === 'error' ||
          (executionResult !== '' && executionResult !== 'PENDING_APPROVAL')
        );
      });

    if (isNativeApprovalPausedAction(livePausedAction) && !livePausedActionIsStale) {
      pausedAction = livePausedAction;
    }

    const hasApprovalCandidate =
      Boolean(pausedAction) ||
      allToolExecutions.some(
        execution =>
          [execution.approvalStatus, execution.metadata?.approvalStatus].some(
            status =>
              typeof status === 'string' &&
              ['pending', 'pending_approval', 'awaiting_approval'].includes(
                status.trim().toLowerCase()
              )
          ) || execution.result === 'PENDING_APPROVAL'
      );
    const sessionWasFinalized =
      wasSessionFinalized(sessionId) ||
      allToolExecutions.some(execution => {
        if (execution.toolName !== 'p1_system' || execution.isError) {
          return false;
        }
        const action =
          execution.arguments && typeof execution.arguments === 'object'
            ? (execution.arguments as Record<string, unknown>).action
            : null;
        return action === 'respond_to_user';
      }) ||
      (hasApprovalCandidate && (await this.hasPersistedRespondToUser(sessionPath)));
    if (sessionWasFinalized) {
      pausedAction = null;
    }

    if (allToolExecutions.length > 0) {
      const activePendingApprovalId = pausedAction?.id ?? null;
      const normalizeHistoricalApprovalState = (
        execution: ToolExecutionRecord
      ): ToolExecutionRecord => {
        const isActivePendingApproval = activePendingApprovalId === execution.id;
        if (isActivePendingApproval) {
          return execution;
        }

        const metadata =
          execution.metadata && typeof execution.metadata === 'object'
            ? ({ ...(execution.metadata as Record<string, unknown>) } as Record<string, unknown>)
            : undefined;
        const normalizedApprovalStatus =
          execution.approvalStatus === 'pending'
            ? resolvedApprovalTargetIds.has(execution.id)
              ? 'approved'
              : supersededPendingApprovalIds.has(execution.id)
                ? 'rejected'
                : undefined
            : execution.approvalStatus;
        const metadataApprovalStatus =
          typeof metadata?.approvalStatus === 'string'
            ? metadata.approvalStatus.trim().toLowerCase()
            : '';
        if (metadataApprovalStatus === 'pending' || metadataApprovalStatus === 'pending_approval') {
          if (resolvedApprovalTargetIds.has(execution.id)) {
            metadata!.approvalStatus = 'approved';
          } else if (supersededPendingApprovalIds.has(execution.id)) {
            metadata!.approvalStatus = 'rejected';
            metadata!.status = 'rejected';
          } else {
            delete metadata!.approvalStatus;
          }
        }

        if (supersededPendingApprovalIds.has(execution.id)) {
          return {
            ...execution,
            result: 'Approval superseded by a newer completed equivalent tool execution.',
            metadata,
            approvalStatus: 'rejected',
            requiresApproval: false,
          };
        }

        const metadataStatus =
          typeof metadata?.status === 'string' ? metadata.status.trim().toLowerCase() : '';
        if (metadataStatus === 'pending' || metadataStatus === 'pending_approval') {
          metadata!.status = execution.isError ? 'error' : 'completed';
        }

        const toolExecutionContext =
          execution.toolExecutionContext &&
          typeof execution.toolExecutionContext === 'object' &&
          execution.toolExecutionContext.status === 'pending'
            ? { ...execution.toolExecutionContext, status: 'completed' as const }
            : execution.toolExecutionContext;

        return {
          ...execution,
          approvalStatus: normalizedApprovalStatus,
          metadata,
          toolExecutionContext,
        };
      };

      allToolExecutions = allToolExecutions.map(normalizeHistoricalApprovalState);
    }

    recordPhase('approval-state');
    if (allMessages.length > 0 && allToolExecutions.length > 0) {
      await this.attachSubtasksToMessages(agentId, sessionId, allMessages, allToolExecutions);
    }

    recordPhase('subtasks');
    const totalToolExecutions = options.includeToolExecutions
      ? toolExecutionWindowLimit !== undefined
        ? Math.max(toolExecutionCountEstimate, allToolExecutions.length)
        : allToolExecutions.length
      : toolExecutionCountEstimate;
    const pagedToolExecutions = paginateFromNewest(allToolExecutions, {
      limit: options.toolExecutionLimit,
      offset: options.toolExecutionOffset,
    });
    const toolExecutions = options.includeToolExecutions
      ? this.stripFullToolDataForProjection(pagedToolExecutions.items, options.includeFullToolData)
      : [];
    const loadedToolExecutionCount = options.includeToolExecutions ? toolExecutions.length : 0;
    const hasOlderToolExecutions = loadedToolExecutionCount < totalToolExecutions;
    const nextToolExecutionOffset = options.includeToolExecutions
      ? hasOlderToolExecutions
        ? toolExecutionOffset + loadedToolExecutionCount
        : pagedToolExecutions.nextOffset
      : 0;

    const pagedMessages =
      options.messageLimit === undefined && toNonNegativeInt(options.messageOffset, 0) === 0
        ? {
            items: allMessages,
            hasOlder: false,
            nextOffset: allMessages.length,
            totalPrimary: allMessages.length,
          }
        : paginatePrimaryTimelineMessages(allMessages, {
            limit: options.messageLimit,
            offset: options.messageOffset,
          });
    let messages = options.includeMessages ? pagedMessages.items : [];
    const messageOffset = toNonNegativeInt(options.messageOffset, 0);
    const loadedMessageCount = options.includeMessages ? pagedMessages.items.length : 0;
    const hasOlderMessages = options.includeMessages && pagedMessages.hasOlder;
    const nextMessageOffset = pagedMessages.nextOffset;
    // Do not use raw role counts for page termination: they include hidden/internal entries.
    // Until the final page this is an honest lower bound; on the final page it is exact.
    const totalMessages =
      messageWindowLimit !== undefined
        ? messageOffset + loadedMessageCount + (hasOlderMessages ? 1 : 0)
        : pagedMessages.totalPrimary;

    // A bounded newest page can omit the original ask when later follow-ups or a long
    // assistant/tool tail fill the window. Always pin the first visible user turn onto the
    // initial page so scrolling to the top still shows what the user originally asked.
    if (options.includeMessages && messageOffset === 0 && loadedMessageCount > 0) {
      const [originalUserAsk] = await this.loadConversationMessages(sessionPath, [], {
        readLimit: 1,
        onlyUserMessages: true,
        fromOldest: true,
      });
      messages = this.pinOriginalUserAskIfMissing(messages, originalUserAsk);
    }

    // Treat both "unknown" and explicit MCP providers as external MCP
    const providerKey = providerSettings?.chatProvider
      ? String(providerSettings.chatProvider).toLowerCase()
      : 'unknown';
    const isExternalMcpProvider =
      providerKey === 'unknown' || providerKey === 'mcp' || providerKey === 'remote-mcp';

    // For external MCP sessions with tool executions but no messages,
    // add a synthetic message explaining the session
    if (
      options.includeMessages &&
      isExternalMcpProvider &&
      toolExecutions.length > 0 &&
      allMessages.length === 0
    ) {
      const toolsList = toolExecutions
        .map((t, i) => `${i + 1}. **${t.toolName}** (${t.timestamp.toISOString()})`)
        .join('\n');

      messages = [
        {
          id: `${sessionId}:message:external-mcp-summary`,
          sessionId,
          role: 'system',
          content: `**External MCP Session**

This session was invoked via MCP (Model Context Protocol) from an external provider. The agent's conversation history is not available, but tool execution records have been preserved.

**Tools Used:**
${toolsList}

*Note: The agent's response could not be kept since this was invoked via MCP from an external provider.*`,
          timestamp: createdAt,
          hidden: false,
        },
      ];
    }

    // Determine last activity from ALL messages and tool executions (not filtered ones)
    // This ensures accurate lastActivity even when includeToolExecutions: false
    // Find the maximum timestamp across all activity (messages may not be in order)
    let lastActivity = metadataLastActivity ?? createdAt;
    for (const tool of allToolExecutions) {
      if (tool.timestamp > lastActivity) {
        lastActivity = tool.timestamp;
      }
    }
    for (const msg of allMessages) {
      if (msg.timestamp > lastActivity) {
        lastActivity = msg.timestamp;
      }
    }

    const lastMessageActivityMs = this.getLastVisibleUserAssistantMessageTimestamp(allMessages);

    // Generate title using the first non-generic user message unless the user renamed it.
    const generatedTitle = this.generateTitle(
      allMessages,
      allToolExecutions,
      sessionId,
      providerSettings
    );
    const explicitTitleOverride =
      titleOverride &&
      titleOverride.trim().length > 0 &&
      !this.isGenericConversationTitle(titleOverride)
        ? titleOverride.trim()
        : '';
    const inferredTaskIdentity = resolveTaskIdentityFromToolExecutions(allToolExecutions);
    const linkedTaskTitle = await this.loadLinkedTaskTitle(
      extractedInfo.taskId ?? inferredTaskIdentity.taskId
    );
    const baseTitle =
      (linkedTaskTitle && !this.isGenericConversationTitle(linkedTaskTitle)
        ? linkedTaskTitle
        : '') ||
      explicitTitleOverride ||
      generatedTitle.title;
    const title =
      stripPastedTags(baseTitle).trim() ||
      generatedTitle.title ||
      `Session ${sessionId.split('-').pop()}`;
    const titleSource: SessionConversation['sessionContext']['titleSource'] =
      linkedTaskTitle && !this.isGenericConversationTitle(linkedTaskTitle)
        ? 'explicit'
        : explicitTitleOverride
          ? 'explicit'
          : generatedTitle.source;

    // Load agent name
    recordPhase('projection');
    const agentName = await this.loadAgentName(sessionPath, agentId);
    // Preserve the speaker before shared-session histories are merged across agents.
    for (const message of allMessages) {
      if (message.role === 'assistant' && !message.metadata?.author) {
        message.metadata = {
          ...message.metadata,
          author: { kind: 'agent', id: agentId, displayName: agentName },
        };
      }
    }

    // Build session context (provider/model/agentVersion already extracted earlier)
    const hasPendingApproval = sessionWasFinalized
      ? false
      : Boolean(pausedAction) ||
        allToolExecutions.some(execution => {
          const approvalStatus =
            typeof execution.approvalStatus === 'string'
              ? execution.approvalStatus.trim().toLowerCase()
              : '';
          const metadataApprovalStatus =
            typeof execution.metadata?.approvalStatus === 'string'
              ? execution.metadata.approvalStatus.trim().toLowerCase()
              : '';
          const executionResult = typeof execution.result === 'string' ? execution.result : '';
          return (
            approvalStatus === 'pending' ||
            approvalStatus === 'pending_approval' ||
            approvalStatus === 'awaiting_approval' ||
            metadataApprovalStatus === 'pending' ||
            metadataApprovalStatus === 'pending_approval' ||
            metadataApprovalStatus === 'awaiting_approval' ||
            executionResult === 'PENDING_APPROVAL'
          );
        });

    const channel =
      extractedInfo.channel ?? deriveChannelFromContext(extractedInfo.contextText ?? null);
    const derivedSource = extractedInfo.source ?? (voiceMode ? 'voice' : undefined);
    recordPhase('agent-metadata');
    const liveStreamSnapshots = await this.loadLiveStreamSnapshots(sessionPath, agentId, sessionId);
    recordPhase('streams');
    const recentPreviewFramePath = await this.resolveRecentPreviewFramePath(
      liveStreamSnapshots,
      sessionPath,
      { allowToolUseFallback: !hasPagedRequest }
    );
    recordPhase('preview');
    const todoSummaryContext = await readTodoSummaryContext(sessionPath);
    const taskId = extractedInfo.taskId ?? inferredTaskIdentity.taskId;
    const ticketId = extractedInfo.ticketId ?? inferredTaskIdentity.ticketId;
    const ticketNumber = extractedInfo.ticketNumber ?? inferredTaskIdentity.ticketNumber;
    const sessionContext = {
      titleSource,
      totalMessages,
      loadedMessageCount,
      hasOlderMessages,
      nextMessageOffset: options.includeMessages ? nextMessageOffset : 0,
      totalToolCalls: totalToolExecutions,
      loadedToolExecutionCount,
      hasOlderToolExecutions,
      nextToolExecutionOffset,
      hasError: allToolExecutions.some(t => t.isError),
      providerSettings,
      ...(todoSummaryContext ? { todoSummary: todoSummaryContext } : {}),
      ...(agentVersion ? { agentVersion } : {}),
      ...(extractedInfo.workspaceId ? { workspaceId: extractedInfo.workspaceId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(ticketId ? { ticketId } : {}),
      ...(ticketNumber ? { ticketNumber } : {}),
      ...(linkedTaskTitle
        ? {
            taskTitle: linkedTaskTitle,
            taskName: linkedTaskTitle,
            task: { name: linkedTaskTitle, title: linkedTaskTitle },
          }
        : {}),
      ...(extractedInfo.parentTaskId ? { parentTaskId: extractedInfo.parentTaskId } : {}),
      ...(extractedInfo.blockedByTaskIds && extractedInfo.blockedByTaskIds.length > 0
        ? { blockedByTaskIds: extractedInfo.blockedByTaskIds }
        : {}),
      ...(derivedSource ? { source: derivedSource } : {}),
      hasPendingApproval,
      ...(profiles ? { profiles } : {}),
      ...(toolIds ? { toolIds } : {}),
      ...(securitySnapshot ? { securitySnapshot } : {}),
      ...(extractedInfo.remoteAuth ? { remoteAuth: extractedInfo.remoteAuth } : {}),
      ...(extractedInfo.requestedByEmail
        ? { requestedByEmail: extractedInfo.requestedByEmail }
        : {}),
      ...(extractedInfo.participantEmails && extractedInfo.participantEmails.length > 0
        ? { participantEmails: extractedInfo.participantEmails }
        : {}),
      ...(channel ? { channel } : {}),
      ...(autoApproveTools !== undefined ? { autoApproveTools } : {}),
      ...(voiceMode !== undefined ? { voiceMode } : {}),
      ...(sceneState ? { sceneState } : {}),
      ...(lastDialogContent ? { lastDialogContent } : {}),
      ...(lastDialogAudioPath ? { lastDialogAudioPath } : {}),
      ...(lastDialogKind ? { lastDialogKind } : {}),
      ...(lastDialogUpdatedAt !== undefined ? { lastDialogUpdatedAt } : {}),
      ...(lastMessageActivityMs !== null ? { lastMessageActivity: lastMessageActivityMs } : {}),
      ...(recentPreviewFramePath ? { recentPreviewFramePath } : {}),
      ...(effectiveHiddenUntilUserMessage ? { hiddenUntilUserMessage: true } : {}),
      ...(effectiveAwaitingUserMessage ? { awaitingUserMessage: true } : {}),
    };
    const finalizationMetadata = this.extractFinalizationMetadata(messages);

    const conversation: SessionConversation = {
      id: sessionId,
      agentId,
      agentName,
      sessionPath,
      startTime: createdAt,
      lastActivity,
      title,
      messages,
      toolExecutions,
      pausedAction,
      sessionContext,
      liveStreamSnapshots:
        Object.keys(liveStreamSnapshots).length > 0 ? liveStreamSnapshots : undefined,
    };

    if (
      finalizationMetadata.followUpSuggestions &&
      finalizationMetadata.followUpSuggestions.length > 0
    ) {
      conversation.followUpSuggestions = finalizationMetadata.followUpSuggestions;
    }

    if (finalizationMetadata.bugs) {
      conversation.bugs = finalizationMetadata.bugs;
    }

    // Retain only metadata-only conversations. Full messages/tool payloads can be
    // many megabytes per session and a count-bounded cache still retains gigabytes.
    // Windowed chat callers already read only the requested newest chunks.
    const isLightweightConversation = !options.includeMessages && !options.includeToolExecutions;
    if (isLightweightConversation) {
      // LRU-style cleanup: remove oldest entries if cache is too large
      if (this.conversationCache.size >= ChatHistoryService.CONVERSATION_CACHE_MAX_SIZE) {
        const firstKey = this.conversationCache.keys().next().value;
        if (firstKey) {
          this.conversationCache.delete(firstKey);
        }
      }
      this.conversationCache.set(cacheKey, {
        conversation,
        mtime: currentMtime,
        version: ChatHistoryService.CONVERSATION_CACHE_VERSION,
        includesMessages: options.includeMessages,
        includesToolExecutions: options.includeToolExecutions,
        includesFullToolData: options.includeToolExecutions && options.includeFullToolData,
      });
    }

    return conversation;
  }

  private projectConversationForOptions(
    conversation: SessionConversation,
    options: ConversationHydrationOptions,
    totals?: { totalMessages: number; totalToolExecutions: number }
  ): SessionConversation {
    const totalMessages = totals?.totalMessages ?? conversation.messages.length;
    const totalToolExecutions = totals?.totalToolExecutions ?? conversation.toolExecutions.length;
    const pagedMessages =
      options.messageLimit === undefined && toNonNegativeInt(options.messageOffset, 0) === 0
        ? {
            items: conversation.messages,
            hasOlder: false,
            nextOffset: conversation.messages.length,
            totalPrimary: conversation.messages.length,
          }
        : paginatePrimaryTimelineMessages(conversation.messages, {
            limit: options.messageLimit,
            offset: options.messageOffset,
          });
    const pagedTools = paginateFromNewest(conversation.toolExecutions, {
      limit: options.toolExecutionLimit,
      offset: options.toolExecutionOffset,
    });
    const loadedMessageCount = options.includeMessages ? pagedMessages.items.length : 0;
    const messageOffset = toNonNegativeInt(options.messageOffset, 0);
    const visibleMessageTotal = pagedMessages.totalPrimary;
    const hasOlderMessages =
      options.includeMessages &&
      (pagedMessages.hasOlder || messageOffset + loadedMessageCount < visibleMessageTotal);
    const nextMessageOffset = hasOlderMessages
      ? messageOffset + loadedMessageCount
      : pagedMessages.nextOffset;
    const loadedToolExecutionCount = options.includeToolExecutions ? pagedTools.items.length : 0;
    const toolExecutionOffset = toNonNegativeInt(options.toolExecutionOffset, 0);
    const hasOlderToolExecutions = loadedToolExecutionCount < totalToolExecutions;
    const nextToolExecutionOffset = options.includeToolExecutions
      ? hasOlderToolExecutions
        ? toolExecutionOffset + loadedToolExecutionCount
        : pagedTools.nextOffset
      : 0;

    return {
      ...conversation,
      messages: options.includeMessages ? pagedMessages.items : [],
      toolExecutions: options.includeToolExecutions
        ? this.stripFullToolDataForProjection(pagedTools.items, options.includeFullToolData)
        : [],
      sessionContext: {
        ...(conversation.sessionContext ?? {}),
        totalMessages: visibleMessageTotal,
        loadedMessageCount,
        hasOlderMessages,
        nextMessageOffset: options.includeMessages ? nextMessageOffset : 0,
        totalToolCalls: totalToolExecutions,
        loadedToolExecutionCount,
        hasOlderToolExecutions,
        nextToolExecutionOffset,
      },
    };
  }

  private stripFullToolDataForProjection(
    toolExecutions: ToolExecutionRecord[],
    includeFullToolData: boolean
  ): ToolExecutionRecord[] {
    return projectToolExecutionsForChat(toolExecutions, includeFullToolData);
  }

  /**
   * Load timeline entries from the chunked session log.
   */
  private async readSessionTimelineEntries(sessionPath: string): Promise<ConversationLogEntry[]> {
    return (await readAllSessionTimelineEntriesAsync(sessionPath)) as ConversationLogEntry[];
  }

  /**
   * Load tool execution records from the append-only session timeline.
   * Tool executions are also logged to tool-use/*.json files.
   * The tool-use directory contains full request/response payloads and is used for hydration
   * via toolUseFilePath metadata when detailed tool data is needed.
   */

  private async loadToolExecutions(
    sessionPath: string,
    options: { includeFullToolData: boolean; readLimit?: number }
  ): Promise<ToolExecutionRecord[]> {
    const executions: ToolExecutionRecord[] = [];
    const isBlankResult = (value: unknown): boolean => {
      if (value === null || typeof value === 'undefined') {
        return true;
      }
      if (typeof value === 'string') {
        return value.trim().length === 0;
      }
      return false;
    };
    const mergeMetadata = (
      base: Record<string, any> | undefined,
      extra: Record<string, any> | null | undefined
    ): Record<string, any> | undefined => {
      if (!extra || typeof extra !== 'object') {
        return base;
      }
      const merged = { ...(base ?? {}) };
      let changed = false;
      Object.entries(extra).forEach(([key, value]) => {
        if (value !== undefined) {
          merged[key] = value;
          changed = true;
        }
      });
      return changed ? merged : base;
    };
    const attachMeta = (
      target: ToolExecutionRecord,
      meta: Record<string, any> | null | undefined
    ): void => {
      if (!meta || typeof meta !== 'object') {
        return;
      }
      const recordWithMeta = target as ToolExecutionRecord & { _meta?: Record<string, any> };
      if (!recordWithMeta._meta) {
        recordWithMeta._meta = { ...meta };
        return;
      }
      // Timeline metadata may contain only presentation fields. Fill missing
      // response metadata (including employee handoff receipts) from the audit
      // payload without replacing values already present in the timeline.
      recordWithMeta._meta = { ...meta, ...recordWithMeta._meta };
    };

    const isUserFacingSystemResponse = (entry: ConversationLogEntry): boolean => {
      const toolName =
        entry.tool_name ||
        entry.toolName ||
        (entry.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
      const args = entry.arguments as Record<string, unknown> | undefined;
      const action = typeof args?.action === 'string' ? args.action.trim() : '';
      return (
        toolName === 'p1_system' &&
        (action === 'request_clarification' || action === 'respond_to_user' || action === 'speak')
      );
    };

    const timelineEntries =
      options.readLimit !== undefined
        ? await readRecentSessionTimelineEntriesAsync(sessionPath, {
            limit: options.readLimit,
            predicate: entry =>
              entry.role === 'tool' &&
              (!this.isConversationEntryHidden(entry) ||
                isUserFacingSystemResponse(entry as ConversationLogEntry)),
          })
        : await this.readSessionTimelineEntries(sessionPath);
    if (timelineEntries.length === 0) {
      return executions;
    }

    try {
      const indexById = new Map<string, number>();

      for (const entry of timelineEntries) {
        try {
          if (entry.role !== 'tool') {
            continue;
          }

          const entryMetadata = this.normalizeFollowUpSuggestionsMetadata(
            entry.metadata && typeof entry.metadata === 'object'
              ? ({ ...(entry.metadata as Record<string, any>) } as Record<string, unknown>)
              : undefined
          ) as Record<string, any> | undefined;
          const approvalStatus = entryMetadata?.approvalStatus as
            | 'pending'
            | 'approved'
            | 'rejected'
            | undefined;
          const provider = (entryMetadata?.provider || '').toLowerCase();
          const entryToolName = entry.tool_name || entry.toolName || 'unknown';
          const forceVisible = isUserFacingSystemResponse(entry);
          if (forceVisible && entryMetadata) {
            delete entryMetadata.hiddenFromConversation;
            delete entryMetadata.hidden_from_conversation;
          }
          const isPendingApproval = entry.content === 'PENDING_APPROVAL';
          const isPendingExecution =
            entry.content === 'PENDING_EXECUTION' || entryMetadata?.isExecuting === true;
          const requiresApprovalFlag =
            entryMetadata?.requiresApproval === true ||
            entryMetadata?.approvalRequired === true ||
            approvalStatus === 'pending' ||
            isPendingApproval;
          const toolExecutionStatus = isPendingApproval
            ? ('pending' as const)
            : isPendingExecution
              ? ('executing' as const)
              : entry.is_error
                ? ('error' as const)
                : ('completed' as const);
          const toolRecord: ToolExecutionRecord = {
            id: entry.tool_use_id || entry.toolUseId || `tool-${Date.now()}`,
            toolName: entryToolName,
            presentation: createToolPresentation({
              toolName: entryToolName,
              resolvedToolId: entryMetadata?.resolvedToolId,
              displayName:
                (entryMetadata?.displayName as string) ||
                getToolSchema(entryToolName)?.displayName ||
                entryToolName,
              actionLabel: entryMetadata?.actionLabel,
              appIcon: entryMetadata?.appIcon,
              appId: entryMetadata?.appId,
            }),
            arguments: entry.arguments || {},
            result: entry.content || '',
            isError: entry.is_error || entry.isError || false,
            timestamp: new Date(entry.timestamp),
            filePath: sessionPath,
            metadata: entryMetadata,
            provider,
            toolExecutionContext: {
              status: toolExecutionStatus,
            },
            approvalStatus: approvalStatus || (isPendingApproval ? 'pending' : undefined),
            requiresApproval: requiresApprovalFlag,
          };
          const entryHidden = this.isConversationEntryHidden(entry);
          const hiddenFromConversation =
            !forceVisible &&
            (entryHidden || (entryMetadata?.excludeFromLLM === true ? true : false));
          if (hiddenFromConversation) {
            continue;
          }

          const structuredContent =
            entry.content && typeof entry.content === 'object' && !Array.isArray(entry.content)
              ? (sanitizeToolResponseForStorage(entry.content) as Record<string, any>)
              : null;
          if (structuredContent) {
            attachMeta(toolRecord, structuredContent._meta as Record<string, any> | undefined);
            toolRecord.metadata = this.normalizeFollowUpSuggestionsMetadata(
              mergeMetadata(
                toolRecord.metadata as Record<string, any> | undefined,
                structuredContent.metadata as Record<string, any> | undefined
              ) as Record<string, unknown> | undefined
            ) as Record<string, any> | undefined;
            if (isBlankResult(toolRecord.result) && structuredContent.content !== undefined) {
              toolRecord.result = structuredContent.content;
            }
          }

          const toolUseFilePath =
            typeof entryMetadata?.toolUseFilePath === 'string'
              ? entryMetadata.toolUseFilePath
              : undefined;
          if (
            !toolRecord.metadata?.employeeTask ||
            (toolRecord.arguments.action === 'run' &&
              !(toolRecord.metadata.employeeTask as { employee?: { sessionId?: string } }).employee
                ?.sessionId)
          ) {
            const assignment = await readTaskAssignmentPresentation({
              sessionPath,
              toolUseFilePath,
              executionId: toolRecord.id,
              toolName: entryToolName,
              arguments: toolRecord.arguments,
            });
            toolRecord.metadata = { ...toolRecord.metadata, ...assignment };
          }
          if (options.includeFullToolData && toolUseFilePath && fs.existsSync(toolUseFilePath)) {
            try {
              const rawToolContent = await fs.promises.readFile(toolUseFilePath, 'utf-8');
              const { value: parsedToolData, repaired } =
                parseSessionConfigPayload<Record<string, any>>(rawToolContent);
              if (!parsedToolData) {
                throw new Error('Malformed tool-use JSON');
              }
              if (repaired) {
                repairSessionConfigFileSync(toolUseFilePath, parsedToolData);
              }
              const sanitizedToolData = sanitizeToolResponseForStorage(parsedToolData);
              (toolRecord as any).fullToolData = sanitizedToolData;

              if (
                (toolRecord.result === null ||
                  typeof toolRecord.result === 'undefined' ||
                  toolRecord.result === '') &&
                sanitizedToolData?.response
              ) {
                toolRecord.result = sanitizedToolData.response;
              }

              const responsePayload =
                sanitizedToolData && typeof sanitizedToolData.response === 'object'
                  ? (sanitizedToolData.response as Record<string, any>)
                  : null;
              if (responsePayload) {
                attachMeta(toolRecord, responsePayload._meta as Record<string, any> | undefined);
                toolRecord.metadata = this.normalizeFollowUpSuggestionsMetadata(
                  mergeMetadata(
                    toolRecord.metadata as Record<string, any> | undefined,
                    responsePayload.metadata as Record<string, any> | undefined
                  ) as Record<string, unknown> | undefined
                ) as Record<string, any> | undefined;
                if (isBlankResult(toolRecord.result) && responsePayload.content !== undefined) {
                  toolRecord.result = responsePayload.content;
                }
              }
              const approvalRequired =
                sanitizedToolData?.approvalRequired === true ||
                sanitizedToolData?.response?.approvalRequired === true ||
                sanitizedToolData?.response?.status === 'pending_approval' ||
                sanitizedToolData?.metadata?.status === 'pending';
              if (approvalRequired) {
                toolRecord.requiresApproval = true;
                if (!toolRecord.approvalStatus) {
                  toolRecord.approvalStatus = 'pending';
                }
              }
            } catch (toolDataError) {
              console.warn(
                `⚠️  [SessionHistoryService] Failed to hydrate tool execution from ${toolUseFilePath}:`,
                toolDataError
              );
            }
          }

          const metadataRecord = toolRecord.metadata as Record<string, any> | undefined;
          const toolMeta = (toolRecord as ToolExecutionRecord & { _meta?: Record<string, any> })
            ._meta;
          const resolvedDisplayName = resolveDisplayName(
            metadataRecord?.displayName,
            toolMeta?.displayName
          );
          if (resolvedDisplayName) {
            toolRecord.metadata = this.normalizeFollowUpSuggestionsMetadata({
              ...(metadataRecord ?? {}),
              displayName: resolvedDisplayName,
            }) as Record<string, any>;
          }
          const normalizedMetadata =
            toolRecord.metadata && typeof toolRecord.metadata === 'object'
              ? (toolRecord.metadata as Record<string, unknown>)
              : null;
          toolRecord.presentation = resolvePresentationFromExecutionRecords({
            toolName: toolRecord.toolName,
            displayName: resolvedDisplayName ?? toolRecord.presentation.displayName,
            metadata: normalizedMetadata,
            meta: toolMeta ?? null,
            resultMetadata:
              toolRecord.result &&
              typeof toolRecord.result === 'object' &&
              (toolRecord.result as Record<string, unknown>).metadata &&
              typeof (toolRecord.result as Record<string, unknown>).metadata === 'object'
                ? ((toolRecord.result as Record<string, unknown>).metadata as Record<
                    string,
                    unknown
                  >)
                : null,
          });

          const executionId = toolRecord.id;
          const existingIndex = executionId ? indexById.get(executionId) : undefined;

          if (existingIndex !== undefined) {
            const existing = executions[existingIndex];
            executions[existingIndex] = {
              ...existing,
              ...toolRecord,
              // Completion enriches the execution; it must not move its timeline anchor.
              timestamp:
                existing.timestamp.getTime() <= toolRecord.timestamp.getTime()
                  ? existing.timestamp
                  : toolRecord.timestamp,
              presentation: mergeToolPresentation(
                existing.presentation,
                toolRecord.presentation ?? {}
              ),
              metadata: {
                ...(existing.metadata as Record<string, any> | undefined),
                ...(toolRecord.metadata as Record<string, any> | undefined),
              },
            } as ToolExecutionRecord;
          } else {
            toolRecord.arguments = sanitizeToolResponseForStorage(toolRecord.arguments) as Record<
              string,
              any
            >;
            toolRecord.result = sanitizeToolResponseForStorage(toolRecord.result);
            executions.push(toolRecord);
            if (executionId) {
              indexById.set(executionId, executions.length - 1);
            }
          }
        } catch (lineError) {
          console.warn(`⚠️  [SessionHistoryService] Failed to parse timeline entry:`, lineError);
        }
      }
    } catch (error) {
      console.warn(`⚠️  [SessionHistoryService] Failed to read session timeline:`, error);
    }

    verboseLog(
      `📊 [SessionHistoryService] Loaded ${executions.length} tool executions from session timeline`
    );

    return executions;
  }
  private async loadLiveStreamSnapshots(
    sessionPath: string,
    agentId: string,
    sessionId: string
  ): Promise<Record<string, LiveStream>> {
    const result: Record<string, LiveStream> = {};
    const managedDeviceNameOverride = await this.resolveManagedRemoteAccessDeviceNameOverride();
    const addEntries = (entries: Record<string, unknown> | null | undefined): void => {
      if (!entries || typeof entries !== 'object') {
        return;
      }

      for (const [streamId, entry] of Object.entries(entries)) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        if (
          typeof (entry as Record<string, unknown>).streamId !== 'string' ||
          typeof (entry as Record<string, unknown>).appId !== 'string' ||
          typeof (entry as Record<string, unknown>).appName !== 'string'
        ) {
          continue;
        }
        const liveStream = this.limitLiveStreamSnapshotFrames(entry as LiveStream);
        result[streamId] =
          managedDeviceNameOverride && liveStream.appId === 'desktop'
            ? {
                ...liveStream,
                appName: managedDeviceNameOverride,
              }
            : liveStream;
      }
    };

    const loadSnapshotsForAgent = async (
      candidateAgentId: string,
      candidateSessionPath?: string
    ): Promise<void> => {
      try {
        const parsed = await this.liveStreamController.getStreamStateAsync(
          candidateAgentId,
          sessionId
        );
        addEntries(parsed as Record<string, unknown>);
      } catch (error) {
        console.warn(
          `⚠️  [SessionHistoryService] Failed to load live stream snapshots for session ${sessionId} (${candidateAgentId}):`,
          error
        );
      }

      for (const liveStreamsPath of [
        path.join(candidateSessionPath ?? sessionPath, 'live-streams', 'state.json'),
        path.join(candidateSessionPath ?? sessionPath, 'live-stream', 'state.json'),
      ]) {
        try {
          const raw = await fs.promises.readFile(liveStreamsPath, 'utf-8');
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          addEntries(parsed);
        } catch {
          continue;
        }
      }
    };

    await loadSnapshotsForAgent(agentId, sessionPath);

    return result;
  }

  private limitLiveStreamSnapshotFrames(liveStream: LiveStream): LiveStream {
    if (!Array.isArray(liveStream.frames)) {
      return liveStream;
    }
    if (liveStream.frames.length <= LIVE_STREAM_SNAPSHOT_FRAME_LIMIT) {
      return liveStream;
    }
    return {
      ...liveStream,
      frames: liveStream.frames.slice(-LIVE_STREAM_SNAPSHOT_FRAME_LIMIT),
    };
  }

  private async resolveManagedRemoteAccessDeviceNameOverride(): Promise<string> {
    const managedOverride = getManagedRemoteAccessDeviceOverrides().deviceName?.trim() || '';
    if (managedOverride) {
      return managedOverride;
    }

    try {
      const raw = await fs.promises.readFile(
        path.join(this.storageManager.userDataPath, 'system-settings.json'),
        'utf-8'
      );
      const parsed = JSON.parse(raw) as { settings?: { remoteAccessDeviceName?: unknown } };
      return typeof parsed.settings?.remoteAccessDeviceName === 'string'
        ? parsed.settings.remoteAccessDeviceName.trim()
        : '';
    } catch {
      return '';
    }
  }

  private async resolveValidatedRecentPreviewFramePath(
    rawPath: string | undefined,
    sessionPath: string
  ): Promise<string | undefined> {
    if (!isRenderablePreviewFramePath(rawPath)) {
      return undefined;
    }
    const trimmed = rawPath?.trim();
    if (!trimmed) {
      return undefined;
    }
    if (/^data:image\//i.test(trimmed) || /^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }

    const localPath = resolvePreviewCandidateToLocalPath(trimmed, sessionPath);
    if (!localPath) {
      return undefined;
    }
    try {
      const stats = await fsPromises.stat(localPath);
      if (!stats.isFile()) {
        return undefined;
      }
      if (path.isAbsolute(trimmed) && !trimmed.startsWith('/session-assets/')) {
        const sessionIdentity = resolveSessionIdentityFromSessionPath(sessionPath);
        if (sessionIdentity) {
          return `/session-assets/sessions/${encodeURIComponent(
            sessionIdentity.sessionId
          )}/host-file?path=${encodeURIComponent(trimmed)}`;
        }
      }
      return trimmed;
    } catch {
      return undefined;
    }
  }

  private async resolveRecentPreviewFramePath(
    liveStreamSnapshots: Record<string, LiveStream>,
    sessionPath: string,
    options?: { allowToolUseFallback?: boolean }
  ): Promise<string | undefined> {
    if (options?.allowToolUseFallback !== false) {
      const toolProofFramePath = await this.resolveRecentPreviewFramePathFromToolUse(sessionPath);
      if (toolProofFramePath) {
        return toolProofFramePath;
      }
    }
    const streams = Object.values(liveStreamSnapshots);
    for (let index = streams.length - 1; index >= 0; index -= 1) {
      const stream = streams[index];
      const normalizedAppId =
        typeof stream.appId === 'string' ? stream.appId.trim().toLowerCase() : '';
      const isBrowserStream =
        normalizedAppId === 'browser' ||
        (typeof stream.tabId === 'string' && stream.tabId.trim().length > 0) ||
        (typeof stream.tabUrl === 'string' && stream.tabUrl.trim().length > 0) ||
        (typeof stream.url === 'string' && stream.url.trim().length > 0);
      // Browser and full-desktop frames are transient navigation context. They commonly show a
      // readiness page, blank tab, or whichever app happened to own OS focus at the end of a turn.
      // Keep those frames in their live/tool surfaces instead of making them durable chat art.
      if (isBrowserStream || normalizedAppId === 'desktop') {
        continue;
      }
      const rawFramePath = getLatestVisualFramePathFromLiveStream(stream) ?? undefined;
      const validatedFramePath = await this.resolveValidatedRecentPreviewFramePath(
        rawFramePath,
        sessionPath
      );
      if (validatedFramePath) {
        return validatedFramePath;
      }
    }
    return undefined;
  }

  private async resolveRecentPreviewFramePathFromToolUse(
    sessionPath: string
  ): Promise<string | undefined> {
    const toolUsePath = path.join(sessionPath, 'tool-use');
    let entries: string[];
    try {
      entries = await fsPromises.readdir(toolUsePath);
    } catch {
      return undefined;
    }

    const jsonEntries = entries
      .filter(entry => entry.endsWith('.json'))
      .sort()
      .reverse()
      .slice(0, this.getToolUsePreviewScanLimit());

    const parsedEntries: Array<{ entry: string; parsed: Record<string, unknown> }> = [];
    for (const entry of jsonEntries) {
      const filePath = path.join(toolUsePath, entry);
      try {
        const raw = await fsPromises.readFile(filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        parsedEntries.push({ entry, parsed });
      } catch {
        continue;
      }
    }

    const getCandidatePath = (parsed: Record<string, unknown>): string | undefined => {
      const response = asRecord(parsed.response);
      const responseMeta = asRecord(response?._meta);
      const responseMetaResult = asRecord(responseMeta?.result);
      const responseMetadata = asRecord(response?.metadata);
      const responseResult = asRecord(response?.result);
      const responseData = asRecord(response?.data);
      const result = asRecord(parsed.result);

      return (
        extractToolProofFramePath(responseMeta) ??
        extractToolProofFramePath(responseMetaResult) ??
        extractToolProofFramePath(responseMetadata) ??
        extractToolProofFramePath(responseResult) ??
        extractToolProofFramePath(responseData) ??
        extractToolProofFramePath(response) ??
        extractToolProofFramePath(asRecord(result?._meta)) ??
        extractToolProofFramePath(asRecord(result?.metadata)) ??
        extractToolProofFramePath(asRecord(result?.result)) ??
        extractToolProofFramePath(asRecord(result?.data)) ??
        extractToolProofFramePath(result)
      );
    };

    const getExplicitProofPath = (parsed: Record<string, unknown>): string | undefined => {
      const request = asRecord(parsed.request);
      const requestArguments = asRecord(request?.arguments);
      const requestProof = asRecord(requestArguments?.proof);
      const resultMeta = asRecord(asRecord(parsed.result)?._meta);
      const responseMeta = asRecord(asRecord(parsed.response)?._meta);
      const resultProof =
        asRecord(asRecord(resultMeta?.result)?.proof) ?? asRecord(resultMeta?.proof);
      const responseProof =
        asRecord(asRecord(responseMeta?.result)?.proof) ?? asRecord(responseMeta?.proof);
      return pickNonEmptyString(
        responseProof?.imageAssetUri,
        resultProof?.imageAssetUri,
        requestProof?.imageAssetUri
      );
    };

    // Explicit task/todo proof is the canonical preview. Ambient browser or desktop
    // frames must never override the image deliberately attached to a completion.
    for (const { parsed } of parsedEntries) {
      const validatedFramePath = await this.resolveValidatedRecentPreviewFramePath(
        getExplicitProofPath(parsed),
        sessionPath
      );
      if (validatedFramePath) {
        return validatedFramePath;
      }
    }

    const referencedProofExecutionId = parsedEntries
      .map(({ parsed }) => {
        const request = asRecord(parsed.request);
        const requestArguments = asRecord(request?.arguments);
        const toolName = pickNonEmptyString(request?.toolName);
        const action = pickNonEmptyString(requestArguments?.action);
        if (toolName !== 'p1_system' || action !== 'respond_to_user') {
          return undefined;
        }
        return pickNonEmptyString(
          requestArguments?.toolExecutionId,
          requestArguments?.tool_execution_id,
          asRecord(requestArguments?.proof)?.toolExecutionId,
          asRecord(requestArguments?.proof)?.tool_execution_id
        );
      })
      .find(Boolean);

    if (referencedProofExecutionId) {
      const referencedEntry = parsedEntries.find(({ entry, parsed }) => {
        if (entry.includes(referencedProofExecutionId)) {
          return true;
        }
        const responseMeta = asRecord(asRecord(parsed.response)?._meta);
        return pickNonEmptyString(responseMeta?.executionId) === referencedProofExecutionId;
      });
      if (referencedEntry) {
        const validatedFramePath = await this.resolveValidatedRecentPreviewFramePath(
          getCandidatePath(referencedEntry.parsed),
          sessionPath
        );
        if (validatedFramePath) {
          return validatedFramePath;
        }
      }
    }

    // Do not promote an arbitrary tool frame into the conversation thumbnail. Browser and
    // desktop tools routinely capture incidental pages (for example a readiness tab) that are
    // useful in the tool timeline but are not a user-selected completion proof. When no explicit
    // proof or respond_to_user proof reference exists, let the caller consider its session-scoped
    // live-stream fallback instead.
    return undefined;
  }

  private getToolUsePreviewScanLimit(): number {
    return Math.max(1, positiveNumberOr(TOOL_USE_PREVIEW_SCAN_LIMIT, 40));
  }

  /**
   * Load conversation messages from the append-only session timeline.
   */
  private async loadConversationMessages(
    sessionPath: string,
    toolExecutions: ToolExecutionRecord[],
    options: {
      readLimit?: number;
      onlyUserMessages?: boolean;
      fromOldest?: boolean;
      primaryCardsOnly?: boolean;
    } = {}
  ): Promise<SessionMessage[]> {
    const messages: SessionMessage[] = [];
    const sessionId = path.basename(sessionPath);
    const agentId =
      readSessionAgentIdFromPath(sessionPath) ||
      path.basename(path.dirname(path.dirname(sessionPath))) ||
      'unknown-agent';
    const timelineRoleCounts = await getSessionTimelineRoleCountsAsync(sessionPath);

    const isDisplayableHiddenUserEntry = (entry: ConversationLogEntry): boolean =>
      entry.role === 'user' &&
      this.isConversationEntryHidden(entry) &&
      this.resolveDisplayHiddenUserRequestText(entry).trim().length > 0;

    const isVisibleProjectedMessageEntry = (entry: ConversationLogEntry): boolean => {
      if (isSyntheticChatHistoryReplay(entry)) {
        return false;
      }
      // Completed user-facing system responses are persisted as hidden tool entries because
      // their transport payload is not a normal chat message. Project them before applying the
      // generic hidden-entry filter so bounded mini-chat hydration can still render the reply.
      if (this.extractCompletedRespondToUserText(entry) !== null) {
        return true;
      }
      if (this.extractCompletedSpeakText(entry) !== null) {
        return true;
      }
      if (this.isConversationEntryHidden(entry)) {
        return isDisplayableHiddenUserEntry(entry);
      }
      if (entry.role === 'tool') {
        return false;
      }
      if (entry.role === 'assistant') {
        return sanitizeRecoveryScaffoldContent(entry.content ?? '').trim().length > 0;
      }
      if (entry.role === 'user') {
        return sanitizeInternalTaskUserMessage(entry.content ?? '').trim().length > 0;
      }
      return true;
    };
    const isPrimaryTimelineLogEntry = (entry: ConversationLogEntry): boolean => {
      if (this.extractCompletedRespondToUserText(entry) !== null) {
        return true;
      }
      if (this.extractCompletedSpeakText(entry) !== null) {
        return true;
      }
      if (!isVisibleProjectedMessageEntry(entry)) {
        return false;
      }
      if (entry.role === 'user') {
        return true;
      }
      if (entry.role !== 'assistant') {
        return false;
      }
      const metadata =
        entry.metadata && typeof entry.metadata === 'object'
          ? (entry.metadata as Record<string, unknown>)
          : {};
      const metadataMessageType =
        typeof metadata.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
      if (metadataMessageType === 'thought' || metadata.isReasoning === true) {
        return false;
      }
      return (
        metadataMessageType === 'message' ||
        metadata.fromTodoCompletedTool === true ||
        metadata.fromRespondToUserTool === true ||
        metadata.fromRequestClarificationTool === true ||
        metadata.fromSpeakTool === true ||
        metadata.source === 'todo_completed' ||
        metadata.source === 'respond_to_user' ||
        metadata.source === 'request_clarification' ||
        metadata.source === 'speak'
      );
    };

    const timelineReadOptions = {
      limit: options.readLimit,
      ...(options.onlyUserMessages ? { roles: ['user'] as Array<'user'> } : {}),
      predicate: (entry: SessionTimelineLogEntry) =>
        options.onlyUserMessages
          ? entry.role === 'user' && isVisibleProjectedMessageEntry(entry)
          : options.primaryCardsOnly
            ? isPrimaryTimelineLogEntry(entry)
            : isVisibleProjectedMessageEntry(entry),
    };
    const timelineEntries =
      options.readLimit !== undefined
        ? options.fromOldest
          ? await readFirstSessionTimelineMatchesAsync(sessionPath, timelineReadOptions)
          : await readRecentSessionTimelineEntriesAsync(sessionPath, timelineReadOptions)
        : await this.readSessionTimelineEntries(sessionPath);

    const hasVisibleUserMessageInTimeline =
      options.readLimit !== undefined
        ? timelineRoleCounts.user > 0
        : timelineEntries.some(
            entry =>
              entry.role === 'user' &&
              (!this.isConversationEntryHidden(entry) || isDisplayableHiddenUserEntry(entry))
          );

    for (const entry of timelineEntries) {
      try {
        // Older follow-up dispatches persisted an internal transcript wrapper as a user message.
        // Keep the append-only source intact, but never project that orchestration prompt into UI.
        // The actual follow-up was persisted separately and remains visible.
        if (isSyntheticChatHistoryReplay(entry)) {
          continue;
        }
        const respondToUserContent = this.extractCompletedRespondToUserText(entry);
        if (respondToUserContent) {
          if (!hasVisibleUserMessageInTimeline) {
            continue;
          }
          const toolUseId =
            typeof (entry as any).tool_use_id === 'string' &&
            (entry as any).tool_use_id.trim().length > 0
              ? (entry as any).tool_use_id.trim()
              : undefined;
          const timelineSequence =
            typeof (entry as ConversationLogEntry & { sequence?: unknown }).sequence === 'number' &&
            Number.isFinite((entry as ConversationLogEntry & { sequence?: number }).sequence)
              ? Math.trunc((entry as ConversationLogEntry & { sequence: number }).sequence)
              : null;
          messages.push({
            id: `${sessionId}:${agentId}:respond-to-user:${toolUseId ?? entry.timestamp}`,
            sessionId,
            role: 'assistant',
            content: respondToUserContent,
            timestamp: new Date(entry.timestamp),
            ...(toolUseId ? { toolUseId } : {}),
            messageType: 'message',
            metadata: {
              source: 'respond_to_user',
              toolName: 'p1_system',
              ...(timelineSequence !== null ? { timelineSequence } : {}),
            },
          });
          continue;
        }
        const speakContent = this.extractCompletedSpeakText(entry);
        if (speakContent) {
          if (!hasVisibleUserMessageInTimeline) {
            continue;
          }
          const toolUseId =
            typeof (entry as any).tool_use_id === 'string' &&
            (entry as any).tool_use_id.trim().length > 0
              ? (entry as any).tool_use_id.trim()
              : undefined;
          const timelineSequence =
            typeof (entry as ConversationLogEntry & { sequence?: unknown }).sequence === 'number' &&
            Number.isFinite((entry as ConversationLogEntry & { sequence?: number }).sequence)
              ? Math.trunc((entry as ConversationLogEntry & { sequence: number }).sequence)
              : null;
          messages.push({
            id: `${sessionId}:${agentId}:speak:${toolUseId ?? entry.timestamp}`,
            sessionId,
            role: 'assistant',
            content: speakContent,
            timestamp: new Date(entry.timestamp),
            ...(toolUseId ? { toolUseId } : {}),
            messageType: 'message',
            metadata: {
              source: 'speak',
              toolName: 'p1_system',
              spoken: true,
              ...(timelineSequence !== null ? { timelineSequence } : {}),
            },
          });
          continue;
        }
        if (this.isConversationEntryHidden(entry) && entry.role === 'user') {
          const displayContent = this.resolveDisplayHiddenUserRequestText(entry);
          if (!displayContent) {
            continue;
          }
          messages.push({
            id: this.buildMessageId(sessionId, agentId, entry),
            sessionId,
            role: 'user',
            content: displayContent,
            timestamp: new Date(entry.timestamp),
            hidden: false,
            metadata: {
              source: 'display_user_request',
            },
          });
          continue;
        }
        if (entry.role === 'tool' || this.isConversationEntryHidden(entry)) {
          continue;
        }
        const content =
          entry.role === 'assistant'
            ? sanitizeRecoveryScaffoldContent(entry.content ?? '')
            : entry.role === 'user'
              ? sanitizeInternalTaskUserMessage(entry.content ?? '')
              : entry.content;
        if (
          (entry.role === 'assistant' || entry.role === 'user') &&
          (!content || !content.trim())
        ) {
          continue;
        }

        const attachmentMetadata = entry.metadata?.attachments;
        const attachments: SessionMessageAttachment[] = [];
        if (Array.isArray(attachmentMetadata) && attachmentMetadata.length > 0) {
          attachmentMetadata.forEach(raw => {
            if (!raw || typeof raw !== 'object') {
              return;
            }
            const record = raw as Record<string, any>;
            const name =
              typeof record.name === 'string' && record.name.trim().length > 0
                ? record.name.trim()
                : 'attachment';
            const sessionAssetUri =
              typeof record.sessionAssetUri === 'string' && record.sessionAssetUri.trim().length > 0
                ? record.sessionAssetUri.trim()
                : undefined;
            const rawPath =
              typeof record.path === 'string' && record.path.trim().length > 0
                ? record.path.trim()
                : typeof record.relativePath === 'string' && record.relativePath.trim().length > 0
                  ? record.relativePath.trim()
                  : undefined;
            const hostFileSessionAssetUri =
              rawPath && path.isAbsolute(rawPath)
                ? buildSessionHostFileUri(sessionPath, rawPath)
                : undefined;
            const relativePath = rawPath && !path.isAbsolute(rawPath) ? rawPath : undefined;
            const url =
              typeof record.url === 'string' && record.url.trim().length > 0
                ? record.url.trim()
                : undefined;
            const renderAs =
              record.renderAs === 'image' ||
              record.renderAs === 'audio' ||
              record.renderAs === 'video' ||
              record.renderAs === 'html' ||
              record.renderAs === 'model3d' ||
              record.renderAs === 'file'
                ? record.renderAs
                : undefined;
            const previewUrl =
              typeof record.previewUrl === 'string' && record.previewUrl.trim().length > 0
                ? record.previewUrl.trim()
                : undefined;
            const previewSessionAssetUri =
              typeof record.previewSessionAssetUri === 'string' &&
              record.previewSessionAssetUri.trim().length > 0
                ? record.previewSessionAssetUri.trim()
                : undefined;
            const previewRelativePath =
              typeof record.previewRelativePath === 'string' &&
              record.previewRelativePath.trim().length > 0
                ? record.previewRelativePath.trim()
                : undefined;
            const previewPath =
              typeof record.previewPath === 'string' && record.previewPath.trim().length > 0
                ? record.previewPath.trim()
                : undefined;
            if (!sessionAssetUri && !hostFileSessionAssetUri && !relativePath && !url) {
              return;
            }
            const mimeType =
              typeof record.mimeType === 'string' && record.mimeType.trim().length > 0
                ? record.mimeType.trim()
                : undefined;
            const size =
              typeof record.size === 'number' && Number.isFinite(record.size)
                ? record.size
                : undefined;
            attachments.push({
              name,
              mimeType,
              size,
              ...(renderAs ? { renderAs } : {}),
              ...(previewUrl ? { previewUrl } : {}),
              ...(previewPath ? { previewPath } : {}),
              ...(previewSessionAssetUri ? { previewSessionAssetUri } : {}),
              ...(previewRelativePath ? { previewRelativePath } : {}),
              sessionAssetUri: sessionAssetUri ?? hostFileSessionAssetUri,
              relativePath,
              url,
            });
          });
        }
        // Extract messageType from metadata ('thought' or 'message')
        const messageType = entry.metadata?.messageType as 'thought' | 'message' | undefined;
        // Preserve metadata for user action messages (terminal typing, desktop interactions, etc.)
        const preservedMetadata =
          this.normalizeFollowUpSuggestionsMetadata(
            entry.metadata && typeof entry.metadata === 'object'
              ? ({ ...entry.metadata } as Record<string, unknown>)
              : undefined
          ) ?? {};
        // Remove internal fields from preserved metadata
        delete preservedMetadata.attachments;
        delete preservedMetadata.toolUse;
        delete preservedMetadata.messageType;
        const timelineSequence =
          typeof (entry as ConversationLogEntry & { sequence?: unknown }).sequence === 'number' &&
          Number.isFinite((entry as ConversationLogEntry & { sequence?: number }).sequence)
            ? Math.trunc((entry as ConversationLogEntry & { sequence: number }).sequence)
            : null;
        if (timelineSequence !== null) {
          preservedMetadata.timelineSequence = timelineSequence;
        }
        const message: SessionMessage = {
          id: this.buildMessageId(sessionId, agentId, entry),
          sessionId,
          role: entry.role,
          content,
          timestamp: new Date(entry.timestamp),
          toolUseId: entry.metadata?.toolUse,
          ...(messageType ? { messageType } : {}),
          ...(Object.keys(preservedMetadata).length > 0 ? { metadata: preservedMetadata } : {}),
        };
        const clientMessageId =
          typeof preservedMetadata.clientMessageId === 'string'
            ? preservedMetadata.clientMessageId.trim()
            : '';
        if (clientMessageId) {
          message.clientMessageId = clientMessageId;
        }
        if (entry.hidden === true) {
          message.hidden = true;
        }
        if (attachments.length > 0) {
          message.attachments = attachments;
        }
        messages.push(message);
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to parse timeline entry:`, error);
      }
    }

    if (toolExecutions.length > 0 && messages.length === 0) {
      // Fallback: Reconstruct messages from tool executions
      for (const execution of toolExecutions) {
        // Add a system message for each tool execution
        messages.push({
          id: `${sessionId}:tool-message:${execution.id}`,
          sessionId,
          role: 'system',
          content: `Tool: ${execution.toolName}`,
          timestamp: execution.timestamp,
          toolUseId: execution.id,
          hidden: true,
        });
      }
    }

    return this.collapseConsecutiveAssistantFinals(messages);
  }

  private extractFinalizationMetadata(messages: SessionMessage[]): {
    followUpSuggestions?: string[];
    bugs?: SessionBugReport[];
  } {
    let followUpSuggestions: string[] | undefined;
    let bugs: SessionBugReport[] | undefined;

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!message || message.role !== 'assistant') {
        continue;
      }
      const metadata = (message.metadata ?? null) as Record<string, unknown> | null;
      if (!metadata) {
        continue;
      }

      if (!followUpSuggestions) {
        const rawFollowUps = Array.isArray(metadata.followUpSuggestions)
          ? metadata.followUpSuggestions
          : null;
        if (rawFollowUps) {
          const sanitized = this.sanitizeFinalizationSuggestions(rawFollowUps);
          if (sanitized) {
            followUpSuggestions = sanitized;
          }
        }
      }

      if (!bugs && Object.prototype.hasOwnProperty.call(metadata, 'bugs')) {
        const bugResult = sanitizeBugReports(metadata.bugs, { required: false });
        if (!bugResult.error) {
          bugs = bugResult.bugs ?? [];
        }
      }

      if (followUpSuggestions && bugs) {
        break;
      }
    }

    return { followUpSuggestions, bugs };
  }

  private buildMessageId(sessionId: string, agentId: string, entry: ConversationLogEntry): string {
    const entryRecord = entry as unknown as { id?: unknown; sequence?: unknown };
    const explicitId =
      typeof entryRecord.id === 'string'
        ? entryRecord.id.trim()
        : typeof (entry.metadata as Record<string, unknown> | undefined)?.messageId === 'string'
          ? String((entry.metadata as Record<string, unknown>).messageId).trim()
          : '';
    if (explicitId) {
      return explicitId;
    }
    const sequence =
      typeof entryRecord.sequence === 'number' && Number.isFinite(entryRecord.sequence)
        ? Math.trunc(entryRecord.sequence)
        : null;
    if (sequence !== null) {
      return `${sessionId}:${agentId}:message:${sequence}`;
    }
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : '';
    const role = typeof entry.role === 'string' ? entry.role : 'message';
    return `${sessionId}:${agentId}:message:${role}:${timestamp}`;
  }

  private extractSubsessionLink(
    parentAgentId: string,
    parentSessionId: string,
    tool: ToolExecutionRecord
  ): {
    parentAgentId: string;
    parentSessionId: string;
    parentToolExecutionId: string;
    childAgentId: string;
    childSessionId: string;
  } | null {
    if (tool.toolName !== 'p1_chat') {
      return null;
    }
    const args =
      tool.arguments && typeof tool.arguments === 'object'
        ? (tool.arguments as Record<string, unknown>)
        : {};
    if (args.action !== 'send_message') {
      return null;
    }
    const metadata =
      tool.metadata && typeof tool.metadata === 'object'
        ? (tool.metadata as Record<string, unknown>)
        : {};
    const spawned =
      metadata.spawnedSubsession && typeof metadata.spawnedSubsession === 'object'
        ? (metadata.spawnedSubsession as Record<string, unknown>)
        : {};
    const childSessionId =
      typeof metadata.childSessionId === 'string' && metadata.childSessionId.trim().length > 0
        ? metadata.childSessionId.trim()
        : typeof spawned.childSessionId === 'string' && spawned.childSessionId.trim().length > 0
          ? spawned.childSessionId.trim()
          : null;
    if (!childSessionId || childSessionId === parentSessionId) {
      return null;
    }
    const childAgentId =
      typeof metadata.childAgentId === 'string' && metadata.childAgentId.trim().length > 0
        ? metadata.childAgentId.trim()
        : typeof spawned.childAgentId === 'string' && spawned.childAgentId.trim().length > 0
          ? spawned.childAgentId.trim()
          : typeof args.agent_id === 'string' && args.agent_id.trim().length > 0
            ? args.agent_id.trim()
            : typeof args.agentId === 'string' && args.agentId.trim().length > 0
              ? args.agentId.trim()
              : parentAgentId;
    return {
      parentAgentId:
        typeof metadata.parentAgentId === 'string' && metadata.parentAgentId.trim().length > 0
          ? metadata.parentAgentId.trim()
          : parentAgentId,
      parentSessionId:
        typeof metadata.parentSessionId === 'string' && metadata.parentSessionId.trim().length > 0
          ? metadata.parentSessionId.trim()
          : parentSessionId,
      parentToolExecutionId:
        typeof metadata.parentToolExecutionId === 'string' &&
        metadata.parentToolExecutionId.trim().length > 0
          ? metadata.parentToolExecutionId.trim()
          : tool.id,
      childAgentId,
      childSessionId,
    };
  }

  private resolveSubsessionPath(
    childAgentId: string,
    childSessionId: string
  ): { agentId: string; sessionPath: string } | null {
    const canonicalPath = this.storageManager.getFullFilePath(['sessions', childSessionId]);
    if (fs.existsSync(canonicalPath)) {
      return {
        agentId: readSessionAgentIdFromPath(canonicalPath) ?? childAgentId,
        sessionPath: canonicalPath,
      };
    }

    const directPath = this.storageManager.getFullFilePath([
      'agents',
      childAgentId,
      'sessions',
      childSessionId,
    ]);
    if (fs.existsSync(directPath)) {
      return { agentId: childAgentId, sessionPath: directPath };
    }

    return null;
  }

  private async buildSubsessionSummary(params: {
    parentSessionId: string;
    parentMessageId?: string;
    parentToolExecutionId: string;
    toolPresentation?: ToolExecutionRecord['presentation'] | null;
    childAgentId: string;
    childSessionId: string;
  }): Promise<SubsessionSummary | null> {
    const toolPresentation = params.toolPresentation
      ? createToolPresentation({
          toolName: params.toolPresentation.resolvedToolId,
          resolvedToolId: params.toolPresentation.resolvedToolId,
          displayName: params.toolPresentation.displayName,
          actionLabel: params.toolPresentation.actionLabel,
          appIcon: params.toolPresentation.appIcon,
          appId: params.toolPresentation.appId,
        })
      : undefined;
    const resolved = this.resolveSubsessionPath(params.childAgentId, params.childSessionId);
    if (!resolved) {
      const now = new Date().toISOString();
      return {
        parentSessionId: params.parentSessionId,
        ...(params.parentMessageId ? { parentMessageId: params.parentMessageId } : {}),
        parentToolExecutionId: params.parentToolExecutionId,
        ...(toolPresentation ? { toolPresentation } : {}),
        childSessionId: params.childSessionId,
        childAgentId: params.childAgentId,
        title: `Session ${params.childSessionId.split('-').pop()}`,
        status: 'queued',
        createdAt: now,
        lastActivity: now,
        messageCount: 0,
        toolExecutionCount: 0,
      };
    }

    const metadata = await this.parseSessionMetadataAsync(
      resolved.sessionPath,
      resolved.agentId,
      params.childSessionId,
      { lightweight: true }
    );
    const scan = await this.scanConversationLogLight(resolved.sessionPath);
    const sessionConfig = readSessionConfig(resolved.sessionPath);
    const titleOverride =
      typeof sessionConfig?.title === 'string' && sessionConfig.title.trim().length > 0
        ? sessionConfig.title.trim()
        : null;
    const agentName = await this.loadAgentName(resolved.sessionPath, resolved.agentId);
    const preview = scan.recentPreviewLatestMessage ?? scan.firstUserMessage ?? undefined;
    const recentPreviewFramePath = await this.resolveRecentPreviewFramePathFromToolUse(
      resolved.sessionPath
    );
    const title =
      (titleOverride && !this.isGenericConversationTitle(titleOverride) ? titleOverride : null) ??
      scan.taskTitle ??
      this.buildTitleFromUserMessage(scan.firstUserMessage) ??
      `${agentName || 'Subtask'} ${params.childSessionId.split('-').pop()}`;
    const status: SubsessionSummary['status'] = isSessionActive(params.childSessionId)
      ? 'active'
      : scan.hasToolError
        ? 'error'
        : scan.hasUserMessage || scan.totalToolCalls > 0
          ? 'completed'
          : 'queued';

    return {
      parentSessionId: params.parentSessionId,
      ...(params.parentMessageId ? { parentMessageId: params.parentMessageId } : {}),
      parentToolExecutionId: params.parentToolExecutionId,
      ...(toolPresentation ? { toolPresentation } : {}),
      childSessionId: params.childSessionId,
      childAgentId: resolved.agentId,
      title,
      status,
      createdAt: metadata.createdAt.toISOString(),
      lastActivity: metadata.lastActivity.toISOString(),
      messageCount: scan.messageCount,
      toolExecutionCount: scan.totalToolCalls,
      ...(preview ? { preview } : {}),
      ...(recentPreviewFramePath ? { recentPreviewFramePath } : {}),
    };
  }

  private async attachSubtasksToMessages(
    parentAgentId: string,
    parentSessionId: string,
    messages: SessionMessage[],
    tools: ToolExecutionRecord[]
  ): Promise<void> {
    if (messages.length === 0 || tools.length === 0) {
      return;
    }

    const assistantMessages = messages.filter(message => message.role === 'assistant');
    if (assistantMessages.length === 0) {
      return;
    }

    const sortedTools = [...tools].sort((left, right) => {
      const leftTime = left.timestamp instanceof Date ? left.timestamp.getTime() : 0;
      const rightTime = right.timestamp instanceof Date ? right.timestamp.getTime() : 0;
      return leftTime - rightTime;
    });

    for (const tool of sortedTools) {
      const link = this.extractSubsessionLink(parentAgentId, parentSessionId, tool);
      if (!link) {
        continue;
      }
      const toolTime = tool.timestamp instanceof Date ? tool.timestamp.getTime() : 0;
      let targetMessage = assistantMessages[0];
      for (const message of assistantMessages) {
        const messageTime = message.timestamp instanceof Date ? message.timestamp.getTime() : 0;
        if (messageTime <= toolTime) {
          targetMessage = message;
        } else {
          break;
        }
      }
      const parentMessageId = targetMessage?.id;
      const summary = await this.buildSubsessionSummary({
        parentSessionId: link.parentSessionId,
        ...(parentMessageId ? { parentMessageId } : {}),
        parentToolExecutionId: link.parentToolExecutionId,
        toolPresentation: tool.presentation,
        childAgentId: link.childAgentId,
        childSessionId: link.childSessionId,
      });
      if (!summary || !targetMessage) {
        continue;
      }
      const existing = Array.isArray(targetMessage.subtasks) ? targetMessage.subtasks : [];
      if (existing.some(item => item.childSessionId === summary.childSessionId)) {
        continue;
      }
      targetMessage.subtasks = [...existing, summary];
    }
  }

  private async hasPersistedRespondToUser(sessionPath: string): Promise<boolean> {
    const toolUseDir = path.join(sessionPath, 'tool-use');
    if (!fs.existsSync(toolUseDir)) {
      return false;
    }

    let fileNames: string[] = [];
    try {
      fileNames = (await fs.promises.readdir(toolUseDir))
        .filter(fileName => fileName.endsWith('.json'))
        .sort()
        .slice(-40);
    } catch {
      return false;
    }

    for (let index = fileNames.length - 1; index >= 0; index -= 1) {
      const filePath = path.join(toolUseDir, fileNames[index]);
      try {
        const parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8')) as Record<
          string,
          any
        >;
        const request =
          parsed.request && typeof parsed.request === 'object'
            ? (parsed.request as Record<string, any>)
            : null;
        const metadata =
          parsed.metadata && typeof parsed.metadata === 'object'
            ? (parsed.metadata as Record<string, any>)
            : null;
        if (request?.toolName !== 'p1_system') {
          continue;
        }
        if (request?.arguments?.action !== 'respond_to_user') {
          continue;
        }
        if (parsed.isError === true) {
          return false;
        }
        if (metadata?.status === 'completed' || typeof metadata?.completedAt === 'string') {
          return true;
        }
      } catch {
        continue;
      }
    }

    return false;
  }

  private sanitizeFinalizationSuggestions(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) {
      return undefined;
    }
    const seen = new Set<string>();
    const normalized: string[] = [];
    value.forEach(entry => {
      if (typeof entry !== 'string') {
        return;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        return;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      normalized.push(trimmed);
    });
    if (normalized.length === 0) {
      return [];
    }
    return normalized.slice(0, MAX_FINALIZE_FOLLOW_UPS);
  }

  private normalizeFollowUpSuggestionsMetadata(
    metadata: Record<string, unknown> | undefined
  ): Record<string, unknown> | undefined {
    if (!metadata) {
      return undefined;
    }

    const normalized = { ...metadata };
    const legacySuggestions = normalized.follow_up_suggestions;
    if (
      !Array.isArray(normalized.followUpSuggestions) &&
      Array.isArray(legacySuggestions) &&
      legacySuggestions.length > 0
    ) {
      normalized.followUpSuggestions = legacySuggestions;
    }
    if (Object.prototype.hasOwnProperty.call(normalized, 'follow_up_suggestions')) {
      delete normalized.follow_up_suggestions;
    }
    return normalized;
  }

  /**
   * Generate a title for the conversation
   */
  private generateTitle(
    messages: SessionMessage[],
    toolExecutions: ToolExecutionRecord[],
    sessionId: string,
    providerSettings?: ProviderModelSettings
  ): { title: string; source: 'first_message' | 'external_mcp' | 'tool' | 'session_id' } {
    for (const message of messages) {
      if (message.role !== 'user') {
        continue;
      }
      const taskTitle = this.extractTaskTitleFromMessage(message.content);
      if (taskTitle) {
        return { title: taskTitle, source: 'first_message' };
      }
    }

    for (const message of messages) {
      if (message.role !== 'user') {
        continue;
      }
      const inferredTitle = this.buildTitleFromUserMessage(message.content);
      if (inferredTitle) {
        return { title: inferredTitle, source: 'first_message' };
      }
    }

    // For external MCP sessions with tool executions
    const providerKey = providerSettings?.chatProvider
      ? String(providerSettings.chatProvider).toLowerCase()
      : 'unknown';

    if (providerKey === 'unknown' && toolExecutions.length > 0) {
      const uniqueTools = [...new Set(toolExecutions.map(t => t.toolName))];
      if (uniqueTools.length === 1) {
        return { title: `External MCP: ${uniqueTools[0]}`, source: 'external_mcp' };
      } else if (uniqueTools.length <= 3) {
        return { title: `External MCP: ${uniqueTools.join(', ')}`, source: 'external_mcp' };
      } else {
        return { title: `External MCP: ${uniqueTools.length} tools`, source: 'external_mcp' };
      }
    }

    // Fallback: Use first tool execution
    if (toolExecutions.length > 0) {
      return { title: `${toolExecutions[0].toolName} session`, source: 'tool' };
    }

    // Final fallback: Use session ID
    return { title: `Session ${sessionId.split('-').pop()}`, source: 'session_id' };
  }

  private isGenericConversationTitle(title?: string | null): boolean {
    const normalized = title?.trim() ?? '';
    if (!normalized) {
      return true;
    }
    const lower = normalized.toLowerCase();
    if (
      lower === 'session' ||
      lower === 'untitled' ||
      lower === 'untitled task' ||
      lower === 'untitled chat' ||
      lower === 'chat' ||
      lower === 'new chat' ||
      lower === 'chat session task' ||
      lower === 'active session' ||
      lower.startsWith('chat with ') ||
      /^(?:continue\b|resume on the\b|you are continuing\b|acknowledge this continuation\b|continuation-e2e-)/i.test(
        normalized
      )
    ) {
      return true;
    }
    return (
      /^session\s+[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i.test(normalized) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized)
    );
  }

  private extractTaskTitleFromMessage(content: string | null | undefined): string | null {
    if (!content) {
      return null;
    }
    const trimmed = stripPastedTags(content).trim();
    if (!trimmed) {
      return null;
    }
    const taskTitleMatch = trimmed.match(/^Task title:\s*(.+)$/im);
    const explicitTaskMatch = trimmed.match(/^Task:\s*(.+)$/im);
    const userRequestMatch = trimmed.match(
      /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
    );
    const candidate = (
      taskTitleMatch?.[1]?.trim() ||
      explicitTaskMatch?.[1]?.trim() ||
      userRequestMatch?.[1]?.trim() ||
      ''
    )
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean);
    if (!candidate) {
      return null;
    }
    return candidate.length > 96 ? `${candidate.slice(0, 93).trim()}...` : candidate;
  }

  private resolveDisplayHiddenUserRequestText(entry: ConversationLogEntry): string {
    return canProjectHiddenTaskLaunch(entry)
      ? this.resolveDisplayUserRequestText(entry.content ?? '')
      : '';
  }

  private resolveDisplayUserRequestText(content: string | null | undefined): string {
    const raw = typeof content === 'string' ? content.trim() : '';
    if (!raw) {
      return '';
    }
    const userRequestMatch = raw.match(
      /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
    );
    const requestFromSection = truncateDisplayUserRequestText(userRequestMatch?.[1] ?? '');
    const taskTitle = this.extractTaskTitleFromMessage(raw) ?? '';
    const looksLikeTaskLaunch = /(?:^|\n)(?:Task title:|User Request:)/i.test(raw);
    const leading = truncateDisplayUserRequestText(
      (
        raw
          .replace(INTERNAL_TASK_INSTRUCTION_LINE, '')
          .split(/\n(?:Task title:|Task tags:|User Request:)/i)[0] ?? ''
      )
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !TASK_LAUNCH_BOILERPLATE_LINE.test(line))
        .join('\n')
    );
    const request = requestFromSection || leading;
    if (request && /^ui:/i.test(request) && !looksLikeTaskLaunch) {
      return '';
    }
    if (request && taskTitle && !request.toLowerCase().includes(taskTitle.toLowerCase())) {
      return truncateDisplayUserRequestText(`${taskTitle}\n\n${request}`);
    }
    if (request) {
      return request;
    }
    if (taskTitle) {
      return taskTitle;
    }
    if (
      /^you are being invoked/i.test(raw) ||
      /^background task execution/i.test(raw) ||
      /^you are continuing an existing chat/i.test(raw) ||
      /^ui:/i.test(raw)
    ) {
      return '';
    }
    return truncateDisplayUserRequestText(raw);
  }

  private buildTitleFromUserMessage(content: string | null | undefined): string | null {
    if (!content) {
      return null;
    }

    const taskTitle = this.extractTaskTitleFromMessage(content);
    if (taskTitle) {
      return taskTitle;
    }

    const askPrefixPattern = /^ask\s+[^,]+,\s*/i;
    // Strip pasted content tags before processing
    const originalContent = stripPastedTags(content.trim());
    const contentWithoutPrefix = originalContent.replace(askPrefixPattern, '').trim();
    const baseContent = contentWithoutPrefix || originalContent;
    if (
      this.isGenericConversationTitle(baseContent) ||
      this.isGenericConversationTitle(originalContent)
    ) {
      return null;
    }
    const tokens = baseContent.split(/\s+/).filter(token => token.length > 0);

    if (tokens.length === 0) {
      return null;
    }

    const words = tokens.slice(0, 6);
    const preview = words.join(' ');
    const capitalizedPreview = preview.charAt(0).toUpperCase() + preview.slice(1);
    return tokens.length > 6 ? `${capitalizedPreview}...` : capitalizedPreview;
  }

  private extractTextContent(content: unknown): string | null {
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      const textParts = content
        .filter(item => item && typeof item === 'object' && (item as any).type === 'text')
        .map(item => (item as any).text)
        .filter(text => typeof text === 'string' && text.trim().length > 0);
      if (textParts.length > 0) {
        return textParts.join('\n').trim();
      }
    }
    return null;
  }

  private normalizePreviewSnippet(
    content: unknown,
    maxLength = RECENT_PREVIEW_TEXT_LIMIT
  ): string | null {
    const raw = this.extractTextContent(content);
    if (!raw) {
      return null;
    }
    const sanitized = stripPastedTags(raw).replace(/\s+/g, ' ').trim();
    if (!sanitized) {
      return null;
    }
    if (sanitized.length <= maxLength) {
      return sanitized;
    }
    return `${sanitized.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
  }

  private getLastVisibleUserAssistantMessageTimestamp(messages: SessionMessage[]): number | null {
    let latest: number | null = null;
    for (const message of messages) {
      if (!message || (message.role !== 'user' && message.role !== 'assistant')) {
        continue;
      }
      if (message.hidden === true) {
        continue;
      }
      const timestamp =
        message.timestamp instanceof Date
          ? message.timestamp.getTime()
          : Date.parse(String(message.timestamp));
      if (Number.isFinite(timestamp) && (latest === null || timestamp > latest)) {
        latest = timestamp;
      }
    }
    return latest;
  }

  private async readLightweightTimelineEntries(
    sessionPath: string
  ): Promise<ConversationLogEntry[]> {
    // Recents and task cards must never hydrate a full session merely because the machine is
    // currently healthy. Doing that creates the pressure which this path is intended to avoid:
    // one list request can parse years of tool payloads before the pressure guard activates.
    // Retain an explicit diagnostics-only escape hatch, but make bounded tail reads deterministic.
    if (process.env.AGLIT_FULL_LIGHTWEIGHT_TIMELINE_SCAN === '1') {
      return await this.readSessionTimelineEntries(sessionPath);
    }
    const limit = Math.max(40, positiveNumberOr(LIGHTWEIGHT_TIMELINE_SCAN_LIMIT, 240));
    const recentEntries = await readRecentSessionTimelineEntriesAsync(sessionPath, {
      limit,
      predicate: entry =>
        entry.role === 'user' ||
        entry.role === 'assistant' ||
        entry.role === 'system' ||
        entry.role === 'tool',
    });
    if (recentEntries.length > 0) {
      return recentEntries;
    }
    // A missing/legacy timeline can still be represented from session-config metadata. Never
    // turn an empty tail into an unbounded legacy conversation.jsonl read on a list surface.
    return [];
  }

  private async scanConversationLogLight(sessionPath: string): Promise<{
    firstUserMessage: string | null;
    taskTitle: string | null;
    hasUserMessage: boolean;
    hasHiddenPrewarmGreeting: boolean;
    messageCount: number;
    totalToolCalls: number;
    hasToolError: boolean;
    lastMessageActivityMs: number | null;
    recentPreviewLatestMessage: string | null;
    recentPreviewLatestKind: string | null;
    recentPreviewLatestIsReasoning: boolean | null;
  }> {
    const timelineEntries = await this.readLightweightTimelineEntries(sessionPath);
    if (timelineEntries.length === 0) {
      return {
        firstUserMessage: null,
        taskTitle: null,
        hasUserMessage: false,
        hasHiddenPrewarmGreeting: false,
        messageCount: 0,
        totalToolCalls: 0,
        hasToolError: false,
        lastMessageActivityMs: null,
        recentPreviewLatestMessage: null,
        recentPreviewLatestKind: null,
        recentPreviewLatestIsReasoning: null,
      };
    }
    try {
      let firstUserMessage: string | null = null;
      let taskTitle: string | null = null;
      let hasUserMessage = false;
      let hasHiddenPrewarmGreeting = false;
      let messageCount = 0;
      const visibleToolsById = new Map<string, { timestampMs: number; isError: boolean }>();
      let visibleToolLineCountWithoutId = 0;
      let hasToolErrorWithoutId = false;
      let lastMessageActivityMs: number | null = null;
      let latestAssistantResponse: LightweightPreviewCandidate | null = null;
      let latestAssistantThought: LightweightPreviewCandidate | null = null;

      const pickLatestPreviewCandidate = (
        existing: LightweightPreviewCandidate | null,
        candidate: LightweightPreviewCandidate | null
      ): LightweightPreviewCandidate | null => {
        if (!candidate) {
          return existing;
        }
        if (!existing) {
          return candidate;
        }
        return candidate.timestamp >= existing.timestamp ? candidate : existing;
      };

      for (const entry of timelineEntries) {
        try {
          const entryHidden = this.isConversationEntryHidden(entry);
          const timestampMs = Date.parse(entry.timestamp);
          if ((entry.role === 'user' || entry.role === 'assistant') && !entryHidden) {
            if (
              Number.isFinite(timestampMs) &&
              (lastMessageActivityMs === null || timestampMs > lastMessageActivityMs)
            ) {
              lastMessageActivityMs = timestampMs;
            }
          }
          if (entry.role === 'user') {
            if (entryHidden && !canProjectHiddenTaskLaunch(entry)) continue;
            if (!taskTitle) {
              taskTitle = this.extractTaskTitleFromMessage(entry.content);
            }
            if (entryHidden) {
              if (!firstUserMessage) {
                const displayText = this.resolveDisplayHiddenUserRequestText(entry);
                if (displayText && this.buildTitleFromUserMessage(displayText)) {
                  firstUserMessage = this.normalizePreviewSnippet(displayText);
                }
              }
              continue;
            }
            messageCount += 1;
            hasUserMessage = true;
            if (!firstUserMessage) {
              const text = this.normalizePreviewSnippet(entry.content);
              if (text && this.buildTitleFromUserMessage(text)) {
                firstUserMessage = text;
              }
            }
            continue;
          }
          if (entry.role === 'assistant') {
            if (entryHidden) {
              continue;
            }
            const assistantContent = sanitizeRecoveryScaffoldContent(entry.content ?? '');
            if (!assistantContent || !assistantContent.trim()) {
              continue;
            }
            messageCount += 1;
            const text = this.normalizePreviewSnippet(entry.content);
            if (!text) {
              continue;
            }
            const metadata =
              entry.metadata && typeof entry.metadata === 'object'
                ? (entry.metadata as Record<string, unknown>)
                : undefined;
            const messageType =
              typeof metadata?.messageType === 'string' ? metadata.messageType.trim() : '';
            const normalizedMessageType = messageType.toLowerCase();
            const isThought = normalizedMessageType === 'thought';
            const candidate: LightweightPreviewCandidate = {
              text,
              timestamp: Number.isFinite(timestampMs) ? timestampMs : Number.NEGATIVE_INFINITY,
              kind: isThought ? 'assistant_thought' : 'assistant_response',
              isReasoning: isThought,
            };
            if (isThought) {
              latestAssistantThought = pickLatestPreviewCandidate(
                latestAssistantThought,
                candidate
              );
            } else {
              latestAssistantResponse = pickLatestPreviewCandidate(
                latestAssistantResponse,
                candidate
              );
            }
            continue;
          }
          if (entry.role === 'system') {
            if (!entryHidden) {
              messageCount += 1;
            }
            continue;
          }
          if (entry.role === 'tool') {
            const args = (entry as any).arguments as Record<string, unknown> | undefined;
            const metadata =
              entry.metadata && typeof entry.metadata === 'object'
                ? (entry.metadata as Record<string, unknown>)
                : undefined;
            const action = typeof args?.action === 'string' ? args.action : '';
            const respondToUserText = this.normalizePreviewSnippet(
              this.extractCompletedRespondToUserText(entry)
            );
            if (
              entry.tool_name === 'p1_system' &&
              action === 'respond_to_user' &&
              entryHidden &&
              !respondToUserText
            ) {
              hasHiddenPrewarmGreeting = true;
            }
            if (respondToUserText && hasUserMessage) {
              messageCount += 1;
              if (
                Number.isFinite(timestampMs) &&
                (lastMessageActivityMs === null || timestampMs > lastMessageActivityMs)
              ) {
                lastMessageActivityMs = timestampMs;
              }
              latestAssistantResponse = pickLatestPreviewCandidate(latestAssistantResponse, {
                text: respondToUserText,
                timestamp: Number.isFinite(timestampMs) ? timestampMs : Number.NEGATIVE_INFINITY,
                kind: 'respond_to_user',
                isReasoning: false,
              });
            }
            if (entryHidden) {
              continue;
            }
            const toolUseId = typeof entry.tool_use_id === 'string' ? entry.tool_use_id : '';
            const normalizedToolUseId = toolUseId.trim();
            const toolTimestampMs = Number.isFinite(timestampMs)
              ? timestampMs
              : Number.MIN_SAFE_INTEGER;
            const isToolError = entry.is_error === true;
            if (normalizedToolUseId.length > 0) {
              const existing = visibleToolsById.get(normalizedToolUseId);
              if (!existing || toolTimestampMs >= existing.timestampMs) {
                visibleToolsById.set(normalizedToolUseId, {
                  timestampMs: toolTimestampMs,
                  isError: isToolError,
                });
              }
            } else {
              visibleToolLineCountWithoutId += 1;
              if (isToolError) {
                hasToolErrorWithoutId = true;
              }
            }

            const toolReason = this.normalizePreviewSnippet(
              typeof args?.x_aglit_ai_tool_reason === 'string'
                ? args.x_aglit_ai_tool_reason
                : typeof args?.toolReason === 'string'
                  ? args.toolReason
                  : typeof metadata?.x_aglit_ai_tool_reason === 'string'
                    ? metadata.x_aglit_ai_tool_reason
                    : typeof metadata?.toolReason === 'string'
                      ? metadata.toolReason
                      : null
            );
            if (toolReason) {
              latestAssistantThought = pickLatestPreviewCandidate(latestAssistantThought, {
                text: toolReason,
                timestamp: Number.isFinite(timestampMs) ? timestampMs : Number.NEGATIVE_INFINITY,
                kind: 'reason',
                isReasoning: true,
              });
            }
          }
        } catch {
          // Ignore malformed entries and keep scanning.
        }
      }
      const hasToolError =
        hasToolErrorWithoutId ||
        Array.from(visibleToolsById.values()).some(record => record.isError);
      const totalToolCalls = visibleToolsById.size + visibleToolLineCountWithoutId;
      const latestPreviewCandidate = latestAssistantResponse ?? latestAssistantThought;
      return {
        firstUserMessage,
        taskTitle,
        hasUserMessage,
        hasHiddenPrewarmGreeting,
        messageCount,
        totalToolCalls,
        hasToolError,
        lastMessageActivityMs,
        recentPreviewLatestMessage: latestPreviewCandidate?.text ?? null,
        recentPreviewLatestKind: latestPreviewCandidate?.kind ?? null,
        recentPreviewLatestIsReasoning: latestPreviewCandidate
          ? latestPreviewCandidate.isReasoning
          : null,
      };
    } catch (error) {
      console.warn('⚠️  [SessionHistoryService] Failed to scan session timeline:', error);
    }
    return {
      firstUserMessage: null,
      taskTitle: null,
      hasUserMessage: false,
      hasHiddenPrewarmGreeting: false,
      messageCount: 0,
      totalToolCalls: 0,
      hasToolError: false,
      lastMessageActivityMs: null,
      recentPreviewLatestMessage: null,
      recentPreviewLatestKind: null,
      recentPreviewLatestIsReasoning: null,
    };
  }

  /**
   * Load agent name from persisted session metadata.
   */
  private async loadAgentName(sessionPath: string, agentId: string): Promise<string> {
    const sessionConfig = await readSessionConfigAsync(sessionPath);
    const configAgentName = resolveCanonicalAgentName(
      agentId,
      typeof sessionConfig?.agentName === 'string' ? sessionConfig.agentName : null
    );
    if (configAgentName) {
      return configAgentName;
    }

    const snapshotPathCandidates = [
      typeof sessionConfig?.agentFilePath === 'string' &&
      sessionConfig.agentFilePath.trim().length > 0
        ? sessionConfig.agentFilePath.trim()
        : null,
      path.join(sessionPath, 'agent.json'),
    ].filter((candidate): candidate is string => Boolean(candidate));

    for (const snapshotPath of snapshotPathCandidates) {
      try {
        if (!fs.existsSync(snapshotPath)) {
          continue;
        }
        const snapshot = JSON.parse(await fs.promises.readFile(snapshotPath, 'utf-8')) as Record<
          string,
          unknown
        >;
        const snapshotName = resolveCanonicalAgentName(
          agentId,
          typeof snapshot.name === 'string'
            ? snapshot.name
            : typeof snapshot.displayName === 'string'
              ? snapshot.displayName
              : null
        );
        if (snapshotName) {
          return snapshotName;
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to read agent snapshot:`, error);
      }
    }

    const agentsMdPath = path.join(sessionPath, 'agents.md');

    if (fs.existsSync(agentsMdPath)) {
      try {
        const content = await fs.promises.readFile(agentsMdPath, 'utf-8');
        const nameMatch = content.match(/- \*\*Agent Name\*\*: (.+)/);
        if (nameMatch) {
          const extractedName = typeof nameMatch[1] === 'string' ? nameMatch[1].trim() : '';
          const canonicalExtractedName = resolveCanonicalAgentName(agentId, extractedName);
          if (
            canonicalExtractedName &&
            canonicalExtractedName !== 'N/A' &&
            canonicalExtractedName !== agentId
          ) {
            return canonicalExtractedName;
          }
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to read agents.md:`, error);
      }
    }

    const resolvedName = resolveCanonicalAgentName(
      agentId,
      await this.getAgentNameFromConfig(agentId)
    );
    if (resolvedName) {
      return resolvedName;
    }

    const canonicalOverride = resolveCanonicalAgentName(agentId, null);
    if (canonicalOverride) {
      return canonicalOverride;
    }

    return resolveCanonicalAgentName(agentId, agentId) ?? agentId;
  }

  private async getAgentNameFromConfig(agentId: string): Promise<string | null> {
    if (this.agentNameCache.has(agentId)) {
      const cachedAgentName = resolveCanonicalAgentName(agentId, this.agentNameCache.get(agentId));
      if (cachedAgentName) {
        this.agentNameCache.set(agentId, cachedAgentName);
      }
      return cachedAgentName;
    }

    const defaultAgentName = resolveCanonicalAgentName(
      agentId,
      DefaultAgentService.getAgentById(agentId)?.name
    );
    if (defaultAgentName) {
      this.agentNameCache.set(agentId, defaultAgentName);
      return defaultAgentName;
    }

    if (!this.userAgentCacheLoaded) {
      try {
        const storedAgents = await this.storageManager.get<AgentConfig[]>('agents', 'list');
        if (storedAgents) {
          for (const agent of storedAgents) {
            if (!agent?.id) {
              continue;
            }
            const canonicalAgentName = resolveCanonicalAgentName(agent.id, agent.name);
            if (canonicalAgentName) {
              this.agentNameCache.set(agent.id, canonicalAgentName);
            }
          }
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to load agent names from storage:`, error);
      } finally {
        this.userAgentCacheLoaded = true;
      }
    }

    return resolveCanonicalAgentName(agentId, this.agentNameCache.get(agentId));
  }

  /**
   * Extract provider from session timeline metadata
   */
  private async extractLLMInfo(sessionPath: string): Promise<ExtractedLLMInfo> {
    const sessionConfig = await readSessionConfigAsync(sessionPath);
    const configProfiles = sessionConfig?.profiles;
    const configToolIds = Array.isArray(sessionConfig?.toolIds)
      ? (sessionConfig?.toolIds as string[]).filter(id => typeof id === 'string' && id.trim())
      : undefined;
    const configSecuritySnapshot =
      sessionConfig?.securitySnapshot && typeof sessionConfig.securitySnapshot === 'object'
        ? (sessionConfig.securitySnapshot as SessionSecuritySnapshot)
        : undefined;
    const contextText =
      typeof sessionConfig?.context === 'string' && sessionConfig.context.trim().length > 0
        ? sessionConfig.context.trim()
        : null;
    const sessionSource =
      typeof sessionConfig?.source === 'string' && sessionConfig.source.trim().length > 0
        ? sessionConfig.source.trim()
        : undefined;
    const remoteAuth = normalizeRemoteAuthMetadata(sessionConfig?.remoteAuth);
    const sessionMetadata =
      sessionConfig?.metadata && typeof sessionConfig.metadata === 'object'
        ? (sessionConfig.metadata as Record<string, unknown>)
        : null;
    const requestedByEmailRaw =
      pickNonEmptyString(sessionConfig?.requestedByEmail) ??
      pickNonEmptyString(sessionMetadata?.requestedByEmail) ??
      pickNonEmptyString(remoteAuth?.userEmail);
    const requestedByEmail = requestedByEmailRaw?.toLowerCase();
    const workspaceId =
      typeof sessionConfig?.workspaceId === 'string' && sessionConfig.workspaceId.trim().length > 0
        ? sessionConfig.workspaceId.trim()
        : undefined;
    const taskId =
      typeof sessionConfig?.taskId === 'string' && sessionConfig.taskId.trim().length > 0
        ? sessionConfig.taskId.trim()
        : undefined;
    const ticketId =
      typeof sessionConfig?.ticketId === 'string' && sessionConfig.ticketId.trim().length > 0
        ? sessionConfig.ticketId.trim()
        : undefined;
    const ticketNumber =
      typeof sessionConfig?.ticketNumber === 'number' &&
      Number.isInteger(sessionConfig.ticketNumber) &&
      sessionConfig.ticketNumber > 0
        ? sessionConfig.ticketNumber
        : undefined;
    const parentTaskId =
      typeof sessionConfig?.parentTaskId === 'string' &&
      sessionConfig.parentTaskId.trim().length > 0
        ? sessionConfig.parentTaskId.trim()
        : undefined;
    const blockedByTaskIds = Array.isArray(sessionConfig?.blockedByTaskIds)
      ? Array.from(
          new Set(
            sessionConfig.blockedByTaskIds
              .filter((id: unknown): id is string => typeof id === 'string')
              .map(id => id.trim())
              .filter(Boolean)
          )
        )
      : undefined;
    const participantEmails = normalizeParticipantEmails(sessionConfig?.participantEmails);
    const configTitle =
      typeof sessionConfig?.title === 'string' && sessionConfig.title.trim().length > 0
        ? stripPastedTags(sessionConfig.title).trim()
        : null;
    const rawVisionProvider =
      typeof sessionConfig?.providerSettings?.visionProvider === 'string' &&
      sessionConfig.providerSettings.visionProvider.trim().length > 0
        ? sessionConfig.providerSettings.visionProvider.trim()
        : undefined;
    const visionProvider = rawVisionProvider
      ? (normalizeProviderInput(rawVisionProvider) ?? undefined)
      : undefined;
    const visionModel =
      typeof sessionConfig?.providerSettings?.visionModel === 'string' &&
      sessionConfig.providerSettings.visionModel.trim().length > 0
        ? sessionConfig.providerSettings.visionModel.trim()
        : undefined;
    const autoApproveTools =
      typeof sessionConfig?.autoApproveTools === 'boolean'
        ? sessionConfig.autoApproveTools
        : undefined;
    const voiceMode =
      typeof sessionConfig?.voiceMode === 'boolean' ? sessionConfig.voiceMode : undefined;
    const sceneState = sessionConfig?.sceneState as SessionSceneState | undefined;
    const lastDialogContent =
      typeof sessionConfig?.lastDialogContent === 'string' ? sessionConfig.lastDialogContent : null;
    const lastDialogAudioPath =
      typeof sessionConfig?.lastDialogAudioPath === 'string'
        ? sessionConfig.lastDialogAudioPath
        : null;
    const lastDialogKind =
      typeof sessionConfig?.lastDialogKind === 'string'
        ? (sessionConfig.lastDialogKind as SessionConversation['sessionContext']['lastDialogKind'])
        : undefined;
    const lastDialogUpdatedAt =
      typeof sessionConfig?.lastDialogUpdatedAt === 'number'
        ? sessionConfig.lastDialogUpdatedAt
        : undefined;
    const hiddenUntilUserMessage = sessionConfig?.hiddenUntilUserMessage === true;
    const awaitingUserMessage = sessionConfig?.awaitingUserMessage === true;
    const prewarmStateUpdatedAtMs =
      typeof sessionConfig?.updatedAt === 'string'
        ? Date.parse(sessionConfig.updatedAt)
        : undefined;
    const prewarmGreeting =
      typeof sessionConfig?.prewarmGreeting === 'string' ? sessionConfig.prewarmGreeting : null;
    const prewarmExamplePhrases = Array.isArray(sessionConfig?.prewarmExamplePhrases)
      ? sessionConfig.prewarmExamplePhrases.filter(
          (phrase: unknown): phrase is string =>
            typeof phrase === 'string' && phrase.trim().length > 0
        )
      : undefined;

    const sessionChatProvider = sessionConfig?.providerSettings?.chatProvider;

    if (sessionChatProvider && typeof sessionChatProvider === 'string') {
      const normalizedProvider = normalizeProviderInput(sessionChatProvider);
      if (normalizedProvider) {
        const model =
          typeof sessionConfig?.providerSettings?.chatModel === 'string' &&
          sessionConfig.providerSettings.chatModel.trim().length > 0
            ? sessionConfig.providerSettings.chatModel.trim()
            : undefined;
        const agentVersion =
          typeof sessionConfig.agentVersion === 'number' ? sessionConfig.agentVersion : undefined;

        return {
          providerSettings: {
            chatProvider: normalizedProvider,
            ...(model ? { chatModel: model } : {}),
            ...(visionProvider ? { visionProvider } : {}),
            ...(visionModel ? { visionModel } : {}),
          },
          ...(agentVersion ? { agentVersion } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(ticketId ? { ticketId } : {}),
          ...(ticketNumber ? { ticketNumber } : {}),
          ...(parentTaskId ? { parentTaskId } : {}),
          ...(blockedByTaskIds && blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
          ...(configTitle ? { title: configTitle } : {}),
          ...(participantEmails.length > 0 ? { participantEmails } : {}),
          ...(configProfiles ? { profiles: configProfiles } : {}),
          ...(configToolIds ? { toolIds: configToolIds } : {}),
          ...(configSecuritySnapshot ? { securitySnapshot: configSecuritySnapshot } : {}),
          ...(sessionSource ? { source: sessionSource } : {}),
          ...(remoteAuth ? { remoteAuth } : {}),
          ...(requestedByEmail ? { requestedByEmail } : {}),
          ...(contextText ? { contextText } : {}),
          ...(deriveChannelFromContext(contextText) ? { channel: 'task' } : {}),
          ...(autoApproveTools !== undefined ? { autoApproveTools } : {}),
          ...(voiceMode !== undefined ? { voiceMode } : {}),
          ...(sceneState ? { sceneState } : {}),
          ...(lastDialogContent ? { lastDialogContent } : {}),
          ...(lastDialogAudioPath ? { lastDialogAudioPath } : {}),
          ...(lastDialogKind ? { lastDialogKind } : {}),
          ...(lastDialogUpdatedAt !== undefined ? { lastDialogUpdatedAt } : {}),
          ...(hiddenUntilUserMessage ? { hiddenUntilUserMessage } : {}),
          ...(awaitingUserMessage ? { awaitingUserMessage } : {}),
          ...(Number.isFinite(prewarmStateUpdatedAtMs) ? { prewarmStateUpdatedAtMs } : {}),
          ...(prewarmGreeting ? { prewarmGreeting } : {}),
          ...(prewarmExamplePhrases && prewarmExamplePhrases.length > 0
            ? { prewarmExamplePhrases }
            : {}),
        };
      }
    }

    const timelineEntries = await readFirstSessionTimelineEntriesAsync(
      sessionPath,
      LLM_INFO_TIMELINE_SCAN_LIMIT
    );
    if (timelineEntries.length > 0) {
      try {
        let detectedSource: string | undefined = sessionSource;
        // Check a bounded prefix only. Provider/model belong on session-config; persist
        // whatever we recover so later hydrations skip this scan.
        for (const entry of timelineEntries) {
          try {
            const entryMetadata =
              entry.metadata && typeof entry.metadata === 'object'
                ? (entry.metadata as Record<string, unknown>)
                : undefined;
            const entrySource =
              typeof entryMetadata?.source === 'string' && entryMetadata.source.trim().length > 0
                ? entryMetadata.source.trim()
                : undefined;
            if (!detectedSource && entrySource) {
              detectedSource = entrySource;
            }
            const metaProvider =
              typeof entryMetadata?.provider === 'string' &&
              entryMetadata.provider.trim().length > 0
                ? entryMetadata.provider
                : undefined;
            const metaModel =
              typeof entryMetadata?.model === 'string' && entryMetadata.model.trim().length > 0
                ? entryMetadata.model
                : undefined;

            if (metaProvider || metaModel) {
              const normalizedProvider = normalizeProviderInput(metaProvider || null) || undefined;
              if (normalizedProvider || metaModel) {
                await updateSessionProviderSettings(sessionPath, {
                  ...(normalizedProvider ? { chatProvider: normalizedProvider } : {}),
                  ...(metaModel ? { chatModel: metaModel } : {}),
                });
              }
              return {
                providerSettings: {
                  chatProvider: normalizedProvider,
                  chatModel: metaModel,
                  visionProvider,
                  visionModel,
                },
                ...(workspaceId ? { workspaceId } : {}),
                ...(taskId ? { taskId } : {}),
                ...(ticketId ? { ticketId } : {}),
                ...(ticketNumber ? { ticketNumber } : {}),
                ...(parentTaskId ? { parentTaskId } : {}),
                ...(blockedByTaskIds && blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
                ...(configTitle ? { title: configTitle } : {}),
                ...(participantEmails.length > 0 ? { participantEmails } : {}),
                ...(configProfiles ? { profiles: configProfiles } : {}),
                ...(configToolIds ? { toolIds: configToolIds } : {}),
                ...(configSecuritySnapshot ? { securitySnapshot: configSecuritySnapshot } : {}),
                ...(detectedSource ? { source: detectedSource } : {}),
                ...(remoteAuth ? { remoteAuth } : {}),
                ...(requestedByEmail ? { requestedByEmail } : {}),
                ...(contextText ? { contextText } : {}),
                ...(deriveChannelFromContext(contextText) ? { channel: 'task' } : {}),
                ...(autoApproveTools !== undefined ? { autoApproveTools } : {}),
                ...(voiceMode !== undefined ? { voiceMode } : {}),
                ...(sceneState ? { sceneState } : {}),
                ...(lastDialogContent ? { lastDialogContent } : {}),
                ...(lastDialogAudioPath ? { lastDialogAudioPath } : {}),
                ...(lastDialogKind ? { lastDialogKind } : {}),
                ...(lastDialogUpdatedAt !== undefined ? { lastDialogUpdatedAt } : {}),
                ...(hiddenUntilUserMessage ? { hiddenUntilUserMessage } : {}),
                ...(awaitingUserMessage ? { awaitingUserMessage } : {}),
                ...(prewarmGreeting ? { prewarmGreeting } : {}),
                ...(prewarmExamplePhrases && prewarmExamplePhrases.length > 0
                  ? { prewarmExamplePhrases }
                  : {}),
              };
            }
          } catch (error) {
            // Skip malformed lines
          }
        }

        if (detectedSource) {
          return {
            providerSettings: {
              chatProvider: undefined,
              ...(visionProvider ? { visionProvider } : {}),
              ...(visionModel ? { visionModel } : {}),
            },
            ...(workspaceId ? { workspaceId } : {}),
            ...(taskId ? { taskId } : {}),
            ...(ticketId ? { ticketId } : {}),
            ...(ticketNumber ? { ticketNumber } : {}),
            ...(parentTaskId ? { parentTaskId } : {}),
            ...(blockedByTaskIds && blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
            ...(configTitle ? { title: configTitle } : {}),
            ...(configProfiles ? { profiles: configProfiles } : {}),
            ...(configToolIds ? { toolIds: configToolIds } : {}),
            ...(configSecuritySnapshot ? { securitySnapshot: configSecuritySnapshot } : {}),
            ...(detectedSource ? { source: detectedSource } : {}),
            ...(remoteAuth ? { remoteAuth } : {}),
            ...(requestedByEmail ? { requestedByEmail } : {}),
            ...(contextText ? { contextText } : {}),
            ...(deriveChannelFromContext(contextText) ? { channel: 'task' } : {}),
            ...(autoApproveTools !== undefined ? { autoApproveTools } : {}),
            ...(voiceMode !== undefined ? { voiceMode } : {}),
            ...(sceneState ? { sceneState } : {}),
            ...(lastDialogContent ? { lastDialogContent } : {}),
            ...(lastDialogAudioPath ? { lastDialogAudioPath } : {}),
            ...(lastDialogKind ? { lastDialogKind } : {}),
            ...(lastDialogUpdatedAt !== undefined ? { lastDialogUpdatedAt } : {}),
            ...(hiddenUntilUserMessage ? { hiddenUntilUserMessage } : {}),
            ...(awaitingUserMessage ? { awaitingUserMessage } : {}),
            ...(prewarmGreeting ? { prewarmGreeting } : {}),
            ...(prewarmExamplePhrases && prewarmExamplePhrases.length > 0
              ? { prewarmExamplePhrases }
              : {}),
          };
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to extract provider/model:`, error);
      }
    }

    // Fallback to defaults if provider/model metadata not found
    return {
      providerSettings: {
        chatProvider: undefined,
        ...(visionProvider ? { visionProvider } : {}),
        ...(visionModel ? { visionModel } : {}),
      },
      ...(workspaceId ? { workspaceId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(ticketId ? { ticketId } : {}),
      ...(ticketNumber ? { ticketNumber } : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds && blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
      ...(sessionSource ? { source: sessionSource } : {}),
      ...(remoteAuth ? { remoteAuth } : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      ...(configTitle ? { title: configTitle } : {}),
      ...(participantEmails.length > 0 ? { participantEmails } : {}),
      ...(configProfiles ? { profiles: configProfiles } : {}),
      ...(configToolIds ? { toolIds: configToolIds } : {}),
      ...(configSecuritySnapshot ? { securitySnapshot: configSecuritySnapshot } : {}),
      ...(autoApproveTools !== undefined ? { autoApproveTools } : {}),
      ...(voiceMode !== undefined ? { voiceMode } : {}),
      ...(sceneState ? { sceneState } : {}),
      ...(lastDialogContent ? { lastDialogContent } : {}),
      ...(lastDialogAudioPath ? { lastDialogAudioPath } : {}),
      ...(lastDialogKind ? { lastDialogKind } : {}),
      ...(lastDialogUpdatedAt !== undefined ? { lastDialogUpdatedAt } : {}),
      ...(hiddenUntilUserMessage ? { hiddenUntilUserMessage } : {}),
      ...(awaitingUserMessage ? { awaitingUserMessage } : {}),
      ...(prewarmGreeting ? { prewarmGreeting } : {}),
      ...(prewarmExamplePhrases && prewarmExamplePhrases.length > 0
        ? { prewarmExamplePhrases }
        : {}),
    };
  }

  /**
   * Clear conversation cache
   */
  clearCache(): void {
    this.conversationDetailInFlight.clear();
    this.agentNameCache.clear();
    this.userAgentCacheLoaded = false;
    this.sessionMetadataCache.allAgents = null;
    this.sessionMetadataCache.allAgentsLightweight = null;
    this.sessionMetadataCache.byAgent.clear();
    this.sessionMetadataCache.byAgentLightweight.clear();
    this.conversationSummaryCache.clear();
    this.conversationCache.clear();
    verboseLog('🧹 [SessionHistoryService] Cache cleared');
  }

  private async invalidateRecentConversationResponses(): Promise<void> {
    this.recentConversationCacheGeneration += 1;
    this.recentConversationResponseCache.clear();
    this.recentConversationInFlight.clear();

    try {
      const persistedKeys = await this.storageManager.list('chat-history-cache', 'recent:v2:');
      await Promise.all(
        persistedKeys.map(key => this.storageManager.delete('chat-history-cache', key))
      );
    } catch (error) {
      console.warn('[SessionHistoryService] Failed to invalidate persisted recent conversations', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Refresh a specific session conversation
   */
  async refreshSession(agentId: string, sessionId: string): Promise<void> {
    await this.invalidateRecentConversationResponses();
    this.clearCache();
    verboseLog('🔄 [SessionHistoryService] Invalidated session history caches', {
      agentId,
      sessionId,
    });
  }

  /**
   * Delete a specific session for an agent
   */
  async deleteSession(agentId: string, sessionId: string): Promise<{ deleted: boolean }> {
    if (!agentId || !sessionId) {
      throw new Error('agentId and sessionId are required to delete a session');
    }

    const sessionPath = resolveSessionPath(this.storageManager, { sessionId });

    if (!fs.existsSync(sessionPath)) {
      verboseLog(`ℹ️  [SessionHistoryService] Session not found for deletion: ${sessionPath}`);
      return { deleted: false };
    }

    try {
      fs.rmSync(sessionPath, { recursive: true, force: true });
      this.clearCache();
      verboseLog(`🗑️  [SessionHistoryService] Deleted session: ${sessionId}`);
      return { deleted: true };
    } catch (error) {
      console.error(
        `❌ [SessionHistoryService] Failed to delete session ${agentId}/${sessionId}:`,
        error
      );
      return { deleted: false };
    }
  }

  /**
   * Update the display title for a session by persisting it to session-config.json
   */
  async updateSessionTitle(agentId: string, sessionId: string, title: string): Promise<string> {
    const trimmedTitle = typeof title === 'string' ? stripPastedTags(title).trim() : '';
    if (!trimmedTitle) {
      throw new Error('Title must be a non-empty string');
    }

    const sessionPath = resolveSessionPath(this.storageManager, { sessionId });

    if (!fs.existsSync(sessionPath)) {
      throw new Error(`Session not found: ${agentId}/${sessionId}`);
    }

    const now = new Date().toISOString();
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      // Ignore parse errors and start fresh
      config = {};
    }

    config.title = trimmedTitle;
    config.titleSource = 'user';
    config.agentId =
      typeof config.agentId === 'string' && config.agentId.trim().length > 0
        ? config.agentId.trim()
        : agentId;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    await this.invalidateRecentConversationResponses();
    this.clearCache();
    void this.taskService
      .syncChatSessionTaskMetadata(sessionId, { title: trimmedTitle })
      .catch(error => {
        console.warn('[SessionHistoryService] Failed to sync chat task title:', error);
      });
    verboseLog(`✏️  [SessionHistoryService] Updated session title for ${agentId}/${sessionId}`);
    return trimmedTitle;
  }

  async updateSessionParticipantEmails(
    agentId: string,
    sessionId: string,
    emails: string[]
  ): Promise<string[]> {
    const participantEmails = normalizeParticipantEmails(emails);
    const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
    if (!fs.existsSync(sessionPath)) {
      throw new Error(`Session not found: ${agentId}/${sessionId}`);
    }

    const now = new Date().toISOString();
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};
    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
    }

    config.participantEmails = participantEmails;
    config.agentId =
      typeof config.agentId === 'string' && config.agentId.trim().length > 0
        ? config.agentId.trim()
        : agentId;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    await this.invalidateRecentConversationResponses();
    this.clearCache();
    return participantEmails;
  }

  async addSessionParticipantEmail(
    agentId: string,
    sessionId: string,
    email: string
  ): Promise<string[]> {
    const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
    const existing = normalizeParticipantEmails(readSessionConfig(sessionPath)?.participantEmails);
    return this.updateSessionParticipantEmails(agentId, sessionId, [...existing, email]);
  }

  async removeSessionParticipantEmail(
    agentId: string,
    sessionId: string,
    email: string
  ): Promise<string[]> {
    const sessionPath = resolveSessionPath(this.storageManager, { sessionId });
    const normalized = normalizeParticipantEmails([email])[0];
    const existing = normalizeParticipantEmails(readSessionConfig(sessionPath)?.participantEmails);
    return this.updateSessionParticipantEmails(
      agentId,
      sessionId,
      existing.filter(value => value !== normalized)
    );
  }

  /**
   * Delete all agent session data from filesystem
   */
  async deleteAllSessions(): Promise<number> {
    if (this.warmSessionManager) {
      try {
        await this.warmSessionManager.resetAllWarmSessions();
      } catch (error) {
        console.warn(
          '⚠️  [SessionHistoryService] Failed to reset warm sessions before deletion:',
          error
        );
      }
    }

    const sessionsPath = this.storageManager.getFullFilePath(['sessions']);
    const legacyAgentsPath = this.storageManager.getFullFilePath(['agents'], {
      ensureParent: false,
    });
    let deletedCount = 0;
    let stubCount = 0;

    const sessionPaths: Array<{ id: string; path: string }> = [];
    if (fs.existsSync(sessionsPath)) {
      for (const name of fs.readdirSync(sessionsPath)) {
        const sessionPath = path.join(sessionsPath, name);
        if (fs.statSync(sessionPath).isDirectory()) {
          sessionPaths.push({ id: name, path: sessionPath });
        }
      }
    }
    if (fs.existsSync(legacyAgentsPath)) {
      for (const agentId of fs.readdirSync(legacyAgentsPath)) {
        const legacySessionsPath = path.join(legacyAgentsPath, agentId, 'sessions');
        if (!fs.existsSync(legacySessionsPath)) {
          continue;
        }
        for (const name of fs.readdirSync(legacySessionsPath)) {
          const sessionPath = path.join(legacySessionsPath, name);
          if (fs.statSync(sessionPath).isDirectory()) {
            sessionPaths.push({ id: `${agentId}/${name}`, path: sessionPath });
          }
        }
      }
    }

    if (sessionPaths.length === 0) {
      console.warn(`⚠️  [SessionHistoryService] No session directories found to delete`);
      return 0;
    }

    for (const sessionEntry of sessionPaths) {
      const sessionPath = sessionEntry.path;
      try {
        // Delete the session directory recursively
        fs.rmSync(sessionPath, { recursive: true, force: true });
        if (this.isWarmSessionStub(sessionPath)) {
          stubCount++;
        } else {
          deletedCount++;
        }
        verboseLog(`🗑️  [SessionHistoryService] Deleted session: ${sessionEntry.id}`);
      } catch (error) {
        console.error(
          `❌ [SessionHistoryService] Failed to delete session ${sessionEntry.id}:`,
          error
        );
      }
    }

    // Clear cache after deletion
    this.clearCache();

    const totalRemoved = deletedCount + stubCount;
    verboseLog(
      `🗑️  [SessionHistoryService] Deleted ${totalRemoved} session folder(s); ${deletedCount} contained conversation data, ${stubCount} were warm-session placeholders`
    );
    return totalRemoved;
  }

  /**
   * Determine whether the folder only contains warm-session scaffolding
   */
  private isWarmSessionStub(sessionPath: string): boolean {
    const warmArtifacts = new Set(['claude.md', 'session-config.json', 'agents.md', 'project']);

    try {
      const entries = fs.readdirSync(sessionPath);
      const hasExtraArtifacts = entries.some(item => !warmArtifacts.has(item));
      if (hasExtraArtifacts) {
        return false;
      }

      const configPath = path.join(sessionPath, 'session-config.json');
      if (!fs.existsSync(configPath)) {
        return true;
      }

      try {
        const raw = fs.readFileSync(configPath, 'utf-8');
        const parsed = JSON.parse(raw) as { model?: unknown };
        const model = parsed?.model;
        if (typeof model === 'string' && model.trim().length > 0) {
          return false;
        }
      } catch {
        return true;
      }

      return true;
    } catch {
      return false;
    }
  }

  /**
   * Ensure a local session directory + timeline log exist.
   * Used when external MCP servers send logUserAction/logUserMessage
   * before a session was created locally.
   */
  async ensureSessionExists(agentId: string, sessionId: string): Promise<void> {
    const sessionPath = resolveSessionPath(this.storageManager, {
      sessionId,
      agentId,
      ensureDirectory: true,
    });

    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    ensureSessionConfigAgentId(sessionPath, agentId);
    ensureSessionTimeline(sessionPath);
  }

  /**
   * Log a user interaction to the session's tool executions.
   * Writes a ConversationLogEntry with role="tool" so ChatHistoryService
   * can reconstruct it in toolExecutions.
   */
  async logUserAction(
    sessionId: string,
    agentId: string,
    action: {
      action: string;
      arguments: Record<string, unknown>;
      description: string | null;
      timestamp: Date;
    }
  ): Promise<void> {
    const sessionPath = resolveSessionPath(this.storageManager, {
      sessionId,
      agentId,
      ensureDirectory: true,
    });

    ensureSessionConfigAgentId(sessionPath, agentId);

    const entry: ConversationLogEntry = {
      role: 'tool',
      tool_use_id: `user-action-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      tool_name: `user_${action.action}`,
      arguments: action.arguments,
      // content is typed as string | object; we keep it simple and safe
      content: action.description ?? `User action ${action.action} executed successfully`,
      is_error: false,
      timestamp: action.timestamp.toISOString(),
      // Only use allowed metadata keys from ConversationLogEntry['metadata']
      metadata: {
        provider: 'mcp',
        mode: 'user_action',
        agentId,
        sessionId,
      },
    };

    appendSessionTimelineEntry(sessionPath, entry);

    verboseLog(
      `✅ [ChatHistoryService] Logged user action: ${action.action} for session ${sessionId}`
    );
  }

  /**
   * Log a user interaction as a user message (not a tool execution)
   * This creates a right-aligned user message that doesn't trigger LLM response
   */
  async logUserMessage(
    sessionId: string,
    agentId: string,
    message: {
      content: string;
      timestamp: Date;
      metadata?: Record<string, unknown>;
    }
  ): Promise<void> {
    const sessionPath = resolveSessionPath(this.storageManager, {
      sessionId,
      agentId,
      ensureDirectory: true,
    });

    ensureSessionConfigAgentId(sessionPath, agentId);

    // Create a user message for the interaction
    const baseMetadata =
      message.metadata && typeof message.metadata === 'object'
        ? ({ ...(message.metadata as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    const isProviderRecovery = baseMetadata.source === 'task_provider_recovery';
    const hiddenFromConversation =
      (baseMetadata as any)?.hidden_from_conversation === true ||
      (baseMetadata as any)?.hiddenFromConversation === true ||
      baseMetadata.source === 'agent_coordination' ||
      isProviderRecovery;
    delete (baseMetadata as any).hidden_from_conversation;
    delete (baseMetadata as any).hiddenFromConversation;

    const isQueuedUserMessage =
      baseMetadata.source === 'queued_user_message' ||
      baseMetadata.source === 'hidden_queued_user_message' ||
      isProviderRecovery;
    const isResumeUserMessage = baseMetadata.source === 'resume_user_message';
    const excludeFromLLM =
      typeof (baseMetadata as any).excludeFromLLM === 'boolean'
        ? ((baseMetadata as any).excludeFromLLM as boolean)
        : !(isQueuedUserMessage || isResumeUserMessage);

    const userMessage = {
      role: 'user',
      content: message.content,
      timestamp: message.timestamp,
      metadata: {
        // Spread base metadata first, then add defaults only if not already set
        ...baseMetadata,
        // Only set source to 'user_interaction' if not already provided
        ...(baseMetadata.source ? {} : { source: 'user_interaction' }),
        excludeFromLLM, // Allow queued user messages into LLM context by default
      },
      hiddenFromConversation: hiddenFromConversation ? true : undefined,
    };

    const persistedMessage = appendSessionTimelineEntry(sessionPath, {
      ...userMessage,
      timestamp: message.timestamp.toISOString(),
    });

    // Employee reports are persisted outside the manager provider's message
    // stream. Publish the same record through the existing live-chat channel;
    // appending it only notified search indexing and left open chats stale.
    if (!hiddenFromConversation && baseMetadata.source === 'employee_task_report') {
      emitEventToSession(sessionId, {
        type: 'message_added',
        message: {
          ...userMessage,
          timestamp: persistedMessage.timestamp,
          metadata: { ...userMessage.metadata, timelineSequence: persistedMessage.sequence },
        },
      });
    }

    verboseLog(
      `✅ [ChatHistoryService] Logged user message for session ${sessionId}: ${message.content.substring(
        0,
        50
      )}...`
    );
    if (!hiddenFromConversation) {
      void this.taskService
        .applyChatSessionTaskLifecycleEvent(sessionId, 'user_message', message.content)
        .catch(error => {
          console.warn('[ChatHistoryService] Failed to sync chat task latest update:', error);
        });
    }
  }

  private isConversationEntryHidden(entry: ConversationLogEntry): boolean {
    if (!entry) {
      return false;
    }
    // Check both snake_case and camelCase at entry level
    if (entry.hidden_from_conversation === true || entry.hiddenFromConversation === true) {
      return true;
    }
    const metadata =
      entry.metadata && typeof entry.metadata === 'object'
        ? (entry.metadata as Record<string, unknown>)
        : undefined;
    if (metadata) {
      if (metadata.source === 'agent_coordination') {
        return true;
      }
      if ((metadata as any).hidden_from_conversation === true) {
        return true;
      }
      if ((metadata as any).hiddenFromConversation === true) {
        return true;
      }
      if ((metadata as any).completionProofFollowUp === true) {
        return true;
      }
    }
    const content = typeof entry.content === 'string' ? entry.content : '';
    if (content.toLowerCase().includes('the completion proof for this')) {
      return true;
    }
    return false;
  }

  private extractCompletedRespondToUserText(entry: ConversationLogEntry): string | null {
    if (!entry || entry.role !== 'tool' || entry.tool_name !== 'p1_system') {
      return null;
    }
    const args = (entry as any).arguments as Record<string, unknown> | undefined;
    const action = typeof args?.action === 'string' ? args.action : '';
    if (action !== 'respond_to_user') {
      return null;
    }
    const metadata =
      entry.metadata && typeof entry.metadata === 'object'
        ? (entry.metadata as Record<string, unknown>)
        : undefined;
    if (
      !isSuccessfulTerminalSystemToolResult({
        content: entry.content,
        is_error: entry.is_error,
        isError: (entry as ConversationLogEntry & { isError?: boolean }).isError,
        metadata,
      })
    ) {
      return null;
    }
    const finalMessage =
      typeof args?.finalMessage === 'string'
        ? args.finalMessage
        : typeof args?.summary === 'string'
          ? args.summary
          : '';
    const trimmed = finalMessage.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private extractCompletedSpeakText(entry: ConversationLogEntry): string | null {
    if (!entry || entry.role !== 'tool') {
      return null;
    }
    const entryToolName = entry.tool_name || entry.toolName;
    if (entryToolName !== 'p1_system') {
      return null;
    }
    const args = (entry as any).arguments as Record<string, unknown> | undefined;
    const action = typeof args?.action === 'string' ? args.action : '';
    if (action !== 'speak') {
      return null;
    }
    const metadata =
      entry.metadata && typeof entry.metadata === 'object'
        ? (entry.metadata as Record<string, unknown>)
        : undefined;
    if (
      !isSuccessfulTerminalSystemToolResult({
        content: entry.content,
        is_error: entry.is_error,
        isError: (entry as ConversationLogEntry & { isError?: boolean }).isError,
        metadata,
      })
    ) {
      return null;
    }
    const text = typeof args?.text === 'string' ? args.text : '';
    const trimmed = text.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private isHydratedAssistantFinal(message: SessionMessage): boolean {
    if (message.role !== 'assistant') {
      return false;
    }
    const metadata =
      message.metadata && typeof message.metadata === 'object'
        ? (message.metadata as Record<string, unknown>)
        : {};
    const metadataMessageType =
      typeof metadata.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
    if (
      message.messageType === 'thought' ||
      metadataMessageType === 'thought' ||
      metadata.isReasoning === true ||
      metadata.fromTodoCompletedTool === true ||
      metadata.source === 'todo_completed' ||
      metadata.fromSpeakTool === true ||
      metadata.source === 'speak'
    ) {
      return false;
    }
    return (
      message.messageType === 'message' ||
      metadataMessageType === 'message' ||
      metadata.fromRespondToUserTool === true ||
      metadata.providerExitAutoFinalized === true ||
      metadata.source === 'respond_to_user'
    );
  }

  private assistantFinalPreference(message: SessionMessage): number {
    const metadata =
      message.metadata && typeof message.metadata === 'object'
        ? (message.metadata as Record<string, unknown>)
        : {};
    if (metadata.source === 'respond_to_user' || metadata.fromRespondToUserTool === true) {
      return 2;
    }
    if (metadata.providerExitAutoFinalized === true) {
      return 0;
    }
    return 1;
  }

  private collapseConsecutiveAssistantFinals(messages: SessionMessage[]): SessionMessage[] {
    const collapsed: SessionMessage[] = [];
    for (const message of messages) {
      const previous = collapsed[collapsed.length - 1];
      if (
        previous &&
        this.isHydratedAssistantFinal(previous) &&
        this.assistantFinalPreference(previous) === 2 &&
        message.role === 'assistant' &&
        message.messageType === 'thought' &&
        ['agent_message', 'assistant_message'].includes(String(message.metadata?.providerItemType))
      ) {
        // Legacy Codex runs persisted their closing paraphrase as an unphased thought.
        // Keep the authoritative tool delivery in the projection and preserve the raw log.
        continue;
      }
      if (
        previous &&
        this.isHydratedAssistantFinal(previous) &&
        this.isHydratedAssistantFinal(message)
      ) {
        const previousRank = this.assistantFinalPreference(previous);
        const incomingRank = this.assistantFinalPreference(message);
        const previousText = typeof previous.content === 'string' ? previous.content.trim() : '';
        const incomingText = typeof message.content === 'string' ? message.content.trim() : '';
        collapsed[collapsed.length - 1] =
          incomingRank === previousRank
            ? incomingText.length >= previousText.length
              ? message
              : previous
            : incomingRank > previousRank
              ? message
              : previous;
        continue;
      }
      collapsed.push(message);
    }
    return collapsed;
  }
}

export interface SessionConfigProfiles {
  browserProfileId?: string;
  terminalProfileId?: string;
  desktopAppProfileId?: string;
}

export interface SessionConfigPayload {
  providerSettings?: ProviderModelSettings;
  agentVersion?: number | string | null;
  agentName?: string | null;
  agentFilePath?: string | null;
  createdAt?: string;
  updatedAt?: string;
  prewarmed?: boolean;
  title?: string | null;
  /** Ownership of the persisted title. User-owned titles must not be replaced by agent auto-title. */
  titleSource?: 'user' | 'agent';
  userInitiated?: boolean;
  remotelyInitiated?: boolean;
  remoteLaunched?: boolean;
  learningQueuedAt?: string | null;
  respondedAt?: string | null;
  pendingLearningPayload?: PendingLearningPayload | null;
  profiles?: SessionConfigProfiles;
  toolIds?: string[];
  securitySnapshot?: SessionSecuritySnapshot;
  context?: string | null;
  /** Agent mode: auto-approve tools without user confirmation */
  autoApproveTools?: boolean;
  /** Voice mode: session was started in voice/avatar mode */
  voiceMode?: boolean;
  /** Last dialog content in avatar mode (for persistence across session reopen) */
  lastDialogContent?: string | null;
  /** Audio path for the last spoken dialog (if available) */
  lastDialogAudioPath?: string | null;
  /** Last dialog content classification for styling/presentation */
  lastDialogKind?: SessionConversation['sessionContext']['lastDialogKind'];
  /** Timestamp (ms) when lastDialogContent was last updated */
  lastDialogUpdatedAt?: number;
  /** Hide session from conversation lists until a user message is logged. */
  hiddenUntilUserMessage?: boolean;
  /** Prewarm flag indicating the session is waiting for its first user message. */
  awaitingUserMessage?: boolean;
  [key: string]: any;
}

const SESSION_CONFIG_FILENAME = 'session-config.json';

export async function updateSessionProfiles(
  sessionPath: string,
  updates: SessionConfigProfiles
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  const { browserProfileId, terminalProfileId, desktopAppProfileId } = updates;
  if (!browserProfileId && !terminalProfileId && !desktopAppProfileId) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      // Create initial config structure if missing or malformed
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    const nextProfiles: SessionConfigProfiles = {
      ...(config.profiles || {}),
    };

    let changed = false;
    if (browserProfileId && nextProfiles.browserProfileId !== browserProfileId) {
      nextProfiles.browserProfileId = browserProfileId;
      changed = true;
    }
    if (terminalProfileId && nextProfiles.terminalProfileId !== terminalProfileId) {
      nextProfiles.terminalProfileId = terminalProfileId;
      changed = true;
    }
    if (desktopAppProfileId && nextProfiles.desktopAppProfileId !== desktopAppProfileId) {
      nextProfiles.desktopAppProfileId = desktopAppProfileId;
      changed = true;
    }

    if (!changed) {
      return;
    }

    const now = new Date().toISOString();
    config.profiles = nextProfiles;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session profiles:', error);
  }
}

const CONTINUATION_SESSION_TITLE_PATTERN =
  /^(?:continue\b|resume on the\b|you are continuing\b|acknowledge this continuation\b|continuation-e2e-)/i;

export function isContinuationSessionTitle(title?: string | null): boolean {
  return CONTINUATION_SESSION_TITLE_PATTERN.test(title?.trim() ?? '');
}

/**
 * Update the title of a session on disk (standalone, no class dependency).
 * Used by agent-management-service when a tool sets x_aglit_ai_set_chat_title.
 */
export async function updateSessionTitle(
  sessionPath: string,
  title: string
): Promise<string | null> {
  if (!sessionPath || !title) return null;
  const trimmedTitle = stripPastedTags(title).trim();
  if (!trimmedTitle) return null;

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};
    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
    }

    const existingTitle =
      typeof config.title === 'string' ? stripPastedTags(config.title).trim() : '';
    if (config.titleSource === 'user' && existingTitle) {
      return existingTitle;
    }
    if (
      existingTitle &&
      isContinuationSessionTitle(trimmedTitle) &&
      !isContinuationSessionTitle(existingTitle)
    ) {
      return existingTitle;
    }

    const now = new Date().toISOString();
    config.title = trimmedTitle;
    config.titleSource = 'agent';
    config.updatedAt = now;
    if (!config.createdAt) config.createdAt = now;

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    return trimmedTitle;
  } catch (error) {
    console.warn('[SessionConfig] Failed to update session title:', error);
    return null;
  }
}

export interface SessionProviderSettingsPayload {
  chatProvider?: ProviderModelSettings['chatProvider'] | null;
  chatModel?: string | null;
  reasoningEffort?: ProviderModelSettings['reasoningEffort'] | null;
  visionProvider?: ProviderModelSettings['visionProvider'] | null;
  visionModel?: string | null;
}

export async function updateSessionProviderSettings(
  sessionPath: string,
  providerSettings: SessionProviderSettingsPayload
): Promise<SessionProviderSettingsPayload> {
  if (!sessionPath) {
    return providerSettings;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    const currentProviderSettings =
      (config.providerSettings as Record<string, unknown> | undefined) ?? {};
    const nextProviderSettings: Record<string, unknown> = { ...currentProviderSettings };

    if (Object.prototype.hasOwnProperty.call(providerSettings, 'chatProvider')) {
      nextProviderSettings.chatProvider = providerSettings.chatProvider ?? null;
    }
    if (Object.prototype.hasOwnProperty.call(providerSettings, 'chatModel')) {
      nextProviderSettings.chatModel = providerSettings.chatModel ?? null;
    }
    if (Object.prototype.hasOwnProperty.call(providerSettings, 'reasoningEffort')) {
      nextProviderSettings.reasoningEffort = providerSettings.reasoningEffort ?? null;
    }
    if (Object.prototype.hasOwnProperty.call(providerSettings, 'visionProvider')) {
      nextProviderSettings.visionProvider = providerSettings.visionProvider ?? null;
    }
    if (Object.prototype.hasOwnProperty.call(providerSettings, 'visionModel')) {
      nextProviderSettings.visionModel = providerSettings.visionModel ?? null;
    }

    const now = new Date().toISOString();
    config.providerSettings = nextProviderSettings as ProviderModelSettings;
    config.providerSource = 'session';
    config.visionProviderSource = 'session';
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(`✅ [SessionConfig] Updated provider settings for ${sessionPath}`);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session provider settings:', error);
  }

  return providerSettings;
}

export interface SessionAgentModePayload {
  autoApproveTools?: boolean;
}

export interface SessionLearningStatePayload {
  userInitiated?: boolean;
  learningQueuedAt?: string | null;
  respondedAt?: string | null;
}

export interface PendingLearningPayload {
  summary?: string;
  finalMessage?: string;
  feedback?: string;
  overallScore?: number;
  subscores?: Record<string, unknown>;
  followUpSuggestions?: string[];
  bugs?: SessionBugReport[];
  suggestedExamplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  suggestedIntroductionPhrase?: string;
}

export async function updateSessionAgentMode(
  sessionPath: string,
  updates: SessionAgentModePayload
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  const { autoApproveTools } = updates;
  if (autoApproveTools === undefined) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      // Create initial config structure if missing or malformed
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    if (config.autoApproveTools === autoApproveTools) {
      return;
    }

    const now = new Date().toISOString();
    config.autoApproveTools = autoApproveTools;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(
      `✅ [SessionConfig] Updated autoApproveTools=${autoApproveTools} for ${sessionPath}`
    );
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session agent mode:', error);
  }
}

export async function updateSessionLearningState(
  sessionPath: string,
  updates: SessionLearningStatePayload
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  const { userInitiated, learningQueuedAt, respondedAt } = updates;
  if (userInitiated === undefined && learningQueuedAt === undefined && respondedAt === undefined) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    let changed = false;
    if (userInitiated !== undefined && config.userInitiated !== userInitiated) {
      config.userInitiated = userInitiated;
      changed = true;
    }
    if (learningQueuedAt !== undefined && config.learningQueuedAt !== learningQueuedAt) {
      config.learningQueuedAt = learningQueuedAt;
      changed = true;
    }
    if (respondedAt !== undefined && config.respondedAt !== respondedAt) {
      config.respondedAt = respondedAt;
      changed = true;
    }

    if (!changed) {
      return;
    }

    const now = new Date().toISOString();
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(`✅ [SessionConfig] Updated learning state for ${sessionPath}`);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update learning state:', error);
  }
}

export async function updateSessionPendingLearningPayload(
  sessionPath: string,
  payload: PendingLearningPayload | null
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    const nextPayload = payload ?? null;
    if (config.pendingLearningPayload === nextPayload) {
      return;
    }
    config.pendingLearningPayload = nextPayload;

    const now = new Date().toISOString();
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update pending learning payload:', error);
  }
}

export interface SessionPrewarmStatePayload {
  hiddenUntilUserMessage?: boolean;
  awaitingUserMessage?: boolean;
  context?: string | null;
  prewarmClaimedAt?: string | null;
  prewarmGreeting?: string | null;
  prewarmExamplePhrases?: string[] | null;
}

export async function updateSessionPrewarmState(
  sessionPath: string,
  updates: SessionPrewarmStatePayload
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  const {
    hiddenUntilUserMessage,
    awaitingUserMessage,
    context,
    prewarmClaimedAt,
    prewarmGreeting,
    prewarmExamplePhrases,
  } = updates;
  if (
    hiddenUntilUserMessage === undefined &&
    awaitingUserMessage === undefined &&
    context === undefined &&
    prewarmClaimedAt === undefined &&
    prewarmGreeting === undefined &&
    prewarmExamplePhrases === undefined
  ) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    let changed = false;
    if (
      hiddenUntilUserMessage !== undefined &&
      config.hiddenUntilUserMessage !== hiddenUntilUserMessage
    ) {
      config.hiddenUntilUserMessage = hiddenUntilUserMessage;
      changed = true;
    }
    if (awaitingUserMessage !== undefined && config.awaitingUserMessage !== awaitingUserMessage) {
      config.awaitingUserMessage = awaitingUserMessage;
      changed = true;
    }
    if (context !== undefined && config.context !== context) {
      config.context = context;
      changed = true;
    }
    if (prewarmClaimedAt !== undefined && config.prewarmClaimedAt !== prewarmClaimedAt) {
      config.prewarmClaimedAt = prewarmClaimedAt;
      changed = true;
    }
    if (prewarmGreeting !== undefined) {
      const nextPrewarmGreeting =
        prewarmGreeting === null || prewarmGreeting.trim?.() === '' ? undefined : prewarmGreeting;
      if (config.prewarmGreeting !== nextPrewarmGreeting) {
        if (nextPrewarmGreeting === undefined) {
          delete config.prewarmGreeting;
        } else {
          config.prewarmGreeting = nextPrewarmGreeting;
        }
        changed = true;
      }
    }
    if (prewarmExamplePhrases !== undefined) {
      const nextPrewarmExamplePhrases =
        !Array.isArray(prewarmExamplePhrases) || prewarmExamplePhrases.length === 0
          ? undefined
          : prewarmExamplePhrases
              .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
              .filter((phrase): phrase is string => phrase.length > 0);
      const normalizedNextPhrases =
        nextPrewarmExamplePhrases && nextPrewarmExamplePhrases.length > 0
          ? nextPrewarmExamplePhrases
          : undefined;
      const currentPhrases = Array.isArray(config.prewarmExamplePhrases)
        ? config.prewarmExamplePhrases
        : undefined;
      const phrasesMatch =
        currentPhrases === normalizedNextPhrases ||
        (currentPhrases !== undefined &&
          normalizedNextPhrases !== undefined &&
          currentPhrases.length === normalizedNextPhrases.length &&
          currentPhrases.every((phrase, index) => phrase === normalizedNextPhrases[index]));
      if (!phrasesMatch) {
        if (normalizedNextPhrases === undefined) {
          delete config.prewarmExamplePhrases;
        } else {
          config.prewarmExamplePhrases = normalizedNextPhrases;
        }
        changed = true;
      }
    }

    if (!changed) {
      return;
    }

    const now = new Date().toISOString();
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session prewarm state:', error);
  }
}

export async function updateSessionVoiceMode(
  sessionPath: string,
  voiceMode: boolean
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      // Create initial config structure if missing or malformed
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
    }

    if (config.voiceMode === voiceMode) {
      return;
    }

    const now = new Date().toISOString();
    config.voiceMode = voiceMode;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(`✅ [SessionConfig] Updated voiceMode=${voiceMode} for ${sessionPath}`);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session voice mode:', error);
  }
}

// SessionSceneState is imported from @aglit-ai/types

/**
 * Update scene state in session config (for avatar scene persistence)
 */
export async function updateSessionSceneState(
  sessionPath: string,
  sceneState: SessionSceneState
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
      config.createdAt = new Date().toISOString();
    }

    const now = new Date().toISOString();
    config.sceneState = sceneState;
    config.updatedAt = now;

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(
      `✅ [SessionConfig] Updated sceneState for ${sessionPath} (${sceneState.spawnedObjects.length} objects)`
    );
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session scene state:', error);
  }
}

/**
 * Add a spawned object to session scene state
 */
export async function addSpawnedObjectToSession(
  sessionPath: string,
  object: SessionSceneState['spawnedObjects'][0]
): Promise<void> {
  if (!sessionPath) return;

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
      config.createdAt = new Date().toISOString();
    }

    const sceneState: SessionSceneState = config.sceneState || { spawnedObjects: [] };
    // Remove existing object with same ID, then add new one
    sceneState.spawnedObjects = sceneState.spawnedObjects.filter(o => o.id !== object.id);
    sceneState.spawnedObjects.push(object);

    config.sceneState = sceneState;
    config.updatedAt = new Date().toISOString();

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(
      `✅ [SessionConfig] Added object ${object.id} to scene (${sceneState.spawnedObjects.length} total)`
    );
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to add spawned object:', error);
  }
}

/**
 * Remove a spawned object from session scene state
 */
export async function removeSpawnedObjectFromSession(
  sessionPath: string,
  objectId: string
): Promise<void> {
  if (!sessionPath) return;

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      return; // Nothing to remove if config doesn't exist
    }

    const sceneState: SessionSceneState = config.sceneState || { spawnedObjects: [] };
    const prevCount = sceneState.spawnedObjects.length;
    sceneState.spawnedObjects = sceneState.spawnedObjects.filter(o => o.id !== objectId);

    if (sceneState.spawnedObjects.length < prevCount) {
      config.sceneState = sceneState;
      config.updatedAt = new Date().toISOString();
      await writeSessionConfigFile(configPath, config);
      console.log(
        `✅ [SessionConfig] Removed object ${objectId} from scene (${sceneState.spawnedObjects.length} remaining)`
      );
    }
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to remove spawned object:', error);
  }
}

/**
 * Update background in session scene state
 */
export async function updateSessionBackground(
  sessionPath: string,
  background: SessionSceneState['background']
): Promise<void> {
  if (!sessionPath) return;

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
      config.createdAt = new Date().toISOString();
    }

    const sceneState: SessionSceneState = config.sceneState || { spawnedObjects: [] };
    sceneState.background = background;

    config.sceneState = sceneState;
    config.updatedAt = new Date().toISOString();

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(`✅ [SessionConfig] Updated background for session`);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update background:', error);
  }
}

/**
 * Update lighting in session scene state
 */
export async function updateSessionLighting(
  sessionPath: string,
  lighting: SessionSceneState['lighting']
): Promise<void> {
  if (!sessionPath) return;

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
      config.createdAt = new Date().toISOString();
    }

    const sceneState: SessionSceneState = config.sceneState || { spawnedObjects: [] };
    sceneState.lighting = lighting;

    config.sceneState = sceneState;
    config.updatedAt = new Date().toISOString();

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
    console.log(`✅ [SessionConfig] Updated lighting for session`);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update lighting:', error);
  }
}

/**
 * Update last dialog content for avatar mode (persisted across session reopen)
 */
export async function updateSessionDialogContent(
  sessionPath: string,
  content: string | null,
  options?: {
    audioPath?: string | null;
    kind?: SessionConversation['sessionContext']['lastDialogKind'];
    updatedAt?: number;
  }
): Promise<void> {
  if (!sessionPath) return;

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      config = {};
      config.createdAt = new Date().toISOString();
    }

    // Note: Don't clear awaitingUserMessage/hiddenUntilUserMessage here.
    // Those flags are managed by consumePrewarmMessage (when user sends message)
    // and updateSessionPrewarmState. Clearing them here would break prewarm
    // because this function is called when the greeting is first spoken.

    config.lastDialogContent = content;
    if (options?.audioPath !== undefined) {
      config.lastDialogAudioPath = options.audioPath;
    }
    if (options?.kind) {
      config.lastDialogKind = options.kind;
    }
    if (typeof options?.updatedAt === 'number') {
      config.lastDialogUpdatedAt = options.updatedAt;
    }
    config.updatedAt = new Date().toISOString();

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await writeSessionConfigFile(configPath, config);
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update dialog content:', error);
  }
}

export function appendSessionContext(
  basePrompt: string | null | undefined,
  context: string | null | undefined
): string | undefined {
  const trimmedContext = typeof context === 'string' ? context.trim() : '';
  if (!trimmedContext) {
    return basePrompt === undefined ? undefined : (basePrompt ?? undefined);
  }

  const contextBlock = `Session Context:\n${trimmedContext}`;

  if (!basePrompt || basePrompt.trim().length === 0) {
    return contextBlock;
  }

  return `${basePrompt}\n\n${contextBlock}`;
}

export function readSessionConfig(sessionPath: string): SessionConfigPayload | null {
  const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
  try {
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    if (!raw || raw.trim().length === 0) {
      // Gracefully handle empty files that can be left behind by interrupted writes
      return null;
    }
    const parsed = parseSessionConfigPayload<SessionConfigPayload>(raw);
    if (!parsed.value) {
      return null;
    }
    if (parsed.repaired) {
      console.warn(
        '⚠️ [SessionConfig] Recovered corrupted session-config.json, rewriting:',
        configPath
      );
      try {
        repairSessionConfigFileSync(configPath, parsed.value);
      } catch (repairError) {
        console.warn('⚠️ [SessionConfig] Failed to repair session config:', repairError);
      }
    }
    return parsed.value;
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to read session config:', error);
    return null;
  }
}

async function readSessionConfigAsync(sessionPath: string): Promise<SessionConfigPayload | null> {
  try {
    const raw = await fsPromises.readFile(path.join(sessionPath, SESSION_CONFIG_FILENAME), 'utf8');
    // Page hydration is read-only. Reuse the recovery parser without rewriting configuration
    // while another request/provider may be updating it.
    return parseSessionConfigPayload<SessionConfigPayload>(raw).value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('⚠️ [SessionConfig] Failed to read session config:', error);
    }
    return null;
  }
}
