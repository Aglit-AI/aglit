import type {
  ActiveSessionSnapshot,
  RemoteClientSession,
  RemoteSessionFailureReason,
  RemoteTwoFactorChallenge,
  SessionHistoryQuery,
  SigningKeyAlgorithm,
} from '@aglit-ai/types';
import { Request, RequestHandler, Response, Router } from 'express';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import { PathManager } from '../utils/path-manager';
import { stripPastedTags } from '../utils/text-utils';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../config/app-scheme';
import { ensureSyntheticPtyProofImage } from '../services/tool/first-party-providers/terminal/terminal-proof-image-service';
import {
  RemoteAccessRequest,
  userChatSecurity,
  mcpOAuthSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { resolveEnterpriseAgentDisplayName } from '../services/agent/enterprise-agent-display-name.js';
import { ChatHistoryService } from '../services/chat/chat-history-service.js';
import { ConversationSearchService } from '../services/chat/conversation-search-service.js';
import {
  buildActiveSessionStateMap,
  type RecentConversationSummaryPayload,
  serializeRecentConversationSummaries,
} from '../services/chat/recent-conversation-summary.js';
import { ComputerMetricsService } from '../services/core/computer-metrics-service.js';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service.js';
import { RemoteAccessService } from '../services/remote/remote-access-service.js';
import { SystemSettingsService } from '../services/system-settings-service.js';
import { DesktopAppProfileService } from '../services/profile/desktop-app-profile-service.js';
import {
  REMOTE_SESSION_COOKIE,
  RemoteSessionService,
} from '../services/remote/remote-session-service.js';
import {
  ActiveSessionsChangeReason,
  getActiveProviderInvocations,
  GlobalSessionEventSubscriber,
  setActiveSessionsChangeCallback,
  subscribeToGlobalSessionEvents,
  unsubscribeFromGlobalSessionEvents,
} from '../services/chat/chat-orchestrator-service.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import type { EncryptedPayloadEnvelope } from '../services/remote/remote-session-service.js';
import { addRemoteCameraRoutes } from './remote-camera-subrouter.js';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter.js';
import { addVoiceRoutes } from './voice-subrouter.js';
import { addMimicRoutes } from './mimic-subrouter.js';
// NOTE: BrowserProfileService and TerminalProfileService imports removed - use tools API instead

const AUTH_ROUTE = '/chats/auth';
const HEADER_REMOTE_SESSION = 'x-aglit-remote-session';
const HEADER_CLIENT_INSTANCE = 'x-aglit-client-instance';
const HEADER_DEVICE_LABEL = 'x-aglit-device-label';
const HEADER_REQUEST_NONCE = 'x-aglit-request-nonce';
const HEADER_REQUEST_SIGNATURE = 'x-aglit-request-signature';
const HEADER_SERVER_ENCRYPTION_KEY = 'x-aglit-server-encryption-key';
const ENCRYPTED_RESPONSE_HEADER = 'x-aglit-encrypted';
const RESPONSE_ENCRYPTION_FLAG = Symbol('aglitResponseEncryption');

/**
 * Get the main server port at runtime.
 * SERVER_PORT is set dynamically in dev mode after modules are imported,
 * so we must read it at request time, not at module load time.
 */
const getMainServerPort = (): string => {
  return process.env.SERVER_PORT || process.env.PORT || '49117';
};

const getMainServerHost = (): string => {
  const configuredHost = (process.env.SERVER_HOST || '').trim();
  if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
    return configuredHost;
  }
  return '127.0.0.1';
};

const getMainServerUrl = (): string => {
  return `http://${getMainServerHost()}:${getMainServerPort()}`;
};

const FORWARDED_MAIN_SERVER_REMOTE_HEADERS = [
  'accept',
  'authorization',
  'x-aglit-authorization',
  'x-aglit-user-token',
  'x-aglit-auth-mode',
  'x-aglit-user-email',
  'x-aglit-user-id',
  'x-cloudflare-oauth-email',
  'cf-access-authenticated-user-email',
  'x-aglit-worker-identity-version',
  'x-aglit-worker-identity-algorithm',
  'x-aglit-worker-identity-timestamp',
  'x-aglit-worker-identity-nonce',
  'x-aglit-worker-identity-signature',
] as const;

const buildMainServerProxyHeaders = (
  req: Request,
  base: Record<string, string> = {}
): Record<string, string> => {
  const headers: Record<string, string> = { ...base };
  for (const headerName of FORWARDED_MAIN_SERVER_REMOTE_HEADERS) {
    const value = req.get(headerName);
    if (typeof value === 'string' && value.trim().length > 0) {
      headers[headerName] = value.trim();
    }
  }
  return headers;
};

const proxyPackageResourceBinary = async (
  req: Request,
  res: Response,
  targetPath: string
): Promise<void> => {
  const targetUrl = `${getMainServerUrl()}${targetPath}`;
  const response = await fetch(targetUrl, {
    method: 'GET',
    headers: buildMainServerProxyHeaders(req),
  });

  if (!response.ok) {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const data = await response.json().catch(() => ({}));
      res.status(response.status).json(data);
      return;
    }
    const text = await response.text().catch(() => '');
    res.status(response.status).send(text || 'Failed to load package resource asset');
    return;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get('content-type');
  const cacheControl = response.headers.get('cache-control');
  const contentLength = response.headers.get('content-length');
  const contentDisposition = response.headers.get('content-disposition');
  const xContentTypeOptions = response.headers.get('x-content-type-options');

  if (contentType) res.setHeader('Content-Type', contentType);
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  if (contentLength) res.setHeader('Content-Length', contentLength);
  if (contentDisposition) res.setHeader('Content-Disposition', contentDisposition);
  if (xContentTypeOptions) res.setHeader('X-Content-Type-Options', xContentTypeOptions);
  res.status(response.status).send(buffer);
};

const isUnsignedSessionAssetSafeRequest = (req: Request, isSafeMethod: boolean): boolean => {
  if (!isSafeMethod) {
    return false;
  }
  const requestPath = req.path || '';
  return (
    requestPath.startsWith('/session-assets/') || requestPath.startsWith('/session-live-streams/')
  );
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

const withRemoteTaskRunFocusSuppressed = (
  args: Record<string, unknown> | null
): Record<string, unknown> | null => {
  if (!args) {
    return null;
  }

  if (pickNonEmptyString(args.action)?.toLowerCase() !== 'run') {
    return args;
  }

  const executionContext = asRecord(args.executionContext);
  return {
    ...args,
    executionContext: {
      ...(executionContext ?? {}),
      suppressDesktopFocus: true,
    },
  };
};

const normalizeAgentIdForRouting = (rawAgentId: string): string => {
  const trimmed = rawAgentId.trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return trimmed;
  }
  return trimmed.slice(0, atIndex);
};

const getScopedAglitReferenceId = (req: Request): string | undefined =>
  pickNonEmptyString(req.query?.workspaceId);

const getManagedReferenceId = (value: unknown): string | undefined => {
  const record = asRecord(value);
  const managedSource = asRecord(record?.managedSource);
  return pickNonEmptyString(managedSource?.workspaceId);
};

const isScopedReferenceAccessible = (
  value: unknown,
  scopedReferenceId: string | undefined
): boolean => {
  if (!scopedReferenceId) {
    return true;
  }
  return getManagedReferenceId(value) === scopedReferenceId;
};

const hasScopedReferenceMismatch = (
  requestedReferenceId: string | undefined,
  scopedReferenceId: string | undefined
): boolean =>
  Boolean(
    requestedReferenceId &&
    scopedReferenceId &&
    requestedReferenceId.trim() !== scopedReferenceId.trim()
  );

const RECENT_PREVIEW_TEXT_LIMIT = 160;
const RECENT_PREVIEW_COMBINED_LIMIT = 280;
const TOOL_USE_FILE_PREVIEW_SCAN_LIMIT = 40;
const RECENT_CHAT_PREVIEW_DEBUG_SAMPLE_LIMIT = 24;
const RECENT_CHAT_PREVIEW_DEBUG =
  process.env.AGLIT_DEBUG_RECENT_PREVIEWS === '1' || process.env.NODE_ENV !== 'production';
const REMOTE_CHAT_SUMMARY_OVERFETCH_LIMIT = 500;

const normalizePreviewSnippet = (
  value: unknown,
  maxLength = RECENT_PREVIEW_TEXT_LIMIT
): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = stripPastedTags(value).replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
};

const combinePreviewText = (firstMessage?: string, latestMessage?: string): string | undefined => {
  if (firstMessage && latestMessage && firstMessage !== latestMessage) {
    const combined = `${firstMessage} -> ${latestMessage}`;
    return combined.length > RECENT_PREVIEW_COMBINED_LIMIT
      ? `${combined.slice(0, Math.max(1, RECENT_PREVIEW_COMBINED_LIMIT - 3)).trimEnd()}...`
      : combined;
  }
  return firstMessage ?? latestMessage;
};

const toTimestampMs = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const normalizeSanitizedChannel = (
  value: unknown
): 'local' | 'public-chat' | 'user-chat' | 'remote-mcp' | 'task' | undefined => {
  const channel = pickNonEmptyString(value);
  switch (channel) {
    case 'local':
    case 'public-chat':
    case 'user-chat':
    case 'remote-mcp':
    case 'task':
      return channel;
    default:
      return undefined;
  }
};

const isReasoningPreviewKind = (kind: unknown): boolean => {
  if (typeof kind !== 'string') {
    return false;
  }
  const normalized = kind.trim().toLowerCase();
  return (
    normalized === 'thought' ||
    normalized === 'assistant_thought' ||
    normalized === 'reason' ||
    normalized === 'reasoning' ||
    normalized === 'tool'
  );
};

type RecentPreviewCandidate = {
  text: string;
  timestamp: number;
  kind: string;
  isReasoning: boolean;
};

const pickLatestPreviewCandidate = (
  existing: RecentPreviewCandidate | null,
  candidate: RecentPreviewCandidate | null
): RecentPreviewCandidate | null => {
  if (!candidate) {
    return existing;
  }
  if (!existing) {
    return candidate;
  }
  return candidate.timestamp >= existing.timestamp ? candidate : existing;
};

type RecentConversationPreview = {
  preview?: string;
  firstMessage?: string;
  latestMessage?: string;
  latestKind?: string;
  latestIsReasoning?: boolean;
};

const buildRecentConversationPreview = (
  messages: unknown,
  toolExecutions: unknown,
  sessionContext: Record<string, unknown> | null
): RecentConversationPreview => {
  const firstUserMessageFromMessages = Array.isArray(messages)
    ? messages.find((message: unknown) => {
        const record = asRecord(message);
        if (!record || record.hidden === true) {
          return false;
        }
        return record.role === 'user' && normalizePreviewSnippet(record.content);
      })
    : null;

  const firstMessage =
    normalizePreviewSnippet(
      asRecord(firstUserMessageFromMessages)?.content,
      RECENT_PREVIEW_TEXT_LIMIT
    ) ?? normalizePreviewSnippet(sessionContext?.firstUserMessage, RECENT_PREVIEW_TEXT_LIMIT);

  let latestAssistantResponse: RecentPreviewCandidate | null = null;
  let latestAssistantThought: RecentPreviewCandidate | null = null;
  let latestAssistantFallback: RecentPreviewCandidate | null = null;

  if (Array.isArray(messages)) {
    for (const rawMessage of messages) {
      const message = asRecord(rawMessage);
      if (!message || message.hidden === true || message.role !== 'assistant') {
        continue;
      }
      const text = normalizePreviewSnippet(message.content);
      if (!text) {
        continue;
      }
      const metadata = asRecord(message.metadata);
      const messageType = pickNonEmptyString(message.messageType, metadata?.messageType);
      const timestamp = toTimestampMs(message.timestamp) ?? Number.NEGATIVE_INFINITY;
      const normalizedMessageType = messageType?.trim().toLowerCase();
      const isResponse = normalizedMessageType === 'message';
      const isThought = normalizedMessageType === 'thought';
      const candidate: RecentPreviewCandidate = {
        text,
        timestamp,
        kind: isResponse ? 'assistant_response' : isThought ? 'assistant_thought' : 'assistant',
        isReasoning: isThought,
      };
      if (isResponse) {
        latestAssistantResponse = pickLatestPreviewCandidate(latestAssistantResponse, candidate);
      } else if (isThought) {
        latestAssistantThought = pickLatestPreviewCandidate(latestAssistantThought, candidate);
      } else {
        // Legacy sessions may not persist messageType; treat latest assistant text as a response fallback.
        latestAssistantFallback = pickLatestPreviewCandidate(latestAssistantFallback, candidate);
      }
    }
  }

  if (Array.isArray(toolExecutions)) {
    for (const rawExecution of toolExecutions) {
      const execution = asRecord(rawExecution);
      if (!execution || execution.hiddenFromConversation === true) {
        continue;
      }
      const executionArgs = asRecord(execution.arguments);
      const fullToolData = asRecord(execution.fullToolData);
      const request = asRecord(fullToolData?.request);
      const requestArgs = asRecord(request?.arguments);
      const fullResponse = asRecord(fullToolData?.response);
      const result = asRecord(execution.result);
      const toolName = pickNonEmptyString(execution.toolName, request?.toolName);
      const action = pickNonEmptyString(executionArgs?.action, requestArgs?.action);
      const timestamp = toTimestampMs(execution.timestamp) ?? Number.NEGATIVE_INFINITY;

      const finalMessage = normalizePreviewSnippet(
        pickNonEmptyString(executionArgs?.finalMessage, requestArgs?.finalMessage)
      );
      const summaryMessage = normalizePreviewSnippet(
        pickNonEmptyString(executionArgs?.summary, requestArgs?.summary)
      );
      const responseContentMessage = normalizePreviewSnippet(
        pickNonEmptyString(fullResponse?.content, result?.content, execution.result)
      );
      const toolReason = normalizePreviewSnippet(
        pickNonEmptyString(
          executionArgs?.x_aglit_ai_tool_reason,
          requestArgs?.x_aglit_ai_tool_reason
        )
      );

      if (
        toolName === 'p1_system' &&
        (action === 'respond_to_user' || finalMessage || summaryMessage || responseContentMessage)
      ) {
        const text = finalMessage ?? summaryMessage ?? responseContentMessage;
        if (text) {
          latestAssistantResponse = pickLatestPreviewCandidate(latestAssistantResponse, {
            text,
            timestamp,
            kind: 'respond_to_user',
            isReasoning: false,
          });
        }
      }

      if (toolReason) {
        latestAssistantThought = pickLatestPreviewCandidate(latestAssistantThought, {
          text: toolReason,
          timestamp,
          kind: 'reason',
          isReasoning: true,
        });
      }
    }
  }

  const latestCandidate =
    latestAssistantResponse ?? latestAssistantThought ?? latestAssistantFallback;

  const preview = combinePreviewText(firstMessage, latestCandidate?.text);
  return {
    ...(preview ? { preview } : {}),
    ...(firstMessage ? { firstMessage } : {}),
    ...(latestCandidate?.text ? { latestMessage: latestCandidate.text } : {}),
    ...(latestCandidate?.kind ? { latestKind: latestCandidate.kind } : {}),
    ...(latestCandidate ? { latestIsReasoning: latestCandidate.isReasoning } : {}),
  };
};

