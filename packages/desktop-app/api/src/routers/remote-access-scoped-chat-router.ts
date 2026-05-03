import * as fs from 'fs';
import { Request, Response, Router, NextFunction, type RequestHandler } from 'express';
import * as path from 'path';
import { container } from 'tsyringe';
import type { SessionContext, Task } from '@aglit-ai/types';
import {
  RemoteAccessRequest,
  remoteChatSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { DesktopService } from '../services/core/desktop-automation-service.js';
import { FileStorageManager } from '../services/core/file-storage-manager.js';
import { WindowRecordingService } from '../services/core/window/window-recording-service.js';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service.js';
import {
  RemoteAccessService,
  RemoteAccessChatConfig,
  PublicChatAuthMode,
  PUBLIC_CHAT_SESSION_COOKIE,
} from '../services/remote/remote-access-service.js';
import { ChatHistoryService } from '../services/chat/chat-history-service.js';
import { initializeAgentSession } from '../services/chat/session-init-service.js';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import { getAppBaseUrl, getRemoteInfraConfig } from '../config/remote-config.js';
import {
  SymmetricSessionCrypto,
  isEncryptedPayload,
  type EncryptedPayloadEnvelope,
} from '../services/remote/session-crypto.js';
import { getDatadogMetricsClient } from '../services/core/datadog-metrics.js';
import { addRemoteCameraRoutes } from './remote-camera-subrouter.js';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter.js';
import { addVoiceRoutes } from './voice-subrouter.js';
import { addMimicRoutes } from './mimic-subrouter.js';
import { getEffectiveScopedToolExecutionAgentId } from './remote-access-scoped-tool-execution.js';
import { BaseRouter } from '../utils/base-router.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../config/app-scheme.js';
import {
  AglitReferenceAccess,
  resolveAglitReferenceAccessByReferenceId,
  validateAgentOrAglitApiKey,
} from '../services/package/aglit-reference-api-key-service.js';
import { resolveManagedWorkspacePrimaryAgentId } from '../services/package/managed-aglit-pointer-service.js';
import { createDesktopPublicApiClient } from '../utils/public-api-client.js';
import {
  buildActiveSessionStateMap,
  type RecentConversationSummaryPayload,
  serializeRecentConversationSummaries,
} from '../services/chat/recent-conversation-summary.js';
import { getActiveProviderInvocations } from '../services/chat/chat-orchestrator-service.js';
import { TaskService } from '../services/task/task-service.js';
import { TaskSchedulerService } from '../services/task/task-scheduler-service.js';
import { getTaskWorkspaceId } from '../services/tool/first-party-providers/system/tools/workspace-scope.js';
import { AgentLearningService } from '../services/agent/agent-learning-service.js';
import { WarmSessionManager } from '../services/core/warm-session-manager.js';
import { SystemSettingsService } from '../services/system-settings-service.js';

const PUBLIC_CHAT_ENABLED = getRemoteInfraConfig().features.publicChatEnabled;
const SESSION_OWNER_HEADER = 'x-aglit-session-owner';
const SESSION_OWNER_QUERY_PARAM = 'sessionOwnerToken';
const LOGIN_LINK_QUERY_PARAM = 'loginToken';
const PUBLIC_CHAT_SESSION_HEADER = 'x-aglit-public-chat-session';
const REMOTE_CHAT_SUMMARY_OVERFETCH_LIMIT = 500;
const REMOTE_ACCESS_API_PREFIX = '/remote-access/api';

// Nonce tracking for replay prevention
const NONCE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes
const NONCE_CLEANUP_INTERVAL_MS = 60 * 1000; // Clean up every minute
const usedNonces = new Map<string, number>(); // nonce -> timestamp

// Periodically clean up expired nonces
setInterval(() => {
  const now = Date.now();
  for (const [nonce, timestamp] of usedNonces.entries()) {
    if (now - timestamp > NONCE_LIFETIME_MS) {
      usedNonces.delete(nonce);
    }
  }
}, NONCE_CLEANUP_INTERVAL_MS);

const getApiKeyService = () => container.resolve<ApiKeyService>('ApiKeyService');
const getRemoteAccessService = () => container.resolve<RemoteAccessService>('RemoteAccessService');
const getChatHistoryService = () => container.resolve(ChatHistoryService);
const getStorageManager = (): FileStorageManager => {
  try {
    return container.resolve<FileStorageManager>('FileStorageManager');
  } catch {
    return container.resolve<FileStorageManager>('StorageManager');
  }
};
const getMainServerPort = (): string => process.env.SERVER_PORT || process.env.PORT || '49117';
const getMainServerHost = (): string => {
  const configuredHost = (process.env.SERVER_HOST || '').trim();
  if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
    return configuredHost;
  }
  return '127.0.0.1';
};
const getMainServerUrl = (): string => `http://${getMainServerHost()}:${getMainServerPort()}`;
const getRemoteAccessServerUrl = (): string => {
  const configuredHost = (process.env.REMOTE_ACCESS_HOST || '').trim();
  const host =
    configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::'
      ? configuredHost
      : '127.0.0.1';
  const port = process.env.REMOTE_ACCESS_SERVER_PORT || '49118';
  return `http://${host}:${port}`;
};
const getWorkspaceChatsServerUrl = (): string => {
  const override = (process.env.AGLIT_WORKSPACE_CHATS_SERVER_URL || '').trim();
  return override.length > 0 ? override : getRemoteAccessServerUrl();
};
const FORWARDED_MAIN_SERVER_REMOTE_HEADERS = [
  'x-aglit-chat-reference',
  'x-aglit-public-chat-key',
  'x-aglit-api-key',
  'x-aglit-scoped-chat-reference',
  'x-aglit-session-owner',
  'x-aglit-public-chat-session',
  'x-aglit-remote-session',
  'x-aglit-remote-session-token',
  'cookie',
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

  const headerApiKey = req.get('x-api-key')?.trim();
  if (headerApiKey) {
    headers['x-api-key'] = headerApiKey;
    return headers;
  }

  const query = req.query as Record<string, unknown> | undefined;
  const queryApiKeyValue = Array.isArray(query?.apiKey)
    ? query?.apiKey[0]
    : Array.isArray(query?.api_key)
      ? query?.api_key[0]
      : (query?.apiKey ?? query?.api_key);
  if (typeof queryApiKeyValue === 'string' && queryApiKeyValue.trim().length > 0) {
    headers['x-api-key'] = queryApiKeyValue.trim();
  }

  return headers;
};

const hasLiveStreamDataForSession = (sessionDir: string): boolean => {
  const candidatePaths = [
    path.join(sessionDir, 'stream-state.json'),
    path.join(sessionDir, 'desktop-stream-state.json'),
    path.join(sessionDir, 'desktop-stream', 'state.json'),
    path.join(sessionDir, 'live-streams', 'state.json'),
    path.join(sessionDir, 'live-streams', 'events.jsonl'),
    path.join(sessionDir, 'preview-frame.jpg'),
    path.join(sessionDir, 'preview-frame.png'),
  ];

  for (const candidatePath of candidatePaths) {
    try {
      const stats = fs.statSync(candidatePath);
      if (stats.isFile() && stats.size > 0) {
        return true;
      }
    } catch {
      // Ignore missing candidate files and continue.
    }
  }

  const candidateDirectories = [
    path.join(sessionDir, 'desktop'),
    path.join(sessionDir, 'desktop-stream'),
    path.join(sessionDir, 'live-streams'),
  ];

  for (const candidateDirectory of candidateDirectories) {
    try {
      const entries = fs.readdirSync(candidateDirectory, { withFileTypes: true });
      if (entries.length > 0) {
        return true;
      }
    } catch {
      // Ignore missing candidate directories and continue.
    }
  }

  return false;
};

const doesSessionExistForAgent = (
  agentId: string | null | undefined,
  sessionId: string | null | undefined,
  storageManager: FileStorageManager | undefined
): boolean => {
  const trimmedAgentId = agentId?.trim() || '';
  const trimmedSessionId = sessionId?.trim() || '';
  if (!trimmedAgentId || !trimmedSessionId || !storageManager) {
    return false;
  }

  try {
    const sessionDir = path.join(
      storageManager.getFullFilePath(['agents'], { ensureParent: false }),
      trimmedAgentId,
      'sessions',
      trimmedSessionId
    );
    return fs.existsSync(sessionDir) && fs.statSync(sessionDir).isDirectory();
  } catch {
    return false;
  }
};

const resolveAgentIdForPersistedSession = (
  sessionId: string,
  explicitAgentId: string | undefined,
  storageManager: FileStorageManager | undefined
): string | null => {
  const trimmedExplicitAgentId = explicitAgentId?.trim();
  if (trimmedExplicitAgentId) {
    if (
      !storageManager ||
      doesSessionExistForAgent(trimmedExplicitAgentId, sessionId, storageManager)
    ) {
      return trimmedExplicitAgentId;
    }
  }

  const activeInvocation = getActiveProviderInvocations().find(
    snapshot => snapshot.sessionId === sessionId && typeof snapshot.agentId === 'string'
  );
  if (activeInvocation?.agentId) {
    return activeInvocation.agentId;
  }

  if (!storageManager) {
    return null;
  }

  try {
    const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
    if (!fs.existsSync(agentsRoot)) {
      return null;
    }

    const candidateAgents = fs
      .readdirSync(agentsRoot)
      .filter(entry => entry && !entry.startsWith('.'));
    const liveStreamCandidates: string[] = [];
    const fallbackCandidates: string[] = [];

    for (const candidateAgentId of candidateAgents) {
      const sessionDir = path.join(agentsRoot, candidateAgentId, 'sessions', sessionId);
      if (!fs.existsSync(sessionDir)) {
        continue;
      }
      if (hasLiveStreamDataForSession(sessionDir)) {
        liveStreamCandidates.push(candidateAgentId);
        continue;
      }
      fallbackCandidates.push(candidateAgentId);
    }

    const rankAgentCandidate = (candidateAgentId: string): number => {
      const trimmedCandidate = candidateAgentId.trim();
      const isExplicitMatch = Boolean(
        trimmedExplicitAgentId && trimmedCandidate === trimmedExplicitAgentId
      );
      const isRootAgent = trimmedCandidate === 'root-agent';

      if (isExplicitMatch && !isRootAgent) {
        return 0;
      }
      if (!isRootAgent) {
        return 1;
      }
      if (isExplicitMatch) {
        return 2;
      }
      return 3;
    };

    const sortCandidates = (candidates: string[]): string[] =>
      [...candidates].sort((left, right) => {
        const rankDiff = rankAgentCandidate(left) - rankAgentCandidate(right);
        if (rankDiff !== 0) {
          return rankDiff;
        }
        return left.localeCompare(right);
      });

    const sortedLiveStreamCandidates = sortCandidates(liveStreamCandidates);
    if (sortedLiveStreamCandidates.length > 0) {
      return sortedLiveStreamCandidates[0] ?? null;
    }

    const sortedFallbackCandidates = sortCandidates(fallbackCandidates);
    return sortedFallbackCandidates[0] ?? null;
  } catch (error) {
    console.warn(
      `⚠️ [PublicChat] Failed to infer persisted agent for scoped session ${sessionId}:`,
      error
    );
    return null;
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
      headers: buildMainServerProxyHeaders(
        req,
        bodyAllowed ? { 'Content-Type': 'application/json' } : {}
      ),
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
        `❌ [PublicChat] Desktop session proxy failed: ${response.status} ${response.statusText}`,
        data
      );
      res.status(response.status).json(data);
      return;
    }

    res.json(data);
  } catch (error) {
    console.error('❌ [PublicChat] Failed to proxy desktop session request:', error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to proxy desktop session request',
    });
  }
};

export interface RemoteAccessPublicChatRouters {
  staticRouter: Router;
  apiRouter: Router;
}

interface CreateRemoteAccessPublicChatRoutersOptions {
  scope?: 'public' | 'workspace';
}

interface ResolvedSession {
  authMode: PublicChatAuthMode | null;
  apiKey: string | null;
  authenticatedEmail: string | null;
  sessionId: string | null;
  cryptoEnabled: boolean;
  keyHint?: string;
  aglitAccess?: AglitReferenceAccess | null;
}

interface PublicRouteAuthResult {
  authMode: PublicChatAuthMode;
  apiKey: string | null;
  authenticatedEmail: string | null;
  sessionId: string | null;
  keyHint?: string;
  aglitAccess: AglitReferenceAccess | null;
}

type CachedPublicRouteAuthRequest = RemoteAccessRequest & {
  __cachedPublicRouteAuthResolved?: boolean;
  __cachedPublicRouteAuthResult?: PublicRouteAuthResult | null;
};

interface ScopedWorkspaceRouteContext {
  scopedReferenceId?: string;
  remoteAuth: NonNullable<SessionContext['remoteAuth']>;
}