const truncatePreviewDebugText = (value: unknown, maxLength = 96): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return undefined;
  }
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
};

type ToolUsePreviewMetadata = {
  framePath?: string;
  isRespondToUser: boolean;
  respondToUserProofExecutionId?: string;
  isTerminalTool: boolean;
};

const decodeUriComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const encodeSessionAssetPathSegment = (value: string): string =>
  encodeURIComponent(decodeUriComponentSafe(value));

const buildSessionAssetPathForRemote = (
  agentId: string,
  sessionId: string,
  pathSegments: string[],
  search = ''
): string => {
  const encodedAgent = encodeURIComponent(agentId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = pathSegments
    .filter(segment => segment.length > 0)
    .map(encodeSessionAssetPathSegment)
    .join('/');

  if (!encodedRest) {
    return '';
  }

  return `/session-assets/${encodedAgent}/${encodedSession}/${encodedRest}${search}`;
};

export const normalizePreviewFramePathForRemote = (
  rawFramePath: string | undefined,
  fallbackAgentId?: string,
  fallbackSessionId?: string
): string | undefined => {
  if (!rawFramePath || typeof rawFramePath !== 'string') {
    return undefined;
  }

  const trimmed = rawFramePath.trim();
  if (!trimmed) {
    return undefined;
  }

  const normalizedSessionAssetInput = isAnySessionAssetUri(trimmed)
    ? (() => {
        const withoutScheme = stripAnySessionAssetScheme(trimmed);
        return withoutScheme ? `/session-assets/${withoutScheme}` : trimmed;
      })()
    : trimmed;

  if (normalizedSessionAssetInput.startsWith('/session-assets/')) {
    try {
      const parsed = new URL(normalizedSessionAssetInput, 'http://aglit.local');
      const match = parsed.pathname.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
      if (match) {
        const agentId = decodeUriComponentSafe(match[1]);
        const sessionId = decodeUriComponentSafe(match[2]);
        const restOfPath = match[3];

        if (restOfPath === 'host-file') {
          const hostFilePath = parsed.searchParams.get('path')?.trim();
          if (!hostFilePath) {
            return undefined;
          }
          return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
            sessionId
          )}/host-file?path=${encodeURIComponent(hostFilePath)}`;
        }

        const search = parsed.search || '';
        const normalized = buildSessionAssetPathForRemote(
          agentId,
          sessionId,
          restOfPath.split('/'),
          search
        );
        return normalized || undefined;
      }
    } catch {
      // Fall through to the legacy path parsing below.
    }
  }

  const normalizedAbsolute = trimmed.replace(/\\/g, '/');
  const absoluteMatch = normalizedAbsolute.match(/\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
  if (absoluteMatch) {
    const agentId = decodeUriComponentSafe(absoluteMatch[1]);
    const sessionId = decodeUriComponentSafe(absoluteMatch[2]);
    const normalized = buildSessionAssetPathForRemote(
      agentId,
      sessionId,
      absoluteMatch[3].split('/')
    );
    return normalized || undefined;
  }

  if (path.isAbsolute(trimmed) && fallbackAgentId && fallbackSessionId) {
    return `/session-assets/${encodeURIComponent(fallbackAgentId)}/${encodeURIComponent(
      fallbackSessionId
    )}/host-file?path=${encodeURIComponent(trimmed)}`;
  }

  if (fallbackAgentId && fallbackSessionId && !trimmed.startsWith('/')) {
    const fallbackRest = trimmed.replace(/^\.?\/*/, '').replace(/\\/g, '/');
    const normalized = buildSessionAssetPathForRemote(
      fallbackAgentId,
      fallbackSessionId,
      fallbackRest.split('/')
    );
    return normalized || undefined;
  }

  return undefined;
};

const parseToolUsePreviewMetadata = (
  parsedToolUse: Record<string, unknown>
): ToolUsePreviewMetadata => {
  const request = asRecord(parsedToolUse.request);
  const requestArguments = asRecord(request?.arguments);
  const requestToolName = pickNonEmptyString(request?.toolName);
  const action = pickNonEmptyString(requestArguments?.action);
  const hasFinalMessage = typeof requestArguments?.finalMessage === 'string';
  const isRespondToUser =
    requestToolName === 'p1_system' && (action === 'respond_to_user' || hasFinalMessage);
  const isTerminalTool =
    requestToolName === 'p1_terminal' ||
    (typeof requestToolName === 'string' && requestToolName.startsWith('p1_terminal_'));

  const response = asRecord(parsedToolUse.response);
  const responseMeta = asRecord(response?._meta);
  const afterFrame = asRecord(responseMeta?.afterFrame);
  const latestFrame = asRecord(responseMeta?.latestFrame);
  const framePath = pickNonEmptyString(
    afterFrame?.path,
    latestFrame?.path,
    responseMeta?.latestFramePath,
    responseMeta?.framePath
  );

  const respondToUserProofExecutionId = isRespondToUser
    ? pickNonEmptyString(requestArguments?.toolExecutionId, requestArguments?.tool_execution_id)
    : undefined;

  return {
    framePath,
    isRespondToUser,
    respondToUserProofExecutionId,
    isTerminalTool,
  };
};

const resolvePreviewFramePathFromToolUse = async (
  sessionPath: string,
  agentId: string,
  sessionId: string
): Promise<string | undefined> => {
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
    .reverse();
  if (jsonEntries.length === 0) {
    return undefined;
  }

  const parseCache = new Map<string, ToolUsePreviewMetadata | null>();
  const parseToolUseFile = async (fileName: string): Promise<ToolUsePreviewMetadata | null> => {
    if (parseCache.has(fileName)) {
      return parseCache.get(fileName) ?? null;
    }

    const filePath = path.join(toolUsePath, fileName);
    try {
      const raw = await fsPromises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const metadata = parseToolUsePreviewMetadata(parsed);
      parseCache.set(fileName, metadata);
      return metadata;
    } catch {
      parseCache.set(fileName, null);
      return null;
    }
  };

  let latestFramePath: string | undefined;
  let latestRespondFramePath: string | undefined;
  let respondToUserProofExecutionId: string | undefined;
  let hasTerminalTool = false;
  for (const fileName of jsonEntries.slice(0, TOOL_USE_FILE_PREVIEW_SCAN_LIMIT)) {
    const metadata = await parseToolUseFile(fileName);
    if (!metadata) {
      continue;
    }
    if (metadata.isTerminalTool) {
      hasTerminalTool = true;
    }
    if (!latestFramePath && metadata.framePath) {
      latestFramePath = metadata.framePath;
    }
    if (!metadata.isRespondToUser) {
      continue;
    }
    if (!latestRespondFramePath && metadata.framePath) {
      latestRespondFramePath = metadata.framePath;
    }
    if (!respondToUserProofExecutionId && metadata.respondToUserProofExecutionId) {
      respondToUserProofExecutionId = metadata.respondToUserProofExecutionId;
    }
    if (latestRespondFramePath && respondToUserProofExecutionId) {
      break;
    }
  }

  if (respondToUserProofExecutionId) {
    const proofFileName = jsonEntries.find(name =>
      name.endsWith(`_${respondToUserProofExecutionId}.json`)
    );
    if (proofFileName) {
      const proofMetadata = await parseToolUseFile(proofFileName);
      if (proofMetadata?.framePath) {
        return proofMetadata.framePath;
      }
    }
  }

  if (latestRespondFramePath || latestFramePath) {
    return latestRespondFramePath ?? latestFramePath;
  }

  if (!hasTerminalTool) {
    return undefined;
  }

  return await ensureSyntheticPtyProofImage({
    sessionPath,
    agentId,
    sessionId,
  });
};

const replayPendingRemoteCameraEvents = ({
  sessions,
  safeWrite,
  serializeEvent,
  remoteCameraService,
}: {
  sessions: ActiveSessionSnapshot[];
  safeWrite: (data: string) => boolean;
  serializeEvent: (payload: any) => any;
  remoteCameraService: RemoteCameraService;
}): void => {
  const pendingStreamsBySession: Map<
    string,
    ReturnType<RemoteCameraService['listStreams']>
  > = new Map();
  try {
    for (const stream of remoteCameraService.listStreams()) {
      if (stream.status !== 'pending') {
        continue;
      }
      const sessionId = typeof stream.sessionId === 'string' ? stream.sessionId.trim() : '';
      if (!sessionId) {
        continue;
      }
      const existing = pendingStreamsBySession.get(sessionId) ?? [];
      existing.push(stream);
      pendingStreamsBySession.set(sessionId, existing);
    }
  } catch (error) {
    console.warn(
      '⚠️ [UserChat] Failed to list pending remote camera streams during active stream replay:',
      error
    );
    return;
  }

  for (const session of sessions) {
    const sessionId =
      typeof session.sessionId === 'string' && session.sessionId.trim().length > 0
        ? session.sessionId.trim()
        : null;
    if (!sessionId) {
      continue;
    }
    const pendingStreams = pendingStreamsBySession.get(sessionId);
    if (!pendingStreams || pendingStreams.length === 0) {
      continue;
    }

    for (const stream of pendingStreams) {
      const payload = serializeEvent({
        type: 'session_event',
        sessionId,
        agentId: session.agentId,
        event: {
          type: 'remote_camera_request',
          data: {
            streamId: stream.streamId,
            fps: stream.fps,
            width: stream.width,
            height: stream.height,
            label: stream.label,
            facingMode: stream.facingMode,
          },
        },
      });
      safeWrite(`data: ${JSON.stringify(payload)}\n\n`);
    }
  }
};

const proxyDesktopSessionRequest = async (
  req: RemoteAccessRequest,
  res: Response,
  targetPath: string
): Promise<void> => {
  try {
    const targetUrl = `${getMainServerUrl()}${targetPath}`;
    const method = req.method?.toUpperCase() ?? 'GET';
    const bodyAllowed = !['GET', 'HEAD'].includes(method);
    const body = bodyAllowed ? JSON.stringify(req.body ?? {}) : undefined;

    const response = await fetch(targetUrl, {
      method,
      headers: bodyAllowed ? { 'Content-Type': 'application/json' } : undefined,
      body,
    });

    const contentType = response.headers.get('content-type') ?? '';
    let data: any;
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => ({}));
    } else {
      const text = await response.text().catch(() => '');
      data = { error: text || 'Unexpected response format' };
    }

    if (!response.ok) {
      console.error(
        `❌ [UserChat] Desktop session proxy failed: ${response.status} ${response.statusText}`,
        data
      );
      res.status(response.status).json(data);
      return;
    }

    res.json(data);
  } catch (error) {
    console.error('❌ [UserChat] Failed to proxy desktop session request:', error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to proxy desktop session request',
    });
  }
};

const ensureExposedHeaders = (res: Response, headers: string[]): void => {
  const existing = res.getHeader('Access-Control-Expose-Headers');
  const current =
    typeof existing === 'string'
      ? existing
          .split(',')
          .map(entry => entry.trim())
          .filter(Boolean)
      : [];
  const normalized = new Set(current.map(value => value.toLowerCase()));
  let updated = false;
  for (const header of headers) {
    const trimmed = header.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!normalized.has(key)) {
      normalized.add(key);
      current.push(trimmed);
      updated = true;
    }
  }
  if (updated) {
    res.setHeader('Access-Control-Expose-Headers', current.join(', '));
  }
};

const isTruthyQueryValue = (value: unknown): boolean => {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }

  if (Array.isArray(value)) {
    return value.some(entry => isTruthyQueryValue(entry));
  }

  return false;
};

const shouldForceChallengeReset = (req: RemoteAccessRequest): boolean => {
  // Check header first (sent by AnywhereAccessSetupDialog)
  const headerValue = getHeaderValue(req, 'x-aglit-force-challenge-reset');
  if (headerValue && isTruthyQueryValue(headerValue)) {
    return true;
  }

  // Then check query parameter (legacy support)
  const query = req.query as Record<string, unknown> | undefined;
  if (!query) {
    return false;
  }
  return isTruthyQueryValue(query['resetChallenge']);
};

const sanitizeHeaderValue = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }

  return null;
};

const getHeaderValue = (req: RemoteAccessRequest, name: string): string | null => {
  const raw = req.headers?.[name];
  return sanitizeHeaderValue(raw);
};

const getClientInstanceId = (req: RemoteAccessRequest): string | null => {
  const header = getHeaderValue(req, HEADER_CLIENT_INSTANCE);
  if (header) {
    return header;
  }
  const queryValue =
    typeof req.query?.clientInstanceId === 'string' ? req.query.clientInstanceId.trim() : '';
  return queryValue.length > 0 ? queryValue : null;
};

const getDeviceLabel = (req: RemoteAccessRequest): string | null =>
  getHeaderValue(req, HEADER_DEVICE_LABEL);

interface SignatureInfo {
  nonce: string | null;
  signature: string | null;
  timestamp: string | null;
  source: 'header' | 'query' | null;
}

const wrapResponseEncryption = (
  res: Response,
  encryptionKey: Buffer,
  sessionService: RemoteSessionService
): void => {
  if ((res as any)[RESPONSE_ENCRYPTION_FLAG]) {
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    if (sessionService.isEncryptedEnvelope(body)) {
      res.setHeader(ENCRYPTED_RESPONSE_HEADER, '1');
      ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
      return originalJson(body);
    }
    const encrypted = sessionService.encryptPayloadWithKey(encryptionKey, body);
    res.setHeader(ENCRYPTED_RESPONSE_HEADER, '1');
    ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
    return originalJson(encrypted);
  };

  (res as any)[RESPONSE_ENCRYPTION_FLAG] = true;
};

const decryptRequestBodyIfNeeded = (
  req: RemoteAccessRequest,
  res: Response,
  encryptionKey: Buffer,
  sessionService: RemoteSessionService
): boolean => {
  const payload = req.body as EncryptedPayloadEnvelope | undefined;
  if (!sessionService.isEncryptedEnvelope(payload)) {
    return true;
  }

  try {
    const decrypted = sessionService.decryptPayloadWithKey(encryptionKey, payload);
    req.body = decrypted;
    return true;
  } catch (error) {
    console.error('❌ [UserChat] Failed to decrypt request payload:', error);
    res.status(400).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: 'invalid_signature',
      message: 'Encrypted payload could not be decrypted.',
    });
    return false;
  }
};

const userChatCryptoMiddleware: RequestHandler = (req, res, next) => {
  const remoteReq = req as RemoteAccessRequest;
  const response = res as Response;
  const encryptionKey = remoteReq.encryptionKey ?? null;

  if (!encryptionKey) {
    return next();
  }

  const method = req.method.toUpperCase();
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const remoteSessionService = container.resolve(RemoteSessionService);

  wrapResponseEncryption(response, encryptionKey, remoteSessionService);

  if (!isSafeMethod) {
    const payload = remoteReq.body as EncryptedPayloadEnvelope | undefined;
    if (!remoteSessionService.isEncryptedEnvelope(payload)) {
      return response.status(400).json({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'encryption_required' as RemoteSessionFailureReason,
        message: 'End-to-end encrypted payload is required for this request.',
      });
    }
  }

  const decrypted = decryptRequestBodyIfNeeded(
    remoteReq,
    response,
    encryptionKey,
    remoteSessionService
  );
  if (!decrypted) {
    return;
  }

  return next();
};

/**
 * Extract signature info from either headers or URL query params.
 * Headers are used for fetch() requests, query params for browser-initiated requests (img, video).
 *
 * Header-based: signs the request body
 * Query-based: signs the URL path
 */
const getSignatureInfo = (req: RemoteAccessRequest): SignatureInfo => {
  // First check headers (for fetch requests)
  const headerNonce = getHeaderValue(req, HEADER_REQUEST_NONCE);
  const headerSig = getHeaderValue(req, HEADER_REQUEST_SIGNATURE);

  if (headerNonce && headerSig) {
    return {
      nonce: headerNonce,
      signature: headerSig,
      timestamp: null,
      source: 'header',
    };
  }

  // Then check query params (for browser-initiated requests like <img>, <video>)
  const queryNonce = typeof req.query?._nonce === 'string' ? req.query._nonce : null;
  const querySig = typeof req.query?._sig === 'string' ? req.query._sig : null;
  const queryTs = typeof req.query?._ts === 'string' ? req.query._ts : null;

  if (queryNonce && querySig && queryTs) {
    return {
      nonce: queryNonce,
      signature: querySig,
      timestamp: queryTs,
      source: 'query',
    };
  }

  return {
    nonce: null,
    signature: null,
    timestamp: null,
    source: null,
  };
};

const getSessionTokenDetails = (
  req: RemoteAccessRequest
): { token: string | null; source: 'header' | 'cookie' | null } => {
  const headerToken = getHeaderValue(req, HEADER_REMOTE_SESSION);
  if (headerToken) {
    console.log(`🍪 [GetCookie] Using ${HEADER_REMOTE_SESSION} header`, {
      path: req.path,
      tokenPrefix: headerToken.slice(0, 8),
    });
    return { token: headerToken, source: 'header' };
  }

  const cookies = (req as any)?.cookies;
  const cookieNames = cookies ? Object.keys(cookies) : [];
  const cookieToken =
    typeof cookies?.[REMOTE_SESSION_COOKIE] === 'string'
      ? (cookies[REMOTE_SESSION_COOKIE] as string).trim()
      : null;

  console.log(`🍪 [GetCookie] Checking for ${REMOTE_SESSION_COOKIE}:`, {
    path: req.path,
    hasCookieParser: !!cookies,
    cookieNames,
    hasSessionCookie: !!cookieToken,
    tokenPrefix: cookieToken?.slice(0, 8) ?? null,
  });

  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }

  return { token: null, source: null };
};

const CLIENT_IP_HEADERS = [
  'x-aglit-remote-ip',
  'cf-connecting-ip',
  'true-client-ip',
  'x-real-ip',
  'x-forwarded-for',
];

const getClientIpAddress = (req: Request): string | undefined => {
  for (const header of CLIENT_IP_HEADERS) {
    const raw = req.headers?.[header];
    const value = sanitizeHeaderValue(raw as any);
    if (value) {
      const [first] = value.split(',');
      const trimmed = first?.trim();
      if (trimmed) {
        return trimmed;
      }
    }
  }

  if (typeof req.ip === 'string' && req.ip.trim().length > 0) {
    return req.ip.trim();
  }

  const socketAddress = req.socket?.remoteAddress;
  if (typeof socketAddress === 'string' && socketAddress.trim().length > 0) {
    return socketAddress.trim();
  }

  return undefined;
};

interface RemoteSessionValidationResult {
  session: RemoteClientSession | null;
  reason?: string;
  token?: string | null;
  source: 'header' | 'cookie' | 'device' | null;
}

interface RemoteSessionAuthChallenge {
  challengeId: string;
  deviceLabel: string;
  userAgentSummary: string | null;
  createdAt: string;
  expiresAt: string;
}

const buildChallengePayload = (
  challenge: RemoteTwoFactorChallenge | null | undefined
): RemoteSessionAuthChallenge | null => {
  if (!challenge) {
    return null;
  }

  return {
    challengeId: challenge.challengeId,
    deviceLabel: challenge.deviceLabel,
    userAgentSummary: challenge.userAgentSummary ?? null,
    createdAt: challenge.createdAt,
    expiresAt: challenge.expiresAt,
  };
};

const validateSessionForRequest = async (
  req: RemoteAccessRequest,
  remoteSessionService: RemoteSessionService
): Promise<RemoteSessionValidationResult> => {
  const remoteUserEmail = req.remoteUser?.email;
  const { token, source } = getSessionTokenDetails(req);
  const clientIp = getClientIpAddress(req as Request);
  const userAgent = req.get('user-agent') ?? undefined;
  const clientInstanceId = getClientInstanceId(req);

  if (!remoteUserEmail) {
    console.log(`🔐 [2FA] validateSessionForRequest: missing remote user email`, {
      hasEmail: false,
      hasToken: !!token,
      tokenSource: source,
    });
    return {
      session: null,
      reason: 'missing_session',
      token: null,
      source,
    };
  }

  let tokenResult: {
    session: RemoteClientSession | null;
    reason?: RemoteSessionFailureReason;
  } | null = null;

  if (token) {
    tokenResult = await remoteSessionService.validateSessionToken({
      userEmail: remoteUserEmail,
      sessionToken: token,
      userAgent,
      ipAddress: clientIp,
    });

    if (tokenResult.session) {
      return {
        session: tokenResult.session,
        reason: tokenResult.reason,
        token,
        source,
      };
    }
  }

  const deviceResult = await remoteSessionService.findActiveSessionForDevice({
    userEmail: remoteUserEmail,
    userAgent,
    clientInstanceId,
    ipAddress: clientIp,
  });

  if (deviceResult.session) {
    if (tokenResult?.reason) {
      console.log(`🔐 [2FA] validateSessionForRequest: fallback to device session`, {
        reason: tokenResult.reason,
        tokenSource: source,
        tokenPrefix: token ? token.slice(0, 8) : null,
      });
    }

    return {
      session: deviceResult.session,
      reason: tokenResult?.reason ?? deviceResult.reason,
      token: null,
      source: 'device',
    };
  }

  const signatureInfo = getSignatureInfo(req);
  if (signatureInfo.signature && signatureInfo.nonce && signatureInfo.source) {
    let signatureResult;
    if (signatureInfo.source === 'header') {
      signatureResult = await remoteSessionService.findSessionBySignature({
        userEmail: remoteUserEmail,
        nonce: signatureInfo.nonce,
        signature: signatureInfo.signature,
        source: 'header',
        body: req.body ?? {},
        userAgent,
        ipAddress: clientIp,
      });
    } else {
      if (!signatureInfo.timestamp) {
        return {
          session: null,
          reason: 'invalid_timestamp',
          token: null,
          source: null,
        };
      }
      const originalPath = req.originalUrl.split('?')[0];
      signatureResult = await remoteSessionService.findSessionBySignature({
        userEmail: remoteUserEmail,
        nonce: signatureInfo.nonce,
        signature: signatureInfo.signature,
        source: 'query',
        path: originalPath,
        timestamp: signatureInfo.timestamp,
        userAgent,
        ipAddress: clientIp,
      });
    }

    console.log(`🔐 [2FA] validateSessionForRequest: signature lookup`, {
      hasSession: Boolean(signatureResult.session),
      reason: signatureResult.reason ?? null,
      source: signatureInfo.source,
      path: signatureInfo.source === 'query' ? req.originalUrl.split('?')[0] : req.path,
    });

    if (signatureResult.session) {
      return {
        session: signatureResult.session,
        reason: signatureResult.reason,
        token: null,
        source: 'device',
      };
    }

    if (signatureResult.reason) {
      return {
        session: null,
        reason: signatureResult.reason,
        token: null,
        source: null,
      };
    }
  }

  if (!token) {
    console.log(`🔐 [2FA] validateSessionForRequest: missing credentials`, {
      hasEmail: !!remoteUserEmail,
      hasToken: false,
      tokenSource: source,
    });
    return {
      session: null,
      reason: 'missing_session',
      token: null,
      source,
    };
  }

  console.log(`🔐 [2FA] validateSessionForRequest: session validation failed`, {
    reason: tokenResult?.reason,
    tokenSource: source,
    tokenPrefix: token.slice(0, 8),
  });

  return {
    session: null,
    reason: tokenResult?.reason ?? 'invalid_session',
    token: null,
    source,
  };
};

const resolveTwoFactorRequirement = async (): Promise<boolean> => {
  const systemSettingsService = container.resolve(SystemSettingsService);
  return systemSettingsService.isAnywhereAccessTwoFactorRequired();
};

export const requireTwoFactorSession: RequestHandler = async (req, res, next) => {
  try {
    const remoteReq = req as RemoteAccessRequest;
    const response = res as Response;
    const method = req.method.toUpperCase();
    const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

    const twoFactorRequired = await resolveTwoFactorRequirement();
    if (!twoFactorRequired) {
      return next();
    }

    if (!remoteReq.remoteUser?.email) {
      console.log(`🔐 [2FA] Rejecting request - no remoteUser email (path=${req.path})`);
      return response.status(401).json({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'challenge_required',
      });
    }

    const remoteSessionService = container.resolve(RemoteSessionService);
    const { session, reason, token, source } = await validateSessionForRequest(
      remoteReq,
      remoteSessionService
    );

    if (session) {
      remoteReq.remoteSession = session;

      if (source === 'header' && token) {
        const host = remoteReq.get('Host') ?? undefined;
        RemoteAccessChatPageService.setRemoteSessionCookie(response, token, host);
      }

      // Verify request signature for ALL requests and require signing keys when 2FA is enabled.
      const isAuthValidationRequest =
        req.path === AUTH_ROUTE && (method === 'GET' || method === 'POST');
      if (isAuthValidationRequest) {
        // Bootstrap 2FA should remain plaintext (no signing/encryption required).
        return next();
      }

      if (isUnsignedSessionAssetSafeRequest(req, isSafeMethod)) {
        return next();
      }

      const hasSigningKey = await remoteSessionService.sessionHasSigningKey(session.sessionId);
      if (!hasSigningKey) {
        console.warn(
          `⚠️ [UserChat] Missing signing key for request (session=${session.sessionId}, method=${method}, path=${req.originalUrl.split('?')[0]})`
        );
        return response.status(401).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'signing_key_missing' as RemoteSessionFailureReason,
          message: 'Request signing key is required for this session.',
        });
      }

      const sigInfo = getSignatureInfo(remoteReq);

      if (!sigInfo.nonce || !sigInfo.signature || !sigInfo.source) {
        return response.status(401).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'signature_required' as RemoteSessionFailureReason,
        });
      }

      let verificationResult;

      if (sigInfo.source === 'header') {
        // Header-based signature: verify against request body
        verificationResult = await remoteSessionService.verifyRequestSignature(
          session.sessionId,
          req.body,
          sigInfo.nonce,
          sigInfo.signature
        );
      } else {
        // Query-based signature: verify against URL path
        // Used for browser-initiated requests (img, video) that can't add headers
        // IMPORTANT: Use originalUrl to get the full path the client signed,
        // not req.path which has the router mount prefix stripped
        const originalPath = req.originalUrl.split('?')[0];
        verificationResult = await remoteSessionService.verifyUrlSignature(
          session.sessionId,
          originalPath,
          sigInfo.nonce,
          sigInfo.timestamp!,
          sigInfo.signature
        );
      }

      if (!verificationResult.valid) {
        const logPath = sigInfo.source === 'query' ? req.originalUrl.split('?')[0] : req.path;
        console.warn(
          `⚠️ [UserChat] Invalid signature for request (session=${session.sessionId}, method=${method}, path=${logPath}, source=${sigInfo.source}, reason=${verificationResult.reason})`
        );

        // For nonce replay or signature issues, don't require full 2FA - just ask client to retry
        // Only require 2FA for session-level issues (invalid_session, no_signing_key)
        const requiresFullReauth =
          verificationResult.reason === 'invalid_session' ||
          verificationResult.reason === 'no_signing_key';

        return response.status(401).json({
          authenticated: !requiresFullReauth, // Session is still valid if it's just a nonce/signature issue
          requiresTwoFactor: requiresFullReauth,
          reason: verificationResult.reason ?? 'invalid_signature',
          retryable: !requiresFullReauth, // Tell client to retry with fresh nonce
        });
      }

      try {
        const encryptionContext = await remoteSessionService.getEncryptionContext(
          session.sessionId
        );
        const serverPublicKey = await remoteSessionService.getServerEncryptionPublicKey(
          session.sessionId
        );
        if (serverPublicKey) {
          response.setHeader(HEADER_SERVER_ENCRYPTION_KEY, serverPublicKey);
          ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY, 'X-Aglit-Encrypted']);
        }
        remoteReq.encryptionKey = encryptionContext.key;
        remoteReq.encryptionKeyAlgorithm = encryptionContext.algorithm;
        wrapResponseEncryption(response, encryptionContext.key, remoteSessionService);
        if (!isSafeMethod) {
          const payload = remoteReq.body as EncryptedPayloadEnvelope | undefined;
          if (!remoteSessionService.isEncryptedEnvelope(payload)) {
            console.warn(
              `⚠️ [UserChat] Unencrypted request payload rejected (session=${session.sessionId}, method=${method}, path=${req.originalUrl.split('?')[0]})`
            );
            return response.status(400).json({
              authenticated: false,
              requiresTwoFactor: true,
              reason: 'encryption_required' as RemoteSessionFailureReason,
              message: 'End-to-end encrypted payload is required for this request.',
            });
          }
        }
        const decrypted = decryptRequestBodyIfNeeded(
          remoteReq,
          response,
          encryptionContext.key,
          remoteSessionService
        );
        if (!decrypted) {
          return;
        }
      } catch (error) {
        let rotatedKey: string | null = null;
        try {
          const repair = await remoteSessionService.repairEncryptionKeys(session.sessionId);
          if (repair.repaired && repair.serverPublicKey) {
            rotatedKey = repair.serverPublicKey;
            response.setHeader(HEADER_SERVER_ENCRYPTION_KEY, repair.serverPublicKey);
            ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY]);
          }
        } catch (repairError) {
          console.error('❌ [UserChat] Failed to repair encryption keys:', repairError);
        }
        console.error('❌ [UserChat] Missing encryption keys for session:', error);
        return response.status(401).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'no_encryption_key',
          serverEncryptionPublicKey: rotatedKey ?? undefined,
          sessionId: session.sessionId,
        });
      }

      return next();
    }

    // Allow GET /chats/auth through even without a session so the handler can generate a challenge
    const isAuthValidationRequest = req.path === AUTH_ROUTE && method === 'GET';
    if (isAuthValidationRequest) {
      return next();
    }

    return response.status(401).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: reason ?? 'challenge_required',
    });
  } catch (error) {
    console.error('❌ [UserChat] Two-factor session validation failed:', error);
    return (res as Response).status(500).json({
      authenticated: false,
      requiresTwoFactor: true,
      reason: 'internal_error',
    });
  }
};

export interface RemoteAccessUserChatRouters {
  staticRouter: Router;
  apiRouter: Router;
}

export function createRemoteAccessUserChatRouters(): RemoteAccessUserChatRouters {
  const staticRouter = Router();
  const apiRouter = Router();
  const desktopAppProfileService = container.resolve(DesktopAppProfileService);
  // NOTE: browserProfileService and terminalProfileService removed - use tools API instead

  const withMetrics =
    (
      _label: string,
      handler: (req: RemoteAccessRequest, res: Response) => void | Promise<void | Response>
    ) =>
    async (req: RemoteAccessRequest, res: Response) => {
      await handler(req, res);
    };

  const getScopedAgentIds = async (scopedReferenceId: string): Promise<Set<string>> => {
    const agentManagementService =
      container.resolve<AgentManagementService>('AgentManagementService');
    const agents = await agentManagementService.getAllAgents();
    return new Set(
      agents
        .filter(agent => isScopedReferenceAccessible(agent, scopedReferenceId))
        .map(agent => agent.id)
        .filter((agentId): agentId is string => typeof agentId === 'string' && agentId.length > 0)
    );
  };

  const activeSessionsStreamSubscribers = new Set<
    (sessions: ActiveSessionSnapshot[], reason: ActiveSessionsChangeReason) => void
  >();

  const broadcastActiveSessions = (reason: ActiveSessionsChangeReason = 'session-refresh') => {
    const sessions = getActiveProviderInvocations();
    const staleSubscribers: Array<
      (sessions: ActiveSessionSnapshot[], reason: ActiveSessionsChangeReason) => void
    > = [];
    for (const subscriber of activeSessionsStreamSubscribers) {
      try {
        subscriber(sessions, reason);
      } catch (error) {
        console.warn('⚠️ [UserChat] Failed to deliver active sessions update:', error);
        staleSubscribers.push(subscriber);
      }
    }
    for (const staleSubscriber of staleSubscribers) {
      activeSessionsStreamSubscribers.delete(staleSubscriber);
    }
  };

  setActiveSessionsChangeCallback(broadcastActiveSessions);

  // Expose desktop app profiles for remote access (read-only)
  apiRouter.get(
    '/desktop-app-profiles',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /desktop-app-profiles', async (_req, res) => {
      try {
        const profiles = await desktopAppProfileService.listProfiles();
        return res.json({ profiles });
      } catch (error) {
        console.error('❌ [UserChat] Failed to list desktop app profiles:', error);
        return res.status(500).json({ error: 'Failed to list desktop app profiles' });
      }
    })
  );

  // NOTE: Terminal and browser profile routes have been migrated to the tools API:
  // - p1_system_list_terminal_profiles, p1_system_get_terminal_profile
  // - p1_system_list_browser_profiles, p1_system_get_browser_profile
  // Use systemTools.listTerminalProfiles(), systemTools.listBrowserProfiles(), etc.

  apiRouter.get(
    '/desktop-app-profiles/:profileId',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /desktop-app-profiles/:profileId', async (req, res) => {
      try {
        const profileId = req.params?.profileId;
        if (typeof profileId !== 'string' || profileId.trim().length === 0) {
          return res.status(400).json({ error: 'profileId is required' });
        }
        const profile = await desktopAppProfileService.getProfile(profileId.trim());
        if (!profile) {
          return res.status(404).json({ error: 'Desktop app profile not found' });
        }
        return res.json({ profile });
      } catch (error) {
        console.error('❌ [UserChat] Failed to fetch desktop app profile:', error);
        return res.status(500).json({ error: 'Failed to get desktop app profile' });
      }
    })
  );

  // ============================================================================
  // Desktop Session Endpoints
  // ============================================================================
  apiRouter.get(
    '/desktop-sessions/running-applications',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /desktop-sessions/running-applications', async (req, res) => {
      await proxyDesktopSessionRequest(req, res, '/desktop-sessions/running-applications');
    })
  );

  apiRouter.post(
    '/desktop-sessions/capture-window',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('POST /desktop-sessions/capture-window', async (req, res) => {
      await proxyDesktopSessionRequest(req, res, '/desktop-sessions/capture-window');
    })
  );

  apiRouter.post(
    AUTH_ROUTE,
    userChatSecurity,
    withMetrics('POST /chats/auth', async (req, res) => {
      const remoteReq = req as RemoteAccessRequest;
      const response = res as Response;

      try {
        if (!remoteReq.remoteUser?.email) {
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_required',
          });
        }

        const body = (req.body ?? {}) as {
          challengeId?: string;
          code?: string;
          deviceLabel?: string;
          clientInstanceId?: string;
          /** Base64-encoded Ed25519 public key (SPKI DER format) for request signing */
          signingPublicKey?: string;
          /** Signing key algorithm (Ed25519 or RSA-SHA256) */
          signingKeyAlgorithm?: SigningKeyAlgorithm;
          /** Base64-encoded public key for encryption (ECDH P-256 SPKI DER format) */
          encryptionPublicKey?: string;
        };

        const twoFactorRequired = await resolveTwoFactorRequirement();
        const rawChallengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const rawCode = typeof body.code === 'string' ? body.code.trim() : '';
        const rawEncryptionPublicKey =
          typeof body.encryptionPublicKey === 'string' ? body.encryptionPublicKey.trim() : '';
        if (!rawEncryptionPublicKey) {
          return response.status(400).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'encryption_key_missing',
            message: 'encryptionPublicKey is required',
          });
        }

        const remoteSessionService = container.resolve(RemoteSessionService);
        const clientIp = getClientIpAddress(req as Request);

        // Extract and validate signing public key if provided
        const rawSigningPublicKey =
          typeof body.signingPublicKey === 'string' ? body.signingPublicKey.trim() : undefined;
        const rawSigningKeyAlgorithm =
          typeof body.signingKeyAlgorithm === 'string' ? body.signingKeyAlgorithm.trim() : '';
        let signingKeyAlgorithm: SigningKeyAlgorithm | undefined;
        if (rawSigningPublicKey) {
          if (rawSigningKeyAlgorithm === 'RSA-SHA256' || rawSigningKeyAlgorithm === 'Ed25519') {
            signingKeyAlgorithm = rawSigningKeyAlgorithm;
          } else if (rawSigningKeyAlgorithm) {
            return response.status(400).json({
              authenticated: false,
              requiresTwoFactor: true,
              reason: 'invalid_signing_algorithm',
              message: 'signingKeyAlgorithm must be Ed25519 or RSA-SHA256',
            });
          } else {
            signingKeyAlgorithm = 'Ed25519';
          }
        }

        if (!rawChallengeId && !rawCode) {
          if (twoFactorRequired) {
            return response.status(401).json({
              authenticated: false,
              requiresTwoFactor: true,
              reason: 'challenge_required',
              message: 'Verification code required for this computer.',
            });
          }

          const clientInstanceId =
            typeof body.clientInstanceId === 'string' && body.clientInstanceId.trim().length > 0
              ? body.clientInstanceId.trim()
              : getClientInstanceId(remoteReq);
          const fingerprint = remoteSessionService.computeDeviceFingerprint(
            remoteReq.remoteUser.email,
            req.get('user-agent') ?? undefined,
            clientInstanceId
          );
          const verification = await remoteSessionService.createSessionForAuthenticatedDevice({
            userEmail: remoteReq.remoteUser.email,
            deviceFingerprint: fingerprint,
            deviceLabel: body.deviceLabel ?? getDeviceLabel(remoteReq),
            userAgent: req.get('user-agent') ?? undefined,
            ipAddress: clientIp,
            signingPublicKey: rawSigningPublicKey,
            signingKeyAlgorithm: rawSigningPublicKey ? signingKeyAlgorithm : undefined,
            encryptionPublicKey: rawEncryptionPublicKey,
            encryptionKeyAlgorithm: 'ECDH-P256',
          });

          if (verification.success && verification.sessionToken && verification.session) {
            const host = req.get('Host') ?? undefined;
            RemoteAccessChatPageService.setRemoteSessionCookie(
              response,
              verification.sessionToken,
              host
            );
            if (verification.session.encryptionServerPublicKey) {
              response.setHeader(
                HEADER_SERVER_ENCRYPTION_KEY,
                verification.session.encryptionServerPublicKey
              );
              ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY, 'X-Aglit-Encrypted']);
            }

            return response.json({
              authenticated: true,
              requiresTwoFactor: false,
              sessionId: verification.session.sessionId,
              sessionToken: verification.sessionToken,
              challenge: null,
              signingKeyRegistered: Boolean(verification.session.signingPublicKey),
              encryptionKeyRegistered: Boolean(verification.session.encryptionPublicKey),
              serverEncryptionPublicKey: verification.session.encryptionServerPublicKey,
            });
          }

          return response.status(400).json({
            authenticated: false,
            requiresTwoFactor: false,
            reason: verification.reason ?? 'session_bootstrap_failed',
            message: verification.message ?? 'Unable to bootstrap encryption keys.',
          });
        }

        if (!rawChallengeId) {
          return response.status(400).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_not_found',
            message: 'challengeId is required',
          });
        }

        if (!rawCode) {
          return response.status(400).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'invalid_code',
            message: 'A 6-digit two-factor code is required.',
          });
        }

        const verification = await remoteSessionService.verifyChallenge({
          challengeId: rawChallengeId,
          code: rawCode,
          userEmail: remoteReq.remoteUser.email,
          userAgent: req.get('user-agent') ?? undefined,
          ipAddress: clientIp,
          signingPublicKey: rawSigningPublicKey,
          signingKeyAlgorithm: rawSigningPublicKey ? signingKeyAlgorithm : undefined,
          encryptionPublicKey: rawEncryptionPublicKey,
          encryptionKeyAlgorithm: 'ECDH-P256',
        });

        if (verification.success && verification.sessionToken && verification.session) {
          const host = req.get('Host') ?? undefined;
          RemoteAccessChatPageService.setRemoteSessionCookie(
            response,
            verification.sessionToken,
            host
          );
          if (verification.session.encryptionServerPublicKey) {
            response.setHeader(
              HEADER_SERVER_ENCRYPTION_KEY,
              verification.session.encryptionServerPublicKey
            );
            ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY, 'X-Aglit-Encrypted']);
          }

          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: verification.session.sessionId,
            sessionToken: verification.sessionToken,
            challenge: null,
            // Indicate if request signing is active for this session
            signingKeyRegistered: Boolean(verification.session.signingPublicKey),
            encryptionKeyRegistered: Boolean(verification.session.encryptionPublicKey),
            serverEncryptionPublicKey: verification.session.encryptionServerPublicKey,
          });
        }

        let pendingChallenge: RemoteTwoFactorChallenge | null = null;
        const clientInstanceId =
          typeof body.clientInstanceId === 'string' && body.clientInstanceId.trim().length > 0
            ? body.clientInstanceId.trim()
            : getClientInstanceId(remoteReq);

        if (
          verification.reason === 'challenge_not_found' ||
          verification.reason === 'challenge_expired' ||
          verification.reason === 'challenge_revoked'
        ) {
          const fingerprint = remoteSessionService.computeDeviceFingerprint(
            remoteReq.remoteUser.email,
            req.get('user-agent') ?? undefined,
            clientInstanceId
          );

          pendingChallenge = await remoteSessionService.ensurePendingChallenge(
            {
              userEmail: remoteReq.remoteUser.email,
              deviceFingerprint: fingerprint,
              deviceLabel: body.deviceLabel ?? getDeviceLabel(remoteReq),
              userAgent: req.get('user-agent') ?? undefined,
              ipAddress: clientIp,
            },
            { reset: verification.reason !== 'challenge_not_found' }
          );
        } else {
          const activeChallenges = await remoteSessionService.getPendingChallengesForUser(
            remoteReq.remoteUser.email,
            false
          );
          pendingChallenge =
            activeChallenges.find(challenge => challenge.challengeId === rawChallengeId) ??
            activeChallenges[0] ??
            null;
        }

        return response.json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: verification.reason ?? 'invalid_code',
          message: verification.message,
          challenge: buildChallengePayload(pendingChallenge),
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to verify two-factor code:', error);
        return response.status(500).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'internal_error',
        });
      }
    })
  );

  apiRouter.get(
    AUTH_ROUTE,
    userChatSecurity,
    withMetrics('GET /chats/auth', async (req, res) => {
      const remoteReq = req as RemoteAccessRequest;
      const response = res as Response;

      try {
        if (!remoteReq.remoteUser?.email) {
          return response.status(401).json({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_required',
          });
        }

        const twoFactorRequired = await resolveTwoFactorRequirement();
        if (!twoFactorRequired) {
          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: null,
            challenge: null,
          });
        }

        const remoteSessionService = container.resolve(RemoteSessionService);
        const { session, reason, token, source } = await validateSessionForRequest(
          remoteReq,
          remoteSessionService
        );

        // Check if client explicitly requested a challenge reset (client lost keys)
        const forceChallengeReset = shouldForceChallengeReset(remoteReq);
        const forceResetHeader = getHeaderValue(remoteReq, 'x-aglit-force-challenge-reset');

        console.log(`🔐 [2FA] GET /chats/auth validation:`, {
          hasSession: !!session,
          sessionId: session?.sessionId?.slice(0, 8) ?? null,
          reason,
          tokenSource: source,
          hasToken: !!token,
          userEmail: remoteReq.remoteUser.email,
          forceChallengeReset,
          forceResetHeader,
        });

        if (session && !forceChallengeReset) {
          remoteReq.remoteSession = session;
          const hasSigningKey = await remoteSessionService.sessionHasSigningKey(session.sessionId);
          let hasEncryptionKey = true;
          if (!hasSigningKey) {
            hasEncryptionKey = false;
          } else {
            try {
              await remoteSessionService.getEncryptionContext(session.sessionId);
            } catch {
              hasEncryptionKey = false;
            }
          }

          if (!hasSigningKey || !hasEncryptionKey) {
            const clientInstanceId = getClientInstanceId(remoteReq);
            const fingerprint = remoteSessionService.computeDeviceFingerprint(
              remoteReq.remoteUser.email,
              req.get('user-agent') ?? undefined,
              clientInstanceId
            );
            const clientIp = getClientIpAddress(req as Request);
            const pendingChallenge = await remoteSessionService.ensurePendingChallenge(
              {
                userEmail: remoteReq.remoteUser.email,
                deviceFingerprint: fingerprint,
                deviceLabel: getDeviceLabel(remoteReq),
                userAgent: req.get('user-agent') ?? undefined,
                ipAddress: clientIp,
              },
              { reset: true }
            );

            return response.json({
              authenticated: false,
              requiresTwoFactor: true,
              reason: hasSigningKey ? 'no_encryption_key' : 'signing_key_missing',
              sessionId: null,
              challenge: buildChallengePayload(pendingChallenge),
            });
          }

          const serverPublicKey = await remoteSessionService.getServerEncryptionPublicKey(
            session.sessionId
          );

          if (serverPublicKey) {
            response.setHeader(HEADER_SERVER_ENCRYPTION_KEY, serverPublicKey);
            ensureExposedHeaders(response, [HEADER_SERVER_ENCRYPTION_KEY]);
          }

          if (source === 'header' && token) {
            const host = req.get('Host') ?? undefined;
            RemoteAccessChatPageService.setRemoteSessionCookie(response, token, host);
          }

          // When session was found by device fingerprint or signature (not token),
          // rotate the token so the client can store a fresh one for future requests.
          let responseToken = token ?? null;
          if (!responseToken) {
            const freshToken = await remoteSessionService.rotateSessionToken(session.sessionId);
            if (freshToken) {
              responseToken = freshToken;
              console.log(
                `🔐 [2FA] GET /chats/auth: rotated token for session ${session.sessionId.slice(0, 8)} (found by ${source})`
              );
            }
          }

          console.log(
            `🔐 [2FA] GET /chats/auth: authenticated=true, sessionId=${session.sessionId.slice(0, 8)}`
          );
          return response.json({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: session.sessionId,
            sessionToken: responseToken,
            challenge: null,
            serverEncryptionPublicKey: serverPublicKey ?? null,
            // Include the stored client public key so client can detect key mismatch
            // If client's current key differs, it needs to re-authenticate
            clientEncryptionPublicKey: session.encryptionPublicKey ?? null,
          });
        }

        // If client requested a reset OR no valid session, log it
        if (forceChallengeReset && session) {
          console.log(
            `🔐 [2FA] GET /chats/auth: client requested challenge reset, invalidating session ${session.sessionId.slice(0, 8)}`
          );
        }

        const clientInstanceId = getClientInstanceId(remoteReq);
        const fingerprint = remoteSessionService.computeDeviceFingerprint(
          remoteReq.remoteUser.email,
          req.get('user-agent') ?? undefined,
          clientInstanceId
        );
        const clientIp = getClientIpAddress(req as Request);

        console.log(
          `🔐 [2FA] GET /chats/auth: creating challenge (reason=${reason}, forceReset=${forceChallengeReset})`
        );
        const pendingChallenge = await remoteSessionService.ensurePendingChallenge(
          {
            userEmail: remoteReq.remoteUser.email,
            deviceFingerprint: fingerprint,
            deviceLabel: getDeviceLabel(remoteReq),
            userAgent: req.get('user-agent') ?? undefined,
            ipAddress: clientIp,
          },
          { reset: forceChallengeReset || reason === 'invalid_session' }
        );

        return response.json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'challenge_required',
          sessionId: null,
          challenge: buildChallengePayload(pendingChallenge),
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to initiate two-factor flow:', error);
        return response.status(500).json({
          authenticated: false,
          requiresTwoFactor: true,
          reason: 'internal_error',
        });
      }
    })
  );

  staticRouter.get('/', userChatSecurity, async (req: RemoteAccessRequest, res: Response) => {
    const host = req.get('Host');
    console.log(`💬 [UserChat] Chat page request from: ${host}`);

    try {
      const agentId = req.agentId!;
      const agent = req.agent!;
      const { chatConfig, fullAgentConfig } =
        await RemoteAccessChatPageService.loadChatResources(agentId);

      const hydratedConfig = chatConfig
        ? { ...chatConfig, requireApiKey: false }
        : { requireApiKey: false };
      if (hydratedConfig) {
        hydratedConfig.requireApiKey = false;
      }

      const renderAgent = fullAgentConfig ?? agent;
      await RemoteAccessChatPageService.renderChatPage({
        agentId,
        agent: renderAgent,
        chatConfig: hydratedConfig,
        res,
        scope: 'user',
      });
    } catch (error) {
      console.error('❌ [UserChat] Error serving chat page:', error);
      if (error instanceof Error && error.message === 'Failed to load chat interface') {
        res.status(500).send('Failed to load chat interface');
      } else {
        res.status(500).json({
          error: 'chat_render_failed',
          message: 'Failed to render chat page',
        });
      }
    }
  });

  // Standalone 2FA page - can be used by web browsers and mobile WebViews
  // Note: This route does NOT require userChatSecurity because users need to access
  // it before they've completed 2FA. The 2FA auth endpoint handles its own security.
  staticRouter.get('/two-factor', async (req: Request, res: Response) => {
    const host = req.get('Host');
    console.log(`🔐 [UserChat] 2FA page request from: ${host}`);

    try {
      // Optional external public key passed from mobile app
      const externalPublicKey =
        typeof req.query.publicKey === 'string' && req.query.publicKey.trim().length > 0
          ? req.query.publicKey.trim()
          : undefined;

      await RemoteAccessChatPageService.render2FAPage({
        res,
        externalPublicKey,
      });
    } catch (error) {
      console.error('❌ [UserChat] Error serving 2FA page:', error);
      if (error instanceof Error && error.message === 'Failed to load 2FA interface') {
        res.status(500).send('Failed to load 2FA interface');
      } else {
        res.status(500).json({
          error: '2fa_render_failed',
          message: 'Failed to render 2FA page',
        });
      }
    }
  });

  // Stop a running chat session
  const handleStopChat = async (req: RemoteAccessRequest, res: Response) => {
    const { sessionId } = req.params ?? {};
    if (!sessionId) {
      return res.status(400).json({ success: false, error: 'Session ID is required' });
    }

    console.log(`🛑 [UserChat] Stopping chat session: ${sessionId}`);
    const agentId =
      typeof req.agentId === 'string' && req.agentId.trim().length > 0 ? req.agentId.trim() : null;
    const stopPath = agentId
      ? `/chats/${encodeURIComponent(sessionId)}/stop?agentId=${encodeURIComponent(agentId)}`
      : `/chats/${encodeURIComponent(sessionId)}/stop`;
    await proxyDesktopSessionRequest(req, res, stopPath);
  };

  // Stop endpoint
  apiRouter.post(
    '/chats/:sessionId/stop',
    userChatSecurity,
    requireTwoFactorSession,
    handleStopChat
  );

  apiRouter.post(
    '/chats/:sessionId/live-streams/desktop/start',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('POST /chats/:sessionId/live-streams/desktop/start', async (req, res) => {
      const sessionId =
        typeof req.params?.sessionId === 'string' ? req.params.sessionId.trim() : '';
      const requestedAgentId =
        typeof req.body?.agentId === 'string' && req.body.agentId.trim().length > 0
          ? req.body.agentId.trim()
          : req.agentId;

      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }
      if (!requestedAgentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }

      req.body = {
        ...(req.body && typeof req.body === 'object' ? req.body : {}),
        agentId: requestedAgentId,
      };
      await proxyDesktopSessionRequest(
        req,
        res,
        `/chats/${encodeURIComponent(sessionId)}/live-streams/desktop/start`
      );
    })
  );

  // Initialize a new chat session - proxies to main server's /agents/:agentId/sessions/init
  apiRouter.post(
    '/chats/init',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('POST /chats/init', async (req: RemoteAccessRequest, res: Response) => {
      try {
        // SECURITY: Use req.agentId which was validated by userChatSecurity middleware.
        // The middleware ensures subdomain-resolved agents take precedence over query params
        // (see getResolvedAgentId in subdomain-resolver-middleware.ts).
        const agentId = req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required for session initialization',
          });
        }

        const mainServerPort = getMainServerPort();
        const targetPath = `/agents/${encodeURIComponent(agentId)}/sessions/init`;
        const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;
        const baseBody =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const remoteAuth =
          typeof req.remoteUser?.email === 'string' && req.remoteUser.email.trim().length > 0
            ? {
                authMode: 'user' as const,
                userEmail: req.remoteUser.email.trim().toLowerCase(),
              }
            : null;
        const proxiedBody = {
          ...baseBody,
          ...(remoteAuth ? { remoteAuth } : {}),
        };

        console.log(`🔄 [UserChat] Proxying session init to: ${targetUrl}`);

        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Aglit-Remote-Chat': '1',
          },
          body: JSON.stringify(proxiedBody),
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;

        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = { error: text || 'Unexpected response format' };
        }

        if (!response.ok) {
          console.error(
            `❌ [UserChat] Session init proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        console.log(`✅ [UserChat] Session init succeeded: ${data?.sessionId ?? 'unknown'}`);
        res.json(data);
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to proxy session init:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to initialize session',
        });
      }
    })
  );

  apiRouter.get(
    '/chats/home-personalization',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/home-personalization', async (req, res) => {
      try {
        const agentId = req.agentId;
        if (!agentId || agentId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required',
          });
        }

        const searchParams = new URLSearchParams();
        searchParams.set('agentId', agentId);

        const scopeId =
          typeof req.query?.scopeId === 'string' && req.query.scopeId.trim().length > 0
            ? req.query.scopeId.trim()
            : null;
        const workspaceId =
          typeof req.query?.workspaceId === 'string' && req.query.workspaceId.trim().length > 0
            ? req.query.workspaceId.trim()
            : null;

        if (scopeId) {
          searchParams.set('scopeId', scopeId);
        }
        if (workspaceId) {
          searchParams.set('workspaceId', workspaceId);
        }

        console.log('🔎 [UserChat] Proxying home personalization', {
          agentId,
          workspaceId,
          scopeId,
          deviceId:
            typeof req.query?.deviceId === 'string' ? req.query.deviceId.trim() || null : null,
          remoteUserEmail: req.remoteUser?.email ?? null,
          hasRemoteSession: Boolean(req.remoteSession),
        });

        const mainServerPort = getMainServerPort();
        const targetUrl = `http://localhost:${mainServerPort}/chats/home-personalization?${searchParams.toString()}`;
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;
        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = { success: false, error: text || 'Unexpected response format' };
        }

        if (!response.ok) {
          console.warn('⚠️ [UserChat] Home personalization proxy returned error', {
            agentId,
            workspaceId,
            scopeId,
            status: response.status,
            statusText: response.statusText,
            bodyPreview:
              typeof data?.error === 'string' ? data.error : JSON.stringify(data).slice(0, 300),
          });
          return res.status(response.status).json(data);
        }

        console.log('✅ [UserChat] Home personalization proxy succeeded', {
          agentId,
          workspaceId,
          scopeId: data?.scopeId ?? scopeId,
          hasPersonalization: Boolean(data?.personalization),
          backgroundCount: data?.personalization?.backgrounds?.length ?? 0,
          musicCount: data?.personalization?.music?.length ?? 0,
        });

        res.json(data);
      } catch (error) {
        console.error('❌ [UserChat] Failed to proxy home personalization:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to fetch home personalization',
        });
      }
    })
  );

  apiRouter.get(
    '/chats/rail-feed',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/rail-feed', async (req, res) => {
      try {
        const agentId = req.agentId;
        if (!agentId || agentId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required',
          });
        }

        const searchParams = new URLSearchParams();
        searchParams.set('agentId', agentId);

        const workspaceId =
          typeof req.query?.workspaceId === 'string' && req.query.workspaceId.trim().length > 0
            ? req.query.workspaceId.trim()
            : null;
        if (workspaceId) {
          searchParams.set('workspaceId', workspaceId);
        }

        console.log('🔎 [UserChat] Proxying rail feed', {
          agentId,
          workspaceId,
          deviceId:
            typeof req.query?.deviceId === 'string' ? req.query.deviceId.trim() || null : null,
          remoteUserEmail: req.remoteUser?.email ?? null,
          hasRemoteSession: Boolean(req.remoteSession),
        });

        const mainServerPort = getMainServerPort();
        const targetUrl = `http://localhost:${mainServerPort}/chats/rail-feed?${searchParams.toString()}`;
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;
        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = { success: false, error: text || 'Unexpected response format' };
        }

        if (!response.ok) {
          console.warn('⚠️ [UserChat] Rail feed proxy returned error', {
            agentId,
            workspaceId,
            status: response.status,
            statusText: response.statusText,
            bodyPreview:
              typeof data?.error === 'string' ? data.error : JSON.stringify(data).slice(0, 300),
          });
          return res.status(response.status).json(data);
        }

        console.log('✅ [UserChat] Rail feed proxy succeeded', {
          agentId,
          workspaceId,
          scopeId: data?.scopeId ?? null,
          taskItemCount: Array.isArray(data?.taskItems) ? data.taskItems.length : 0,
          useWorkspaceTaskRailOnly: data?.useWorkspaceTaskRailOnly === true,
          backgroundCount: data?.personalization?.backgrounds?.length ?? 0,
        });

        res.json(data);
      } catch (error) {
        console.error('❌ [UserChat] Failed to proxy rail feed:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to load rail feed',
          personalization: null,
          taskItems: [],
        });
      }
    })
  );

  // Minimal queue endpoint to keep remote chat UI polling stable even if no queued work exists.
  apiRouter.get(
    '/chats/:sessionId/queue',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/:sessionId/queue', async (req, res) => {
      try {
        const { sessionId } = req.params ?? {};
        const agentId = req.agentId;

        if (
          !sessionId ||
          typeof sessionId !== 'string' ||
          sessionId.trim().length === 0 ||
          !agentId
        ) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        const trimmedSessionId = sessionId.trim();
        const mainServerPort = getMainServerPort();
        const targetUrl = `http://localhost:${mainServerPort}/chats/${encodeURIComponent(trimmedSessionId)}/queue?agentId=${encodeURIComponent(agentId)}`;

        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        });

        const contentType = response.headers.get('content-type') ?? '';
        let data: any;

        if (contentType.includes('application/json')) {
          data = await response.json().catch(() => ({}));
        } else {
          const text = await response.text().catch(() => '');
          data = text ? { error: text } : {};
        }

        if (!response.ok) {
          console.error(
            `❌ [UserChat] Queue proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        res.json(data);
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to proxy queue fetch:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load queued messages',
        });
      }
    })
  );

  // Provider invocation stream proxy - forwards to main server's chats router
  apiRouter.post(
    '/chats/stream',
    userChatSecurity,
    requireTwoFactorSession,
    async (req: RemoteAccessRequest, res: Response) => {
      const agentId =
        typeof req.query?.agentId === 'string' ? req.query.agentId.trim() : req.agentId;
      if (!agentId) {
        return res.status(400).json({ success: false, error: 'agentId is required' });
      }

      const mainServerPort = getMainServerPort();
      const targetUrl = `http://localhost:${mainServerPort}/chats/stream?agentId=${encodeURIComponent(
        agentId
      )}`;

      try {
        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify(req.body ?? {}),
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          return res.status(response.status).json({ success: false, error: errorText });
        }

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        const reader = response.body?.getReader();
        if (!reader) {
          return res.status(502).json({ success: false, error: 'No response body' });
        }

        const decoder = new TextDecoder();
        const pump = async () => {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(decoder.decode(value, { stream: true }));
          }
          res.end();
        };
        pump().catch(() => res.end());

        req.on('close', () => reader.cancel());
      } catch (error) {
        console.error('❌ [UserChat] Provider stream proxy error:', error);
        if (!res.headersSent) {
          res.status(502).json({ success: false, error: 'Upstream connection failed' });
        }
      }
    }
  );

  // Session events stream proxy - forwards SSE to main server's chats router
  apiRouter.get(
    '/chats/:sessionId/events/stream',
    userChatSecurity,
    requireTwoFactorSession,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'sessionId parameter is required',
        });
      }

      const mainServerPort = getMainServerPort();
      const targetUrl = `http://localhost:${mainServerPort}/chats/${encodeURIComponent(sessionId)}/events/stream`;
      const encryptionKey = req.encryptionKey ?? null;
      const remoteSessionService = encryptionKey ? container.resolve(RemoteSessionService) : null;

      let cleanedUp = false;
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      const upstreamAbortController = new AbortController();
      const cleanup = () => {
        if (cleanedUp) {
          return;
        }
        cleanedUp = true;
        upstreamAbortController.abort();
        if (reader) {
          void reader.cancel().catch(() => {
            /* ignore */
          });
        }
      };

      req.on('close', cleanup);
      req.on('aborted', cleanup);
      res.on('close', cleanup);

      try {
        const response = await fetch(targetUrl, {
          method: 'GET',
          signal: upstreamAbortController.signal,
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          console.error(
            `❌ [UserChat] Session events stream upstream error: ${response.status} - ${errorText}`
          );
          return res.status(response.status).json({
            success: false,
            error: `Upstream error: ${response.status}`,
          });
        }

        // Set SSE headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (encryptionKey) {
          res.setHeader(ENCRYPTED_RESPONSE_HEADER, '1');
        }
        res.flushHeaders();

        reader = response.body?.getReader() ?? null;
        if (!reader) {
          return res.status(502).json({ success: false, error: 'No response body' });
        }

        const decoder = new TextDecoder();
        let encryptedBuffer = '';
        const pump = async () => {
          try {
            while (true) {
              const activeReader = reader;
              if (!activeReader) {
                break;
              }
              const { done, value } = await activeReader.read();
              if (done) {
                cleanup();
                res.end();
                break;
              }
              const chunk = decoder.decode(value, { stream: true });
              if (!encryptionKey || !remoteSessionService) {
                res.write(chunk);
                continue;
              }

              encryptedBuffer += chunk;
              const segments = encryptedBuffer.split('\n\n');
              encryptedBuffer = segments.pop() || '';

              for (const segment of segments) {
                const lines = segment.split('\n');
                let serialized = '';
                let wroteEncrypted = false;
                for (const line of lines) {
                  if (line.startsWith('data: ')) {
                    const payload = line.slice(6);
                    try {
                      const parsed = JSON.parse(payload);
                      const encryptedPayload = remoteSessionService.encryptPayloadWithKey(
                        encryptionKey,
                        parsed
                      );
                      serialized += `data: ${JSON.stringify(encryptedPayload)}\n`;
                      wroteEncrypted = true;
                    } catch (error) {
                      console.warn(
                        '⚠️ [UserChat] Failed to encrypt SSE payload, forwarding raw:',
                        error
                      );
                      serialized += `${line}\n`;
                    }
                  } else {
                    serialized += `${line}\n`;
                  }
                }
                res.write(`${serialized}\n`);
                if (!wroteEncrypted) {
                  res.write('\n');
                } else {
                  res.write('\n');
                }
              }
            }
          } catch (error) {
            cleanup();
            console.warn('⚠️ [UserChat] Session events stream proxy error:', error);
            if (!res.writableEnded) {
              res.end();
            }
          }
        };

        await pump();
      } catch (error) {
        cleanup();
        console.error('❌ [UserChat] Failed to proxy session events stream:', error);
        console.error('   Target URL was:', targetUrl);
        console.error('   SERVER_PORT:', process.env.SERVER_PORT, 'PORT:', process.env.PORT);
        if (!res.headersSent) {
          res.status(502).json({
            success: false,
            error: 'Failed to connect to upstream server',
            details: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  );

  // Search conversations endpoint - full-text search across conversation history
  apiRouter.get(
    '/chats/search',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/search', async (req: RemoteAccessRequest, res: Response) => {
      try {
        console.log('🔍 [UserChat] Search request received:', {
          query: req.query?.q,
          limit: req.query?.limit,
          agentId: req.query?.agentId,
          path: req.path,
        });

        const query = typeof req.query?.q === 'string' ? req.query.q.trim() : '';
        if (!query || query.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'Search query parameter "q" is required',
          });
        }

        const parsedLimit =
          typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
        const limit =
          Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20;

        const searchService = container.resolve(ConversationSearchService);
        const stats = searchService.getStats();
        console.log('🔍 [UserChat] Search index stats:', stats);
        if (stats.totalIndexed === 0) {
          console.log('🔍 [UserChat] Index empty, starting indexing...');
          const indexStats = await searchService.indexAllConversations();
          console.log('🔍 [UserChat] Indexing complete:', indexStats);
        }
        const allResults = await searchService.search(query, limit * 2); // Fetch more to filter

        const queryAgentId =
          typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
            ? req.query.agentId.trim()
            : null;
        const agentId = queryAgentId ?? null;
        const filteredResults = agentId
          ? allResults.filter(result => result.agentId === agentId).slice(0, limit)
          : allResults.slice(0, limit);

        res.json({
          success: true,
          results: filteredResults.map(result => ({
            sessionId: result.sessionId,
            agentId: result.agentId,
            title: result.title,
            snippet: result.snippet,
            lastActivity: result.lastActivity,
            score: result.score,
          })),
          query,
          total: filteredResults.length,
        });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to search conversations:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to search conversations',
        });
      }
    })
  );

  // Active chats/sessions stream handler - shared between legacy and new paths
  const handleActiveChatsStream = (req: RemoteAccessRequest, res: Response) => {
    // Agent filter is optional - if not provided, return all active sessions
    // This supports the mobile app which shows conversations across all agents
    // Use req.agentId (from subdomain resolution) or query param as fallback
    const filterAgentId =
      (typeof req.agentId === 'string' && req.agentId.trim().length > 0
        ? req.agentId.trim()
        : null) ||
      (typeof req.query?.agentId === 'string' ? (req.query.agentId as string).trim() : null);

    if (res.headersSent) {
      console.warn(
        '⚠️ [UserChat] Active sessions stream invoked after headers were already sent; aborting connection'
      );
      res.end();
      return;
    }

    const remoteSessionService = container.resolve(RemoteSessionService);
    let remoteCameraService: RemoteCameraService | null = null;
    try {
      remoteCameraService = container.resolve(RemoteCameraService);
    } catch (error) {
      console.warn(
        '⚠️ [UserChat] RemoteCameraService unavailable for active stream replay:',
        error
      );
    }
    const encryptionKey = req.encryptionKey ?? null;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (encryptionKey) {
      res.setHeader(ENCRYPTED_RESPONSE_HEADER, '1');
      ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
    }
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }
    console.log('🔌 [UserChat] Active sessions stream connected', {
      filterAgentId,
      encrypted: !!encryptionKey,
    });

    const safeWrite = (data: string): boolean => {
      if (res.writableEnded) {
        return false;
      }
      try {
        const ok = res.write(data);
        if (!ok && req.socket) {
          req.socket.once('drain', () => {
            console.log('💧 [UserChat] Backpressure drained for active sessions stream');
          });
        }
        return true;
      } catch (error) {
        console.warn('⚠️ [UserChat] Failed to write to active sessions stream:', error);
        return false;
      }
    };

    const formatSessions = (sessions: ActiveSessionSnapshot[]): ActiveSessionSnapshot[] => {
      if (filterAgentId) {
        return sessions.filter(session => session.agentId === filterAgentId);
      }
      return sessions;
    };

    const serializeEvent = (payload: any) => {
      if (!encryptionKey) {
        return payload;
      }
      return remoteSessionService.encryptPayloadWithKey(encryptionKey, payload);
    };

    const initialSessions = formatSessions(getActiveProviderInvocations());
    const initialPayload = serializeEvent({
      type: 'sessions',
      sessions: initialSessions,
    });

    safeWrite(`data: ${JSON.stringify(initialPayload)}\n\n`);
    if (remoteCameraService) {
      replayPendingRemoteCameraEvents({
        sessions: initialSessions,
        safeWrite,
        serializeEvent,
        remoteCameraService,
      });
    }

    let cleanedUp = false;
    let subscriber:
      | ((sessions: ActiveSessionSnapshot[], reason: ActiveSessionsChangeReason) => void)
      | null = null;
    let globalEventSubscriber: GlobalSessionEventSubscriber | null = null;
    const cleanup = () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      if (subscriber) {
        activeSessionsStreamSubscribers.delete(subscriber);
      }
      if (globalEventSubscriber) {
        unsubscribeFromGlobalSessionEvents(globalEventSubscriber);
      }
    };

    subscriber = (sessions: ActiveSessionSnapshot[], reason: ActiveSessionsChangeReason) => {
      const sessionsPayload = serializeEvent({
        type: 'sessions',
        sessions: formatSessions(sessions),
      });
      if (!safeWrite(`data: ${JSON.stringify(sessionsPayload)}\n\n`)) {
        cleanup();
        return;
      }

      if (reason !== 'session-refresh') {
        const refreshPayload = serializeEvent({
          type: 'history_refresh',
          reason,
        });
        if (!safeWrite(`data: ${JSON.stringify(refreshPayload)}\n\n`)) {
          cleanup();
        }
      }
    };

    activeSessionsStreamSubscribers.add(subscriber);

    // Subscribe to global session events (tool approvals, session stops, etc.)
    // This makes the active sessions stream the SSOT for all session events
    globalEventSubscriber = (
      sessionId: string,
      agentId: string | undefined,
      event: Record<string, unknown>
    ) => {
      // Only forward events for sessions matching the filter (if any)
      if (filterAgentId && agentId !== filterAgentId) {
        return;
      }
      const eventPayload = serializeEvent({
        type: 'session_event',
        sessionId,
        agentId,
        event,
      });
      if (!safeWrite(`data: ${JSON.stringify(eventPayload)}\n\n`)) {
        cleanup();
      }
    };
    subscribeToGlobalSessionEvents(globalEventSubscriber);

    const keepAlive = setInterval(() => {
      if (!safeWrite(': keep-alive\n\n')) {
        clearInterval(keepAlive);
        cleanup();
      }
    }, 30000);

    req.on('close', () => {
      clearInterval(keepAlive);
      cleanup();
      console.log('🔌 [UserChat] Active sessions stream disconnected');
    });
  };

  // Active chats stream endpoint
  apiRouter.get(
    '/chats/active',
    userChatSecurity,
    requireTwoFactorSession,
    handleActiveChatsStream
  );

  apiRouter.get(
    '/chats/:sessionId',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats/:sessionId', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const parseBooleanQuery = (value: unknown, defaultValue: boolean): boolean => {
          if (typeof value !== 'string') {
            return defaultValue;
          }
          const normalized = value.trim().toLowerCase();
          if (normalized === 'true' || normalized === '1') {
            return true;
          }
          if (normalized === 'false' || normalized === '0') {
            return false;
          }
          return defaultValue;
        };
        const parseNonNegativeIntQuery = (value: unknown): number | undefined => {
          if (typeof value !== 'string') {
            return undefined;
          }
          const parsed = parseInt(value, 10);
          if (!Number.isFinite(parsed) || parsed < 0) {
            return undefined;
          }
          return Math.trunc(parsed);
        };

        const scopedReferenceId = getScopedAglitReferenceId(req);
        const scopedAgentIds = scopedReferenceId
          ? await getScopedAgentIds(scopedReferenceId)
          : null;
        const agentId = req.agentId!;
        if (!isScopedReferenceAccessible(req.agent, scopedReferenceId)) {
          return res.status(404).json({
            success: false,
            error: 'Conversation not found',
          });
        }
        const { sessionId } = req.params ?? {};
        if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'sessionId parameter is required',
          });
        }

        const trimmedSessionId = sessionId.trim();
        const includeMessages = parseBooleanQuery(req.query?.includeMessages, true);
        const includeToolExecutions = parseBooleanQuery(req.query?.includeToolExecutions, true);
        const includeFullToolData = parseBooleanQuery(req.query?.includeFullToolData, false);
        const messageLimit = parseNonNegativeIntQuery(req.query?.messageLimit);
        const messageOffset = parseNonNegativeIntQuery(req.query?.messageOffset);
        const toolExecutionLimit = parseNonNegativeIntQuery(req.query?.toolExecutionLimit);
        const toolExecutionOffset = parseNonNegativeIntQuery(req.query?.toolExecutionOffset);
        const sessionsService = container.resolve(ChatHistoryService);
        let conversation = await sessionsService.getConversationById(trimmedSessionId, agentId, {
          includeMessages,
          includeToolExecutions,
          includeFullToolData,
          ...(messageLimit !== undefined ? { messageLimit } : {}),
          ...(messageOffset !== undefined ? { messageOffset } : {}),
          ...(toolExecutionLimit !== undefined ? { toolExecutionLimit } : {}),
          ...(toolExecutionOffset !== undefined ? { toolExecutionOffset } : {}),
        });

        if (!conversation) {
          // Fallback to main server in case local reconstruction fails (e.g., tunnel timing or fs access)
          try {
            const mainServerUrl = getMainServerUrl();
            const query = new URLSearchParams({
              agentId,
              includeMessages: includeMessages ? 'true' : 'false',
              includeToolExecutions: includeToolExecutions ? 'true' : 'false',
              includeFullToolData: includeFullToolData ? 'true' : 'false',
            });
            if (messageLimit !== undefined) {
              query.set('messageLimit', String(messageLimit));
            }
            if (messageOffset !== undefined) {
              query.set('messageOffset', String(messageOffset));
            }
            if (toolExecutionLimit !== undefined) {
              query.set('toolExecutionLimit', String(toolExecutionLimit));
            }
            if (toolExecutionOffset !== undefined) {
              query.set('toolExecutionOffset', String(toolExecutionOffset));
            }
            const response = await fetch(
              `${mainServerUrl}/api/chats/${encodeURIComponent(trimmedSessionId)}?${query.toString()}`
            );
            if (response.ok) {
              const payload = (await response.json().catch(() => null)) as {
                conversation?: any;
              } | null;
              if (payload?.conversation) {
                conversation = payload.conversation as any;
              }
            }
          } catch (fallbackError) {
            console.warn('⚠️ [UserChat] Fallback fetch for session history failed:', fallbackError);
          }
        }

        if (!conversation) {
          // If the session directory exists (or even if it doesn't), return a minimal stub to avoid 404s
          const sessionPath = path.join(
            PathManager.getUserDataPath(),
            'agents',
            agentId,
            'sessions',
            trimmedSessionId
          );

          const title = (() => {
            try {
              const configPath = path.join(sessionPath, 'session-config.json');
              if (fs.existsSync(configPath)) {
                const raw = fs.readFileSync(configPath, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed?.title && typeof parsed.title === 'string') {
                  return parsed.title;
                }
              }
            } catch {
              /* ignore title parse */
            }
            return `Session ${trimmedSessionId}`;
          })();

          const now = new Date();
          conversation = {
            id: trimmedSessionId,
            agentId,
            agentName: agentId,
            sessionPath: fs.existsSync(sessionPath) ? sessionPath : null,
            startTime: now,
            lastActivity: now,
            messages: [],
            toolExecutions: [],
            metadata: {},
            pausedAction: null,
            title,
          } as any;
        }

        if (
          scopedAgentIds &&
          typeof (conversation as { agentId?: unknown }).agentId === 'string' &&
          !scopedAgentIds.has((conversation as { agentId: string }).agentId)
        ) {
          return res.status(404).json({
            success: false,
            error: 'Conversation not found',
          });
        }

        res.json({
          success: true,
          conversation,
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to fetch session history:', error);
        res.status(500).json({
          success: false,
          error:
            error instanceof Error && error.message
              ? error.message
              : 'Failed to retrieve session history',
        });
      }
    })
  );

  // List chats/conversations - must be registered AFTER /chats/active and /chats/:sessionId routes
  apiRouter.get(
    '/chats',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /chats', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const scopedReferenceId = getScopedAglitReferenceId(req);
        const requestedAgentId =
          typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
            ? req.query.agentId.trim()
            : null;
        const agentId = requestedAgentId ?? req.agentId ?? null;
        if (requestedAgentId && !isScopedReferenceAccessible(req.agent, scopedReferenceId)) {
          return res.json({
            success: true,
            summaries: [],
            totalCount: 0,
            lastScanTime: new Date().toISOString(),
          });
        }
        if (req.agentId && agentId && requestedAgentId && req.agentId !== requestedAgentId) {
          console.warn(
            `⚠️ [UserChat] Agent ID mismatch on chats request (requested=${requestedAgentId}, resolved=${req.agentId})`
          );
        }

        const parsedLimit =
          typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;
        const parsedOffset =
          typeof req.query?.offset === 'string' ? parseInt(req.query.offset, 10) : NaN;
        const offset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;
        const remoteAuthApiKey =
          typeof req.query?.authApiKey === 'string' && req.query.authApiKey.trim().length > 0
            ? req.query.authApiKey.trim()
            : undefined;
        const remoteAuthUserEmail =
          typeof req.query?.authUserEmail === 'string' && req.query.authUserEmail.trim().length > 0
            ? req.query.authUserEmail.trim().toLowerCase()
            : undefined;

        const query: SessionHistoryQuery = {
          ...(agentId ? { agentId } : {}),
          limit,
          offset,
          sortBy: 'lastActivity',
          sortOrder: 'desc',
          includeMessages: false,
          includeToolExecutions: false,
          ...(remoteAuthApiKey ? { remoteAuthApiKey } : {}),
          ...(remoteAuthUserEmail ? { remoteAuthUserEmail } : {}),
        };

        const sessionHistoryService = container.resolve(ChatHistoryService);
        const result = await sessionHistoryService.getRecentConversations(query);
        const scopedAgentIds = scopedReferenceId
          ? await getScopedAgentIds(scopedReferenceId)
          : null;
        const scopedConversations =
          scopedAgentIds === null
            ? result.conversations
            : result.conversations.filter(
                conversation =>
                  typeof conversation.agentId === 'string' &&
                  scopedAgentIds.has(conversation.agentId)
              );
        const activeSessionMap = buildActiveSessionStateMap(getActiveProviderInvocations());
        const summaries: RecentConversationSummaryPayload[] = serializeRecentConversationSummaries(
          scopedConversations,
          activeSessionMap
        ).map(summary => {
          const sessionContext =
            typeof summary.sessionContext === 'object' && summary.sessionContext !== null
              ? ({ ...(summary.sessionContext as Record<string, unknown>) } as Record<
                  string,
                  unknown
                >)
              : undefined;
          const rawRecentPreviewFramePath =
            typeof sessionContext?.recentPreviewFramePath === 'string' &&
            sessionContext.recentPreviewFramePath.trim().length > 0
              ? sessionContext.recentPreviewFramePath.trim()
              : undefined;
          if (sessionContext && rawRecentPreviewFramePath) {
            sessionContext.recentPreviewFramePath = normalizePreviewFramePathForRemote(
              rawRecentPreviewFramePath,
              String(summary.agentId ?? ''),
              String(summary.id ?? '')
            );
          }
          return sessionContext ? { ...summary, sessionContext } : summary;
        });

        res.json({
          success: true,
          summaries,
          totalCount: result.totalCount,
          hasMore: result.hasMore,
          lastScanTime: result.lastScanTime,
        });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to get conversation summaries:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load conversation summaries',
        });
      }
    })
  );

  // List agents - requires 2FA + signing
  apiRouter.get(
    '/agents',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /agents', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const scopedReferenceId = getScopedAglitReferenceId(req);
        const agentManagementSvc =
          container.resolve<AgentManagementService>('AgentManagementService');
        let remoteAccessSvc: RemoteAccessService | null = null;
        try {
          remoteAccessSvc = container.resolve<RemoteAccessService>('RemoteAccessService');
        } catch {
          // RemoteAccessService may not be available in all contexts
        }

        const agents = await agentManagementSvc.getAllAgents();
        const agentMapEntries = await Promise.all(
          agents.map(async agent => {
            if (!agent?.id) {
              return null;
            }
            const resolvedAgent = await agentManagementSvc
              .getAgent(agent.id, { skipReload: true })
              .catch(() => agent);
            const mapping = remoteAccessSvc
              ? await remoteAccessSvc.getRemoteAccessMapping(agent.id).catch(() => null)
              : null;
            const shortDescription =
              resolvedAgent?.shortDescription?.trim() ||
              resolvedAgent?.description?.split('\n')[0]?.trim() ||
              '';
            const resolvedRecord = asRecord(resolvedAgent as unknown);
            const managedSourceRaw = asRecord(resolvedRecord?.managedSource);
            const importSource = asRecord(resolvedRecord?.importSource);
            const managedSource = managedSourceRaw
              ? {
                  ...(pickNonEmptyString(managedSourceRaw.workspaceId)
                    ? { workspaceId: pickNonEmptyString(managedSourceRaw.workspaceId) }
                    : {}),
                  ...(pickNonEmptyString(managedSourceRaw.companyId)
                    ? { companyId: pickNonEmptyString(managedSourceRaw.companyId) }
                    : {}),
                  ...(pickNonEmptyString(managedSourceRaw.organizationId)
                    ? { organizationId: pickNonEmptyString(managedSourceRaw.organizationId) }
                    : {}),
                  ...(pickNonEmptyString(managedSourceRaw.teamId)
                    ? { teamId: pickNonEmptyString(managedSourceRaw.teamId) }
                    : {}),
                  ...(pickNonEmptyString(managedSourceRaw.companyName)
                    ? { companyName: pickNonEmptyString(managedSourceRaw.companyName) }
                    : {}),
                  ...(pickNonEmptyString(managedSourceRaw.organizationName)
                    ? { organizationName: pickNonEmptyString(managedSourceRaw.organizationName) }
                    : {}),
                  ...(pickNonEmptyString(managedSourceRaw.teamName)
                    ? { teamName: pickNonEmptyString(managedSourceRaw.teamName) }
                    : {}),
                }
              : null;
            const managedSourceUrl = pickNonEmptyString(
              resolvedRecord?.managedSourceUrl,
              importSource?.sourceUrl
            );

            const scenarios = (resolvedAgent as { scenarios?: unknown } | null)?.scenarios;
            const examplePhrases = Array.isArray(
              (resolvedAgent as { examplePhrases?: unknown } | null)?.examplePhrases
            )
              ? (resolvedAgent as { examplePhrases?: unknown[] }).examplePhrases
              : [];
            const introductionPhrases = Array.isArray(
              (resolvedAgent as { introductionPhrases?: unknown } | null)?.introductionPhrases
            )
              ? (resolvedAgent as { introductionPhrases?: unknown[] }).introductionPhrases
              : [];

            return {
              id: resolvedAgent?.id || agent.id,
              name:
                resolvedAgent?.name ||
                resolveEnterpriseAgentDisplayName(resolvedAgent?.id || agent.id) ||
                agent.id,
              shortDescription,
              description: resolvedAgent?.description || '',
              picture: resolvedAgent?.picture || null,
              examplePhrases,
              introductionPhrases,
              remoteAccessEnabled: mapping?.enabled ?? false,
              remotePublicChatEnabled: mapping?.publicChatEnabled ?? false,
              remotePublicChatUrl: mapping?.publicChatUrl ?? null,
              remotePublicChatDomain: mapping?.domain ?? null,
              ...(managedSource ? { managedSource } : {}),
              ...(managedSourceUrl ? { managedSourceUrl } : {}),
              scenarios: Array.isArray(scenarios) ? scenarios : [],
            };
          })
        );

        const sanitized = agentMapEntries
          .filter((entry): entry is NonNullable<typeof entry> => !!entry)
          .filter(entry => isScopedReferenceAccessible(entry, scopedReferenceId));
        const rootAgentEntry = sanitized.find(entry => entry.id === 'root-agent');
        console.log('[UserChat] agents list response', {
          totalAgents: sanitized.length,
          rootScenarioCount: Array.isArray(rootAgentEntry?.scenarios)
            ? rootAgentEntry.scenarios.length
            : 0,
        });
        res.json({ success: true, agents: sanitized });
      } catch (error: any) {
        console.error('❌ [UserChat] Failed to load user agents:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load agents',
        });
      }
    })
  );

  // Get agent metadata - requires 2FA + signing
  apiRouter.get(
    '/agents/:agentId',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('GET /agents/:agentId', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const scopedReferenceId = getScopedAglitReferenceId(req);
        const { agentId } = req.params ?? {};
        if (!agentId) {
          return res.status(400).json({ success: false, error: 'agentId is required' });
        }
        const { fullAgentConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        if (!fullAgentConfig || !isScopedReferenceAccessible(fullAgentConfig, scopedReferenceId)) {
          return res.status(404).json({
            success: false,
            error: 'agent_not_found',
            message: `Agent ${agentId} not found`,
          });
        }
        res.json({
          success: true,
          agentId,
          agent: fullAgentConfig,
        });
        const scenarioCount = Array.isArray((fullAgentConfig as { scenarios?: unknown }).scenarios)
          ? ((fullAgentConfig as { scenarios?: unknown[] }).scenarios?.length ?? 0)
          : 0;
        console.log('[UserChat] agent metadata response', {
          agentId,
          scenarioCount,
        });
      } catch (error) {
        console.error('❌ [UserChat] Failed to load agent metadata:', error);
        res.status(404).json({
          success: false,
          error: 'agent_not_found',
          message: error instanceof Error ? error.message : 'Failed to load agent',
        });
      }
    })
  );

  // Get agent chat configuration - requires 2FA + signing
  apiRouter.get(
    '/agents/:agentId/chat-config',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'GET /agents/:agentId/chat-config',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const scopedReferenceId = getScopedAglitReferenceId(req);
          const { agentId } = req.params ?? {};
          if (!agentId) {
            return res.status(400).json({ success: false, error: 'agentId is required' });
          }
          const { chatConfig, fullAgentConfig } =
            await RemoteAccessChatPageService.loadChatResources(agentId);
          if (fullAgentConfig && !isScopedReferenceAccessible(fullAgentConfig, scopedReferenceId)) {
            return res.status(404).json({
              success: false,
              error: 'agent_not_found',
              message: `Agent ${agentId} not found`,
            });
          }
          // User chat doesn't require API key (uses OAuth + 2FA)
          const hydrated = chatConfig
            ? { ...chatConfig, requireApiKey: false }
            : { requireApiKey: false };
          res.json({
            success: true,
            agentId,
            chatConfig: hydrated,
            agent: fullAgentConfig ?? null,
          });
          const scenarioCount = Array.isArray(
            (fullAgentConfig as { scenarios?: unknown } | null)?.scenarios
          )
            ? (((fullAgentConfig as { scenarios?: unknown[] } | null)?.scenarios?.length ??
                0) as number)
            : 0;
          console.log('[UserChat] chat-config response', {
            agentId,
            hasAgent: Boolean(fullAgentConfig),
            scenarioCount,
          });
        } catch (error) {
          console.warn('⚠️ [UserChat] Local chat-config load failed, returning defaults:', error);
          res.status(200).json({
            success: true,
            agentId: req.params?.agentId,
            chatConfig: { requireApiKey: false },
            agent: null,
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/computer-metrics',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'GET /system/computer-metrics',
      async (_req: RemoteAccessRequest, res: Response) => {
        try {
          const metricsService = container.resolve(ComputerMetricsService);
          res.json({
            success: true,
            ...metricsService.getMetrics(),
          });
        } catch (error) {
          console.error('❌ [UserChat] Failed to load computer metrics:', error);
          res.status(500).json({
            success: false,
            error: 'Failed to load computer metrics',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/package-resources/references',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'GET /system/package-resources/references',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const scopedReferenceId = getScopedAglitReferenceId(req);
          const requestedReferenceId = pickNonEmptyString(req.query?.workspaceId);
          if (hasScopedReferenceMismatch(requestedReferenceId, scopedReferenceId)) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match the active scoped workspace',
            });
          }
          const searchParams = new URLSearchParams();
          for (const [key, value] of Object.entries(req.query ?? {})) {
            if (typeof value === 'string' && value.trim().length > 0) {
              searchParams.set(key, value.trim());
            }
          }
          if (scopedReferenceId && !searchParams.has('workspaceId')) {
            searchParams.set('workspaceId', scopedReferenceId);
          }

          const queryString = searchParams.toString();
          const targetPath = `/system/package-resources/references${
            queryString ? `?${queryString}` : ''
          }`;
          const targetUrl = `${getMainServerUrl()}${targetPath}`;

          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: buildMainServerProxyHeaders(req, {
              Accept: 'application/json',
            }),
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;

          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [UserChat] Failed to proxy package references:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load package references',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/package-resources/references/:workspaceId/resources',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'GET /system/package-resources/references/:workspaceId/resources',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const requestedReferenceId =
            typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
          const scopedReferenceId = getScopedAglitReferenceId(req);
          if (!requestedReferenceId) {
            return res.status(400).json({
              success: false,
              error: 'workspaceId is required',
            });
          }
          if (scopedReferenceId && requestedReferenceId !== scopedReferenceId) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match the active scoped workspace',
            });
          }

          const searchParams = new URLSearchParams();
          for (const [key, value] of Object.entries(req.query ?? {})) {
            if (typeof value === 'string' && value.trim().length > 0) {
              searchParams.set(key, value.trim());
            }
          }
          const queryString = searchParams.toString();
          const targetUrl = `${getMainServerUrl()}/system/package-resources/references/${encodeURIComponent(requestedReferenceId)}/resources${
            queryString ? `?${queryString}` : ''
          }`;
          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: buildMainServerProxyHeaders(req, {
              Accept: 'application/json',
            }),
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;
          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [UserChat] Failed to proxy package reference resources:', error);
          res.status(500).json({
            success: false,
            error:
              error instanceof Error ? error.message : 'Failed to load package reference resources',
          });
        }
      }
    )
  );

  apiRouter.post(
    '/system/package-resources/references/sync-server',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'POST /system/package-resources/references/sync-server',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const targetUrl = `${getMainServerUrl()}/api/system/package-resources/references/sync-server`;
          const response = await fetch(targetUrl, {
            method: 'POST',
            headers: buildMainServerProxyHeaders(req, {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            }),
            body: JSON.stringify(req.body ?? {}),
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;

          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [UserChat] Failed to proxy package reference sync:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to sync package references',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/package-resources/home-widgets',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'GET /system/package-resources/home-widgets',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const scopedReferenceId = getScopedAglitReferenceId(req);
          const searchParams = new URLSearchParams();
          const requestedReferenceId = pickNonEmptyString(req.query?.workspaceId);
          if (hasScopedReferenceMismatch(requestedReferenceId, scopedReferenceId)) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match the active scoped workspace',
            });
          }
          const workspaceId = requestedReferenceId ?? scopedReferenceId ?? '';
          if (workspaceId) {
            searchParams.set('workspaceId', workspaceId);
          }

          if (typeof req.query?.includeData === 'string') {
            const includeData = req.query.includeData.trim();
            if (includeData.length > 0) {
              searchParams.set('includeData', includeData);
            }
          }

          const queryString = searchParams.toString();
          const targetPath = `/system/package-resources/home-widgets${
            queryString ? `?${queryString}` : ''
          }`;
          const targetUrl = `${getMainServerUrl()}${targetPath}`;

          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: buildMainServerProxyHeaders(req, {
              Accept: 'application/json',
            }),
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;

          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [UserChat] Failed to proxy home widgets:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load home widgets',
          });
        }
      }
    )
  );

  const addScopedUserPackageAssetRoute = (
    routePath: string,
    metricName: string,
    buildTargetPath: (req: RemoteAccessRequest) => string
  ): void => {
    apiRouter.get(
      routePath,
      userChatSecurity,
      requireTwoFactorSession,
      withMetrics(metricName, async (req: RemoteAccessRequest, res: Response) => {
        try {
          const requestedReferenceId =
            typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
          const scopedReferenceId =
            typeof req.query?.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
          if (!requestedReferenceId) {
            return res.status(400).json({
              success: false,
              error: 'workspaceId is required',
            });
          }
          if (scopedReferenceId && scopedReferenceId !== requestedReferenceId) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match the active scoped workspace',
            });
          }

          await proxyPackageResourceBinary(req, res, buildTargetPath(req));
        } catch (error) {
          console.error(`❌ [UserChat] Failed to proxy ${metricName}:`, error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load package resource asset',
          });
        }
      })
    );
  };

  addScopedUserPackageAssetRoute(
    '/system/package-resources/references/:workspaceId/assets/*assetPath',
    'GET /system/package-resources/references/:workspaceId/assets/*assetPath',
    req => {
      const rawAssetPath = Array.isArray(req.params?.assetPath)
        ? req.params.assetPath
            .map(segment => String(segment))
            .join('/')
            .trim()
        : typeof req.params?.assetPath === 'string'
          ? req.params.assetPath.trim()
          : typeof req.params?.['0'] === 'string'
            ? req.params['0'].trim()
            : '';
      const encodedAssetPath = rawAssetPath
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
      return `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/assets/${encodedAssetPath}`;
    }
  );

  addScopedUserPackageAssetRoute(
    '/system/package-resources/references/:workspaceId/icon',
    'GET /system/package-resources/references/:workspaceId/icon',
    req => `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/icon`
  );

  addScopedUserPackageAssetRoute(
    '/system/package-resources/references/:workspaceId/widgets/:widgetId/icon',
    'GET /system/package-resources/references/:workspaceId/widgets/:widgetId/icon',
    req =>
      `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/widgets/${encodeURIComponent(req.params.widgetId)}/icon`
  );

  addScopedUserPackageAssetRoute(
    '/system/package-resources/references/:workspaceId/widgets/:widgetId/media/:mediaIndex',
    'GET /system/package-resources/references/:workspaceId/widgets/:widgetId/media/:mediaIndex',
    req =>
      `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/widgets/${encodeURIComponent(req.params.widgetId)}/media/${encodeURIComponent(req.params.mediaIndex)}`
  );

  // Direct tool execution via AgentManagementService - no localhost HTTP proxy
  // This is more secure than exposing REST endpoints on localhost.
  // Support both:
  // - /agents/:agentId/tools/execute (canonical)
  // - /:agentId/tools/execute (SDK compatibility in some embedded runtimes)
  const handleDirectToolExecution = async (req: RemoteAccessRequest, res: Response) => {
    try {
      const scopedReferenceId = getScopedAglitReferenceId(req);
      const rawAgentId = typeof req.params?.agentId === 'string' ? req.params.agentId : '';
      const agentId = normalizeAgentIdForRouting(rawAgentId);

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }
      if (!isScopedReferenceAccessible(req.agent, scopedReferenceId)) {
        return res.status(403).json({
          success: false,
          error: 'agent_scope_mismatch',
          message: 'Requested agent does not belong to the active scoped workspace',
        });
      }

      const requestBody = asRecord(req.body);
      const paramsRecord = asRecord(requestBody?.params);
      const toolName = pickNonEmptyString(paramsRecord?.name)?.toLowerCase();
      const existingArgs = asRecord(paramsRecord?.arguments);
      const argsWithRemoteFocusPolicy =
        toolName === 'p1_task' ? withRemoteTaskRunFocusSuppressed(existingArgs) : existingArgs;
      const requestedReferenceId = pickNonEmptyString(
        req.query?.workspaceId,
        argsWithRemoteFocusPolicy?.workspaceId
      );
      if (hasScopedReferenceMismatch(requestedReferenceId, scopedReferenceId)) {
        return res.status(403).json({
          success: false,
          error: 'reference_scope_mismatch',
          message: 'Requested reference does not match the active scoped workspace',
        });
      }
      if (paramsRecord && scopedReferenceId) {
        paramsRecord.arguments = {
          ...(argsWithRemoteFocusPolicy ?? {}),
          workspaceId: scopedReferenceId,
        };
      } else if (paramsRecord && argsWithRemoteFocusPolicy) {
        paramsRecord.arguments = argsWithRemoteFocusPolicy;
      }

      console.log(`🔧 [UserChat] Direct tool execution for agent: ${agentId}`, {
        routePath: req.path,
      });

      if (agentId !== rawAgentId) {
        req.params = {
          ...(req.params ?? {}),
          agentId,
        };
      }

      // Resolve AgentManagementService and execute tool directly
      const agentManagementSvc =
        container.resolve<AgentManagementService>('AgentManagementService');

      // The executeAgentTool method reads agentId from req.params and body from req.body
      // It handles streaming responses and all tool execution logic internally
      return agentManagementSvc.executeAgentTool(req as any, res);
    } catch (error: any) {
      console.error('❌ [UserChat] Failed to execute tool:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to execute tool',
      });
    }
  };

  apiRouter.post(
    '/agents/:agentId/tools/execute',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('POST /agents/:agentId/tools/execute', handleDirectToolExecution)
  );

  apiRouter.post(
    '/:agentId/tools/execute',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics('POST /:agentId/tools/execute', handleDirectToolExecution)
  );

  // Proxy session-live-streams to main server - provides real-time session stream data
  apiRouter.get(
    '/session-live-streams/:agentId/:sessionId',
    userChatSecurity,
    requireTwoFactorSession,
    withMetrics(
      'GET /session-live-streams/:agentId/:sessionId',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const { agentId, sessionId } = req.params ?? {};

          if (!agentId || !sessionId) {
            return res.status(400).json({
              success: false,
              error: 'agentId and sessionId are required',
            });
          }

          const mainServerPort = getMainServerPort();
          const targetPath = `/session-live-streams/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}`;
          const targetUrl = `http://localhost:${mainServerPort}${targetPath}`;

          console.log(`🔄 [UserChat] Proxying session-live-streams to: ${targetUrl}`);

          const response = await fetch(targetUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
          });

          const contentType = response.headers.get('content-type') ?? '';
          let data: any;

          if (contentType.includes('application/json')) {
            data = await response.json().catch(() => ({}));
          } else {
            const text = await response.text().catch(() => '');
            data = { error: text || 'Unexpected response format' };
          }

          if (!response.ok) {
            console.error(
              `❌ [UserChat] session-live-streams proxy failed: ${response.status} ${response.statusText}`,
              data
            );
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error: any) {
          console.error('❌ [UserChat] Failed to proxy session-live-streams:', error);
          res.status(500).json({
            success: false,
            error: error?.message || 'Failed to fetch session live streams',
          });
        }
      }
    )
  );

  // ============================================================================
  // Remote Camera Endpoints
  // ============================================================================
  addRemoteCameraRoutes(apiRouter, {
    securityMiddleware: [userChatSecurity, requireTwoFactorSession],
    logPrefix: 'UserChat',
    getAgentId: req => req.query?.agentId as string | undefined,
  });

  addRemoteDesktopWebRtcRoutes(apiRouter, {
    securityMiddleware: [userChatSecurity, requireTwoFactorSession],
    logPrefix: 'UserChat',
  });

  // ============================================================================
  // Voice Session Endpoints (client-side audio capture, server-side processing)
  // ============================================================================
  addVoiceRoutes(apiRouter, {
    securityMiddleware: userChatSecurity,
    logPrefix: 'UserChat',
    getAgentId: req => req.query?.agentId as string | undefined,
  });

  // ============================================================================
  // Avatar Mimic Endpoints (motion capture from client device camera)
  // ============================================================================
  addMimicRoutes(apiRouter, {
    securityMiddleware: userChatSecurity,
    logPrefix: 'UserChat',
    getAgentId: req => req.query?.agentId as string | undefined,
  });

  return { staticRouter, apiRouter };
}