const resolveScopedWorkspaceRouteContext = (
  req: RemoteAccessRequest,
  authResult: PublicRouteAuthResult,
  body?: unknown
): ScopedWorkspaceRouteContext => {
  const expectedReferenceId = extractExpectedAglitReferenceId(req, body ?? null);
  const validatedAglitAccess = authResult.aglitAccess ?? null;
  const scopedReferenceId =
    typeof validatedAglitAccess?.workspaceId === 'string' &&
    validatedAglitAccess.workspaceId.trim().length > 0
      ? validatedAglitAccess.workspaceId.trim()
      : expectedReferenceId;
  const remoteAuth =
    authResult.authMode === 'api_key'
      ? {
          authMode: 'api_key' as const,
          ...(validatedAglitAccess?.apiKeyId ? { apiKeyId: validatedAglitAccess.apiKeyId } : {}),
          ...(validatedAglitAccess?.apiKeyName
            ? { apiKeyName: validatedAglitAccess.apiKeyName }
            : {}),
          ...(authResult.keyHint ? { apiKeyHint: authResult.keyHint } : {}),
        }
      : {
          authMode: 'email' as const,
          ...(authResult.authenticatedEmail ? { userEmail: authResult.authenticatedEmail } : {}),
        };

  return {
    ...(scopedReferenceId ? { scopedReferenceId } : {}),
    remoteAuth,
  };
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

const getQueryValueFromReferer = (req: RemoteAccessRequest, ...keys: string[]): string | null => {
  const refererHeader = req.headers?.referer;
  if (typeof refererHeader !== 'string' || refererHeader.trim().length === 0) {
    return null;
  }
  try {
    const refererUrl = new URL(refererHeader);
    for (const key of keys) {
      const value = refererUrl.searchParams.get(key)?.trim();
      if (value) {
        return value;
      }
    }
  } catch {
    // Ignore malformed referer headers.
  }
  return null;
};

const getPublicChatSessionIdFromRequest = (req: RemoteAccessRequest): string | null => {
  const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
  const cookieSessionId =
    typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
      ? cookieSessionIdRaw.trim()
      : null;
  if (cookieSessionId) {
    return cookieSessionId;
  }

  const headerSessionId = sanitizeHeaderValue(req.headers?.[PUBLIC_CHAT_SESSION_HEADER]);
  if (headerSessionId) {
    return headerSessionId;
  }

  const querySessionId =
    sanitizeHeaderValue(req.query?.publicChatSessionId) ??
    sanitizeHeaderValue(req.query?.public_chat_session_id);
  if (querySessionId) {
    return querySessionId;
  }

  const refererSessionId = getQueryValueFromReferer(
    req,
    'publicChatSessionId',
    'public_chat_session_id'
  );
  if (refererSessionId) {
    return refererSessionId;
  }

  return null;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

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

const normalizePreviewFramePathForRemote = (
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
    const legacySessionPathMatch = normalizedSessionAssetInput.match(
      /^\/session-assets\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/
    );
    if (legacySessionPathMatch) {
      const agentId = decodeUriComponentSafe(legacySessionPathMatch[1] ?? '');
      const sessionId = decodeUriComponentSafe(legacySessionPathMatch[2] ?? '');
      const normalized = buildSessionAssetPathForRemote(
        agentId,
        sessionId,
        legacySessionPathMatch[3]?.split('/') ?? []
      );
      return normalized || undefined;
    }

    try {
      const parsed = new URL(normalizedSessionAssetInput, 'http://aglit.local');
      const match = parsed.pathname.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
      if (match) {
        const agentId = decodeUriComponentSafe(match[1]);
        const sessionId = decodeUriComponentSafe(match[2]);
        const restOfPath = match[3];

        const workspaceSessionFirst = (() => {
          const normalizedSessionCandidate = sessionId.toLowerCase();
          const hasRelativePath = restOfPath.trim().length > 0;
          const looksLikeWorkspaceSession = WORKSPACE_SESSION_FIRST_SEGMENTS.has(
            normalizedSessionCandidate
          );
          return hasRelativePath && looksLikeWorkspaceSession;
        })();
        if (workspaceSessionFirst) {
          return `/session-assets/${match[1]}/${match[2]}/${match[3]}${parsed.search}`;
        }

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
      // Fall through to legacy path parsing.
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

const withRemoteTaskRunFocusSuppressed = (body: unknown): Record<string, unknown> => {
  const payload = asRecord(body);
  if (!payload) {
    return {};
  }

  const params = asRecord(payload.params);
  if (!params || params.name !== 'p1_task') {
    return payload;
  }

  const args = asRecord(params.arguments);
  if (!args || args.action !== 'run') {
    return payload;
  }

  const executionContext = asRecord(args.executionContext);
  const nextExecutionContext = {
    ...(executionContext ?? {}),
    suppressDesktopFocus: true,
  };

  return {
    ...payload,
    params: {
      ...params,
      arguments: {
        ...args,
        executionContext: nextExecutionContext,
      },
    },
  };
};

const isTaskToolExecutionRequest = (body: unknown): boolean => {
  const payload = asRecord(body);
  if (!payload) {
    return false;
  }

  const params = asRecord(payload.params);
  if (typeof params?.name === 'string' && params.name.trim() === 'p1_task') {
    return true;
  }

  return typeof payload.toolName === 'string' && payload.toolName.trim() === 'p1_task';
};

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const createDirectToolSuccessResult = (
  data: Record<string, unknown>,
  message: string
): Record<string, unknown> => ({
  content: [{ type: 'text', text: message }],
  isError: false,
  _meta: {
    windowId: 'system',
    result: data,
  },
});

const createDirectToolErrorResult = (
  error: string,
  meta?: Record<string, unknown>
): Record<string, unknown> => ({
  content: [{ type: 'text', text: error }],
  isError: true,
  _meta: {
    windowId: 'system',
    error,
    ...(meta ?? {}),
  },
});

const isWorkspaceTaskAccessible = (
  task: Task,
  scopedWorkspaceId: string | undefined,
  defaultWorkspaceId: string | undefined
): boolean =>
  !scopedWorkspaceId || getTaskWorkspaceId(task, defaultWorkspaceId) === scopedWorkspaceId;

const INVALID_AGENT_ID_PREFIXES = ['vm-device:'];

const isInvalidAgentId = (agentId: string): boolean => {
  const trimmed = agentId.trim();
  return INVALID_AGENT_ID_PREFIXES.some(prefix => trimmed.startsWith(prefix));
};

const sanitizeExecutionAgentId = (agentId: unknown): string | null => {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  return trimmed.length > 0 && !isInvalidAgentId(trimmed) ? trimmed : null;
};

const buildDirectJsonRpcResponse = (
  requestBody: unknown,
  result: Record<string, unknown>
): Record<string, unknown> => ({
  jsonrpc: '2.0',
  id: asRecord(requestBody)?.id ?? null,
  result,
});

const writeWorkspaceTaskFastPathTrace = (event: string, payload?: Record<string, unknown>) => {
  try {
    fs.appendFileSync(
      '/tmp/aglit-workspace-task-fast-path.log',
      `${new Date().toISOString()} ${event}${payload ? ` ${JSON.stringify(payload)}` : ''}\n`
    );
  } catch {}
};

const tryHandleDirectWorkspaceTaskToolExecution = async (
  requestBody: Record<string, unknown>,
  scopedReferenceId: string | undefined,
  res: Response
): Promise<boolean> => {
  const paramsRecord = asRecord(requestBody.params);
  if (!paramsRecord || paramsRecord.name !== 'p1_task') {
    return false;
  }

  writeWorkspaceTaskFastPathTrace('inspect_request', { scopedReferenceId });
  console.error('🧪 [WorkspaceTaskFastPath] Inspecting p1_task request', {
    scopedReferenceId,
  });

  const args = asRecord(paramsRecord.arguments);
  const action = parseOptionalNonEmptyString(args?.action);
  if (!args || !action) {
    res
      .status(200)
      .json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolErrorResult('Task action is required for p1_task execution')
        )
      );
    return true;
  }

  const taskService = container.resolve(TaskService);
  const scheduler = container.resolve(TaskSchedulerService);
  const defaultWorkspaceId =
    parseOptionalNonEmptyString(args._defaultWorkspaceId) ??
    parseOptionalNonEmptyString(args.defaultWorkspaceId) ??
    scopedReferenceId;

  const resolveTask = async (): Promise<Task | null> => {
    const taskId = parseOptionalNonEmptyString(args.taskId);
    if (!taskId) {
      return null;
    }
    const task = await taskService.getTask(taskId);
    if (!task || !isWorkspaceTaskAccessible(task, scopedReferenceId, defaultWorkspaceId)) {
      return null;
    }
    return task;
  };

  switch (action) {
    case 'list': {
      writeWorkspaceTaskFastPathTrace('handle_list');
      console.error('🧪 [WorkspaceTaskFastPath] Handling list action');
      const tasks = (await taskService.listTasks()).filter(task =>
        isWorkspaceTaskAccessible(task, scopedReferenceId, defaultWorkspaceId)
      );
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'list',
              tasks,
            },
            'Listed tasks'
          )
        )
      );
      return true;
    }
    case 'run': {
      writeWorkspaceTaskFastPathTrace('handle_run', {
        taskId: typeof args.taskId === 'string' ? args.taskId : null,
        defaultWorkspaceId,
      });
      console.error('🧪 [WorkspaceTaskFastPath] Handling run action', {
        taskId: args.taskId,
        defaultWorkspaceId,
      });
      const task = await resolveTask();
      if (!task) {
        writeWorkspaceTaskFastPathTrace('task_missing', {
          taskId: typeof args.taskId === 'string' ? args.taskId : null,
          scopedReferenceId,
          defaultWorkspaceId,
        });
        console.error('🧪 [WorkspaceTaskFastPath] Task not found or inaccessible', {
          taskId: args.taskId,
          scopedReferenceId,
          defaultWorkspaceId,
        });
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task not found: ${String(args.taskId ?? '')}`)
            )
          );
        return true;
      }

      const triggerSource = args.triggerSource === 'scenario' ? 'scenario' : 'manual';
      const topLevelAgentId = parseOptionalNonEmptyString(args.agentId);
      const topLevelSessionId = parseOptionalNonEmptyString(args.sessionId);
      const topLevelProvider = parseOptionalNonEmptyString(args.provider);
      const requestedAutoApproveTools =
        typeof args.autoApproveTools === 'boolean' ? args.autoApproveTools : true;

      const runtimeParameters =
        args.parameters && typeof args.parameters === 'object' && !Array.isArray(args.parameters)
          ? (args.parameters as Record<string, unknown>)
          : undefined;
      const baseToolArguments =
        args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
          ? (args.arguments as Record<string, unknown>)
          : undefined;
      const executionContext =
        args.executionContext &&
        typeof args.executionContext === 'object' &&
        !Array.isArray(args.executionContext)
          ? (args.executionContext as Record<string, unknown>)
          : undefined;
      const toolArguments = {
        ...(baseToolArguments ?? {}),
        ...(topLevelProvider ? { provider: topLevelProvider } : {}),
      };
      const runtime = {
        ...(runtimeParameters ? { parameters: runtimeParameters } : {}),
        ...(Object.keys(toolArguments).length > 0 ? { toolArguments } : {}),
        taskExecution: {
          autoApproveTools: requestedAutoApproveTools,
        },
        toolExecutionContext: {
          ...(typeof executionContext?.agentId === 'string'
            ? { agentId: executionContext.agentId }
            : {}),
          ...(typeof executionContext?.sessionId === 'string'
            ? { sessionId: executionContext.sessionId }
            : {}),
          ...(typeof executionContext?.userHidden === 'boolean'
            ? { userHidden: executionContext.userHidden }
            : {}),
          ...(typeof executionContext?.hiddenFromConversation === 'boolean'
            ? { hiddenFromConversation: executionContext.hiddenFromConversation }
            : {}),
          ...(typeof executionContext?.suppressDesktopFocus === 'boolean'
            ? { suppressDesktopFocus: executionContext.suppressDesktopFocus }
            : {}),
          ...(topLevelAgentId ? { agentId: topLevelAgentId } : {}),
          ...(topLevelSessionId ? { sessionId: topLevelSessionId } : {}),
        },
      };

      writeWorkspaceTaskFastPathTrace('scheduler_start', {
        taskId: task.id,
        triggerSource,
      });
      console.error('🧪 [WorkspaceTaskFastPath] Invoking scheduler.runTaskNow', {
        taskId: task.id,
        triggerSource,
      });
      const runResult = await scheduler.runTaskNow(task.id, {
        triggerSource,
        ...(args.eventPayload !== undefined || args.eventType !== undefined
          ? {
              triggerEvent: {
                eventType: typeof args.eventType === 'string' ? args.eventType : undefined,
                payload: args.eventPayload,
              },
            }
          : {}),
        runtime,
      });

      writeWorkspaceTaskFastPathTrace('scheduler_return', {
        taskId: task.id,
        runId: runResult.runId,
        sessionId: runResult.sessionId ?? null,
      });
      console.error('🧪 [WorkspaceTaskFastPath] Scheduler returned', {
        taskId: task.id,
        runId: runResult.runId,
        sessionId: runResult.sessionId ?? null,
      });

      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'run',
              taskId: task.id,
              runId: runResult.runId,
              ...(runResult.sessionId ? { sessionId: runResult.sessionId } : {}),
            },
            'Started task'
          )
        )
      );
      writeWorkspaceTaskFastPathTrace('response_sent', {
        taskId: task.id,
      });
      console.error('🧪 [WorkspaceTaskFastPath] Response sent for run action', {
        taskId: task.id,
      });
      return true;
    }
    case 'list_runs': {
      const task = await resolveTask();
      if (!task) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task not found: ${String(args.taskId ?? '')}`)
            )
          );
        return true;
      }
      const runs = await taskService.getTaskRunList(task.id);
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'list_runs',
              taskId: task.id,
              runs: runs.runs ?? [],
            },
            'Listed task runs'
          )
        )
      );
      return true;
    }
    case 'get_run': {
      const task = await resolveTask();
      const runId = parseOptionalNonEmptyString(args.runId);
      if (!task) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task not found: ${String(args.taskId ?? '')}`)
            )
          );
        return true;
      }
      if (!runId) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult('runId is required for get_run action')
            )
          );
        return true;
      }
      const run = await taskService.getTaskRunDetail(task.id, runId);
      if (!run) {
        res
          .status(200)
          .json(
            buildDirectJsonRpcResponse(
              requestBody,
              createDirectToolErrorResult(`Task run not found: ${task.id}/${runId}`)
            )
          );
        return true;
      }
      res.status(200).json(
        buildDirectJsonRpcResponse(
          requestBody,
          createDirectToolSuccessResult(
            {
              success: true,
              action: 'get_run',
              taskId: task.id,
              run,
            },
            'Loaded task run'
          )
        )
      );
      return true;
    }
    default:
      return false;
  }
};

type FramePathLookup = {
  frameAgentId: string;
  frameSessionId: string;
  relativeFramePath: string;
  isWorkspaceSessionFirstShape: boolean;
};

const WORKSPACE_SESSION_FIRST_SEGMENTS = new Set([
  'desktop',
  'app',
  'apps',
  'browsers',
  'live-streams',
]);

const looksLikeWorkspaceSessionFirstFramePath = (
  candidateSessionOrAgent: string,
  relativeFramePath: string
): boolean => {
  const normalizedCandidate = candidateSessionOrAgent.trim().toLowerCase();
  if (!WORKSPACE_SESSION_FIRST_SEGMENTS.has(normalizedCandidate)) {
    return false;
  }
  return relativeFramePath.trim().length > 0;
};

const parseSessionAssetFramePath = (
  latestFramePath: string,
  fallbackAgentId?: string | null
): FramePathLookup | null => {
  if (!latestFramePath || latestFramePath.trim().length === 0) {
    return null;
  }

  const normalizedPath = latestFramePath.trim();
  const normalizedPathWithoutQuery = (normalizedPath.split('?')[0] ?? '').trim();
  const legacyDirectMatch = normalizedPathWithoutQuery.match(
    /^\/session-assets\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/i
  );
  if (legacyDirectMatch) {
    const frameAgentId = decodeUriComponentSafe(legacyDirectMatch[1] ?? '');
    const frameSessionId = decodeUriComponentSafe(legacyDirectMatch[2] ?? '');
    const relativeFramePath = legacyDirectMatch[3] ?? '';
    if (frameAgentId && frameSessionId && relativeFramePath) {
      return {
        frameAgentId,
        frameSessionId,
        relativeFramePath,
        isWorkspaceSessionFirstShape: false,
      };
    }
  }

  const directMatch = normalizedPathWithoutQuery.match(
    /^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/i
  );
  if (directMatch) {
    const frameAgentId = decodeUriComponentSafe(directMatch[1]);
    const frameSessionId = decodeUriComponentSafe(directMatch[2]);
    const relativeFramePath = directMatch[3] ?? '';
    if (!frameAgentId || !frameSessionId || !relativeFramePath) {
      return null;
    }
    if (looksLikeWorkspaceSessionFirstFramePath(frameSessionId, relativeFramePath)) {
      if (!fallbackAgentId) {
        return null;
      }

      return {
        frameAgentId: fallbackAgentId,
        frameSessionId: frameAgentId,
        relativeFramePath: `${frameSessionId}/${relativeFramePath}`,
        isWorkspaceSessionFirstShape: true,
      };
    }

    return {
      frameAgentId,
      frameSessionId,
      relativeFramePath,
      isWorkspaceSessionFirstShape: false,
    };
  }

  if (!fallbackAgentId) {
    return null;
  }

  // Workspace clients can emit session-first session-assets paths while resolving
  // agent id from session context.
  const workspaceMatch = normalizedPathWithoutQuery.match(/^\/session-assets\/([^/]+)\/(.+)$/i);
  if (!workspaceMatch) {
    return null;
  }

  const frameSessionId = decodeUriComponentSafe(workspaceMatch[1]);
  const relativeFramePath = workspaceMatch[2] ?? '';
  if (!frameSessionId || !relativeFramePath) {
    return null;
  }

  return {
    frameAgentId: fallbackAgentId,
    frameSessionId,
    relativeFramePath,
    isWorkspaceSessionFirstShape: true,
  };
};

export const __testOnly__ = {
  tryHandleDirectWorkspaceTaskToolExecution,
  parseSessionAssetFramePath,
  normalizePreviewFramePathForRemote,
};

const getSessionOwnerToken = (req: RemoteAccessRequest): string | null => {
  const headerValue = sanitizeHeaderValue(req.headers?.[SESSION_OWNER_HEADER]);
  if (headerValue) {
    return headerValue;
  }

  const queryValue = req.query?.[SESSION_OWNER_QUERY_PARAM];
  return sanitizeHeaderValue(queryValue);
};

const requirePublicSessionOwner = (
  req: RemoteAccessRequest,
  res: Response,
  sessionId: string
): boolean => {
  const agentId = req.agentId;
  if (!agentId) {
    res.status(400).json({ success: false, error: 'Agent ID is required' });
    return false;
  }

  const ownerToken = getSessionOwnerToken(req);
  if (!ownerToken) {
    res.status(403).json({
      success: false,
      error: 'session_owner_required',
      message: 'Session owner token is required for this request',
    });
    return false;
  }

  const remoteAccessService = getRemoteAccessService();
  const isValid = remoteAccessService.validatePublicChatSessionOwner(
    agentId,
    sessionId,
    ownerToken
  );
  if (!isValid) {
    res.status(403).json({
      success: false,
      error: 'session_owner_invalid',
      message: 'Session owner token is invalid or expired',
    });
    return false;
  }

  return true;
};

const getRequestedSessionId = (req: RemoteAccessRequest): string | null => {
  const queryValue = sanitizeHeaderValue(req.query?.sessionId);
  if (queryValue) {
    return queryValue;
  }
  return null;
};

const isWorkspaceScopedRequest = (req: RemoteAccessRequest): boolean => {
  const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl : '';
  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : '';
  return (
    baseUrl.startsWith('/workspaces') ||
    originalUrl.startsWith('/workspaces') ||
    baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX) ||
    originalUrl.startsWith(REMOTE_ACCESS_API_PREFIX)
  );
};

const normalizeComparable = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
};

const collectApiKeyAuthCandidates = (auth: PublicRouteAuthResult): string[] => {
  const values = [auth.aglitAccess?.apiKeyId, auth.aglitAccess?.apiKeyName, auth.keyHint]
    .map(candidate => normalizeComparable(candidate))
    .filter((candidate): candidate is string => Boolean(candidate));
  return Array.from(new Set(values));
};

const isSessionAuthorizedForPublicAuth = (
  sessionConversation: any,
  auth: PublicRouteAuthResult
): boolean => {
  const sessionContext =
    sessionConversation?.sessionContext && typeof sessionConversation.sessionContext === 'object'
      ? (sessionConversation.sessionContext as Record<string, unknown>)
      : null;
  const remoteAuth =
    sessionContext?.remoteAuth && typeof sessionContext.remoteAuth === 'object'
      ? (sessionContext.remoteAuth as Record<string, unknown>)
      : null;
  if (!remoteAuth) {
    // Back-compat path: older/imported sessions may not have remoteAuth metadata.
    // For now, treat the authenticated public principal (API key/email) as the filter.
    return true;
  }

  const expectedApiKeyCandidates = collectApiKeyAuthCandidates(auth);
  const sessionApiKeyCandidates = [
    normalizeComparable(remoteAuth.apiKeyId),
    normalizeComparable(remoteAuth.apiKeyName),
    normalizeComparable(remoteAuth.apiKeyHint),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const apiKeyMatches =
    expectedApiKeyCandidates.length > 0 &&
    sessionApiKeyCandidates.length > 0 &&
    sessionApiKeyCandidates.some(candidate => expectedApiKeyCandidates.includes(candidate));

  const expectedEmail = normalizeComparable(auth.authenticatedEmail);
  const sessionEmail = normalizeComparable(remoteAuth.userEmail);
  const emailMatches = Boolean(expectedEmail && sessionEmail && expectedEmail === sessionEmail);
  const hasComparableExpectedPrincipal =
    expectedApiKeyCandidates.length > 0 || Boolean(expectedEmail);
  const hasComparableSessionPrincipal = sessionApiKeyCandidates.length > 0 || Boolean(sessionEmail);

  if (!hasComparableExpectedPrincipal || !hasComparableSessionPrincipal) {
    // Filter-only back-compat: allow when we don't have enough comparable principal metadata.
    return true;
  }

  // Filter semantics: authorize if either authenticated principal (API key or email/OAuth email)
  // matches session remoteAuth metadata.
  return apiKeyMatches || emailMatches;
};

const issueSessionOwnerTokenForAuth = async (
  req: RemoteAccessRequest,
  sessionId: string,
  auth: PublicRouteAuthResult
): Promise<string | null> => {
  const requestedAgentId = req.agentId;
  if (!requestedAgentId) {
    return null;
  }

  const trimmedSessionId = sessionId.trim();
  if (!trimmedSessionId) {
    return null;
  }

  const remoteAccessResolvedAgentId = getRemoteAccessService().resolvePublicChatSessionAgentId(
    requestedAgentId,
    trimmedSessionId
  );
  const persistedResolvedAgentId = resolveAgentIdForPersistedSession(
    trimmedSessionId,
    undefined,
    getStorageManager()
  );
  const resolvedAgentId =
    persistedResolvedAgentId ?? remoteAccessResolvedAgentId ?? requestedAgentId;
  if (!resolvedAgentId) {
    return null;
  }

  const conversation = await getChatHistoryService().getConversationById(
    trimmedSessionId,
    resolvedAgentId,
    {
      includeMessages: false,
      includeToolExecutions: false,
      includeFullToolData: false,
    }
  );
  if (!conversation || !isSessionAuthorizedForPublicAuth(conversation, auth)) {
    return null;
  }

  try {
    return getRemoteAccessService().createPublicChatSessionOwner(resolvedAgentId, trimmedSessionId);
  } catch (error) {
    console.error('❌ [PublicChat] Failed to issue session owner token:', error);
    return null;
  }
};

const tryRestorePublicEmailSessionFromLoginLink = async (
  req: RemoteAccessRequest,
  res: Response,
  agentId: string,
  host: string | undefined,
  referenceAccess: AglitReferenceAccess | null
): Promise<{ sessionId: string; expiresAt: number; authenticatedEmail: string } | null> => {
  const loginToken =
    sanitizeHeaderValue(req.query?.[LOGIN_LINK_QUERY_PARAM]) ??
    getQueryValueFromReferer(req, LOGIN_LINK_QUERY_PARAM);
  if (!loginToken) {
    return null;
  }

  const requestedSessionId = getRequestedSessionId(req);
  const payload = getRemoteAccessService().consumePublicChatLoginLink(
    agentId,
    loginToken,
    requestedSessionId
  );
  if (!payload) {
    return null;
  }

  const remainingTtlMs = Math.max(1000, payload.expiresAt - Date.now());
  const restored = getRemoteAccessService().createPublicChatEmailSession(
    agentId,
    payload.authenticatedEmail,
    {
      aglitAccess: referenceAccess,
      ttlMs: remainingTtlMs,
    }
  );
  RemoteAccessChatPageService.setPublicChatSessionCookie(res, restored.sessionId, host);
  req.headers['x-aglit-user-email'] = payload.authenticatedEmail;

  return {
    sessionId: restored.sessionId,
    expiresAt: restored.expiresAt,
    authenticatedEmail: payload.authenticatedEmail,
  };
};

const validatePublicChatSessionForAuthRequest = (
  req: RemoteAccessRequest,
  agentId: string,
  sessionId: string
): {
  agentId: string;
  authMode: PublicChatAuthMode;
  apiKey: string | null;
  authenticatedEmail: string | null;
  expiresAt: number;
  cryptoEnabled: boolean;
  keyHint?: string;
  aglitAccess?: AglitReferenceAccess | null;
} | null => {
  const remoteAccessService = getRemoteAccessService();
  const directSession = remoteAccessService.validatePublicChatSession(agentId, sessionId);
  if (directSession) {
    return {
      agentId,
      ...directSession,
    };
  }

  const expectedReferenceId = extractExpectedAglitReferenceId(req);
  if (!expectedReferenceId) {
    return null;
  }

  const workspaceSession = remoteAccessService.validatePublicChatSessionByWorkspaceId(
    expectedReferenceId,
    sessionId
  );
  if (workspaceSession) {
    req.agentId = workspaceSession.agentId;
  }
  return workspaceSession;
};

async function resolveSessionApiKey(
  req: RemoteAccessRequest,
  res: Response
): Promise<ResolvedSession> {
  const remoteAccessService = getRemoteAccessService();
  const agentId = req.agentId!;
  let authMode: PublicChatAuthMode | null = null;

  let apiKey: string | null = readRequestApiKey(req);
  let authenticatedEmail: string | null =
    typeof req.headers['x-aglit-user-email'] === 'string'
      ? (req.headers['x-aglit-user-email'] as string).trim().toLowerCase()
      : null;

  const cookieSessionId = getPublicChatSessionIdFromRequest(req);

  const host = req.get('Host') ?? undefined;
  let cryptoEnabled = false;
  let keyHint: string | undefined;
  let aglitAccess: AglitReferenceAccess | null = null;

  if (cookieSessionId) {
    let session = remoteAccessService.validatePublicChatSession(agentId, cookieSessionId);
    if (!session) {
      const expectedReferenceId = extractExpectedAglitReferenceId(req, req.body);
      const workspaceSession = expectedReferenceId
        ? remoteAccessService.validatePublicChatSessionByWorkspaceId(
            expectedReferenceId,
            cookieSessionId
          )
        : null;
      if (workspaceSession) {
        session = workspaceSession;
        req.agentId = workspaceSession.agentId;
      }
    }
    if (session) {
      authMode = session.authMode;
      apiKey = session.authMode === 'api_key' ? session.apiKey : null;
      authenticatedEmail = session.authenticatedEmail;
      cryptoEnabled = session.cryptoEnabled;
      keyHint = session.keyHint;
      aglitAccess = session.aglitAccess ?? null;
      if (session.authMode === 'api_key' && apiKey) {
        req.headers['x-api-key'] = apiKey;
      } else {
        delete req.headers['x-api-key'];
      }
      if (authenticatedEmail) {
        req.headers['x-aglit-user-email'] = authenticatedEmail;
      }
      RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
    } else {
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
  }

  if (!authMode && apiKey) {
    authMode = 'api_key';
  }
  return {
    authMode,
    apiKey,
    authenticatedEmail,
    sessionId: cookieSessionId,
    cryptoEnabled,
    keyHint,
    aglitAccess,
  };
}

const extractExpectedAglitReferenceId = (
  req: RemoteAccessRequest,
  body?: unknown
): string | undefined => {
  const readPathnameValue = (pathname: string): string | undefined => {
    const match = pathname.match(/^\/remote-access\/workspaces\/([^/?#]+)/);
    if (!match?.[1]) {
      return undefined;
    }
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      return decoded.length > 0 ? decoded : undefined;
    } catch {
      const trimmed = match[1].trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
  };

  if (typeof req.params?.workspaceId === 'string' && req.params.workspaceId.trim().length > 0) {
    return req.params.workspaceId.trim();
  }

  const rawQuery = req.query?.workspaceId;
  const queryValue = Array.isArray(rawQuery) ? rawQuery[0] : rawQuery;
  if (typeof queryValue === 'string' && queryValue.trim().length > 0) {
    return queryValue.trim();
  }

  if (
    body &&
    typeof body === 'object' &&
    'workspaceId' in body &&
    typeof (body as { workspaceId?: unknown }).workspaceId === 'string' &&
    (body as { workspaceId: string }).workspaceId.trim().length > 0
  ) {
    return (body as { workspaceId: string }).workspaceId.trim();
  }

  const refererHeader = req.headers?.referer;
  if (typeof refererHeader === 'string') {
    try {
      const refererUrl = new URL(refererHeader);
      const fromReferer = readPathnameValue(refererUrl.pathname);
      if (fromReferer) {
        return fromReferer;
      }
    } catch {
      // Ignore malformed referer.
    }
  }

  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : req.url;
  if (typeof originalUrl === 'string' && originalUrl.length > 0) {
    try {
      const parsed = new URL(originalUrl, 'http://localhost');
      const fromPath = readPathnameValue(parsed.pathname);
      if (fromPath) {
        return fromPath;
      }
    } catch {
      const fromPath = readPathnameValue(originalUrl);
      if (fromPath) {
        return fromPath;
      }
    }
  }

  return undefined;
};

interface ResolvedPublicEmailAccess {
  authMode: PublicChatAuthMode;
  allowedEmailPatterns: string[];
  referenceAccess: AglitReferenceAccess | null;
}

const resolvePublicEmailAccess = async (
  req: RemoteAccessRequest,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  body?: unknown
): Promise<ResolvedPublicEmailAccess> => {
  const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
  const requestedApiKey = readRequestApiKey(req, body);
  const expectedReferenceId = extractExpectedAglitReferenceId(req, body);
  const referenceAccess = expectedReferenceId
    ? await resolveAglitReferenceAccessByReferenceId(expectedReferenceId, getStorageManager())
    : null;
  const referenceAllowedEmailPatterns = Array.isArray(
    referenceAccess?.remoteAccessAllowedEmailPatterns
  )
    ? referenceAccess.remoteAccessAllowedEmailPatterns
    : [];

  if (configuredAuthMode === 'email') {
    const configuredAllowedEmailPatterns = normalizeAllowedEmailPatterns(chatConfig);
    const allowedEmailPatterns =
      configuredAllowedEmailPatterns.length > 0
        ? configuredAllowedEmailPatterns
        : referenceAllowedEmailPatterns;
    return {
      authMode: requestedApiKey ? 'api_key' : 'email',
      allowedEmailPatterns,
      referenceAccess,
    };
  }

  if (!expectedReferenceId) {
    return {
      authMode: configuredAuthMode,
      allowedEmailPatterns: [],
      referenceAccess: null,
    };
  }
  const allowedEmailPatterns = referenceAllowedEmailPatterns;

  if (allowedEmailPatterns.length === 0) {
    return {
      authMode: configuredAuthMode,
      allowedEmailPatterns: [],
      referenceAccess,
    };
  }

  return {
    authMode: requestedApiKey ? 'api_key' : 'email',
    allowedEmailPatterns,
    referenceAccess,
  };
};

const loadChatResourcesWithTimeout = async (
  agentId: string,
  timeoutMs = 2_000
): Promise<{ chatConfig: RemoteAccessChatConfig | null; fullAgentConfig: unknown }> => {
  const timeoutPromise = new Promise<{ chatConfig: null; fullAgentConfig: { id: string } }>(
    resolve => {
      const timer = setTimeout(() => {
        resolve({
          chatConfig: null,
          fullAgentConfig: { id: agentId },
        });
      }, timeoutMs);
      timer.unref?.();
    }
  );

  try {
    return await Promise.race([
      RemoteAccessChatPageService.loadChatResources(agentId),
      timeoutPromise,
    ]);
  } catch (error) {
    console.warn('[PublicChat] Falling back to minimal chat resources after load failure', {
      agentId,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      chatConfig: null,
      fullAgentConfig: { id: agentId },
    };
  }
};

const readTrimmedQueryString = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const trimmed = entry.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
};

const getTrimmedQueryParam = (req: RemoteAccessRequest, key: string): string | undefined =>
  readTrimmedQueryString(req.query?.[key]);

const clearRequestApiKey = (req: RemoteAccessRequest): void => {
  delete req.headers['x-api-key'];
  delete req.headers['X-Api-Key'];
  const queryRecord = req.query as Record<string, unknown> | undefined;
  if (queryRecord) {
    delete queryRecord.apiKey;
    delete queryRecord.api_key;
  }
};

const readRequestApiKey = (req: RemoteAccessRequest, body?: unknown): string | null => {
  const headerApiKey =
    typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
  if (headerApiKey.length > 0) {
    return headerApiKey;
  }

  const queryApiKey = getTrimmedQueryParam(req, 'apiKey') ?? getTrimmedQueryParam(req, 'api_key');
  if (queryApiKey) {
    req.headers['x-api-key'] = queryApiKey;
    return queryApiKey;
  }

  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const bodyRecord = body as Record<string, unknown>;
    const bodyApiKey =
      (typeof bodyRecord.apiKey === 'string' && bodyRecord.apiKey.trim().length > 0
        ? bodyRecord.apiKey.trim()
        : '') ||
      (typeof bodyRecord.api_key === 'string' && bodyRecord.api_key.trim().length > 0
        ? bodyRecord.api_key.trim()
        : '');
    if (bodyApiKey.length > 0) {
      req.headers['x-api-key'] = bodyApiKey;
      return bodyApiKey;
    }
  }

  return null;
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

const sendBinaryFetchResponse = async (
  res: Response,
  response: globalThis.Response
): Promise<void> => {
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

const buildWorkspaceBrandingLogoFallbackUrl = (
  workspaceId: string,
  deviceId?: string | null
): string => {
  const search = new URLSearchParams({ workspaceId: workspaceId.trim() });
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (normalizedDeviceId) {
    search.set('deviceId', normalizedDeviceId);
  }
  return `${getAppBaseUrl().replace(/\/$/, '')}/api/workspace-branding/logo?${search.toString()}`;
};

const proxyDefaultAppLogo = async (res: Response): Promise<void> => {
  const localLogoCandidates = [
    path.resolve(__dirname, '../../../public/logo.png'),
    path.resolve(process.cwd(), 'packages/desktop-app/public/logo.png'),
    path.resolve(process.cwd(), 'public/logo.png'),
  ];
  for (const localLogoPath of localLogoCandidates) {
    if (fs.existsSync(localLogoPath)) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.type('png');
      res.status(200).send(fs.readFileSync(localLogoPath));
      return;
    }
  }

  const response = await fetch(`${getMainServerUrl()}/logo.png`, {
    method: 'GET',
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    res.status(response.status).send(text || 'Failed to load default application logo');
    return;
  }
  await sendBinaryFetchResponse(res, response);
};

const validatePublicRuntimeApiKey = async (
  agentId: string,
  apiKey: string,
  expectedReferenceId?: string
): Promise<{ isValid: boolean; aglitAccess?: AglitReferenceAccess }> => {
  const validation = await validateAgentOrAglitApiKey({
    agentId,
    apiKey,
    apiKeyService: getApiKeyService(),
    storageManager: getStorageManager(),
    expectedReferenceId,
  });

  if (!validation.valid) {
    return { isValid: false };
  }

  return {
    isValid: true,
    aglitAccess: validation.aglitAccess,
  };
};

const EMAIL_CANDIDATE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_EXACT_PATTERN_RE = EMAIL_CANDIDATE_RE;
const EMAIL_DOMAIN_WILDCARD_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;

const resolvePublicChatAuthMode = (
  chatConfig: RemoteAccessChatConfig | null | undefined
): PublicChatAuthMode => {
  if (chatConfig?.authMode === 'api_key') {
    return chatConfig.authMode;
  }
  if (chatConfig?.authMode === 'email') {
    return normalizeAllowedEmailPatterns(chatConfig).length > 0 ? 'email' : 'api_key';
  }
  return 'api_key';
};

const normalizeAllowedEmailPatterns = (
  chatConfig: RemoteAccessChatConfig | null | undefined
): string[] => {
  if (!Array.isArray(chatConfig?.allowedEmailPatterns)) {
    return [];
  }
  const unique = new Set<string>();
  for (const raw of chatConfig.allowedEmailPatterns) {
    if (typeof raw !== 'string') {
      continue;
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    if (!EMAIL_EXACT_PATTERN_RE.test(normalized) && !EMAIL_DOMAIN_WILDCARD_RE.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

const isEmailPatternMatch = (email: string, pattern: string): boolean => {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedEmail || !normalizedPattern) {
    return false;
  }
  if (!EMAIL_CANDIDATE_RE.test(normalizedEmail)) {
    return false;
  }
  if (EMAIL_DOMAIN_WILDCARD_RE.test(normalizedPattern)) {
    const domain = normalizedPattern.slice(2);
    return normalizedEmail.endsWith(`@${domain}`);
  }
  if (EMAIL_EXACT_PATTERN_RE.test(normalizedPattern)) {
    return normalizedEmail === normalizedPattern;
  }
  return false;
};

const isAllowedEmailForConfig = (
  email: string,
  chatConfig: RemoteAccessChatConfig | null | undefined
): boolean => {
  return isAllowedEmailForPatterns(email, normalizeAllowedEmailPatterns(chatConfig));
};

const isAllowedEmailForPatterns = (email: string, patterns: string[]): boolean => {
  const normalizedEmail = email.trim().toLowerCase();
  if (!EMAIL_CANDIDATE_RE.test(normalizedEmail)) {
    return false;
  }
  if (patterns.length === 0) {
    return false;
  }
  return patterns.some(pattern => isEmailPatternMatch(normalizedEmail, pattern));
};

const getSingleAllowedEmailDomain = (patterns: string[]): string | null => {
  const uniqueDomains = Array.from(
    new Set(
      patterns
        .map(pattern => {
          const normalized = pattern.trim().toLowerCase();
          if (EMAIL_DOMAIN_WILDCARD_RE.test(normalized)) {
            return normalized.slice(2);
          }
          const atIndex = normalized.lastIndexOf('@');
          return atIndex >= 0 ? normalized.slice(atIndex + 1) : null;
        })
        .filter((value): value is string => Boolean(value))
    )
  );
  return uniqueDomains.length === 1 ? uniqueDomains[0] : null;
};

const getTrustedOAuthEmail = (req: RemoteAccessRequest): string | null => {
  const candidates = [
    req.remoteUser?.email,
    req.headers['x-aglit-user-email'],
    req.headers['x-cloudflare-oauth-email'],
    req.headers['cf-access-authenticated-user-email'],
  ];
  for (const value of candidates) {
    const normalized = sanitizeHeaderValue(value);
    if (normalized && EMAIL_CANDIDATE_RE.test(normalized.toLowerCase())) {
      return normalized.toLowerCase();
    }
  }
  return null;
};

const fetchPublicApiEmailAuth = async (
  path: '/auth/email/request-code' | '/auth/email/verify-code',
  payload: Record<string, unknown>
): Promise<void> => {
  const input = payload as { email: string } | { email: string; code: string };
  try {
    await createDesktopPublicApiClient().invoke(path, input);
    return;
  } catch (error) {
    const isDevelopmentRuntime =
      process.env.AGLIT_RUNTIME_MODE === 'development' || process.env.NODE_ENV === 'development';
    if (!isDevelopmentRuntime) {
      throw error;
    }

    console.warn(
      '[PublicChat] Local public API email auth failed; retrying against canonical API',
      {
        path,
        error: error instanceof Error ? error.message : String(error),
      }
    );
    await createDesktopPublicApiClient('https://app.aglit.ai').invoke(path, input);
  }
};

const requestPublicApiEmailChallengeCode = async (email: string): Promise<void> => {
  await fetchPublicApiEmailAuth('/auth/email/request-code', { email });
};

const verifyPublicApiEmailChallengeCode = async (email: string, code: string): Promise<void> => {
  await fetchPublicApiEmailAuth('/auth/email/verify-code', { email, code });
};

const ensurePublicRouteAuth = async (
  req: RemoteAccessRequest,
  res: Response,
  chatConfig: RemoteAccessChatConfig | null | undefined,
  requestBody?: unknown
): Promise<PublicRouteAuthResult | null> => {
  const cachedReq = req as CachedPublicRouteAuthRequest;
  if (cachedReq.__cachedPublicRouteAuthResolved) {
    return cachedReq.__cachedPublicRouteAuthResult ?? null;
  }

  const initialAgentId = req.agentId!;
  const host = req.get('Host') ?? undefined;
  const expectedReferenceId = extractExpectedAglitReferenceId(req, requestBody ?? req.body);
  const requestApiKey = readRequestApiKey(req);

  const {
    authMode: initialAuthMode,
    allowedEmailPatterns,
    referenceAccess,
  } = await resolvePublicEmailAccess(req, chatConfig, requestBody ?? req.body);
  let authMode = initialAuthMode;
  const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
  const {
    authMode: sessionAuthMode,
    apiKey: initialApiKey,
    authenticatedEmail,
    sessionId,
    keyHint,
    aglitAccess: sessionAglitAccess,
  } = await resolveSessionApiKey(req, res);
  const resolvedAgentId = req.agentId!;
  const scopedReferenceIdForValidation =
    expectedReferenceId ??
    sessionAglitAccess?.workspaceId ??
    referenceAccess?.workspaceId ??
    undefined;
  const isWorkspaceRequest =
    Boolean(expectedReferenceId) ||
    (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));

  if (isWorkspaceRequest && authMode === 'api_key') {
    authMode = 'email';
  }

  let apiKey = initialApiKey;
  if (apiKey) {
    console.warn('[PublicChat] Validating session-backed API key', {
      initialAgentId,
      resolvedAgentId,
      expectedReferenceId: expectedReferenceId ?? null,
      scopedReferenceIdForValidation: scopedReferenceIdForValidation ?? null,
      sessionWorkspaceId: sessionAglitAccess?.workspaceId ?? null,
      referenceWorkspaceId: referenceAccess?.workspaceId ?? null,
      sessionIdPreview: sessionId ? sessionId.slice(0, 12) : null,
      requestPath: req.path,
    });
    const validation = await validatePublicRuntimeApiKey(
      resolvedAgentId,
      apiKey,
      scopedReferenceIdForValidation
    );
    if (
      !validation.isValid &&
      !isWorkspaceRequest &&
      !(requestApiKey && configuredAuthMode === 'email')
    ) {
      console.warn('[PublicChat] Session-backed API key validation failed', {
        initialAgentId,
        resolvedAgentId,
        expectedReferenceId: expectedReferenceId ?? null,
        scopedReferenceIdForValidation: scopedReferenceIdForValidation ?? null,
        sessionWorkspaceId: sessionAglitAccess?.workspaceId ?? null,
        referenceWorkspaceId: referenceAccess?.workspaceId ?? null,
        sessionIdPreview: sessionId ? sessionId.slice(0, 12) : null,
        requestPath: req.path,
      });
      if (sessionId) {
        getRemoteAccessService().revokePublicChatSession(resolvedAgentId, sessionId);
        RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
      }
      res.status(401).json({
        success: false,
        error: 'Invalid API key',
        requiresApiKey: true,
        authMode,
      });
      cachedReq.__cachedPublicRouteAuthResolved = true;
      cachedReq.__cachedPublicRouteAuthResult = null;
      return null;
    }

    if (
      !validation.isValid &&
      (isWorkspaceRequest || (requestApiKey && configuredAuthMode === 'email'))
    ) {
      console.warn('[PublicChat] Invalid API key in request; falling back to email auth', {
        initialAgentId,
        resolvedAgentId,
        expectedReferenceId: expectedReferenceId ?? null,
        requestPath: req.path,
        authMode,
        configuredAuthMode,
      });
      req.headers['x-api-key'] = '';
      apiKey = null;
      authMode = 'email';
    }

    if (validation.isValid) {
      const result: PublicRouteAuthResult = {
        authMode: 'api_key',
        apiKey,
        authenticatedEmail: null,
        sessionId,
        ...(keyHint ? { keyHint } : {}),
        aglitAccess: validation.aglitAccess ?? sessionAglitAccess ?? referenceAccess ?? null,
      };
      cachedReq.__cachedPublicRouteAuthResolved = true;
      cachedReq.__cachedPublicRouteAuthResult = result;
      return result;
    }
  }

  if (isWorkspaceRequest && sessionAuthMode === 'email' && sessionId && authenticatedEmail) {
    clearRequestApiKey(req);
    req.headers['x-aglit-user-email'] = authenticatedEmail;
    const result: PublicRouteAuthResult = {
      authMode: 'email',
      apiKey: null,
      authenticatedEmail,
      sessionId,
      aglitAccess: sessionAglitAccess ?? referenceAccess ?? null,
    };
    cachedReq.__cachedPublicRouteAuthResolved = true;
    cachedReq.__cachedPublicRouteAuthResult = result;
    return result;
  }

  if (
    sessionAuthMode !== 'email' ||
    !sessionId ||
    !authenticatedEmail ||
    !isAllowedEmailForPatterns(authenticatedEmail, allowedEmailPatterns)
  ) {
    const trustedOAuthEmail = getTrustedOAuthEmail(req);
    if (trustedOAuthEmail && isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)) {
      const created = getRemoteAccessService().createPublicChatEmailSession(
        resolvedAgentId,
        trustedOAuthEmail,
        {
          aglitAccess: referenceAccess,
        }
      );
      RemoteAccessChatPageService.setPublicChatSessionCookie(res, created.sessionId, host);
      clearRequestApiKey(req);
      req.headers['x-aglit-user-email'] = trustedOAuthEmail;
      const result: PublicRouteAuthResult = {
        authMode,
        apiKey: null,
        authenticatedEmail: trustedOAuthEmail,
        sessionId: created.sessionId,
        aglitAccess: referenceAccess,
      };
      cachedReq.__cachedPublicRouteAuthResolved = true;
      cachedReq.__cachedPublicRouteAuthResult = result;
      return result;
    }

    const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
      req,
      res,
      resolvedAgentId,
      host,
      referenceAccess
    );
    if (restoredLoginSession) {
      clearRequestApiKey(req);
      req.headers['x-aglit-user-email'] = restoredLoginSession.authenticatedEmail;
      const result: PublicRouteAuthResult = {
        authMode,
        apiKey: null,
        authenticatedEmail: restoredLoginSession.authenticatedEmail,
        sessionId: restoredLoginSession.sessionId,
        aglitAccess: referenceAccess,
      };
      cachedReq.__cachedPublicRouteAuthResolved = true;
      cachedReq.__cachedPublicRouteAuthResult = result;
      return result;
    }

    if (!isWorkspaceRequest && authMode === 'api_key') {
      res.status(401).json({
        success: false,
        error: 'Authentication required',
        requiresApiKey: true,
        authMode,
      });
      cachedReq.__cachedPublicRouteAuthResolved = true;
      cachedReq.__cachedPublicRouteAuthResult = null;
      return null;
    }

    if (sessionId) {
      getRemoteAccessService().revokePublicChatSession(resolvedAgentId, sessionId);
      RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
    }
    res.status(401).json({
      success: false,
      error: 'Authentication required',
      requiresEmail: true,
      authMode,
    });
    cachedReq.__cachedPublicRouteAuthResolved = true;
    cachedReq.__cachedPublicRouteAuthResult = null;
    return null;
  }

  clearRequestApiKey(req);
  req.headers['x-aglit-user-email'] = authenticatedEmail;
  const result: PublicRouteAuthResult = {
    authMode,
    apiKey: null,
    authenticatedEmail,
    sessionId,
    aglitAccess: sessionAglitAccess ?? referenceAccess ?? null,
  };
  cachedReq.__cachedPublicRouteAuthResolved = true;
  cachedReq.__cachedPublicRouteAuthResult = result;
  return result;
};

/**
 * Middleware that handles symmetric crypto for public chat sessions.
 * - Verifies HMAC signatures on requests
 * - Decrypts encrypted request bodies
 * - Encrypts response bodies
 */
function publicChatCryptoMiddleware(
  req: RemoteAccessRequest,
  res: Response,
  next: NextFunction
): void {
  const remoteAccessService = getRemoteAccessService();
  const agentId = req.agentId;

  if (!agentId) {
    return next();
  }

  const sessionId = getPublicChatSessionIdFromRequest(req);

  if (!sessionId) {
    return next();
  }

  const sessionCrypto = remoteAccessService.getPublicChatSessionCrypto(agentId, sessionId);
  if (!sessionCrypto) {
    // Session doesn't have crypto enabled, proceed normally
    return next();
  }

  // Get signature headers
  const nonce = req.headers['x-aglit-request-nonce'];
  const signature = req.headers['x-aglit-request-signature'];

  // If crypto is enabled, signature is required for mutating requests
  const requiresSignature = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);

  if (requiresSignature) {
    if (typeof nonce !== 'string' || typeof signature !== 'string') {
      res.status(401).json({
        error: 'signature_required',
        message: 'Request signature is required for this session',
        retryable: true,
      });
      return;
    }

    // Check nonce hasn't been used (replay prevention)
    if (usedNonces.has(nonce)) {
      res.status(401).json({
        error: 'nonce_reused',
        message: 'Request nonce has already been used',
        retryable: true,
      });
      return;
    }

    // Mark nonce as used
    usedNonces.set(nonce, Date.now());

    // Verify signature
    const bodyToVerify = req.body ? JSON.stringify(req.body) : '';
    const dataToVerify = Buffer.from(bodyToVerify + nonce, 'utf8');
    const signatureBuffer = Buffer.from(signature, 'base64');

    const verificationResult = sessionCrypto.verify(dataToVerify, signatureBuffer);
    if (!verificationResult.valid) {
      res.status(401).json({
        error: 'invalid_signature',
        message: 'Request signature verification failed',
        reason: verificationResult.reason,
        retryable: true,
      });
      return;
    }
  }

  // Decrypt request body if encrypted
  if (req.body && isEncryptedPayload(req.body)) {
    try {
      const decrypted = sessionCrypto.decrypt(req.body as EncryptedPayloadEnvelope);
      req.body = JSON.parse(decrypted.toString('utf8'));
    } catch (error) {
      console.error('[PublicChatCrypto] Failed to decrypt request body:', error);
      res.status(400).json({
        error: 'decryption_failed',
        message: 'Failed to decrypt request body',
      });
      return;
    }
  }

  // Intercept response to encrypt it
  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    try {
      const plaintext = Buffer.from(JSON.stringify(body), 'utf8');
      const encrypted = sessionCrypto.encrypt(plaintext);
      res.setHeader('X-Aglit-Key-Hint', sessionCrypto.getServerKeyInfo());
      res.setHeader('X-Aglit-Encrypted', 'true');
      return originalJson(encrypted);
    } catch (error) {
      console.error('[PublicChatCrypto] Failed to encrypt response:', error);
      return originalJson(body);
    }
  };

  next();
}

const AUTH_ROUTE = '/chats/auth';

export function createRemoteAccessScopedChatRouters(
  options: CreateRemoteAccessPublicChatRoutersOptions = {}
): RemoteAccessPublicChatRouters {
  const pageScope = options.scope ?? 'public';
  const isWorkspaceScope = pageScope === 'workspace';
  const shouldEnforceSessionOwner = pageScope !== 'workspace';
  const shouldValidateSessionOwnerForRequest = (
    req: RemoteAccessRequest,
    res: Response,
    sessionId: string
  ): boolean => {
    if (!shouldEnforceSessionOwner) {
      return true;
    }
    return requireSessionOwnerForScope(req, res, sessionId);
  };
  const scopedPublicChatCryptoMiddleware: NextFunction | RequestHandler = isWorkspaceScope
    ? (((_req, _res, next) => next()) as RequestHandler)
    : publicChatCryptoMiddleware;
  const staticRouter = Router();
  const apiRouter = Router();

  const ensureWorkspaceAgentId: RequestHandler = async (req, _res, next) => {
    if (!isWorkspaceScope) {
      return next();
    }

    const remoteReq = req as RemoteAccessRequest;
    const expectedReferenceId = extractExpectedAglitReferenceId(remoteReq, req.body);
    const publicChatSessionId = getPublicChatSessionIdFromRequest(remoteReq);
    if (publicChatSessionId) {
      const remoteAccessService = getRemoteAccessService();
      const workspaceValidatedSession = expectedReferenceId
        ? remoteAccessService.validatePublicChatSessionByWorkspaceId(
            expectedReferenceId,
            publicChatSessionId
          )
        : null;
      const resolvedSessionAgentId =
        workspaceValidatedSession?.agentId ??
        remoteAccessService.resolvePublicChatSessionAgentId(remoteReq.agentId, publicChatSessionId);
      if (resolvedSessionAgentId) {
        remoteReq.agentId = resolvedSessionAgentId;
        if (
          (remoteReq.query as Record<string, unknown> | undefined) &&
          !getTrimmedQueryParam(remoteReq, 'agentId')
        ) {
          (remoteReq.query as Record<string, unknown>).agentId = resolvedSessionAgentId;
        }
        return next();
      }
    }

    if (typeof remoteReq.agentId === 'string' && remoteReq.agentId.trim().length > 0) {
      return next();
    }

    if (!expectedReferenceId) {
      return next();
    }

    const workspaceAgentId = await resolveManagedWorkspacePrimaryAgentId(
      getStorageManager(),
      expectedReferenceId
    );
    if (!workspaceAgentId) {
      return next();
    }

    remoteReq.agentId = workspaceAgentId;
    if (
      (remoteReq.query as Record<string, unknown> | undefined) &&
      !getTrimmedQueryParam(remoteReq, 'agentId')
    ) {
      (remoteReq.query as Record<string, unknown>).agentId = workspaceAgentId;
    }
    if (
      (remoteReq.params as Record<string, unknown> | undefined) &&
      typeof remoteReq.params.agentId !== 'string'
    ) {
      (remoteReq.params as Record<string, unknown>).agentId = workspaceAgentId;
    }

    return next();
  };

  staticRouter.use(ensureWorkspaceAgentId);
  apiRouter.use(ensureWorkspaceAgentId);

  const normalizeWorkspacePublicAuthContext: RequestHandler = (req, _res, next) => {
    if (!isWorkspaceScope) {
      return next();
    }

    const remoteReq = req as RemoteAccessRequest;
    const expectedWorkspaceId = extractExpectedAglitReferenceId(remoteReq, req.body);
    if (!expectedWorkspaceId) {
      return next();
    }

    const queryRecord = (remoteReq.query as Record<string, unknown> | undefined) ?? undefined;
    const cookieSessionIdRaw = remoteReq.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
    const cookieSessionId =
      typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
        ? cookieSessionIdRaw.trim()
        : null;
    const headerSessionId = sanitizeHeaderValue(remoteReq.headers?.[PUBLIC_CHAT_SESSION_HEADER]);
    const querySessionId =
      sanitizeHeaderValue(remoteReq.query?.publicChatSessionId) ??
      sanitizeHeaderValue(remoteReq.query?.public_chat_session_id);

    const candidates = [cookieSessionId, headerSessionId, querySessionId].filter(
      (value, index, values): value is string => Boolean(value) && values.indexOf(value) === index
    );
    if (candidates.length === 0) {
      return next();
    }

    const remoteAccessService = getRemoteAccessService();
    for (const sessionId of candidates) {
      const validated = remoteAccessService.validatePublicChatSessionByWorkspaceId(
        expectedWorkspaceId,
        sessionId
      );
      if (!validated) {
        continue;
      }

      remoteReq.agentId = validated.agentId;
      remoteReq.headers[PUBLIC_CHAT_SESSION_HEADER] = sessionId;
      if (remoteReq.cookies) {
        remoteReq.cookies[PUBLIC_CHAT_SESSION_COOKIE] = sessionId;
      }
      if (queryRecord) {
        delete queryRecord.apiKey;
        delete queryRecord.api_key;
      }
      delete remoteReq.headers['x-api-key'];
      delete remoteReq.headers['X-Api-Key'];
      return next();
    }

    return next();
  };

  apiRouter.use(normalizeWorkspacePublicAuthContext);

  const preResolvePublicRouteAuth: RequestHandler = async (req, res, next) => {
    const normalizedPath = req.path.startsWith('/') ? req.path : `/${req.path}`;
    if (
      normalizedPath === AUTH_ROUTE ||
      normalizedPath === '/auth/email/request-code' ||
      normalizedPath === '/auth/email/verify-code'
    ) {
      return next();
    }

    const remoteReq = req as RemoteAccessRequest;
    try {
      const requestHasApiKey = Boolean(readRequestApiKey(remoteReq));
      const chatConfig = shouldLoadChatConfigForRequest(remoteReq, requestHasApiKey)
        ? (await loadChatResourcesWithTimeout(remoteReq.agentId!)).chatConfig
        : null;
      const authResult = await ensurePublicRouteAuth(remoteReq, res, chatConfig);
      if (!authResult) {
        return;
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };

  apiRouter.use(preResolvePublicRouteAuth);

  if (!PUBLIC_CHAT_ENABLED) {
    const unavailable = (_req: Request, res: Response) =>
      res.status(503).json({
        error: 'public_chat_disabled',
        message: 'Remote remote chat is disabled by configuration',
      });
    staticRouter.use(unavailable);
    apiRouter.use(unavailable);
    return { staticRouter, apiRouter };
  }

  const datadogClient = getDatadogMetricsClient();
  const parseMetricLabel = (label: string): { method: string | null; route: string | null } => {
    const [method, ...rest] = label.split(' ');
    const route = rest.join(' ').trim();
    return {
      method: method || null,
      route: route || null,
    };
  };
  const getStatusClass = (status: number): string => `${Math.floor(status / 100)}xx`;
  const isCreateChatRoute = (route: string): boolean =>
    route === '/chats/init' || route.endsWith('/chats/init');
  const shouldLoadChatConfigForRequest = (
    req: RemoteAccessRequest,
    requestHasApiKey: boolean,
    requestBody?: unknown
  ): boolean => {
    if (requestHasApiKey) {
      return false;
    }
    return !extractExpectedAglitReferenceId(req, requestBody ?? req.body);
  };
  const buildMetricTags = (params: {
    method: string;
    route: string;
    status: number;
    source: string;
  }): string[] => [
    `method:${params.method}`,
    `route:${params.route}`,
    `status:${params.status}`,
    `status_class:${getStatusClass(params.status)}`,
    `source:${params.source}`,
  ];

  const withMetrics =
    (
      label: string,
      handler: (req: RemoteAccessRequest, res: Response) => Promise<void | Response> | void
    ) =>
    async (req: RemoteAccessRequest, res: Response) => {
      const start = Date.now();
      let status = 200;
      try {
        await handler(req, res);
        status = res.statusCode || status;
      } catch (error) {
        status = res.statusCode || 500;
        throw error;
      } finally {
        if (datadogClient.enabled) {
          const parsed = parseMetricLabel(label);
          const method = parsed.method || req.method;
          const route = parsed.route || req.path || label;
          const tags = buildMetricTags({
            method,
            route,
            status,
            source: 'desktop-app',
          });
          const metrics = [
            {
              metric: 'aglit.public_api.request.count',
              type: 'count' as const,
              value: 1,
              tags,
            },
            {
              metric: 'aglit.public_api.request.latency_ms',
              type: 'distribution' as const,
              value: Date.now() - start,
              tags,
            },
          ];
          if (isCreateChatRoute(route)) {
            metrics.push({
              metric: 'aglit.public_api.chat.create',
              type: 'count' as const,
              value: 1,
              tags,
            });
          }
          if (status >= 400) {
            metrics.push({
              metric: 'aglit.public_api.request.error',
              type: 'count' as const,
              value: 1,
              tags,
            });
            if (isCreateChatRoute(route)) {
              metrics.push({
                metric: 'aglit.public_api.chat.create.error',
                type: 'count' as const,
                value: 1,
                tags,
              });
            }
          }
          void datadogClient.send(metrics);
        }
        console.log(
          `📡 [PublicChat] ${label} responded in ${Date.now() - start}ms (path=${req.path})`
        );
      }
    };

  const requireSessionOwnerForScope = (
    req: RemoteAccessRequest,
    res: Response,
    sessionId: string
  ): boolean => {
    const isWorkspaceRequest =
      pageScope === 'workspace' ||
      (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
    if (isWorkspaceRequest) {
      return true;
    }
    if (!shouldEnforceSessionOwner) {
      return true;
    }
    return requirePublicSessionOwner(req, res, sessionId);
  };

  const resolveScopedPublicSessionAgentId = (
    requestedAgentId: string | null | undefined,
    sessionId: string | null | undefined
  ): string | null => {
    const trimmedRequestedAgentId = requestedAgentId?.trim() || null;
    const trimmedSessionId = sessionId?.trim() || null;
    if (!trimmedSessionId) {
      return trimmedRequestedAgentId;
    }
    const remoteAccessResolvedAgentId = getRemoteAccessService().resolvePublicChatSessionAgentId(
      trimmedRequestedAgentId,
      trimmedSessionId
    );
    const persistedResolvedAgentId = resolveAgentIdForPersistedSession(
      trimmedSessionId,
      trimmedRequestedAgentId ?? undefined,
      getStorageManager()
    );

    if (
      remoteAccessResolvedAgentId &&
      persistedResolvedAgentId &&
      remoteAccessResolvedAgentId !== persistedResolvedAgentId
    ) {
      console.warn('[PublicChat] Scoped session agent mismatch; using persisted session owner', {
        sessionIdPreview: trimmedSessionId.slice(0, 12),
        requestedAgentId: trimmedRequestedAgentId,
        remoteAccessResolvedAgentId,
        persistedResolvedAgentId,
      });
    }

    return persistedResolvedAgentId ?? remoteAccessResolvedAgentId ?? trimmedRequestedAgentId;
  };

  const resolveScopedPublicDesktopAgentId = (
    requestedAgentId: string | null | undefined,
    sessionId: string | null | undefined
  ): string | null => {
    const trimmedRequestedAgentId = requestedAgentId?.trim() || null;
    return resolveScopedPublicSessionAgentId(trimmedRequestedAgentId, sessionId);
  };

  apiRouter.post(
    AUTH_ROUTE,
    remoteChatSecurity,
    withMetrics('POST /chats/auth', async (req, res) => {
      try {
        const agentId = req.agentId!;
        const remoteAccessService = getRemoteAccessService();
        const { chatConfig } = await loadChatResourcesWithTimeout(agentId);
        const host = req.get('Host') ?? undefined;
        const body = req.body as
          | {
              apiKey?: string;
              cryptoEnabled?: boolean;
              email?: string;
              code?: string;
              requestCode?: boolean;
              workspaceId?: string;
            }
          | undefined;
        const rawApiKey = body?.apiKey;
        const apiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
        const cryptoEnabled = body?.cryptoEnabled === true;
        const expectedReferenceId = extractExpectedAglitReferenceId(req, body ?? null);
        const {
          authMode: resolvedAuthMode,
          allowedEmailPatterns,
          referenceAccess,
        } = await resolvePublicEmailAccess(req, chatConfig, body ?? null);
        const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
        let authMode = resolvedAuthMode;
        const requestedApiKey = apiKey;
        const isWorkspaceRequest = Boolean(expectedReferenceId);
        const normalizedHost = (req.get('host') || req.hostname || '').trim().toLowerCase();
        const isLocalDevHost =
          normalizedHost === 'localhost' ||
          normalizedHost.startsWith('localhost:') ||
          normalizedHost === '127.0.0.1' ||
          normalizedHost.startsWith('127.0.0.1:') ||
          normalizedHost.endsWith('.localhost') ||
          normalizedHost.includes('.localhost:');
        const requestedEmail =
          typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
        const requestedCode = typeof body?.code === 'string' ? body.code.trim() : '';
        const requestedEmailFlow =
          body?.requestCode === true || requestedEmail.length > 0 || requestedCode.length > 0;

        const runEmailAuthFlow = async () => {
          const normalizedEmail =
            typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
          const normalizedCode = typeof body?.code === 'string' ? body.code.trim() : '';
          const isRequestCode = body?.requestCode === true;
          const cookieSessionId = getPublicChatSessionIdFromRequest(req);
          const existingSession =
            cookieSessionId != null
              ? validatePublicChatSessionForAuthRequest(req, agentId, cookieSessionId)
              : null;
          const existingEmailSessionMatches =
            existingSession?.authMode === 'email' &&
            typeof existingSession.authenticatedEmail === 'string' &&
            existingSession.authenticatedEmail.trim().toLowerCase() === normalizedEmail;
          const trustedOAuthEmail = getTrustedOAuthEmail(req);
          if (
            !isRequestCode &&
            !normalizedCode &&
            trustedOAuthEmail &&
            isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)
          ) {
            const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
              agentId,
              trustedOAuthEmail,
              {
                aglitAccess: referenceAccess,
              }
            );
            RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);
            return res.status(201).json({
              authenticated: true,
              authMode,
              requiresApiKey: false,
              requiresEmail: false,
              sessionId,
              expiresAt,
              authenticatedEmail: trustedOAuthEmail,
              aglitAccess: referenceAccess,
            });
          }

          if (!normalizedEmail || !EMAIL_CANDIDATE_RE.test(normalizedEmail)) {
            return res.status(400).json({
              error: 'invalid_email',
              message: 'A valid email is required.',
              authMode,
              requiresEmail: true,
            });
          }

          if (!isAllowedEmailForPatterns(normalizedEmail, allowedEmailPatterns)) {
            const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
            return res.status(403).json({
              error: 'email_not_allowed',
              message: allowedDomain
                ? `Use your @${allowedDomain} email to access this workspace.`
                : 'This email is not allowed for this workspace.',
              authMode,
              requiresEmail: true,
            });
          }

          if (isRequestCode) {
            await requestPublicApiEmailChallengeCode(normalizedEmail);
            return res.status(200).json({
              authenticated: false,
              authMode,
              requiresEmail: true,
              codeSent: true,
            });
          }

          if (!normalizedCode) {
            return res.status(400).json({
              error: 'code_required',
              message: 'Verification code is required.',
              authMode,
              requiresEmail: true,
            });
          }

          if (existingEmailSessionMatches && cookieSessionId) {
            RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
            return res.status(200).json({
              authenticated: true,
              authMode,
              requiresApiKey: false,
              requiresEmail: false,
              sessionId: cookieSessionId,
              expiresAt: existingSession.expiresAt,
              authenticatedEmail: normalizedEmail,
              aglitAccess: existingSession.aglitAccess ?? referenceAccess,
            });
          }

          try {
            await verifyPublicApiEmailChallengeCode(normalizedEmail, normalizedCode);
          } catch (error) {
            if (existingEmailSessionMatches && cookieSessionId) {
              RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
              return res.status(200).json({
                authenticated: true,
                authMode,
                requiresApiKey: false,
                requiresEmail: false,
                sessionId: cookieSessionId,
                expiresAt: existingSession.expiresAt,
                authenticatedEmail: normalizedEmail,
                aglitAccess: existingSession.aglitAccess ?? referenceAccess,
              });
            }
            return res.status(401).json({
              error: 'invalid_code',
              message:
                error instanceof Error && error.message.trim().length > 0
                  ? error.message
                  : 'Invalid or expired verification code.',
              authMode,
              requiresEmail: true,
            });
          }

          const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
            agentId,
            normalizedEmail,
            {
              aglitAccess: referenceAccess,
            }
          );
          RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);
          return res.status(201).json({
            authenticated: true,
            authMode,
            requiresApiKey: false,
            requiresEmail: false,
            sessionId,
            expiresAt,
            authenticatedEmail: normalizedEmail,
            aglitAccess: referenceAccess,
          });
        };

        if (isWorkspaceRequest && isLocalDevHost) {
          const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
          const localDevEmail =
            allowedDomain && allowedDomain.trim().length > 0
              ? `local-dev@${allowedDomain.trim().toLowerCase()}`
              : 'local-dev@example.com';
          const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
            agentId,
            localDevEmail,
            {
              aglitAccess: referenceAccess,
            }
          );
          RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);
          return res.status(201).json({
            authenticated: true,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: false,
            sessionId,
            expiresAt,
            authenticatedEmail: localDevEmail,
            aglitAccess: referenceAccess,
          });
        }

        if (isWorkspaceRequest && !apiKey) {
          authMode = 'email';
          return runEmailAuthFlow();
        }

        if (authMode === 'email' && !apiKey) {
          return runEmailAuthFlow();
        }

        if (!apiKey) {
          if (configuredAuthMode === 'email') {
            authMode = 'email';
            return runEmailAuthFlow();
          }
          return res.status(400).json({
            error: 'api_key_required',
            message: 'API key is required',
            authMode,
            requiresApiKey: true,
          });
        }

        const validation = await validatePublicRuntimeApiKey(agentId, apiKey, expectedReferenceId);
        if (!validation.isValid) {
          if (isWorkspaceRequest) {
            return res.status(401).json({
              authenticated: false,
              authMode: 'email',
              requiresApiKey: false,
              requiresEmail: true,
              ...(allowedEmailPatterns.length > 0 ? { allowedEmailPatterns } : {}),
              ...(referenceAccess ? { aglitAccess: referenceAccess } : {}),
            });
          }
          if (
            requestedApiKey &&
            (configuredAuthMode === 'email' || allowedEmailPatterns.length > 0)
          ) {
            console.warn(
              '[PublicChat] Invalid API key in POST /chats/auth; falling back to email auth',
              {
                agentId,
                configuredAuthMode,
                allowedEmailPatternsCount: allowedEmailPatterns.length,
                expectedReferenceId: expectedReferenceId ?? null,
                requestApiKeyLength: requestedApiKey.length,
              }
            );
            authMode = 'email';
            return runEmailAuthFlow();
          }
          return res.status(401).json({
            error: 'invalid_api_key',
            message: 'Invalid API key',
            authMode,
            requiresApiKey: true,
          });
        }

        const {
          sessionId,
          expiresAt,
          keyHint,
          cryptoEnabled: sessionCryptoEnabled,
        } = remoteAccessService.createPublicChatSession(agentId, apiKey, {
          cryptoEnabled,
          aglitAccess: validation.aglitAccess ?? null,
        });
        RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);

        res.status(201).json({
          authenticated: true,
          authMode,
          requiresApiKey: true,
          expiresAt,
          sessionId,
          cryptoEnabled: sessionCryptoEnabled,
          keyHint: sessionCryptoEnabled ? keyHint : undefined,
          aglitAccess: validation.aglitAccess ?? null,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to create session:', error);
        res.status(500).json({
          error: 'session_creation_failed',
          message: 'Failed to create remote chat session',
        });
      }
    })
  );

  apiRouter.get(
    AUTH_ROUTE,
    remoteChatSecurity,
    withMetrics('GET /chats/auth', async (req, res) => {
      try {
        try {
          fs.appendFileSync(
            '/tmp/aglit-audit-auth-entry.log',
            `${JSON.stringify({
              at: new Date().toISOString(),
              route: 'GET /chats/auth',
              query: req.query ?? null,
              originalUrl: req.originalUrl ?? null,
              baseUrl: req.baseUrl ?? null,
            })}\n`
          );
        } catch {
          // Ignore debug logging failures.
        }
        const agentId = req.agentId!;
        const remoteAccessService = getRemoteAccessService();
        const { chatConfig } = await loadChatResourcesWithTimeout(agentId);
        const host = req.get('Host') ?? undefined;
        const {
          authMode: initialAuthMode,
          allowedEmailPatterns,
          referenceAccess,
        } = await resolvePublicEmailAccess(req, chatConfig);
        let authMode = initialAuthMode;
        const configuredAuthMode = resolvePublicChatAuthMode(chatConfig);
        const maybeAttachRequestedSessionOwnerToken = async (
          payload: Record<string, unknown>,
          auth: PublicRouteAuthResult
        ): Promise<Record<string, unknown>> => {
          if (!shouldEnforceSessionOwner) {
            return payload;
          }
          const requestedSessionId = getRequestedSessionId(req);
          if (!requestedSessionId) {
            return payload;
          }
          const ownerToken = await issueSessionOwnerTokenForAuth(req, requestedSessionId, auth);
          if (!ownerToken) {
            return payload;
          }
          return {
            ...payload,
            sessionOwnerSessionId: requestedSessionId,
            sessionOwnerToken: ownerToken,
          };
        };

        const isWorkspaceAuthRequest =
          Boolean(extractExpectedAglitReferenceId(req)) ||
          (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
        if (isWorkspaceAuthRequest) {
          const normalizedHost = (req.get('host') || req.hostname || '').trim().toLowerCase();
          const isLocalDevHost =
            normalizedHost === 'localhost' ||
            normalizedHost.startsWith('localhost:') ||
            normalizedHost === '127.0.0.1' ||
            normalizedHost.startsWith('127.0.0.1:') ||
            normalizedHost.endsWith('.localhost') ||
            normalizedHost.includes('.localhost:');
          if (isLocalDevHost) {
            const allowedDomain = getSingleAllowedEmailDomain(allowedEmailPatterns);
            const localDevEmail =
              allowedDomain && allowedDomain.trim().length > 0
                ? `local-dev@${allowedDomain.trim().toLowerCase()}`
                : 'local-dev@example.com';
            const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
              agentId,
              localDevEmail,
              {
                aglitAccess: referenceAccess,
              }
            );
            RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);
            const payload = await maybeAttachRequestedSessionOwnerToken(
              {
                authenticated: true,
                authMode: 'email',
                requiresApiKey: false,
                requiresEmail: false,
                sessionId,
                expiresAt,
                authenticatedEmail: localDevEmail,
                aglitAccess: referenceAccess ?? null,
              },
              {
                authMode: 'email',
                apiKey: null,
                authenticatedEmail: localDevEmail,
                sessionId,
                aglitAccess: referenceAccess ?? null,
              }
            );
            return res.json(payload);
          }

          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const payload = await maybeAttachRequestedSessionOwnerToken(
            {
              authenticated: true,
              authMode: authResult.authMode,
              requiresApiKey: authResult.authMode === 'api_key',
              requiresEmail: false,
              ...(authResult.sessionId ? { sessionId: authResult.sessionId } : {}),
              ...(authResult.authenticatedEmail
                ? { authenticatedEmail: authResult.authenticatedEmail }
                : {}),
              ...(authResult.apiKey ? { cryptoEnabled: false } : {}),
              aglitAccess: authResult.aglitAccess ?? referenceAccess ?? null,
            },
            authResult
          );
          return res.json(payload);
        }

        const cookieSessionId = getPublicChatSessionIdFromRequest(req);

        if (!cookieSessionId) {
          const requestApiKey = readRequestApiKey(req);
          if (requestApiKey) {
            const validation = await validatePublicRuntimeApiKey(
              agentId,
              requestApiKey,
              extractExpectedAglitReferenceId(req)
            );
            if (validation.isValid) {
              const created = remoteAccessService.createPublicChatSession(agentId, requestApiKey, {
                cryptoEnabled: false,
                aglitAccess: validation.aglitAccess ?? referenceAccess ?? null,
              });
              RemoteAccessChatPageService.setPublicChatSessionCookie(res, created.sessionId, host);
              const payload = await maybeAttachRequestedSessionOwnerToken(
                {
                  authenticated: true,
                  authMode: 'api_key',
                  requiresApiKey: true,
                  expiresAt: created.expiresAt,
                  sessionId: created.sessionId,
                  cryptoEnabled: created.cryptoEnabled,
                  keyHint: created.cryptoEnabled ? created.keyHint : undefined,
                  aglitAccess: validation.aglitAccess ?? referenceAccess ?? null,
                },
                {
                  authMode: 'api_key',
                  apiKey: requestApiKey,
                  authenticatedEmail: null,
                  sessionId: created.sessionId,
                  keyHint: created.keyHint,
                  aglitAccess: validation.aglitAccess ?? referenceAccess ?? null,
                }
              );
              return res.json(payload);
            }

            if (configuredAuthMode === 'email') {
              authMode = 'email';
            }
          }

          if (authMode === 'email') {
            const trustedOAuthEmail = getTrustedOAuthEmail(req);
            if (
              trustedOAuthEmail &&
              isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)
            ) {
              const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
                agentId,
                trustedOAuthEmail,
                {
                  aglitAccess: referenceAccess,
                }
              );
              RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);
              const payload = await maybeAttachRequestedSessionOwnerToken(
                {
                  authenticated: true,
                  authMode,
                  requiresApiKey: false,
                  requiresEmail: false,
                  expiresAt,
                  sessionId,
                  authenticatedEmail: trustedOAuthEmail,
                  aglitAccess: referenceAccess,
                },
                {
                  authMode,
                  apiKey: null,
                  authenticatedEmail: trustedOAuthEmail,
                  sessionId,
                  aglitAccess: referenceAccess,
                }
              );
              return res.json(payload);
            }

            const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
              req,
              res,
              agentId,
              host,
              referenceAccess
            );
            if (restoredLoginSession) {
              const payload = await maybeAttachRequestedSessionOwnerToken(
                {
                  authenticated: true,
                  authMode,
                  requiresApiKey: false,
                  requiresEmail: false,
                  expiresAt: restoredLoginSession.expiresAt,
                  sessionId: restoredLoginSession.sessionId,
                  authenticatedEmail: restoredLoginSession.authenticatedEmail,
                  aglitAccess: referenceAccess,
                },
                {
                  authMode,
                  apiKey: null,
                  authenticatedEmail: restoredLoginSession.authenticatedEmail,
                  sessionId: restoredLoginSession.sessionId,
                  aglitAccess: referenceAccess,
                }
              );
              return res.json(payload);
            }
          }
          return res.status(401).json({
            authenticated: false,
            authMode,
            requiresApiKey: authMode === 'api_key',
            requiresEmail: authMode === 'email',
          });
        }

        const session = validatePublicChatSessionForAuthRequest(req, agentId, cookieSessionId);
        if (!session) {
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
          if (authMode === 'email') {
            const trustedOAuthEmail = getTrustedOAuthEmail(req);
            if (
              trustedOAuthEmail &&
              isAllowedEmailForPatterns(trustedOAuthEmail, allowedEmailPatterns)
            ) {
              const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
                agentId,
                trustedOAuthEmail,
                {
                  aglitAccess: referenceAccess,
                }
              );
              RemoteAccessChatPageService.setPublicChatSessionCookie(res, sessionId, host);
              const payload = await maybeAttachRequestedSessionOwnerToken(
                {
                  authenticated: true,
                  authMode,
                  requiresApiKey: false,
                  requiresEmail: false,
                  expiresAt,
                  sessionId,
                  authenticatedEmail: trustedOAuthEmail,
                  aglitAccess: referenceAccess,
                },
                {
                  authMode,
                  apiKey: null,
                  authenticatedEmail: trustedOAuthEmail,
                  sessionId,
                  aglitAccess: referenceAccess,
                }
              );
              return res.json(payload);
            }

            const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
              req,
              res,
              agentId,
              host,
              referenceAccess
            );
            if (restoredLoginSession) {
              const payload = await maybeAttachRequestedSessionOwnerToken(
                {
                  authenticated: true,
                  authMode,
                  requiresApiKey: false,
                  requiresEmail: false,
                  expiresAt: restoredLoginSession.expiresAt,
                  sessionId: restoredLoginSession.sessionId,
                  authenticatedEmail: restoredLoginSession.authenticatedEmail,
                  aglitAccess: referenceAccess,
                },
                {
                  authMode,
                  apiKey: null,
                  authenticatedEmail: restoredLoginSession.authenticatedEmail,
                  sessionId: restoredLoginSession.sessionId,
                  aglitAccess: referenceAccess,
                }
              );
              return res.json(payload);
            }
          }
          return res.status(401).json({
            authenticated: false,
            authMode,
            requiresApiKey: authMode === 'api_key',
            requiresEmail: authMode === 'email',
          });
        }

        if (session.authMode === 'api_key' && session.apiKey) {
          const expectedReferenceId =
            extractExpectedAglitReferenceId(req) ??
            (session.aglitAccess?.workspaceId ? session.aglitAccess.workspaceId : undefined);
          const validation = await validatePublicRuntimeApiKey(
            session.agentId,
            session.apiKey,
            expectedReferenceId
          );
          if (!validation.isValid) {
            remoteAccessService.revokePublicChatSession(session.agentId, cookieSessionId);
            RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            return res.status(401).json({
              authenticated: false,
              authMode,
              requiresApiKey: authMode === 'api_key',
              requiresEmail: authMode === 'email',
            });
          }

          RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
          const payload = await maybeAttachRequestedSessionOwnerToken(
            {
              authenticated: true,
              authMode: 'api_key',
              requiresApiKey: true,
              expiresAt: session.expiresAt,
              sessionId: cookieSessionId,
              cryptoEnabled: session.cryptoEnabled,
              keyHint: session.cryptoEnabled ? session.keyHint : undefined,
              aglitAccess: validation.aglitAccess ?? referenceAccess ?? null,
            },
            {
              authMode: 'api_key',
              apiKey: session.apiKey,
              authenticatedEmail: null,
              sessionId: cookieSessionId,
              keyHint: session.keyHint,
              aglitAccess: validation.aglitAccess ?? referenceAccess ?? null,
            }
          );
          return res.json(payload);
        }

        if (authMode === 'email') {
          const sessionEmail = session.authenticatedEmail ?? null;
          if (
            !sessionEmail ||
            session.authMode !== 'email' ||
            !isAllowedEmailForPatterns(sessionEmail, allowedEmailPatterns)
          ) {
            const restoredLoginSession = await tryRestorePublicEmailSessionFromLoginLink(
              req,
              res,
              agentId,
              host,
              referenceAccess
            );
            if (restoredLoginSession) {
              const payload = await maybeAttachRequestedSessionOwnerToken(
                {
                  authenticated: true,
                  authMode,
                  requiresApiKey: false,
                  requiresEmail: false,
                  expiresAt: restoredLoginSession.expiresAt,
                  sessionId: restoredLoginSession.sessionId,
                  authenticatedEmail: restoredLoginSession.authenticatedEmail,
                  aglitAccess: referenceAccess,
                },
                {
                  authMode,
                  apiKey: null,
                  authenticatedEmail: restoredLoginSession.authenticatedEmail,
                  sessionId: restoredLoginSession.sessionId,
                  aglitAccess: referenceAccess,
                }
              );
              return res.json(payload);
            }

            console.warn('[PublicChat] Email session invalid during auth validation', {
              agentId: session.agentId,
              sessionIdPreview: cookieSessionId.slice(0, 12),
              sessionAuthMode: session.authMode,
              sessionEmail,
              allowedEmailPatterns,
              workspaceId: session.aglitAccess?.workspaceId ?? referenceAccess?.workspaceId ?? null,
            });
            remoteAccessService.revokePublicChatSession(session.agentId, cookieSessionId);
            RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            return res.status(401).json({
              authenticated: false,
              authMode,
              requiresEmail: true,
            });
          }

          RemoteAccessChatPageService.setPublicChatSessionCookie(res, cookieSessionId, host);
          const payload = await maybeAttachRequestedSessionOwnerToken(
            {
              authenticated: true,
              authMode,
              requiresApiKey: false,
              requiresEmail: false,
              expiresAt: session.expiresAt,
              sessionId: cookieSessionId,
              authenticatedEmail: sessionEmail,
              aglitAccess: session.aglitAccess ?? referenceAccess ?? null,
            },
            {
              authMode,
              apiKey: null,
              authenticatedEmail: sessionEmail,
              sessionId: cookieSessionId,
              aglitAccess: session.aglitAccess ?? referenceAccess ?? null,
            }
          );
          return res.json(payload);
        }
        return res.status(401).json({
          authenticated: false,
          authMode,
          requiresApiKey: authMode === 'api_key',
          requiresEmail: authMode !== 'api_key',
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to validate session:', error);
        res.status(500).json({
          error: 'session_validation_failed',
          message: 'Failed to validate remote chat session',
        });
      }
    })
  );

  staticRouter.get(
    ['/', '/:workspaceId'],
    remoteChatSecurity,
    async (req: RemoteAccessRequest, res: Response) => {
      const host = req.get('Host');
      console.log(`💬 [PublicChat] Chat page request from: ${host}`);

      try {
        const agentId = req.agentId!;
        const agent = req.agent!;
        const host = req.get('Host') ?? undefined;
        const { chatConfig, fullAgentConfig } =
          await RemoteAccessChatPageService.loadChatResources(agentId);
        const { authMode, allowedEmailPatterns, referenceAccess } = await resolvePublicEmailAccess(
          req,
          chatConfig
        );
        const { apiKey, sessionId } = await resolveSessionApiKey(req, res);
        const session = sessionId
          ? getRemoteAccessService().validatePublicChatSession(agentId, sessionId)
          : null;
        let aglitAccess: AglitReferenceAccess | null = referenceAccess;

        if (authMode === 'api_key' && apiKey) {
          const validation = await validatePublicRuntimeApiKey(
            agentId,
            apiKey,
            extractExpectedAglitReferenceId(req)
          );
          if (!validation.isValid) {
            const remoteAccessService = getRemoteAccessService();
            if (sessionId) {
              remoteAccessService.revokePublicChatSession(agentId, sessionId);
            }
            RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Invalid API key',
            });
          }
          aglitAccess = validation.aglitAccess ?? referenceAccess ?? null;
        } else if (authMode === 'api_key' && !apiKey) {
          console.log('🔐 [PublicChat] No API key provided; page will render login prompt.');
        } else if (
          authMode === 'email' &&
          session &&
          (session.authMode !== 'email' ||
            !session.authenticatedEmail ||
            !isAllowedEmailForPatterns(session.authenticatedEmail, allowedEmailPatterns))
        ) {
          if (sessionId) {
            getRemoteAccessService().revokePublicChatSession(agentId, sessionId);
          }
          RemoteAccessChatPageService.clearPublicChatSessionCookie(res, host);
        }

        // Note: We intentionally do NOT set activeSessionId here.
        // The sessionId from resolveSessionApiKey is the AUTH session ID (cookie-based),
        // not a conversation session ID. Setting it would cause the client to try to
        // load a non-existent conversation. Conversation sessions are created via
        // POST /chats/init and managed by the client.

        const renderAgent = fullAgentConfig ?? agent;
        await RemoteAccessChatPageService.renderChatPage({
          agentId,
          agent: renderAgent,
          chatConfig,
          res,
          scope: pageScope,
          aglitAccess,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Error serving chat page:', error);
        if (error instanceof Error && error.message === 'Failed to load chat interface') {
          res.status(500).send('Failed to load chat interface');
        } else {
          res.status(500).json({
            error: 'chat_render_failed',
            message: 'Failed to render chat page',
          });
        }
      }
    }
  );

  // Stop a running chat session
  apiRouter.post(
    '/chats/:sessionId/stop',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'Session ID is required' });
      }

      if (!requireSessionOwnerForScope(req, res, sessionId)) {
        return;
      }

      console.log(`🛑 [PublicChat] Stopping chat session: ${sessionId}`);
      const requestedAgentId =
        typeof req.agentId === 'string' && req.agentId.trim().length > 0
          ? req.agentId.trim()
          : null;
      const resolvedAgentId = resolveScopedPublicSessionAgentId(requestedAgentId, sessionId);
      const stopPath = resolvedAgentId
        ? `/chats/${encodeURIComponent(sessionId)}/stop?agentId=${encodeURIComponent(resolvedAgentId)}`
        : `/chats/${encodeURIComponent(sessionId)}/stop`;
      await proxyDesktopSessionRequest(req, res, stopPath);
    }
  );

  // Initialize a new chat session - proxies to main server's /agents/:agentId/sessions/init
  apiRouter.post(
    '/chats/init',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('POST /chats/init', async (req: RemoteAccessRequest, res: Response) => {
      try {
        // SECURITY: Use req.agentId which was validated by remoteChatSecurity middleware.
        // The middleware ensures subdomain-resolved agents take precedence over query params
        // (see getResolvedAgentId in subdomain-resolver-middleware.ts).
        const agentId = req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID is required for session initialization',
          });
        }

        const expectedReferenceId = extractExpectedAglitReferenceId(req, req.body);
        const requestHasApiKey = Boolean(readRequestApiKey(req));
        const chatConfig = shouldLoadChatConfigForRequest(req, requestHasApiKey, req.body)
          ? (await loadChatResourcesWithTimeout(agentId)).chatConfig
          : null;
        const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
        if (!authResult) {
          return;
        }
        const sessionIdFromBody =
          req.body && typeof req.body.sessionId === 'string' && req.body.sessionId.trim().length > 0
            ? req.body.sessionId.trim()
            : null;
        if (sessionIdFromBody && !requireSessionOwnerForScope(req, res, sessionIdFromBody)) {
          return;
        }

        const targetPath = `/agents/${encodeURIComponent(agentId)}/sessions/init`;
        const targetUrl = `${getMainServerUrl()}${targetPath}`;
        const { scopedReferenceId, remoteAuth } = resolveScopedWorkspaceRouteContext(
          req,
          authResult,
          req.body
        );
        const baseBody =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const proxiedBody: Record<string, unknown> & {
          provider?: string;
          model?: string;
          context?: string | null;
          userInitiated?: boolean;
          autoApproveTools?: boolean;
          remoteAuth: typeof remoteAuth;
          workspaceId?: string;
        } = {
          ...baseBody,
          ...(scopedReferenceId ? { workspaceId: scopedReferenceId } : {}),
          remoteAuth,
        };

        // Standalone Linux VM runtimes do not have a full main server on 49117.
        // Initialize the chat session locally when the main server is unavailable.
        if (expectedReferenceId) {
          const localInitResult = await initializeAgentSession(
            {
              agentId,
              provider: typeof proxiedBody.provider === 'string' ? proxiedBody.provider : undefined,
              model: typeof proxiedBody.model === 'string' ? proxiedBody.model : undefined,
              context:
                typeof proxiedBody.context === 'string' || proxiedBody.context === null
                  ? (proxiedBody.context as string | null)
                  : undefined,
              workspaceId: scopedReferenceId ?? expectedReferenceId,
              userInitiated:
                typeof proxiedBody.userInitiated === 'boolean'
                  ? proxiedBody.userInitiated
                  : undefined,
              autoApproveTools:
                typeof proxiedBody.autoApproveTools === 'boolean'
                  ? proxiedBody.autoApproveTools
                  : undefined,
              remoteAuth,
            },
            {
              agentManagementService: container.resolve(AgentManagementService),
              systemSettingsService: container.resolve(SystemSettingsService),
              storageManager: getStorageManager(),
              warmSessionManager: container.resolve(WarmSessionManager),
              pendingUserMessageService: container.resolve(PendingUserMessageService),
              agentLearningService: container.resolve(AgentLearningService),
            }
          );

          const localSessionId =
            localInitResult.body &&
            typeof localInitResult.body.sessionId === 'string' &&
            localInitResult.body.sessionId.trim().length > 0
              ? localInitResult.body.sessionId.trim()
              : null;
          if (localSessionId && shouldEnforceSessionOwner) {
            try {
              localInitResult.body.sessionOwnerToken =
                getRemoteAccessService().createPublicChatSessionOwner(agentId, localSessionId);
            } catch (error) {
              console.error('❌ [PublicChat] Failed to create local session owner token:', error);
            }
          }

          return res.status(localInitResult.status).json(localInitResult.body);
        }

        console.log(`🔄 [PublicChat] Proxying session init to: ${targetUrl}`);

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
            `❌ [PublicChat] Session init proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        const sessionIdFromResponse =
          data && typeof data.sessionId === 'string' && data.sessionId.trim().length > 0
            ? data.sessionId.trim()
            : null;

        if (sessionIdFromResponse && shouldEnforceSessionOwner) {
          try {
            const ownerToken = getRemoteAccessService().createPublicChatSessionOwner(
              agentId!,
              sessionIdFromResponse
            );
            data.sessionOwnerToken = ownerToken;
          } catch (error) {
            console.error('❌ [PublicChat] Failed to create session owner token:', error);
          }
        }

        console.log(`✅ [PublicChat] Session init succeeded: ${data?.sessionId ?? 'unknown'}`);
        res.json(data);
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy session init:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to initialize session',
        });
      }
    })
  );

  apiRouter.get(
    '/chats',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('GET /chats', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
        if (!authResult) {
          return;
        }

        const parsedLimit =
          typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
        const limit =
          Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 20;
        const historyLimit = Math.min(
          Math.max(limit * 10, Math.min(limit + 100, 200)),
          REMOTE_CHAT_SUMMARY_OVERFETCH_LIMIT
        );
        const remoteAuthApiKeyFromQuery =
          typeof req.query?.authApiKey === 'string' && req.query.authApiKey.trim().length > 0
            ? req.query.authApiKey.trim()
            : undefined;
        const remoteAuthUserEmailFromQuery =
          typeof req.query?.authUserEmail === 'string' && req.query.authUserEmail.trim().length > 0
            ? req.query.authUserEmail.trim().toLowerCase()
            : undefined;

        const authForListing: PublicRouteAuthResult =
          remoteAuthApiKeyFromQuery || remoteAuthUserEmailFromQuery
            ? {
                ...authResult,
                ...(remoteAuthUserEmailFromQuery
                  ? { authenticatedEmail: remoteAuthUserEmailFromQuery }
                  : {}),
                ...(remoteAuthApiKeyFromQuery
                  ? {
                      keyHint: remoteAuthApiKeyFromQuery,
                      aglitAccess: authResult.aglitAccess
                        ? {
                            ...authResult.aglitAccess,
                            apiKeyId: remoteAuthApiKeyFromQuery,
                            apiKeyName: remoteAuthApiKeyFromQuery,
                          }
                        : authResult.aglitAccess,
                    }
                  : {}),
              }
            : authResult;

        const sessionsService = getChatHistoryService();
        const result = await sessionsService.getRecentConversations({
          agentId,
          limit: historyLimit,
          sortBy: 'lastActivity',
          sortOrder: 'desc',
          includeMessages: false,
          includeToolExecutions: false,
        });

        const activeSessionMap = buildActiveSessionStateMap(getActiveProviderInvocations());
        const summaries: Array<Record<string, unknown>> = [];
        for (const summary of serializeRecentConversationSummaries(
          result.conversations ?? [],
          activeSessionMap
        )) {
          const conversation = (result.conversations ?? []).find(item => item.id === summary.id);
          if (!conversation) {
            continue;
          }
          if (!isSessionAuthorizedForPublicAuth(conversation, authForListing)) {
            continue;
          }

          let ownerToken: string | null = null;
          if (shouldEnforceSessionOwner) {
            try {
              ownerToken = getRemoteAccessService().createPublicChatSessionOwner(
                agentId,
                summary.id
              );
            } catch (error) {
              console.error(
                '❌ [PublicChat] Failed to mint owner token for listed conversation:',
                error
              );
            }
          }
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
          summaries.push({
            ...summary,
            ...(sessionContext ? { sessionContext } : {}),
            ...(ownerToken ? { sessionOwnerToken: ownerToken } : {}),
          });
          if (summaries.length >= limit) {
            break;
          }
        }

        res.json({
          success: true,
          summaries,
          conversations: summaries,
          totalCount: result.totalCount,
          lastScanTime: result.lastScanTime,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to list chats:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list chats',
        });
      }
    })
  );

  apiRouter.get(
    '/chats/home-personalization',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /chats/home-personalization',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          if (!agentId || agentId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'Agent ID is required',
            });
          }

          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const scopeId = getTrimmedQueryParam(req, 'scopeId');
          const requestedWorkspaceId = getTrimmedQueryParam(req, 'workspaceId');
          const expectedWorkspaceId = extractExpectedAglitReferenceId(req);
          const scopedWorkspaceId = requestedWorkspaceId ?? expectedWorkspaceId ?? undefined;

          const searchParams = new URLSearchParams();
          searchParams.set('agentId', agentId);
          if (scopeId) {
            searchParams.set('scopeId', scopeId);
          }
          if (scopedWorkspaceId) {
            searchParams.set('workspaceId', scopedWorkspaceId);
          }

          const targetUrl = `${getMainServerUrl()}/chats/home-personalization?${searchParams.toString()}`;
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
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [PublicChat] Failed to proxy home personalization:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to fetch home personalization',
          });
        }
      }
    )
  );

  apiRouter.post(
    '/chats/:sessionId/audit-link/refresh',
    remoteChatSecurity,
    withMetrics(
      'POST /chats/:sessionId/audit-link/refresh',
      async (req: RemoteAccessRequest, res: Response) => {
        return res.json({
          success: true,
          deprecated: true,
          message: 'Audit link refresh is no longer used. Expired links now require email login.',
        });
      }
    )
  );

  apiRouter.get(
    '/chats/:sessionId',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('GET /chats/:sessionId', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId!;
        const { sessionId } = req.params ?? {};
        if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'sessionId parameter is required',
          });
        }

        const trimmedSessionId = sessionId.trim();
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
        if (!authResult) {
          return;
        }

        if (!requireSessionOwnerForScope(req, res, trimmedSessionId)) {
          return;
        }

        const resolvedAgentId = resolveScopedPublicSessionAgentId(agentId, trimmedSessionId);
        const sessionsService = getChatHistoryService();
        const conversation = resolvedAgentId
          ? await sessionsService.getConversationById(trimmedSessionId, resolvedAgentId)
          : null;

        if (!conversation) {
          return res.status(404).json({
            success: false,
            error: 'Session not found',
          });
        }

        let ownerToken: string | null = null;
        if (shouldEnforceSessionOwner) {
          try {
            ownerToken = getRemoteAccessService().createPublicChatSessionOwner(
              resolvedAgentId ?? agentId,
              trimmedSessionId
            );
          } catch (error) {
            console.error(
              '❌ [PublicChat] Failed to mint session owner token for conversation:',
              error
            );
          }
        }

        res.json({
          success: true,
          conversation,
          ...(ownerToken ? { sessionOwnerToken: ownerToken } : {}),
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to fetch session history:', error);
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

  // Minimal queue endpoint to keep remote chat UI polling stable even if no queued work exists.
  apiRouter.get(
    '/chats/:sessionId/queue',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('GET /chats/:sessionId/queue', async (req: RemoteAccessRequest, res: Response) => {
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
        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
        if (!authResult) {
          return;
        }

        const resolvedAgentId = resolveScopedPublicSessionAgentId(agentId, trimmedSessionId);
        const targetUrl = `${getMainServerUrl()}/chats/${encodeURIComponent(trimmedSessionId)}/queue${resolvedAgentId ? `?agentId=${encodeURIComponent(resolvedAgentId)}` : ''}`;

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
            `❌ [PublicChat] Queue proxy failed: ${response.status} ${response.statusText}`,
            data
          );
          return res.status(response.status).json(data);
        }

        res.json(data);
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy queue fetch:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to load queued messages',
        });
      }
    })
  );

  // Session events stream proxy - forwards SSE to main server's chats router.
  // Required for tool approvals and other live session events in public chat.
  apiRouter.get(
    '/chats/:sessionId/events/stream',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId } = req.params ?? {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'sessionId parameter is required',
        });
      }

      const isWorkspaceRequest =
        pageScope === 'workspace' ||
        (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
      if (!isWorkspaceRequest && !requireSessionOwnerForScope(req, res, sessionId.trim())) {
        return;
      }

      const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(req.agentId!);
      const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
      if (!authResult) {
        return;
      }

      const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
      const cookieSessionId =
        typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
          ? cookieSessionIdRaw.trim()
          : null;
      const requestedSessionAgentId =
        typeof req.agentId === 'string' && req.agentId.trim().length > 0 ? req.agentId.trim() : null;
      const resolvedSessionAgentId = isWorkspaceRequest
        ? requestedSessionAgentId
        : resolveScopedPublicSessionAgentId(requestedSessionAgentId, sessionId);
      const sessionCrypto =
        cookieSessionId && req.agentId
          ? getRemoteAccessService().getPublicChatSessionCrypto(req.agentId, cookieSessionId)
          : null;

      const expectedReferenceId = extractExpectedAglitReferenceId(req);
      const targetBaseUrl = expectedReferenceId ? getWorkspaceChatsServerUrl() : getMainServerUrl();
      const targetUrl = `${targetBaseUrl}/chats/${encodeURIComponent(sessionId)}/events/stream${
        resolvedSessionAgentId ? `?agentId=${encodeURIComponent(resolvedSessionAgentId)}` : ''
      }`;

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
          headers: buildMainServerProxyHeaders(req, {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          }),
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          console.error(
            `❌ [PublicChat] Session events stream upstream error: ${response.status} - ${errorText}`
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
        if (sessionCrypto) {
          res.setHeader('X-Aglit-Encrypted', '1');
          res.setHeader('X-Aglit-Key-Hint', sessionCrypto.getServerKeyInfo());
        }
        res.flushHeaders?.();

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
              if (value) {
                const chunk = decoder.decode(value, { stream: true });
                if (!sessionCrypto) {
                  res.write(chunk);
                  continue;
                }

                encryptedBuffer += chunk;
                const segments = encryptedBuffer.split('\n\n');
                encryptedBuffer = segments.pop() || '';

                for (const segment of segments) {
                  const lines = segment.split('\n');
                  let serialized = '';
                  for (const line of lines) {
                    if (line.startsWith('data: ')) {
                      const payload = line.slice(6);
                      try {
                        const parsed = JSON.parse(payload);
                        const encryptedPayload = sessionCrypto.encrypt(
                          Buffer.from(JSON.stringify(parsed), 'utf8')
                        );
                        serialized += `data: ${JSON.stringify(encryptedPayload)}\n`;
                      } catch (error) {
                        console.warn(
                          '⚠️ [PublicChat] Failed to encrypt SSE payload, forwarding raw:',
                          error
                        );
                        serialized += `${line}\n`;
                      }
                    } else {
                      serialized += `${line}\n`;
                    }
                  }
                  res.write(`${serialized}\n`);
                }
              }
            }
          } catch (error) {
            cleanup();
            console.error('❌ [PublicChat] Session events stream proxy error:', error);
            try {
              res.end();
            } catch {
              /* ignore */
            }
          }
        };

        void pump();
      } catch (error) {
        cleanup();
        console.error('❌ [PublicChat] Failed to proxy session events stream:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to proxy session events stream',
        });
      }
    }
  );

  // Get chat configuration - local resolution to avoid tunnel 502s.
  // Public version: agent is resolved by remoteChatSecurity (subdomain/API key), not by path param.
  apiRouter.get(
    '/chat-config',
    remoteChatSecurity,
    withMetrics('GET /chat-config', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId =
          typeof req.agentId === 'string' && req.agentId.trim().length > 0
            ? req.agentId.trim()
            : '';
        if (!agentId) {
          return res.status(400).json({ success: false, error: 'agentId is required' });
        }
        const { chatConfig, fullAgentConfig } =
          await RemoteAccessChatPageService.loadChatResources(agentId);
        res.json({
          success: true,
          agentId,
          chatConfig: chatConfig ?? null,
          agent: fullAgentConfig ?? null,
        });
      } catch (error) {
        console.error('❌ [PublicChat] Failed to load chat-config:', error);
        res.status(502).json({
          success: false,
          error: 'chat_config_unavailable',
          message: error instanceof Error ? error.message : 'Failed to load chat configuration',
        });
      }
    })
  );

  apiRouter.get(
    '/system/package-resources/references',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /system/package-resources/references',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const requestedReferenceId = getTrimmedQueryParam(req, 'workspaceId');
          const expectedReferenceId = extractExpectedAglitReferenceId(req);
          const includeInternal = getTrimmedQueryParam(req, 'includeInternal');
          const companyId = getTrimmedQueryParam(req, 'companyId');
          const organizationId = getTrimmedQueryParam(req, 'organizationId');
          const teamId = getTrimmedQueryParam(req, 'teamId');
          let scopedReferenceId = requestedReferenceId;

          if (authResult.authMode === 'api_key') {
            const validatedAglitAccess = authResult.aglitAccess ?? null;
            const validatedReferenceId =
              typeof validatedAglitAccess?.workspaceId === 'string' &&
              validatedAglitAccess.workspaceId.trim().length > 0
                ? validatedAglitAccess.workspaceId.trim()
                : null;
            const allowedReferenceId = validatedReferenceId ?? expectedReferenceId ?? null;

            if (
              requestedReferenceId &&
              allowedReferenceId &&
              requestedReferenceId !== allowedReferenceId
            ) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match API key scope',
              });
            }

            if (!allowedReferenceId && !requestedReferenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_required',
                message: 'This endpoint requires a scoped workspace reference.',
              });
            }

            scopedReferenceId = requestedReferenceId ?? allowedReferenceId ?? undefined;
          } else {
            if (requestedReferenceId && !expectedReferenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_required',
                message: 'Email-authenticated sessions cannot access arbitrary package references.',
              });
            }
            if (
              requestedReferenceId &&
              expectedReferenceId &&
              requestedReferenceId !== expectedReferenceId
            ) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match this shared workspace link.',
              });
            }
            scopedReferenceId = requestedReferenceId ?? expectedReferenceId;
          }

          const searchParams = new URLSearchParams();
          if (scopedReferenceId) {
            searchParams.set('workspaceId', scopedReferenceId);
          }
          if (includeInternal) {
            searchParams.set('includeInternal', includeInternal);
          }
          if (companyId) {
            searchParams.set('companyId', companyId);
          }
          if (organizationId) {
            searchParams.set('organizationId', organizationId);
          }
          if (teamId) {
            searchParams.set('teamId', teamId);
          }
          const queryString = searchParams.toString();
          const targetUrl = `${getMainServerUrl()}/system/package-resources/references${
            queryString ? `?${queryString}` : ''
          }`;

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
            return res.status(response.status).json(data);
          }

          const references = Array.isArray(data?.references) ? data.references : [];
          const filteredReferences =
            scopedReferenceId && scopedReferenceId.trim().length > 0
              ? references.filter(
                  (reference: any) =>
                    typeof reference?.id === 'string' && reference.id.trim() === scopedReferenceId
                )
              : references;

          res.json({
            ...data,
            references: filteredReferences,
          });
        } catch (error) {
          console.error('❌ [PublicChat] Failed to load package references:', error);
          res.status(500).json({
            success: false,
            error:
              error instanceof Error ? error.message : 'Failed to load scoped package references',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/package-resources/references/:workspaceId/resources',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /system/package-resources/references/:workspaceId/resources',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const requestedReferenceId =
            typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
          const companyId = getTrimmedQueryParam(req, 'companyId');
          const organizationId = getTrimmedQueryParam(req, 'organizationId');
          const teamId = getTrimmedQueryParam(req, 'teamId');
          if (!requestedReferenceId) {
            return res.status(400).json({
              success: false,
              error: 'workspaceId is required',
            });
          }

          const expectedReferenceId = extractExpectedAglitReferenceId(req);
          if (authResult.authMode === 'api_key') {
            const validatedAglitAccess = authResult.aglitAccess ?? null;
            const validatedReferenceId =
              typeof validatedAglitAccess?.workspaceId === 'string' &&
              validatedAglitAccess.workspaceId.trim().length > 0
                ? validatedAglitAccess.workspaceId.trim()
                : null;
            const allowedReferenceId = validatedReferenceId ?? expectedReferenceId ?? null;
            if (!allowedReferenceId || requestedReferenceId !== allowedReferenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match API key scope',
              });
            }
          } else {
            if (!expectedReferenceId || requestedReferenceId !== expectedReferenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match this shared workspace link.',
              });
            }
          }

          const searchParams = new URLSearchParams();
          if (companyId) {
            searchParams.set('companyId', companyId);
          }
          if (organizationId) {
            searchParams.set('organizationId', organizationId);
          }
          if (teamId) {
            searchParams.set('teamId', teamId);
          }
          const queryString = searchParams.toString();
          const targetUrl = `${getMainServerUrl()}/system/package-resources/references/${encodeURIComponent(requestedReferenceId)}/resources${
            queryString ? `?${queryString}` : ''
          }`;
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
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [PublicChat] Failed to proxy package reference resources:', error);
          res.status(500).json({
            success: false,
            error:
              error instanceof Error ? error.message : 'Failed to load package reference resources',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/system/package-resources/home-widgets',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /system/package-resources/home-widgets',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const requestedReferenceId = getTrimmedQueryParam(req, 'workspaceId');
          const expectedReferenceId = extractExpectedAglitReferenceId(req);
          const includeData = getTrimmedQueryParam(req, 'includeData');
          let scopedReferenceId = requestedReferenceId;

          if (authResult.authMode === 'api_key') {
            const validatedAglitAccess = authResult.aglitAccess ?? null;
            const validatedReferenceId =
              typeof validatedAglitAccess?.workspaceId === 'string' &&
              validatedAglitAccess.workspaceId.trim().length > 0
                ? validatedAglitAccess.workspaceId.trim()
                : null;
            const allowedReferenceId = validatedReferenceId ?? expectedReferenceId ?? null;
            if (
              requestedReferenceId &&
              allowedReferenceId &&
              requestedReferenceId !== allowedReferenceId
            ) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match API key scope',
              });
            }

            scopedReferenceId = requestedReferenceId ?? allowedReferenceId ?? undefined;
          } else {
            if (requestedReferenceId && !expectedReferenceId) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_required',
                message: 'Email-authenticated sessions cannot request arbitrary home widgets.',
              });
            }
            if (
              requestedReferenceId &&
              expectedReferenceId &&
              requestedReferenceId !== expectedReferenceId
            ) {
              return res.status(403).json({
                success: false,
                error: 'reference_scope_mismatch',
                message: 'Requested reference does not match this shared workspace link.',
              });
            }
            scopedReferenceId = requestedReferenceId ?? expectedReferenceId;
          }

          const searchParams = new URLSearchParams();
          if (scopedReferenceId) {
            searchParams.set('workspaceId', scopedReferenceId);
          }
          if (includeData) {
            searchParams.set('includeData', includeData);
          }
          const queryString = searchParams.toString();
          const targetPath = `/system/package-resources/home-widgets${
            queryString ? `?${queryString}` : ''
          }`;
          const targetUrl = `${getMainServerUrl()}${targetPath}`;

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
            return res.status(response.status).json(data);
          }

          res.json(data);
        } catch (error) {
          console.error('❌ [PublicChat] Failed to proxy home widgets:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load home widgets',
          });
        }
      }
    )
  );

  const addScopedPublicPackageAssetRoute = (
    routePath: string,
    metricName: string,
    buildTargetPath: (req: RemoteAccessRequest) => string
  ): void => {
    apiRouter.get(
      routePath,
      remoteChatSecurity,
      scopedPublicChatCryptoMiddleware,
      withMetrics(metricName, async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId!;
          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }
          const requestedReferenceId =
            typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
          if (!requestedReferenceId) {
            return res.status(400).json({
              success: false,
              error: 'workspaceId is required',
            });
          }

          const validatedAglitAccess = authResult.aglitAccess ?? null;
          const allowedReferenceId =
            typeof validatedAglitAccess?.workspaceId === 'string' &&
            validatedAglitAccess.workspaceId.trim().length > 0
              ? validatedAglitAccess.workspaceId.trim()
              : null;
          if (!allowedReferenceId) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_required',
              message: 'This session is not scoped to a workspace reference.',
            });
          }

          if (allowedReferenceId !== requestedReferenceId) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match this session scope.',
            });
          }

          await proxyPackageResourceBinary(req, res, buildTargetPath(req));
        } catch (error) {
          console.error(`❌ [PublicChat] Failed to proxy ${metricName}:`, error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load package resource asset',
          });
        }
      })
    );
  };

  addScopedPublicPackageAssetRoute(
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
      const decodedAssetPath = (() => {
        try {
          return decodeURIComponent(rawAssetPath);
        } catch {
          return rawAssetPath;
        }
      })();
      const normalizedAssetPath = decodedAssetPath.replace(/^assets\//i, '');
      const encodedAssetPath = normalizedAssetPath
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
      return `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/assets/${encodedAssetPath}`;
    }
  );

  apiRouter.get(
    '/system/package-resources/references/:workspaceId/icon',
    withMetrics('GET /system/package-resources/references/:workspaceId/icon', async (req, res) => {
      try {
        const requestedReferenceId =
          typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
        const expectedReferenceId = extractExpectedAglitReferenceId(req);
        if (!requestedReferenceId) {
          return res.status(400).json({
            success: false,
            error: 'workspaceId is required',
          });
        }
        if (!expectedReferenceId || expectedReferenceId !== requestedReferenceId) {
          return res.status(403).json({
            success: false,
            error: 'reference_scope_mismatch',
            message: 'Requested reference does not match this shared workspace link.',
          });
        }

        const targetPath = `/system/package-resources/references/${encodeURIComponent(requestedReferenceId)}/icon`;
        const targetUrl = `${getMainServerUrl()}${targetPath}`;
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: buildMainServerProxyHeaders(req),
        });

        if (response.ok) {
          await sendBinaryFetchResponse(res, response);
          return;
        }

        if (response.status !== 404) {
          const contentType = response.headers.get('content-type') ?? '';
          if (contentType.includes('application/json')) {
            const data = await response.json().catch(() => ({}));
            res.status(response.status).json(data);
            return;
          }
          const text = await response.text().catch(() => '');
          res.status(response.status).send(text || 'Failed to load package resource icon');
          return;
        }

        const requestedDeviceId =
          typeof req.query?.deviceId === 'string' ? req.query.deviceId.trim() : '';
        const fallbackUrl = buildWorkspaceBrandingLogoFallbackUrl(
          requestedReferenceId,
          requestedDeviceId || null
        );
        const fallbackResponse = await fetch(fallbackUrl, {
          method: 'GET',
          headers: {
            Accept: 'image/*,*/*;q=0.8',
          },
        });

        const fallbackContentType = fallbackResponse.headers.get('content-type') ?? '';
        if (fallbackResponse.ok && fallbackContentType.toLowerCase().startsWith('image/')) {
          await sendBinaryFetchResponse(res, fallbackResponse);
          return;
        }

        if (fallbackResponse.ok) {
          await proxyDefaultAppLogo(res);
          return;
        }

        await proxyDefaultAppLogo(res);
      } catch (error) {
        console.error('❌ [PublicChat] Failed to proxy workspace icon:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to load package resource icon',
        });
      }
    })
  );

  addScopedPublicPackageAssetRoute(
    '/system/package-resources/references/:workspaceId/widgets/:widgetId/icon',
    'GET /system/package-resources/references/:workspaceId/widgets/:widgetId/icon',
    req =>
      `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/widgets/${encodeURIComponent(req.params.widgetId)}/icon`
  );

  addScopedPublicPackageAssetRoute(
    '/system/package-resources/references/:workspaceId/widgets/:widgetId/media/:mediaIndex',
    'GET /system/package-resources/references/:workspaceId/widgets/:widgetId/media/:mediaIndex',
    req =>
      `/system/package-resources/references/${encodeURIComponent(req.params.workspaceId)}/widgets/${encodeURIComponent(req.params.widgetId)}/media/${encodeURIComponent(req.params.mediaIndex)}`
  );

  // Proxy tool execution to main server - needed for live stream interact mode
  // Public version: agent determined by subdomain, not path parameter
  apiRouter.post(
    '/tools/execute',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('POST /tools/execute', async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = req.agentId;

        if (!agentId) {
          return res.status(400).json({
            success: false,
            error: 'Agent ID could not be determined from subdomain',
          });
        }

        if (isInvalidAgentId(agentId)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid agent ID',
            code: 'INVALID_AGENT_ID',
          });
        }

        const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
        const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
        if (!authResult) {
          return;
        }

        const requestBody = withRemoteTaskRunFocusSuppressed(req.body);
        const executionAgentId =
          pageScope === 'workspace'
            ? agentId
            : (getEffectiveScopedToolExecutionAgentId(agentId, requestBody) ?? agentId);
        const requestBodyRecord =
          requestBody && typeof requestBody === 'object'
            ? (requestBody as Record<string, unknown>)
            : null;
        const paramsRecord =
          requestBody && typeof requestBody === 'object'
            ? asRecord((requestBody as Record<string, unknown>).params)
            : null;
        const existingArgs = asRecord(paramsRecord?.arguments);
        const topLevelContext = requestBodyRecord ? asRecord(requestBodyRecord.context) : null;
        const paramsContext = asRecord(paramsRecord?.context);
        if (existingArgs) {
          const argsExecutionContext = asRecord(existingArgs.executionContext);
          const sanitizedArgsAgentId = sanitizeExecutionAgentId(existingArgs.agentId);
          if (!sanitizedArgsAgentId) {
            existingArgs.agentId = executionAgentId;
          }
          if (argsExecutionContext) {
            const sanitizedExecutionContextAgentId = sanitizeExecutionAgentId(
              argsExecutionContext.agentId
            );
            if (!sanitizedExecutionContextAgentId) {
              argsExecutionContext.agentId = executionAgentId;
              existingArgs.executionContext = argsExecutionContext;
            }
          }
        }
        const expectedReferenceId = extractExpectedAglitReferenceId(req, requestBody);
        const requestedReferenceId =
          getTrimmedQueryParam(req, 'workspaceId') ||
          (typeof existingArgs?.workspaceId === 'string' &&
          existingArgs.workspaceId.trim().length > 0
            ? existingArgs.workspaceId.trim()
            : undefined);
        let scopedReferenceId = requestedReferenceId;

        if (authResult.authMode === 'api_key') {
          const validatedAglitAccess = authResult.aglitAccess ?? null;
          const validatedReferenceId =
            typeof validatedAglitAccess?.workspaceId === 'string' &&
            validatedAglitAccess.workspaceId.trim().length > 0
              ? validatedAglitAccess.workspaceId.trim()
              : null;
          const allowedReferenceId = validatedReferenceId ?? expectedReferenceId ?? null;

          if (
            requestedReferenceId &&
            allowedReferenceId &&
            requestedReferenceId !== allowedReferenceId
          ) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match API key scope',
            });
          }

          scopedReferenceId = requestedReferenceId ?? allowedReferenceId ?? undefined;
        } else {
          if (requestedReferenceId && !expectedReferenceId) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_required',
              message:
                'Email-authenticated sessions cannot execute tools against arbitrary workspaces.',
            });
          }
          if (
            requestedReferenceId &&
            expectedReferenceId &&
            requestedReferenceId !== expectedReferenceId
          ) {
            return res.status(403).json({
              success: false,
              error: 'reference_scope_mismatch',
              message: 'Requested reference does not match this shared workspace link.',
            });
          }

          scopedReferenceId = requestedReferenceId ?? expectedReferenceId;
        }

        if (paramsRecord && scopedReferenceId) {
          paramsRecord.arguments = {
            ...(existingArgs ?? {}),
            workspaceId: scopedReferenceId,
          };
        }

        if (requestBodyRecord) {
          requestBodyRecord.context = {
            ...(topLevelContext ?? {}),
            agentId: executionAgentId,
          };
        }
        if (paramsRecord) {
          paramsRecord.context = {
            ...(paramsContext ?? {}),
            agentId: executionAgentId,
          };
        }

        req.params = {
          ...(req.params ?? {}),
          agentId: executionAgentId,
        };
        req.agentId = executionAgentId;
        req.body = requestBody;

        if (pageScope === 'workspace') {
          writeWorkspaceTaskFastPathTrace('route_evaluate', {
            pageScope,
            scopedReferenceId,
            toolName:
              requestBodyRecord && typeof requestBodyRecord === 'object'
                ? (asRecord(requestBodyRecord.params)?.name ?? null)
                : null,
          });
          console.error('🧪 [WorkspaceTaskFastPath] Route evaluating request', {
            pageScope,
            scopedReferenceId,
            toolName:
              requestBodyRecord && typeof requestBodyRecord === 'object'
                ? asRecord(requestBodyRecord.params)?.name
                : null,
          });
          const handledDirectTaskExecution = await tryHandleDirectWorkspaceTaskToolExecution(
            requestBodyRecord ?? requestBody,
            scopedReferenceId,
            res
          );
          if (handledDirectTaskExecution) {
            writeWorkspaceTaskFastPathTrace('route_return_direct');
            console.error('🧪 [WorkspaceTaskFastPath] Route returned after direct handling');
            return;
          }
        }

        const originalJson = res.json.bind(res);
        res.json = ((body: any) => {
          const responseBody =
            body && typeof body === 'object' ? { ...(body as Record<string, any>) } : body;
          const responseData =
            responseBody && typeof responseBody.data === 'object'
              ? (responseBody.data as Record<string, any>)
              : null;
          const responseSessionId =
            (typeof responseBody?.sessionId === 'string' && responseBody.sessionId.trim().length > 0
              ? responseBody.sessionId.trim()
              : null) ||
            (typeof responseBody?.sessionOwnerSessionId === 'string' &&
            responseBody.sessionOwnerSessionId.trim().length > 0
              ? responseBody.sessionOwnerSessionId.trim()
              : null) ||
            (typeof responseData?.sessionId === 'string' && responseData.sessionId.trim().length > 0
              ? responseData.sessionId.trim()
              : null);

          if (
            res.statusCode >= 200 &&
            res.statusCode < 300 &&
            responseBody &&
            typeof responseBody === 'object' &&
            responseSessionId &&
            shouldEnforceSessionOwner &&
            typeof responseBody.sessionOwnerToken !== 'string'
          ) {
            try {
              const ownerAgentId =
                resolveScopedPublicSessionAgentId(executionAgentId, responseSessionId) ??
                executionAgentId;
              const ownerToken = getRemoteAccessService().createPublicChatSessionOwner(
                ownerAgentId,
                responseSessionId
              );
              responseBody.sessionOwnerSessionId = responseSessionId;
              responseBody.sessionOwnerToken = ownerToken;
            } catch (error) {
              console.error(
                '❌ [PublicChat] Failed to create session owner token for tool response:',
                error
              );
            }
          }

          return originalJson(responseBody);
        }) as typeof res.json;

        console.log(`🔧 [PublicChat] Direct tool execution for agent: ${executionAgentId}`, {
          routePath: req.path,
          workspaceAgentId: agentId,
        });

        const agentManagementSvc =
          container.resolve<AgentManagementService>('AgentManagementService');
        return agentManagementSvc.executeAgentTool(req as any, res);
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy tool execution:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to execute tool',
        });
      }
    })
  );

  // Consolidated message-send + provider stream endpoint.
  // - Accept: text/event-stream => live SSE stream
  // - Other Accept values => JSON ack mode (server drains SSE upstream)
  apiRouter.post(
    '/chats/stream',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const agentId = req.agentId;

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'Agent ID could not be determined from subdomain',
        });
      }

      const requestHasApiKey = Boolean(readRequestApiKey(req));
      const chatConfig = shouldLoadChatConfigForRequest(req, requestHasApiKey, req.body)
        ? (await RemoteAccessChatPageService.loadChatResources(agentId)).chatConfig
        : null;
      const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
      if (!authResult) {
        return;
      }

      const sessionIdFromBody =
        req.body && typeof req.body.sessionId === 'string' && req.body.sessionId.trim().length > 0
          ? req.body.sessionId.trim()
          : null;
      if (sessionIdFromBody && !requireSessionOwnerForScope(req, res, sessionIdFromBody)) {
        return;
      }

      const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
      const cookieSessionId =
        typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0
          ? cookieSessionIdRaw.trim()
          : null;
      const resolvedSessionAgentId = resolveScopedPublicSessionAgentId(agentId, sessionIdFromBody);
      const sessionCrypto =
        cookieSessionId && agentId
          ? getRemoteAccessService().getPublicChatSessionCrypto(agentId, cookieSessionId)
          : null;

      const expectedReferenceId = extractExpectedAglitReferenceId(req, req.body);
      const targetBaseUrl = expectedReferenceId ? getWorkspaceChatsServerUrl() : getMainServerUrl();
      const targetUrl = `${targetBaseUrl}/chats/stream?agentId=${encodeURIComponent(resolvedSessionAgentId ?? agentId)}`;
      const { scopedReferenceId, remoteAuth } = resolveScopedWorkspaceRouteContext(
        req,
        authResult,
        req.body
      );
      const proxiedBodyBase =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? ({ ...(req.body as Record<string, unknown>) } as Record<string, unknown>)
          : {};
      const proxiedBodyContext =
        proxiedBodyBase.context && typeof proxiedBodyBase.context === 'object'
          ? ({ ...(proxiedBodyBase.context as Record<string, unknown>) } as Record<string, unknown>)
          : {};
      const proxiedBody: Record<string, unknown> = {
        ...proxiedBodyBase,
        agentId: resolvedSessionAgentId ?? agentId,
        context: {
          ...proxiedBodyContext,
          agentId: resolvedSessionAgentId ?? agentId,
        },
        ...(scopedReferenceId ? { workspaceId: scopedReferenceId } : {}),
        remoteAuth,
      };

      console.log(`🔄 [PublicChat] Proxying provider stream to: ${targetUrl}`);
      const acceptHeaderRaw = req.headers.accept;
      const acceptHeader = typeof acceptHeaderRaw === 'string' ? acceptHeaderRaw : '';
      const wantsSse = acceptHeader.toLowerCase().includes('text/event-stream');

      try {
        if (!wantsSse && sessionIdFromBody) {
          void (async () => {
            try {
              const response = await fetch(targetUrl, {
                method: 'POST',
                headers: buildMainServerProxyHeaders(req, {
                  'Content-Type': 'application/json',
                  Accept: 'text/event-stream',
                }),
                body: JSON.stringify(proxiedBody),
              });

              if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                console.error(
                  `❌ [PublicChat] Background provider stream upstream error: ${response.status} - ${errorText}`
                );
                return;
              }

              const reader = response.body?.getReader() ?? null;
              if (!reader) {
                console.warn('⚠️ [PublicChat] Background send stream body unavailable');
                return;
              }

              try {
                while (true) {
                  const { done } = await reader.read();
                  if (done) {
                    break;
                  }
                }
              } catch (error) {
                console.warn('⚠️ [PublicChat] Background send stream drain stopped:', error);
              }
            } catch (error) {
              console.error('❌ [PublicChat] Background provider stream proxy error:', error);
            }
          })();

          res.json({
            success: true,
            sessionId: sessionIdFromBody,
          });
          return;
        }

        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: buildMainServerProxyHeaders(req, {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          }),
          body: JSON.stringify(proxiedBody),
        });

        if (!response.ok) {
          const contentType = response.headers.get('content-type') ?? '';
          let errorText = await response.text().catch(() => 'Unknown error');
          if (contentType.includes('application/json')) {
            try {
              const parsed = JSON.parse(errorText || '{}') as {
                error?: string;
                message?: string;
              };
              errorText = (parsed.error || parsed.message || errorText || 'Unknown error').trim();
            } catch {
              // Keep raw response text when JSON parse fails.
            }
          }
          console.error(
            `❌ [PublicChat] Provider stream upstream error: ${response.status} - ${errorText}`
          );
          return res.status(response.status).json({ success: false, error: errorText });
        }

        if (!wantsSse) {
          const reader = response.body?.getReader() ?? null;
          if (reader) {
            void (async () => {
              try {
                while (true) {
                  const { done } = await reader.read();
                  if (done) {
                    break;
                  }
                }
              } catch (error) {
                console.warn('⚠️ [PublicChat] Background send stream drain stopped:', error);
              }
            })();
          } else {
            console.warn('⚠️ [PublicChat] Message send upstream stream body unavailable');
          }

          res.json({
            success: true,
            ...(sessionIdFromBody ? { sessionId: sessionIdFromBody } : {}),
          });
          return;
        }

        // Set SSE headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (sessionCrypto) {
          res.setHeader('X-Aglit-Encrypted', '1');
          res.setHeader('X-Aglit-Key-Hint', sessionCrypto.getServerKeyInfo());
        }
        res.flushHeaders?.();

        const reader = response.body?.getReader();
        if (!reader) {
          return res.status(502).json({ success: false, error: 'No response body' });
        }

        const decoder = new TextDecoder();
        let encryptedBuffer = '';
        const pump = async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                res.end();
                break;
              }
              if (value) {
                const chunk = decoder.decode(value, { stream: true });
                if (!sessionCrypto) {
                  res.write(chunk);
                  continue;
                }

                encryptedBuffer += chunk;
                const segments = encryptedBuffer.split('\n\n');
                encryptedBuffer = segments.pop() || '';

                for (const segment of segments) {
                  const lines = segment.split('\n');
                  let serialized = '';
                  for (const line of lines) {
                    if (line.startsWith('data: ')) {
                      const payload = line.slice(6);
                      try {
                        const parsed = JSON.parse(payload);
                        const encryptedPayload = sessionCrypto.encrypt(
                          Buffer.from(JSON.stringify(parsed), 'utf8')
                        );
                        serialized += `data: ${JSON.stringify(encryptedPayload)}\n`;
                      } catch (error) {
                        console.warn(
                          '⚠️ [PublicChat] Failed to encrypt SSE payload, forwarding raw:',
                          error
                        );
                        serialized += `${line}\n`;
                      }
                    } else {
                      serialized += `${line}\n`;
                    }
                  }
                  res.write(`${serialized}\n`);
                }
              }
            }
          } catch (error) {
            console.error('❌ [PublicChat] Provider stream proxy error:', error);
            try {
              res.end();
            } catch {
              /* ignore */
            }
          }
        };

        void pump();
      } catch (error: any) {
        console.error('❌ [PublicChat] Failed to proxy provider stream:', error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to proxy provider stream',
        });
      }
    }
  );

  // Session live stream state - proxies to main server for live stream snapshots
  // Public version: agent determined by subdomain, sessionId from path
  apiRouter.get(
    '/session-assets/:sessionId/live-streams/state.json',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /session-assets/:sessionId/live-streams/state.json',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId;
          const { sessionId } = req.params ?? {};

          if (!agentId) {
            return res.status(400).json({
              success: false,
              error: 'Agent ID could not be determined from subdomain',
            });
          }

          if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'sessionId parameter is required',
            });
          }

          const trimmedSessionId = sessionId.trim();
          const resolvedAgentId = resolveScopedPublicDesktopAgentId(agentId, trimmedSessionId);
          req.agentId = resolvedAgentId ?? agentId;

          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(
            resolvedAgentId ?? agentId
          );
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const isWorkspaceSessionLiveStreamsRequest =
            pageScope === 'workspace' ||
            (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
          if (
            !isWorkspaceSessionLiveStreamsRequest &&
            !requireSessionOwnerForScope(req, res, trimmedSessionId)
          ) {
            return;
          }

          const liveStreamControllerService = container.resolve(LiveStreamControllerService);
          const localState = liveStreamControllerService.getStreamState(
            resolvedAgentId ?? agentId,
            trimmedSessionId
          );
          if (localState && typeof localState === 'object') {
            res.setHeader('Cache-Control', 'no-store');
            return res.json(localState);
          }
          const targetPath = `/session-live-streams/${encodeURIComponent(resolvedAgentId ?? agentId)}/${encodeURIComponent(trimmedSessionId)}`;
          const targetUrl = `${getMainServerUrl()}${targetPath}`;

          console.log(`🔄 [PublicChat] Proxying live stream state to: ${targetUrl}`);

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
            console.error(
              `❌ [PublicChat] Live stream state proxy failed: ${response.status} ${response.statusText}`,
              data
            );
            return res.status(response.status).json(data);
          }

          // Return just the snapshots for the state.json format
          res.json(data?.snapshots ?? {});
        } catch (error: any) {
          console.error('❌ [PublicChat] Failed to proxy live stream state:', error);
          res.status(500).json({
            success: false,
            error: error?.message || 'Failed to fetch live stream state',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/session-assets/:sessionId/live-streams/frame/:streamId',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /session-assets/:sessionId/live-streams/frame/:streamId',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId;
          const { sessionId, streamId } = req.params ?? {};

          if (!agentId) {
            return res.status(400).json({
              success: false,
              error: 'Agent ID could not be determined from subdomain',
            });
          }

          if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'sessionId parameter is required',
            });
          }

          if (!streamId || typeof streamId !== 'string' || streamId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'streamId parameter is required',
            });
          }

          const trimmedSessionId = sessionId.trim();
          const trimmedStreamId = streamId.trim();

          const resolvedAgentId = resolveScopedPublicDesktopAgentId(agentId, trimmedSessionId);
          req.agentId = resolvedAgentId ?? agentId;

          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(
            resolvedAgentId ?? agentId
          );
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const isWorkspaceRequest =
            pageScope === 'workspace' ||
            (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
          if (!isWorkspaceRequest && !requireSessionOwnerForScope(req, res, trimmedSessionId)) {
            return;
          }

          const liveStreamControllerService = container.resolve(LiveStreamControllerService);
          const storageManager = getStorageManager();
          let localState = liveStreamControllerService.getStreamState(
            resolvedAgentId ?? agentId,
            trimmedSessionId
          );
          let snapshot =
            localState && typeof localState === 'object'
              ? (localState[trimmedStreamId] as Record<string, unknown> | undefined)
              : undefined;
          let frames = Array.isArray(snapshot?.frames)
            ? (snapshot?.frames as Array<Record<string, unknown>>)
            : [];

          // For desktop streams using WebRTC transport, we may temporarily have zero
          // persisted frame snapshots. Capture one on-demand fallback frame so
          // frame-based recovery can still work when WebRTC handshake is unstable.
          let capturedFallbackFramePath: string | null = null;
          let capturedFallbackFrameBuffer: Buffer | null = null;

          if (frames.length === 0) {
            const displayMatch = trimmedStreamId.match(/^display-(\d+)$/i);
            if (displayMatch) {
              const displayId = displayMatch[1];
              try {
                const windowRecordingService = container.resolve(WindowRecordingService);
                const captureBuffer = await Promise.race([
                  windowRecordingService.captureDisplayScreenshotBuffer(displayId, {
                    format: 'png',
                    quality: 100,
                    width: 1280,
                    height: 720,
                    sessionId: trimmedSessionId,
                  }),
                  new Promise<Buffer>((_, reject) =>
                    setTimeout(() => reject(new Error('capture_frame_timeout')), 4000)
                  ),
                ]);
                capturedFallbackFrameBuffer = captureBuffer;
              } catch (captureError) {
                try {
                  const desktopService = container.resolve(DesktopService);
                  const captureResult = await Promise.race([
                    desktopService.captureDesktopFrame({
                      agentId: resolvedAgentId ?? agentId,
                      sessionId: trimmedSessionId,
                      streamId: trimmedStreamId,
                      displayId,
                      label: `Desktop #${displayId}`,
                      metadata: {
                        captureSource: 'remote_access_frame_fallback',
                      },
                    }),
                    new Promise((_, reject) =>
                      setTimeout(() => reject(new Error('capture_frame_timeout')), 4000)
                    ),
                  ]);
                  if (
                    captureResult &&
                    typeof captureResult === 'object' &&
                    typeof (captureResult as { hostPath?: unknown }).hostPath === 'string'
                  ) {
                    capturedFallbackFramePath = (captureResult as { hostPath: string }).hostPath;
                  }
                } catch (desktopCaptureError) {
                  console.warn('⚠️ [PublicChat] Desktop fallback frame capture skipped', {
                    sessionId: trimmedSessionId,
                    streamId: trimmedStreamId,
                    displayId,
                    reason:
                      desktopCaptureError instanceof Error
                        ? desktopCaptureError.message
                        : String(desktopCaptureError),
                    directCaptureReason:
                      captureError instanceof Error ? captureError.message : String(captureError),
                  });
                }
              }

              localState = liveStreamControllerService.getStreamState(
                resolvedAgentId ?? agentId,
                trimmedSessionId
              );
              snapshot =
                localState && typeof localState === 'object'
                  ? (localState[trimmedStreamId] as Record<string, unknown> | undefined)
                  : undefined;
              frames = Array.isArray(snapshot?.frames)
                ? (snapshot?.frames as Array<Record<string, unknown>>)
                : [];
            }
          }

          if (frames.length === 0 && capturedFallbackFrameBuffer) {
            res.setHeader('Cache-Control', 'no-store, max-age=0');
            res.type('png');
            return res.send(capturedFallbackFrameBuffer);
          }

          if (frames.length === 0 && capturedFallbackFramePath) {
            try {
              const stat = await fs.promises.stat(capturedFallbackFramePath);
              if (stat.isFile()) {
                res.setHeader('Cache-Control', 'no-store, max-age=0');
                res.type(path.extname(capturedFallbackFramePath) || '.png');
                return res.sendFile(capturedFallbackFramePath);
              }
            } catch (error) {
              console.warn('⚠️ [PublicChat] Captured fallback frame path was not readable', {
                sessionId: trimmedSessionId,
                streamId: trimmedStreamId,
                capturedFallbackFramePath,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }

          if (frames.length === 0) {
            console.warn('⚠️ [PublicChat] No frames available for live stream', {
              sessionId: trimmedSessionId,
              streamId: trimmedStreamId,
              resolvedAgentId: resolvedAgentId ?? agentId,
            });
            return res.status(404).json({ success: false, error: 'Frame not found' });
          }

          const frameCandidates = [...frames]
            .reverse()
            .filter(
              (frame): frame is Record<string, unknown> =>
                frame != null && typeof frame.path === 'string' && frame.path.trim().length > 0
            );
          let resolvedFramePath: {
            frameAgentId: string;
            frameSessionId: string;
            relativeFramePath: string;
            isWorkspaceSessionFirstShape: boolean;
            normalizedFramePath: string;
            sourceFramePath: string;
            assetPath: string;
          } | null = null;

          for (const frameCandidate of frameCandidates) {
            const candidatePath = String(frameCandidate.path).trim();
            const normalizedCandidatePath = normalizePreviewFramePathForRemote(
              candidatePath,
              resolvedAgentId ?? agentId,
              trimmedSessionId
            );
            if (!normalizedCandidatePath) {
              continue;
            }

            const decodedCandidate = parseSessionAssetFramePath(
              normalizedCandidatePath,
              resolvedAgentId ?? agentId
            );
            if (!decodedCandidate) {
              continue;
            }

            const {
              frameAgentId,
              frameSessionId,
              relativeFramePath,
              isWorkspaceSessionFirstShape,
            } = decodedCandidate;
            if (!relativeFramePath || relativeFramePath === frameSessionId) {
              continue;
            }

            const candidateSessionIds =
              frameSessionId === trimmedSessionId
                ? [frameSessionId]
                : [frameSessionId, trimmedSessionId];
            for (const candidateSessionId of candidateSessionIds) {
              const candidateSessionRoot = storageManager.getFullFilePath(
                ['agents', frameAgentId, 'sessions', candidateSessionId],
                { ensureDirectory: false }
              );
              const candidateAssetPath = path.resolve(candidateSessionRoot, relativeFramePath);
              const candidateSessionRootWithSlash = `${candidateSessionRoot}${path.sep}`;
              if (
                candidateAssetPath === candidateSessionRoot ||
                !candidateAssetPath.startsWith(candidateSessionRootWithSlash)
              ) {
                continue;
              }

              try {
                const stat = await fs.promises.stat(candidateAssetPath);
                if (!stat.isFile()) {
                  continue;
                }
              } catch {
                continue;
              }

              if (candidateSessionId !== frameSessionId) {
                console.warn('⚠️ [PublicChat] Using fallback session id for frame path', {
                  requestedSessionId: trimmedSessionId,
                  sourceSessionId: frameSessionId,
                  resolvedSessionId: candidateSessionId,
                  streamId: trimmedStreamId,
                  sourcePath: candidatePath.slice(0, 180),
                });
              }

              resolvedFramePath = {
                frameAgentId,
                frameSessionId: candidateSessionId,
                relativeFramePath,
                isWorkspaceSessionFirstShape,
                normalizedFramePath: normalizedCandidatePath,
                sourceFramePath: candidatePath,
                assetPath: candidateAssetPath,
              };
              break;
            }

            if (resolvedFramePath) {
              break;
            }
          }

          if (!resolvedFramePath) {
            console.warn('⚠️ [PublicChat] No resolvable frame candidates found for stream', {
              sessionId: trimmedSessionId,
              streamId: trimmedStreamId,
              frameCandidateCount: frameCandidates.length,
            });
            return res.status(404).json({ success: false, error: 'Frame not found' });
          }

          const {
            frameAgentId,
            frameSessionId,
            relativeFramePath,
            isWorkspaceSessionFirstShape,
            normalizedFramePath: normalizedLatestFramePath,
            sourceFramePath: latestFramePath,
            assetPath,
          } = resolvedFramePath;

          if (isWorkspaceSessionFirstShape) {
            console.warn('⚠️ [PublicChat] Session-assets frame path missing agent id', {
              sessionIdPreview: frameSessionId.slice(0, 8),
              streamId: trimmedStreamId,
              frameAgentId,
              sourcePath: latestFramePath.slice(0, 180),
            });
          }

          const sessionRoot = storageManager.getFullFilePath(
            ['agents', frameAgentId, 'sessions', frameSessionId],
            { ensureDirectory: false }
          );
          console.debug?.(
            '🔎 [PublicChat] Resolving live-stream frame asset',
            JSON.stringify({
              sessionId: trimmedSessionId,
              streamId: trimmedStreamId,
              frameAgentId,
              frameSessionId,
              normalizedFramePath: normalizedLatestFramePath.slice(0, 240),
              sessionRoot,
              assetPath,
            })
          );

          if (assetPath === sessionRoot || !assetPath.startsWith(sessionRoot)) {
            return res.status(403).json({ success: false, error: 'Forbidden' });
          }

          res.setHeader('Cache-Control', 'no-store');
          return res.sendFile(assetPath);
        } catch (error: any) {
          console.error('❌ [PublicChat] Failed to serve live stream frame:', error);
          return res.status(500).json({
            success: false,
            error: error?.message || 'Failed to fetch live stream frame',
          });
        }
      }
    )
  );

  apiRouter.get(
    '/session-assets/:sessionId/*assetPath',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics(
      'GET /session-assets/:sessionId/*assetPath',
      async (req: RemoteAccessRequest, res: Response) => {
        try {
          const agentId = req.agentId;
          const { sessionId, assetPath } = req.params ?? {};

          if (!agentId) {
            return res.status(400).json({
              success: false,
              error: 'Agent ID could not be determined from subdomain',
            });
          }

          if (!sessionId || typeof sessionId !== 'string' || sessionId.trim().length === 0) {
            return res.status(400).json({
              success: false,
              error: 'sessionId parameter is required',
            });
          }

          if (!assetPath || typeof assetPath !== 'string' || assetPath.trim().length === 0) {
            return res.status(404).json({ success: false, error: 'Asset not found' });
          }

          const trimmedSessionId = sessionId.trim();
          const trimmedAssetPath = assetPath.trim();

          const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(agentId);
          const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
          if (!authResult) {
            return;
          }

          const isWorkspaceRequest =
            pageScope === 'workspace' ||
            (typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX));
          if (!isWorkspaceRequest && !requireSessionOwnerForScope(req, res, trimmedSessionId)) {
            return;
          }

          const resolvedAgentId = resolveScopedPublicDesktopAgentId(agentId, trimmedSessionId);
          const storageManager = getStorageManager();
          const sessionRoot = storageManager.getFullFilePath(
            ['agents', resolvedAgentId ?? agentId, 'sessions', trimmedSessionId],
            { ensureDirectory: false }
          );
          const assetFilePath = path.resolve(sessionRoot, trimmedAssetPath);
          if (assetFilePath === sessionRoot) {
            return res.status(404).json({ success: false, error: 'Asset not found' });
          }

          const relativeAssetPath = path.relative(sessionRoot, assetFilePath);
          if (
            relativeAssetPath.startsWith('..') ||
            path.isAbsolute(relativeAssetPath) ||
            relativeAssetPath === ''
          ) {
            return res.status(403).json({ success: false, error: 'Forbidden' });
          }

          try {
            const stat = await fs.promises.stat(assetFilePath);
            if (!stat.isFile()) {
              return res.status(404).json({ success: false, error: 'Asset not found' });
            }
          } catch (error) {
            const liveStreamFrameMatch = trimmedAssetPath.match(
              /^desktop\/([^/]+)\/live-stream(?:\/.*)?\/frame-[^/]+\.(?:png|jpe?g|webp)$/i
            );
            if (liveStreamFrameMatch) {
              const streamId = liveStreamFrameMatch[1]?.trim();
              if (streamId) {
                const query = new URLSearchParams();
                for (const [key, value] of Object.entries(req.query ?? {})) {
                  if (Array.isArray(value)) {
                    for (const entry of value) {
                      if (typeof entry === 'string' && entry.length > 0) {
                        query.append(key, entry);
                      }
                    }
                    continue;
                  }
                  if (typeof value === 'string' && value.length > 0) {
                    query.set(key, value);
                  }
                }
                const canonicalFramePath = `${REMOTE_ACCESS_API_PREFIX}/session-assets/${encodeURIComponent(
                  trimmedSessionId
                )}/live-streams/frame/${encodeURIComponent(streamId)}`;
                const redirectTarget = query.toString()
                  ? `${canonicalFramePath}?${query.toString()}`
                  : canonicalFramePath;
                return res.redirect(302, redirectTarget);
              }
            }
            return res.status(404).json({ success: false, error: 'Asset not found' });
          }

          res.setHeader('Cache-Control', 'no-store');
          return res.sendFile(assetFilePath);
        } catch (error: any) {
          console.error('❌ [PublicChat] Failed to serve session asset:', error);
          return res.status(500).json({
            success: false,
            error: error?.message || 'Failed to fetch session asset',
          });
        }
      }
    )
  );

  // ============================================================================
  // Desktop Session Endpoints
  // ============================================================================
  apiRouter.get(
    '/desktop-sessions/running-applications',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('GET /desktop-sessions/running-applications', async (req, res) => {
      await proxyDesktopSessionRequest(req, res, '/desktop-sessions/running-applications');
    })
  );

  apiRouter.post(
    '/desktop-sessions/capture-window',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('POST /desktop-sessions/capture-window', async (req, res) => {
      await proxyDesktopSessionRequest(req, res, '/desktop-sessions/capture-window');
    })
  );

  // ============================================================================
  // Remote Camera Endpoints
  // ============================================================================
  addRemoteCameraRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: publicChatCryptoMiddleware,
    validateSessionOwner: requireSessionOwnerForScope,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  apiRouter.post(
    '/chats/:sessionId/live-streams/desktop/start',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('POST /chats/:sessionId/live-streams/desktop/start', async (req, res) => {
      const sessionId =
        typeof req.params?.sessionId === 'string' ? req.params.sessionId.trim() : '';
      const requestedAgentId =
        typeof req.body?.agentId === 'string' && req.body.agentId.trim().length > 0
          ? req.body.agentId.trim()
          : req.agentId;
      const resolvedAgentId = resolveScopedPublicDesktopAgentId(requestedAgentId, sessionId);

      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }
      if (!resolvedAgentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }
      const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(req.agentId!);
      const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
      if (!authResult) {
        return;
      }
      const { scopedReferenceId, remoteAuth } = resolveScopedWorkspaceRouteContext(
        req,
        authResult,
        req.body
      );
      if (!shouldValidateSessionOwnerForRequest(req, res, sessionId)) {
        return;
      }

      req.body = {
        ...(req.body && typeof req.body === 'object' ? req.body : {}),
        agentId: resolvedAgentId,
        ...(scopedReferenceId ? { workspaceId: scopedReferenceId } : {}),
        remoteAuth,
      };
      const displayId =
        typeof req.body?.displayId === 'number' && Number.isFinite(req.body.displayId)
          ? req.body.displayId
          : null;
      const streamTransport = req.body?.streamTransport === 'frames' ? 'frames' : 'webrtc';
      const resolvedDisplayId = displayId ?? 1;
      const streamId = `display-${resolvedDisplayId}`;
      const label = `Desktop #${resolvedDisplayId}`;
      const captureTarget = { type: 'display' as const, displayId: resolvedDisplayId };
      const desktopService = container.resolve(DesktopService);

      const interactiveResult = await desktopService.startInteractiveCapture({
        agentId: resolvedAgentId,
        sessionId,
        streamId,
        streamType: 'desktop',
        captureTarget,
        streamTransport,
        label,
        intervalMs: 66,
      });

      if (!interactiveResult.success) {
        return res.status(500).json({
          success: false,
          error: interactiveResult.message || 'Failed to start desktop live stream',
        });
      }

      return res.json({
        success: true,
        streamId,
        displayId: resolvedDisplayId,
        streamTransport,
      });
    })
  );

  apiRouter.post(
    '/chats/:sessionId/live-streams/desktop/stop',
    remoteChatSecurity,
    scopedPublicChatCryptoMiddleware,
    withMetrics('POST /chats/:sessionId/live-streams/desktop/stop', async (req, res) => {
      const sessionId =
        typeof req.params?.sessionId === 'string' ? req.params.sessionId.trim() : '';
      const streamId = typeof req.body?.streamId === 'string' ? req.body.streamId.trim() : '';
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
          ? req.body.reason.trim()
          : undefined;
      const requestedAgentId =
        typeof req.body?.agentId === 'string' && req.body.agentId.trim().length > 0
          ? req.body.agentId.trim()
          : req.agentId;
      const resolvedAgentId = resolveScopedPublicDesktopAgentId(requestedAgentId, sessionId);

      if (!sessionId || !streamId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId and streamId are required',
        });
      }
      if (!resolvedAgentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required',
        });
      }
      const { chatConfig } = await RemoteAccessChatPageService.loadChatResources(req.agentId!);
      const authResult = await ensurePublicRouteAuth(req, res, chatConfig);
      if (!authResult) {
        return;
      }
      if (!shouldValidateSessionOwnerForRequest(req, res, sessionId)) {
        return;
      }

      const desktopService = container.resolve(DesktopService);
      await desktopService.stopDesktopStream(resolvedAgentId, sessionId, streamId, reason);
      return res.json({ success: true });
    })
  );

  addRemoteDesktopWebRtcRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: scopedPublicChatCryptoMiddleware,
    validateSessionOwner: shouldValidateSessionOwnerForRequest,
    logPrefix: 'PublicChat',
  });

  // ============================================================================
  // Voice Session Endpoints (client-side audio capture, server-side processing)
  // ============================================================================
  addVoiceRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: scopedPublicChatCryptoMiddleware,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  // ============================================================================
  // Avatar Mimic Endpoints (motion capture from client device camera)
  // ============================================================================
  addMimicRoutes(apiRouter, {
    securityMiddleware: remoteChatSecurity,
    cryptoMiddleware: scopedPublicChatCryptoMiddleware,
    logPrefix: 'PublicChat',
    getAgentId: req => req.agentId,
  });

  return { staticRouter, apiRouter };
}
