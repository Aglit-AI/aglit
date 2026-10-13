import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  remoteAccessSecurity,
} from '../middleware/remote-api-access-security-middleware';
import { createChatsRouter } from './chats-router';
import { createDesktopSessionRouter } from './desktop-session-router';
import { createTerminalSessionsRouter } from './terminal-sessions-router';
import { createSessionAssetsRouter } from './session-assets-router';
import { applyRemoteSseHeaders, wrapRemoteSseWrite } from './remote-access-sse';
import { createSessionLiveStreamRouter } from './session-live-stream-router';
import { createWorkspaceRouter } from './workspaces-router';
import { addRemoteCameraRoutes } from './remote-camera-subrouter';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter';
import { addVoiceRoutes } from './voice-subrouter';
import { addMimicRoutes } from './mimic-subrouter';
import { DesktopService } from '../services/core/desktop-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { PausedToolService } from '../services/agent/paused-tool-service';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import { sendTimedChatDetailResponse } from '../services/chat/chat-detail-response-timing';
import { updateSessionVoiceMode } from '../services/chat/chat-history-service';
import {
  getActiveProviderInvocations,
  isSessionActive,
} from '../services/chat/chat-orchestrator-service';
import {
  buildActiveSessionStateMap,
  serializeRecentConversationSummaries,
} from '../services/chat/recent-conversation-summary';
import { DurableTaskRuntimeStore } from '../services/task/durable-task-runtime-store';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TaskService } from '../services/task/task-service';
import { getLocalSessionDeviceId } from '../services/chat/session-config-utils';
import { invitationConversationHandler } from './invitation-conversation-router';
import { SystemSettingsService } from '../services/system-settings-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import {
  REMOTE_SESSION_COOKIE,
  RemoteSessionService,
} from '../services/remote/remote-session-service';
import {
  getManagedResourcesSnapshot,
  resolveManagedWorkspacePrimaryAgentId,
} from '../services/workspace/workspace-service';
import {
  handleCreatePublicRouteAuthSession,
  handleGetPublicRouteAuthState,
} from './remote-access-public-auth';
import { RemoteAccessAssetsServer } from './remote-access-assets-server';
import { buildDesktopLiveStreamStartTimeoutResult } from './remote-access-timeouts';
import {
  isApprovalInRequestedScope,
  resolvePendingApprovalIdempotently,
} from './remote-access-tool-approval';

/**
 * remoteAccessSecurity (from remote-api-access-security-middleware) is the
 * SINGLE CONSOLIDATED auth middleware for remote access.
 *
 * It handles (in one place):
 *  - Remote runtime context (device/workspace scoping)
 *  - Public chat / user email sessions
 *  - Remote session token validation + attachment (X-Aglit-Remote-Session)
 *  - E2E encryption key derivation + req/res wrapping (the ECDH AES-GCM material)
 *  - Request signature verification (when required)
 *  - Encrypted body decryption (with repair/recovery paths)
 *  - 2FA / device approval requirement gating (previously in separate two-factor middleware)
 *  - Proper 401 + reason payloads so clients can do targeted repair (e2e_decrypt_failed, client_key_mismatch, no_encryption_key, etc.)
 *
 * There should be no other auth middlewares applied to remote-access routes.
 * This eliminates parallel state, ordering bugs, and inconsistent key/session
 * attachment that caused repeated "aes/gcm: invalid ghash tag" and repair loops
 * on init/execute/getAgent for scoped desktop live streams.
 */

export type RemoteAccessRouters = {
  staticRouter: Router;
  apiRouter: Router;
};

const REMOTE_PAGE_FALLBACK_AGENT_ID =
  (process.env.REMOTE_DEMO_AGENT_ID || 'root-agent').trim() || 'root-agent';
const SAFE_REMOTE_BODY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const shouldLogRemoteAccessInfo = (): boolean => process.env.AGLIT_REMOTE_ACCESS_INFO_LOGS === '1';

const logRemoteAccessInfo = (...args: Parameters<typeof console.log>): void => {
  if (shouldLogRemoteAccessInfo()) {
    console.log(...args);
  }
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
  onTimeout?: () => void
): Promise<T> => {
  let timeout: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timeout = setTimeout(() => {
          onTimeout?.();
          resolve(fallback);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
};

type RemoteAccessBodyRequest = Request & {
  decryptedBody?: unknown;
  rawBody?: Buffer;
};

type DesktopDisplayBounds = { x?: number; y?: number; width: number; height: number };
type DesktopStreamStartResult = { success: boolean; message?: string; pending?: boolean };

const resolveDesktopDisplayBounds = async (
  desktopService: DesktopService,
  displayId: number
): Promise<DesktopDisplayBounds | undefined> => {
  let displays: Awaited<ReturnType<DesktopService['getDisplays']>>;
  try {
    displays = await desktopService.getDisplays();
  } catch (error) {
    console.warn('[RemoteAccessRouter] Failed to resolve desktop display bounds:', error);
    return undefined;
  }
  const display = displays.find(
    candidate => Number.parseInt(String(candidate.id), 10) === displayId
  );
  const bounds = display?.bounds;
  if (
    !bounds ||
    typeof bounds.width !== 'number' ||
    typeof bounds.height !== 'number' ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height)
  ) {
    return undefined;
  }
  return {
    ...(typeof bounds.x === 'number' && Number.isFinite(bounds.x) ? { x: bounds.x } : {}),
    ...(typeof bounds.y === 'number' && Number.isFinite(bounds.y) ? { y: bounds.y } : {}),
    width: bounds.width,
    height: bounds.height,
  };
};

const getMainServerHost = (): string => {
  const configuredHost = (process.env.SERVER_HOST || '').trim();
  if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
    return configuredHost;
  }
  return '127.0.0.1';
};

const getMainServerUrl = (): string =>
  `http://${getMainServerHost()}:${process.env.SERVER_PORT || process.env.PORT || '49117'}`;

const REMOTE_ACCESS_REQUEST_HEADER = 'x-aglit-remote-access-request';

const buildProxyHeaders = (req: Request): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(req.headers ?? {})) {
    const key = String(rawKey);
    const normalizedKey = key.toLowerCase();
    if (normalizedKey === 'host' || normalizedKey === 'content-length') {
      continue;
    }
    if (Array.isArray(rawValue)) {
      headers[key] = rawValue.join(', ');
    } else if (typeof rawValue === 'string') {
      headers[key] = rawValue;
    }
  }
  headers[REMOTE_ACCESS_REQUEST_HEADER] = '1';
  headers['x-aglit-remote-access-source'] = headers['x-aglit-remote-access-source'] || 'desktop';
  return headers;
};

const buildProxyBody = (req: Request): BodyInit | undefined => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return undefined;
  }

  const decryptedBody = (req as RemoteAccessBodyRequest).decryptedBody;
  if (decryptedBody !== undefined) {
    return typeof decryptedBody === 'string' ? decryptedBody : JSON.stringify(decryptedBody);
  }

  const rawBody = (req as RemoteAccessBodyRequest).rawBody;
  if (rawBody instanceof Buffer && rawBody.length > 0) {
    return new Uint8Array(rawBody);
  }
  if (typeof req.body === 'string') {
    return req.body;
  }
  if (req.body instanceof Buffer) {
    return new Uint8Array(req.body);
  }
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
    return JSON.stringify(req.body);
  }
  return undefined;
};

const forwardProxyResponse = async (
  upstream: globalThis.Response,
  res: Response,
  remoteReq?: RemoteAccessRequest
): Promise<void> => {
  if (remoteReq && !remoteReq.encryptionKey) {
    res.status(401).json({ error: 'Encrypted remote session required' });
    return;
  }
  res.status(upstream.status);
  upstream.headers.forEach((value, key) => {
    const normalizedKey = key.toLowerCase();
    if (
      normalizedKey === 'transfer-encoding' ||
      normalizedKey === 'content-encoding' ||
      normalizedKey === 'content-length'
    ) {
      return;
    }
    res.setHeader(key, value);
  });

  const contentType = upstream.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    if (remoteReq) {
      applyRemoteSseHeaders(remoteReq, res);
      wrapRemoteSseWrite(remoteReq, res);
    }
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }
    const reader = upstream.body?.getReader();
    if (!reader) {
      res.end();
      return;
    }

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          res.write(Buffer.from(value));
        }
      }
    } finally {
      res.end();
    }
    return;
  }

  if (upstream.status === 204 || remoteReq?.method === 'HEAD') {
    res.end();
    return;
  }
  if (remoteReq && contentType.includes('application/json')) {
    res.json(await upstream.json());
    return;
  }
  const buffer = Buffer.from(await upstream.arrayBuffer());
  if (remoteReq?.encryptionKey) {
    const encrypted = container.resolve(RemoteSessionService).encryptBinaryPayload(
      remoteReq.encryptionKey, buffer, { contentType, cacheControl: 'no-store' }
    );
    res.removeHeader('Content-Disposition');
    res.removeHeader('ETag');
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Aglit-Encrypted', '1');
    res.json(encrypted);
    return;
  }
  res.send(buffer);
};

const tryResolve = <T>(token: string | symbol | (new (...args: never[]) => T)): T | null => {
  try {
    return container.resolve<T>(token as never);
  } catch {
    return null;
  }
};

const getFirstQueryValue = (value: unknown): string | null => {
  if (Array.isArray(value)) {
    return getFirstQueryValue(value[0]);
  }
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
};

const getPositiveIntQueryValue = (
  query: Request['query'],
  key: string,
  fallback?: number
): number | undefined => {
  const raw = getFirstQueryValue(query?.[key]);
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const getBooleanQueryValue = (query: Request['query'], key: string): boolean | undefined => {
  const raw = getFirstQueryValue(query?.[key]);
  if (!raw) {
    return undefined;
  }
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  return undefined;
};

const getRemoteWorkspaceIdFromRequest = (req: Request): string | null => {
  const normalizeWorkspaceId = (value: string | null | undefined): string | null => {
    const normalized = value?.trim() ?? '';
    if (!normalized) {
      return null;
    }
    const lower = normalized.toLowerCase();
    return lower === 'personal' || lower === 'default' || lower === 'all' ? null : normalized;
  };
  const queryWorkspaceId = getFirstQueryValue(req.query?.workspaceId);
  if (queryWorkspaceId) {
    return normalizeWorkspaceId(queryWorkspaceId);
  }
  const aglitAccess = (req as Request & { aglitAccess?: { workspaceId?: unknown } }).aglitAccess;
  return typeof aglitAccess?.workspaceId === 'string'
    ? normalizeWorkspaceId(aglitAccess.workspaceId)
    : null;
};

const normalizeRemoteString = (value: unknown): string => (typeof value === 'string' ? value : '');

const normalizeRemoteStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

const normalizeRemoteExamplePhrases = (value: unknown) =>
  Array.isArray(value)
    ? value
        .map(entry => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }
          const phrase = normalizeRemoteString((entry as Record<string, unknown>).phrase).trim();
          if (!phrase) {
            return null;
          }
          return {
            phrase,
            tags: normalizeRemoteStringArray((entry as Record<string, unknown>).tags),
          };
        })
        .filter((entry): entry is { phrase: string; tags: string[] } => Boolean(entry))
    : [];

const normalizeRemoteAgentScenarios = (value: unknown) =>
  Array.isArray(value)
    ? value
        .map(entry => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }
          const record = entry as Record<string, unknown>;
          const id = normalizeRemoteString(record.id).trim();
          const name = normalizeRemoteString(record.name).trim();
          if (!id || !name) {
            return null;
          }
          return {
            id,
            name,
            description: normalizeRemoteString(record.description),
            toolId:
              typeof record.toolId === 'string' && record.toolId.trim().length > 0
                ? record.toolId
                : undefined,
            createChatMessage:
              typeof record.createChatMessage === 'string' &&
              record.createChatMessage.trim().length > 0
                ? record.createChatMessage
                : undefined,
            variables:
              record.variables && typeof record.variables === 'object'
                ? (record.variables as Record<string, string>)
                : undefined,
          };
        })
        .filter(
          (
            entry
          ): entry is {
            id: string;
            name: string;
            description: string;
            toolId: string | undefined;
            createChatMessage: string | undefined;
            variables: Record<string, string> | undefined;
          } => Boolean(entry)
        )
    : [];

const normalizeRemoteAgentRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;

const serializeRemoteAgent = (agent: any) => ({
  id: normalizeRemoteString(agent?.id),
  name: normalizeRemoteString(agent?.name),
  shortDescription: normalizeRemoteString(agent?.shortDescription),
  description: normalizeRemoteString(agent?.description),
  picture: typeof agent?.picture === 'string' ? agent.picture : null,
  tags: normalizeRemoteStringArray(agent?.tags),
  examplePhrases: normalizeRemoteExamplePhrases(agent?.examplePhrases),
  version: typeof agent?.version === 'number' ? agent.version : undefined,
  categories: normalizeRemoteStringArray(agent?.categories),
  isDefault: agent?.isDefault === true,
  hidden: agent?.hidden === true,
  managedSource: normalizeRemoteAgentRecord(agent?.managedSource),
  importSource: normalizeRemoteAgentRecord(agent?.importSource),
  scenarios: normalizeRemoteAgentScenarios(agent?.scenarios),
});

const readCookieValue = (cookieHeader: unknown, name: string): string | null => {
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) {
    return null;
  }
  for (const part of cookieHeader.split(';')) {
    const [rawKey, ...rawValueParts] = part.split('=');
    if (rawKey?.trim() !== name) {
      continue;
    }
    const rawValue = rawValueParts.join('=').trim();
    if (!rawValue) {
      return null;
    }
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
};

const getRemoteSessionTokenFromRequest = (req: Request): string | null => {
  const headerToken = req.get('x-aglit-remote-session')?.trim();
  if (headerToken) {
    return headerToken;
  }
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const cookieToken =
    typeof cookies?.[REMOTE_SESSION_COOKIE] === 'string'
      ? (cookies[REMOTE_SESSION_COOKIE] as string).trim()
      : '';
  if (cookieToken) {
    return cookieToken;
  }
  return readCookieValue(req.headers.cookie, REMOTE_SESSION_COOKIE);
};

const decryptRemoteBodyIfNeeded = async (req: Request, res: Response): Promise<boolean> => {
  const remoteReq = req as RemoteAccessRequest;
  const remoteSessionService = container.resolve(RemoteSessionService);
  let sessionValidationReason: string | null = null;
  if (!remoteSessionService.isEncryptedEnvelope(req.body)) {
    return true;
  }

  if (!remoteReq.encryptionKey) {
    const token = getRemoteSessionTokenFromRequest(req);
    if (token) {
      const sessionResult = await remoteSessionService.validateSessionTokenByToken({
        sessionToken: token,
        userAgent: req.get('user-agent') ?? undefined,
        ipAddress: req.ip || req.socket.remoteAddress || undefined,
      });
      sessionValidationReason = sessionResult.reason ?? null;
      if (sessionResult.session?.sessionId) {
        const encryptionContext = await remoteSessionService.getEncryptionContext(
          sessionResult.session.sessionId
        );
        remoteReq.remoteSession = sessionResult.session;
        remoteReq.encryptionKey = encryptionContext.key;
        remoteReq.encryptionKeyAlgorithm = encryptionContext.algorithm;
      }
    }
  }

  if (!remoteReq.encryptionKey) {
    const twoFactorRequired = await container
      .resolve(SystemSettingsService)
      .isAnywhereAccessTwoFactorRequired();
    res.status(401).json({
      authenticated: false,
      requiresTwoFactor: twoFactorRequired,
      reason: sessionValidationReason ?? 'missing_session',
      message: 'Remote session is required to decrypt payload.',
    });
    return false;
  }

  try {
    const decryptedBody = remoteSessionService.decryptPayloadWithKey(
      remoteReq.encryptionKey,
      req.body
    );
    req.body = decryptedBody;
    (req as RemoteAccessBodyRequest).decryptedBody = decryptedBody;
    return true;
  } catch (error) {
    console.warn('[RemoteAccessRouter] Failed to decrypt remote request body', {
      path: req.path,
      method: req.method,
      hasEncryptionKey: Boolean(remoteReq.encryptionKey),
      bodyKeys:
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? Object.keys(req.body as Record<string, unknown>)
          : [],
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(400).json({
      success: false,
      error: 'Encrypted payload could not be decrypted.',
    });
    return false;
  }
};

const decryptRemoteMutationBodyMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  if (SAFE_REMOTE_BODY_METHODS.has(req.method.toUpperCase())) {
    return next();
  }
  if (!(await decryptRemoteBodyIfNeeded(req, res))) {
    return;
  }
  return next();
};

const decryptRemoteAuthBodyMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  if (req.method.toUpperCase() !== 'POST') {
    return next();
  }
  if (!(await decryptRemoteBodyIfNeeded(req, res))) {
    return;
  }
  return next();
};

const getRequestBodyRecord = (req: Request): Record<string, unknown> => {
  const body = req.body;
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
};

const normalizeRequestString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const resolveRemoteToolExecutionAgentId = async (req: Request): Promise<string> => {
  const body = getRequestBodyRecord(req);
  const bodyContext = body.context && typeof body.context === 'object' ? body.context : null;
  const explicitAgentId =
    normalizeRequestString(req.params?.agentId) ??
    normalizeRequestString(body.agentId) ??
    normalizeRequestString((bodyContext as Record<string, unknown> | null)?.agentId) ??
    normalizeRequestString(req.query?.agentId);
  if (explicitAgentId) {
    return explicitAgentId;
  }

  const workspaceId = getRemoteWorkspaceIdFromRequest(req);
  if (workspaceId) {
    try {
      const storageManager =
        tryResolve<FileStorageManager>('FileStorageManager') ??
        container.resolve<FileStorageManager>('StorageManager');
      const primaryAgentId = await resolveManagedWorkspacePrimaryAgentId(
        storageManager,
        workspaceId
      );
      if (primaryAgentId?.trim()) {
        return primaryAgentId.trim();
      }
    } catch (error) {
      console.warn('[RemoteAccess] Failed to resolve workspace primary agent for tool execution', {
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const remoteReq = req as RemoteAccessRequest;
  return remoteReq.agentId?.trim() || REMOTE_PAGE_FALLBACK_AGENT_ID;
};

const handleToolApproval = async (
  req: Request,
  res: Response,
  action: 'approve' | 'reject' | 'approve_all'
) => {
  const toolExecutionId = req.params.toolExecutionId?.trim();
  if (action !== 'approve_all' && !toolExecutionId) {
    return res.status(400).json({
      success: false,
      error: 'Tool execution ID is required',
    });
  }

  const body = getRequestBodyRecord(req);
  const targetAgentId = normalizeRequestString(body.agentId);
  const targetSessionId =
    normalizeRequestString(body.targetSessionId) ?? normalizeRequestString(body.sessionId);

  if (!targetAgentId) {
    return res.status(400).json({
      success: false,
      error: 'Agent ID is required for tool approval decisions',
    });
  }
  if (!targetSessionId) {
    return res.status(400).json({
      success: false,
      error: 'Session ID is required for tool approval decisions',
    });
  }

  try {
    // Remote router instances can outlive a service HMR graph. Resolve stable bootstrap tokens
    // instead of constructor identities so approval decisions always reach the current owner
    // service and its in-memory approval waiter.
    const pausedToolService = container.resolve<PausedToolService>('PausedToolService');
    const agentManagementService =
      container.resolve<AgentManagementService>('AgentManagementService');
    await pausedToolService.ensureStorageLoaded();

    const buildFallbackToolInfo = (entry: {
      toolName: string;
      arguments: Record<string, any>;
      sessionId?: string;
      presentation?: { resolvedToolId?: string | null } | null;
    }) => {
      const sessionId = entry.sessionId ?? targetSessionId;
      if (!sessionId) {
        throw new Error(`Missing sessionId for ${action} ${toolExecutionId ?? 'approval batch'}`);
      }
      return {
        toolName: entry.presentation?.resolvedToolId || entry.toolName,
        arguments: entry.arguments,
        sessionId,
      };
    };

    if (action === 'approve_all') {
      if (!targetSessionId) {
        return res.status(400).json({
          success: false,
          error: 'Session ID is required to approve all pending tools',
        });
      }

      const approvedTools: string[] = [];
      const errors: string[] = [];
      const attemptedApprovalIds = new Set<string>();
      const maxApproveAllPasses = 6;

      for (let pass = 0; pass < maxApproveAllPasses; pass += 1) {
        const pendingBatch = pausedToolService
          .listPendingApprovalsForSession(targetSessionId)
          .filter(
            entry =>
              entry.status === 'pending' &&
              isApprovalInRequestedScope(entry, targetAgentId, targetSessionId) &&
              !attemptedApprovalIds.has(entry.id)
          );
        if (pendingBatch.length === 0) {
          break;
        }
        for (const approval of pendingBatch) {
          attemptedApprovalIds.add(approval.id);
          try {
            await agentManagementService.approvePendingTool(
              approval.agentId,
              approval.id,
              buildFallbackToolInfo(approval)
            );
            approvedTools.push(approval.presentation.displayName || approval.toolName);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (message.toLowerCase().includes('not found')) {
              continue;
            }
            errors.push(`${approval.presentation.displayName || approval.toolName}: ${message}`);
          }
        }
      }

      const remainingPendingCount = pausedToolService
        .listPendingApprovalsForSession(targetSessionId)
        .filter(entry => isApprovalInRequestedScope(entry, targetAgentId, targetSessionId)).length;
      return res.json({
        success: true,
        result: {
          action: 'approve_all',
          success: errors.length === 0,
          approvedCount: approvedTools.length,
          remainingPendingCount,
          approvedTools,
          ...(errors.length > 0 ? { errors } : {}),
        },
      });
    }

    const approvalId = String(toolExecutionId);
    let pendingEntry = pausedToolService.getPendingApproval(approvalId) ?? null;
    if (!pendingEntry) {
      pendingEntry =
        (await pausedToolService.rehydratePendingApproval(approvalId, {
          ...(targetSessionId ? { sessionId: targetSessionId } : {}),
        })) ?? null;
    }

    if (!pendingEntry) {
      return res.json({
        success: true,
        result: {
          action,
          success: true,
          alreadyResolved: true,
          toolExecutionId: approvalId,
          message: `Tool execution ID "${approvalId}" is already resolved; no pending approval remains.`,
        },
      });
    }

    if (!isApprovalInRequestedScope(pendingEntry, targetAgentId, targetSessionId)) {
      return res.status(403).json({
        success: false,
        error: 'Pending approval does not belong to the requested chat scope',
      });
    }

    if (action === 'approve') {
      const hadAuthoritativePendingApproval = Boolean(
        pausedToolService.getPendingApproval(pendingEntry.id)
      );
      const resolution = await resolvePendingApprovalIdempotently({
        toolExecutionId: pendingEntry.id,
        resolve: () =>
          agentManagementService
            .approvePendingTool(
              pendingEntry.agentId,
              pendingEntry.id,
              buildFallbackToolInfo(pendingEntry),
              normalizeRequestString(body.manualActionId)
            )
            .then(() => undefined),
        hadPendingApproval: hadAuthoritativePendingApproval,
        hasPendingApproval: () => Boolean(pausedToolService.getPendingApproval(pendingEntry.id)),
      });
      return res.json({
        success: true,
        result: {
          action: 'approve',
          success: true,
          ...(resolution === 'already_resolved' ? { alreadyResolved: true } : {}),
          providerActive: isSessionActive(pendingEntry.sessionId ?? targetSessionId ?? ''),
          toolExecutionId: pendingEntry.id,
          toolName: pendingEntry.presentation.displayName || pendingEntry.toolName,
          message: `Approved tool: ${pendingEntry.presentation.displayName || pendingEntry.toolName}`,
        },
      });
    }

    await agentManagementService.rejectPendingTool(
      pendingEntry.agentId,
      pendingEntry.id,
      typeof body.reason === 'string' ? body.reason : undefined,
      {
        fallbackToolInfo: buildFallbackToolInfo(pendingEntry),
      }
    );
    return res.json({
      success: true,
      result: {
        action: 'reject',
        success: true,
        toolExecutionId: pendingEntry.id,
        toolName: pendingEntry.presentation.displayName || pendingEntry.toolName,
        ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
      },
    });
  } catch (error) {
    console.error(`❌ [RemoteAccessRouter] Tool ${action} error:`, error);
    return res.status(500).json({
      success: false,
      error: 'Tool Execution Error',
      message: error instanceof Error ? error.message : `Failed to ${action} tool`,
    });
  }
};

const handleStartDesktopLiveStream = async (req: Request, res: Response) => {
  const requestStartedAt = Date.now();
  const sessionId = req.params.sessionId?.trim();
  if (!sessionId) {
    return res.status(400).json({
      success: false,
      error: 'sessionId is required',
    });
  }

  const body = getRequestBodyRecord(req);
  const requestedAgentId =
    normalizeRequestString(body.agentId) ??
    ((req as RemoteAccessRequest).agentId?.trim() || undefined) ??
    'root-agent';
  const displayId =
    typeof body.displayId === 'number' && Number.isFinite(body.displayId) ? body.displayId : 1;
  const streamTransport =
    body.streamTransport === 'frames' || body.streamTransport === 'frame' ? 'frames' : 'webrtc';
  const streamId = `display-${displayId}`;
  const label = `Desktop #${displayId}`;
  const captureTarget = { type: 'display' as const, displayId };

  try {
    const desktopService = container.resolve(DesktopService);
    const displayBounds = await withTimeout(
      resolveDesktopDisplayBounds(desktopService, displayId),
      1500,
      undefined,
      () =>
        console.warn('[RemoteAccessRouter] Timed out resolving desktop display bounds', {
          sessionId,
          displayId,
        })
    );
    let ensureDesktopStreamMs = 0;
    if (streamTransport !== 'webrtc') {
      const ensureStartedAt = Date.now();
      await desktopService.ensureDesktopStreamStarted({
        agentId: requestedAgentId,
        sessionId,
        streamId,
        label,
        streamType: 'desktop',
        captureTarget,
        alwaysOn: true,
      });
      ensureDesktopStreamMs = Date.now() - ensureStartedAt;
    }

    const interactiveStartedAt = Date.now();
    const interactiveStartPromise: Promise<DesktopStreamStartResult> =
      desktopService.startInteractiveCapture({
        agentId: requestedAgentId,
        sessionId,
        streamId,
        streamType: 'desktop',
        captureTarget,
        streamTransport,
        label,
        intervalMs: 66,
      });
    const interactiveResult = await withTimeout(
      interactiveStartPromise,
      3500,
      buildDesktopLiveStreamStartTimeoutResult(),
      () =>
        console.warn('[RemoteAccessRouter] Desktop live stream start timed out', {
          sessionId,
          streamId,
          requestedAgentId,
          displayId,
          streamTransport,
          elapsedMs: Date.now() - interactiveStartedAt,
        })
    );
    const startInteractiveCaptureMs = Date.now() - interactiveStartedAt;

    logRemoteAccessInfo('[RemoteAccessRouter] Desktop live stream start timing', {
      sessionId,
      streamId,
      requestedAgentId,
      displayId,
      streamTransport,
      ensureDesktopStreamMs,
      startInteractiveCaptureMs,
      totalMs: Date.now() - requestStartedAt,
      success: interactiveResult.success,
      pending: interactiveResult.pending === true,
      message: interactiveResult.message ?? null,
    });

    if (!interactiveResult.success) {
      return res.status(500).json({
        success: false,
        error: interactiveResult.message || 'Failed to start desktop live stream',
      });
    }

    const seedStartedAt = Date.now();
    const seededFirstFrame =
      interactiveResult.pending === true
        ? null
        : await withTimeout(
            desktopService.seedInteractiveStreamFrame({
              agentId: requestedAgentId,
              sessionId,
              streamId,
              streamType: 'desktop',
              captureTarget,
              streamTransport,
              label,
              metadata: {
                displayId,
                displayBounds,
                source: 'start_desktop_live_stream',
              },
            }),
            1500,
            null,
            () =>
              console.warn('[RemoteAccessRouter] Timed out seeding desktop stream first frame', {
                sessionId,
                streamId,
                requestedAgentId,
                displayId,
                streamTransport,
              })
          );
    const seedFirstFrameMs = Date.now() - seedStartedAt;
    logRemoteAccessInfo('[RemoteAccessRouter] Desktop live stream seeded first frame', {
      sessionId,
      streamId,
      requestedAgentId,
      displayId,
      streamTransport,
      seedFirstFrameMs,
      seededFirstFrame: Boolean(seededFirstFrame),
      seededFirstFramePath: seededFirstFrame?.hostPath ?? null,
      pending: interactiveResult.pending === true,
    });

    return res.json({
      success: true,
      streamId,
      displayId,
      ...(displayBounds ? { displayBounds } : {}),
      streamTransport,
      pending: interactiveResult.pending === true,
      seededFirstFrame: Boolean(seededFirstFrame),
      ...(seededFirstFrame?.hostPath ? { seededFirstFramePath: seededFirstFrame.hostPath } : {}),
      ...(seededFirstFrame?.timestamp
        ? { seededFirstFrameTimestamp: seededFirstFrame.timestamp }
        : {}),
    });
  } catch (error) {
    console.error('❌ [RemoteAccessRouter] Failed to start desktop live stream:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to start desktop live stream',
    });
  }
};

const handleStopDesktopLiveStream = async (req: Request, res: Response) => {
  const sessionId = req.params.sessionId?.trim();
  const body = getRequestBodyRecord(req);
  const streamId = normalizeRequestString(body.streamId);
  const requestedAgentId =
    normalizeRequestString(body.agentId) ??
    ((req as RemoteAccessRequest).agentId?.trim() || undefined) ??
    'root-agent';
  const reason = normalizeRequestString(body.reason);

  if (!sessionId || !streamId) {
    return res.status(400).json({
      success: false,
      error: 'sessionId and streamId are required',
    });
  }

  try {
    const desktopService = container.resolve(DesktopService);
    await desktopService.stopDesktopStream(requestedAgentId, sessionId, streamId, reason);
    return res.json({ success: true });
  } catch (error) {
    console.error('❌ [RemoteAccessRouter] Failed to stop desktop live stream:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to stop desktop live stream',
    });
  }
};

const lazyMount = (factory: () => Router) => {
  let router: Router | null = null;
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      router ??= factory();
      return router(req, res, next);
    } catch (error) {
      return next(error);
    }
  };
};

const createSurfaceApiRouter = (): Router => {
  const router = Router();
  const sharedChatsRouter = lazyMount(() => createChatsRouter());
  const alreadyAuthenticated: RequestHandler = (_req, _res, next) => next();
  router.use(remoteAccessSecurity);
  router.post(
    '/invitation-conversations',
    invitationConversationHandler({
      localDeviceId: getLocalSessionDeviceId,
      sendInvitation: async (input, deps) => {
        const { sendInvitationEmail } = await import('../services/chat/invitation-email-sender');
        return sendInvitationEmail(input, deps.storage);
      },
      dependencies: () => ({
        storage: container.resolve<FileStorageManager>('StorageManager'),
        tasks: container.resolve(TaskService),
      }),
    })
  );
  router.use((req, _res, next) => {
    if (req.path === '/chats/init') {
      logRemoteAccessInfo('[RemoteAccessRouter] chats/init:incoming', {
        method: req.method,
        path: req.path,
        originalUrl: req.originalUrl,
        query: req.query,
        hasEncryptedHeader:
          typeof req.headers['x-aglit-encrypted'] === 'string'
            ? req.headers['x-aglit-encrypted']
            : null,
        hasNonceHeader: typeof req.headers['x-aglit-request-nonce'] === 'string',
        hasSignatureHeader: typeof req.headers['x-aglit-request-signature'] === 'string',
      });
    }
    return next();
  });
  router.post('/auth', decryptRemoteAuthBodyMiddleware);
  router.all('/chats/auth', (_req, res) => {
    res.status(410).json({
      error: 'route_gone',
      message: 'Use /remote-access/api/auth for remote access authentication.',
    });
  });
  router.post('/auth', async (req, res) => {
    await handleCreatePublicRouteAuthSession(req as RemoteAccessRequest, res);
  });
  router.get('/auth', async (req, res) => {
    await handleGetPublicRouteAuthState(req as RemoteAccessRequest, res);
  });
  // NOTE: No separate two-factor middleware. The consolidated remoteAccessSecurity
  // (applied above on the surface router and here for the API surface) handles
  // the full auth + 2FA requirement + E2E context for all protected paths.
  router.use((req, _res, next) => {
    if (req.path === '/chats/init') {
      logRemoteAccessInfo('[RemoteAccessRouter] chats/init:after-two-factor', {
        method: req.method,
        path: req.path,
        originalUrl: req.originalUrl,
      });
    }
    return next();
  });
  router.use(decryptRemoteMutationBodyMiddleware);
  router.use((req, _res, next) => {
    if (req.path === '/chats/init') {
      logRemoteAccessInfo('[RemoteAccessRouter] chats/init:after-decrypt', {
        method: req.method,
        path: req.path,
        originalUrl: req.originalUrl,
        body: req.body,
      });
    }
    return next();
  });
  router.use((req, _res, next) => {
    if (req.method === 'POST' && req.path === '/chats/init') {
      const remoteUserEmail =
        typeof (req as RemoteAccessRequest).remoteUser?.email === 'string'
          ? (req as RemoteAccessRequest).remoteUser!.email.trim().toLowerCase()
          : '';
      if (remoteUserEmail) {
        const body =
          req.body && typeof req.body === 'object' ? (req.body as Record<string, any>) : {};
        const existingRemoteAuth =
          body.remoteAuth && typeof body.remoteAuth === 'object' && !Array.isArray(body.remoteAuth)
            ? (body.remoteAuth as Record<string, unknown>)
            : {};
        req.body = {
          ...body,
          remoteAuth: {
            ...existingRemoteAuth,
            authMode:
              typeof existingRemoteAuth.authMode === 'string'
                ? existingRemoteAuth.authMode
                : 'email',
            userEmail: remoteUserEmail,
          },
        };
      }
    }
    return next();
  });
  // Dispatch the static stream before /chats/:sessionId can interpret "active"
  // as a conversation ID. Preserve the authenticated request and its attention
  // scope; an HTTP proxy loses that scope. The canonical router already follows
  // verified provider owners across runtime generations.
  router.use('/chats', (req, res, next) => {
    if (req.method === 'GET' && req.path.replace(/\/$/, '') === '/active') {
      return sharedChatsRouter(req, res, next);
    }
    return next();
  });
  router.post('/chats/:sessionId/voice-mode', async (req, res) => {
    const agentId =
      typeof (req.body as { agentId?: unknown } | undefined)?.agentId === 'string'
        ? (req.body as { agentId?: string }).agentId!.trim()
        : typeof (req as typeof req & { agentId?: unknown }).agentId === 'string'
          ? (req as typeof req & { agentId?: string }).agentId!.trim()
          : '';
    const sessionId = req.params.sessionId?.trim();
    const voiceMode = (req.body as { voiceMode?: unknown } | undefined)?.voiceMode;
    if (!sessionId || typeof voiceMode !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'sessionId and boolean voiceMode are required',
      });
    }
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const sessionPath = storageManager.getFullFilePath(['sessions', sessionId]);
    await updateSessionVoiceMode(sessionPath, voiceMode);
    return res.json({ success: true, voiceMode, ...(agentId ? { agentId } : {}) });
  });
  router.get('/agents', async (req, res) => {
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const workspaceId = getRemoteWorkspaceIdFromRequest(req);
    const agents = await (async () => {
      if (!workspaceId) {
        return container
          .resolve<AgentManagementService>('AgentManagementService')
          .getAllAgents(true);
      }
      const snapshot = await getManagedResourcesSnapshot(storageManager);
      const scopedAgents = snapshot.agents
        .filter(entry => entry.source.workspaceId === workspaceId)
        .map(entry => entry.agent);
      const primaryAgentId = await resolveManagedWorkspacePrimaryAgentId(
        storageManager,
        workspaceId
      );
      if (scopedAgents.length === 0) {
        if (!primaryAgentId) {
          return [];
        }
        const primaryAgent = await container
          .resolve<AgentManagementService>('AgentManagementService')
          .getAgent(primaryAgentId, { skipProviderHydration: true });
        return primaryAgent ? [primaryAgent] : [];
      }
      if (!primaryAgentId) {
        return scopedAgents;
      }
      return [...scopedAgents].sort((a, b) => {
        if (a.id === primaryAgentId) return -1;
        if (b.id === primaryAgentId) return 1;
        return 0;
      });
    })();
    res.json({
      success: true,
      agents: agents.map(serializeRemoteAgent),
      totalCount: agents.length,
    });
  });
  router.get('/agents/:agentId', async (req, res) => {
    const agentId = req.params.agentId?.trim();
    if (!agentId) {
      return res.status(400).json({ success: false, error: 'agentId is required' });
    }
    const agentService = container.resolve<AgentManagementService>('AgentManagementService');
    const workspaceId = getRemoteWorkspaceIdFromRequest(req);
    // Workspace package resources are authoritative and are intentionally not copied into the
    // mutable global agent registry. Resolve the scoped code-backed agent first so a registry
    // refresh or app restart cannot turn a valid Tasks -> New Chat transition into a 404.
    // Use the same cached authoritative snapshot as the collection route. Re-hydrating a managed
    // agent here can rebuild inherited tool/prompt state and block remote bootstrap for tens of
    // seconds even though this endpoint only serializes presentation metadata.
    const managedAgent = workspaceId
      ? ((
          await getManagedResourcesSnapshot(container.resolve<FileStorageManager>('StorageManager'))
        ).agents.find(
          entry => entry.source.workspaceId === workspaceId && entry.agent.id === agentId
        )?.agent ?? null)
      : null;
    const agent =
      managedAgent ?? (await agentService.getAgent(agentId, { skipProviderHydration: true }));
    if (!agent) {
      return res.status(404).json({ success: false, error: 'Agent not found' });
    }
    return res.json({ success: true, agent: serializeRemoteAgent(agent) });
  });
  router.get('/chats', async (req, res) => {
    const agentId = getFirstQueryValue(req.query.agentId) ?? undefined;
    const includeHidden = getFirstQueryValue(req.query.includeHidden) === 'true';
    const requestedRemoteAuthUserEmail =
      getFirstQueryValue(req.query.remoteAuthUserEmail)?.trim().toLowerCase() ?? '';
    const remoteAuthUserEmail = requestedRemoteAuthUserEmail || undefined;
    const workspaceId = getRemoteWorkspaceIdFromRequest(req) ?? undefined;
    const result = await container.resolve(ChatHistoryService).getRecentConversations({
      ...(agentId ? { agentId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      limit: getPositiveIntQueryValue(req.query, 'limit', 20),
      offset: getPositiveIntQueryValue(req.query, 'offset', 0),
      sortBy: 'lastActivity',
      sortOrder: 'desc',
      includeMessages: false,
      includeToolExecutions: false,
      includeHidden,
      ...(remoteAuthUserEmail ? { remoteAuthUserEmail } : {}),
    });
    const durableRuns = await container.resolve(DurableTaskRuntimeStore).list(500);
    const activeSessionMap = buildActiveSessionStateMap(
      getActiveProviderInvocations(),
      durableRuns
    );
    const summaries = serializeRecentConversationSummaries(result.conversations, activeSessionMap);
    return res.json({
      success: true,
      summaries,
      totalCount: result.totalCount,
      lastScanTime: result.lastScanTime,
      hasMore: result.hasMore,
    });
  });
  router.get('/chats/:sessionId', async (req, res) => {
    const sessionId = req.params.sessionId?.trim();
    const agentId = getFirstQueryValue(req.query.agentId);
    if (!sessionId) {
      return res.status(400).json({
        success: false,
        error: 'sessionId is required',
      });
    }
    const startedAtMs = Date.now();

    const conversation = await container.resolve(ChatHistoryService).getConversationById(
      sessionId,
      agentId,
      {
        includeMessages: getBooleanQueryValue(req.query, 'includeMessages') ?? true,
        includeToolExecutions: getBooleanQueryValue(req.query, 'includeToolExecutions') ?? true,
        includeFullToolData: getBooleanQueryValue(req.query, 'includeFullToolData') ?? false,
        messageLimit: getPositiveIntQueryValue(req.query, 'messageLimit') ?? 100,
        messageOffset: getPositiveIntQueryValue(req.query, 'messageOffset'),
        toolExecutionLimit: getPositiveIntQueryValue(req.query, 'toolExecutionLimit') ?? 100,
        toolExecutionOffset: getPositiveIntQueryValue(req.query, 'toolExecutionOffset'),
      },
      `${sessionId.slice(0, 8)}-${startedAtMs}`
    );
    if (!conversation) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    return sendTimedChatDetailResponse(res, sessionId, startedAtMs, conversation);
  });
  router.post('/agents/:agentId/tools/execute', async (req, res) => {
    return container
      .resolve<AgentManagementService>('AgentManagementService')
      .executeAgentTool(req, res);
  });
  router.post('/tools/execute', async (req, res) => {
    req.params = {
      ...(req.params ?? {}),
      agentId: await resolveRemoteToolExecutionAgentId(req),
    };
    return container
      .resolve<AgentManagementService>('AgentManagementService')
      .executeAgentTool(req, res);
  });
  router.post('/tools/approval/:toolExecutionId/approve', async (req, res) => {
    return handleToolApproval(req, res, 'approve');
  });
  router.post('/tools/approval/:toolExecutionId/reject', async (req, res) => {
    return handleToolApproval(req, res, 'reject');
  });
  router.post('/tools/approval/approve-all', async (req, res) => {
    return handleToolApproval(req, res, 'approve_all');
  });
  router.use(
    '/workspaces',
    lazyMount(() => {
      const storageManager =
        tryResolve<FileStorageManager>('FileStorageManager') ??
        container.resolve<FileStorageManager>('StorageManager');
      return createWorkspaceRouter(
        {
          storageManager,
        },
        { prefix: 'workspaces' }
      );
    })
  );
  router.post('/chats/:sessionId/live-streams/desktop/start', handleStartDesktopLiveStream);
  router.post('/chats/:sessionId/live-streams/desktop/stop', handleStopDesktopLiveStream);
  // The surface router is mounted only after the consolidated remote auth/authz
  // boundary. Keep the route-level marker so the signaling handlers cannot be
  // mounted independently without an authenticated request context.
  addRemoteDesktopWebRtcRoutes(router, {
    securityMiddleware: alreadyAuthenticated,
    logPrefix: 'RemoteAccess',
  });
  router.use('/chats', sharedChatsRouter);
  router.use(
    '/desktop-sessions',
    lazyMount(() => {
      const desktopCapturerService = tryResolve(WindowRecordingService);
      return createDesktopSessionRouter({
        desktopService: container.resolve(DesktopService),
        ...(desktopCapturerService ? { desktopCapturerService } : {}),
      });
    })
  );
  router.use(
    '/terminal/sessions',
    lazyMount(() =>
      createTerminalSessionsRouter({ terminalService: container.resolve(TerminalService) })
    )
  );
  const assetReadRouter = lazyMount(() => {
      const storageManager =
        tryResolve<FileStorageManager>('FileStorageManager') ??
        container.resolve<FileStorageManager>('StorageManager');
      return createSessionAssetsRouter(
        {
          storageManager,
          liveStreamStateService: container.resolve(StreamStateRepository),
          captureLatestDeviceFrame: async () => {
            const windowRecordingService = container.resolve(WindowRecordingService);
            const displayIndex = windowRecordingService.getPrimaryDisplayIndex();
            return windowRecordingService.captureDisplayScreenshotBuffer(displayIndex, {
              format: 'png',
              width: 360,
              height: 225,
              allowRetry: false,
              sessionId: 'device-latest-frame',
            });
          },
        },
        { prefix: 'assets', requireEncryptedRead: true }
      );
    });
  router.use('/assets', assetReadRouter);
  router.use('/session-assets', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return res.status(410).json({ error: 'asset_url_retired' });
    }
    return next();
  }, assetReadRouter);
  router.use(
    '/session-live-streams',
    lazyMount(() => {
      const storageManager =
        tryResolve<FileStorageManager>('FileStorageManager') ??
        container.resolve<FileStorageManager>('StorageManager');
      return createSessionLiveStreamRouter(
        {
          liveStreamEventStore: container.resolve(LiveStreamEventStore),
          liveStreamStateService: container.resolve(StreamStateRepository),
          terminalService: container.resolve(TerminalService),
          storageManager,
        },
        { prefix: 'session-live-streams' }
      );
    })
  );
  addRemoteCameraRoutes(router, {
    securityMiddleware: alreadyAuthenticated,
    logPrefix: 'RemoteAccess',
    getAgentId: req => req.agentId,
  });
  addVoiceRoutes(router, {
    securityMiddleware: alreadyAuthenticated,
    logPrefix: 'RemoteAccess',
    getAgentId: req => req.agentId,
  });
  addMimicRoutes(router, {
    securityMiddleware: alreadyAuthenticated,
    logPrefix: 'RemoteAccess',
    getAgentId: req => req.agentId,
  });

  return router;
};

export function createRemoteAccessRouter(): RemoteAccessRouters {
  const staticRouter = Router();
  const apiRouter = Router();

  staticRouter.use('/assets', async (req, res, next) => {
    try {
      const targetUrl = `${getMainServerUrl()}/assets${req.url}`;
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers: buildProxyHeaders(req),
      });
      await forwardProxyResponse(upstream, res);
    } catch (error) {
      next(error);
    }
  });

  const renderRemotePage = async (req: Request, res: Response) => {
    const remoteReq = req as RemoteAccessRequest;
    try {
      const agentId = remoteReq.agentId?.trim() || REMOTE_PAGE_FALLBACK_AGENT_ID;
      if (!agentId) {
        return res.status(400).json({
          error: 'invalid_request',
          message: 'Agent ID could not be determined for this remote page.',
        });
      }

      const { chatConfig, fullAgentConfig } =
        await RemoteAccessAssetsServer.loadChatResources(agentId);
      const resolvedChatConfig = { ...(chatConfig ?? {}), requireApiKey: false };

      const preferBundledIndexHtml =
        typeof req.query.client === 'string' && req.query.client.trim().toLowerCase() === 'mobile';

      await RemoteAccessAssetsServer.renderChatPage({
        agentId,
        agent: fullAgentConfig ?? remoteReq.agent ?? fullAgentConfig,
        chatConfig: resolvedChatConfig ?? null,
        res,
        aglitAccess: (remoteReq as Request & { aglitAccess?: unknown }).aglitAccess as any,
        preferBundledIndexHtml,
      });
    } catch (error) {
      console.error('❌ [RemoteAccessRouter] Failed to render remote page:', error);
      res.status(500).json({
        error: 'chat_render_failed',
        message: 'Failed to render chat page',
      });
    }
  };

  staticRouter.get('/two-factor', async (req, res) => {
    try {
      const externalPublicKey =
        typeof req.query.publicKey === 'string' && req.query.publicKey.trim().length > 0
          ? req.query.publicKey.trim()
          : undefined;
      await RemoteAccessAssetsServer.render2FAPage({
        res,
        externalPublicKey,
      });
    } catch (error) {
      console.error('❌ [RemoteAccessRouter] Failed to render 2FA page:', error);
      res.status(500).json({
        error: 'two_factor_render_failed',
        message: 'Failed to render 2FA page',
      });
    }
  });
  const renderDeviceScopedRemotePage: RequestHandler = (req, res, next) => {
    if (req.baseUrl !== '/employees') {
      next();
      return;
    }
    void remoteAccessSecurity(req as RemoteAccessRequest, res, (error?: unknown) => {
      if (error) {
        next(error as any);
        return;
      }
      void renderRemotePage(req, res);
    });
  };

  staticRouter.get(
    ['/:deviceId', '/:deviceId/tasks', '/:deviceId/chats', '/:deviceId/chats/:sessionId'],
    renderDeviceScopedRemotePage
  );

  staticRouter.get(['/'], remoteAccessSecurity, renderRemotePage);
  staticRouter.get(/.*/, remoteAccessSecurity, renderRemotePage);

  apiRouter.use(createSurfaceApiRouter());
  apiRouter.use(async (req, res, next) => {
    try {
      const targetUrl = `${getMainServerUrl()}${req.url}`;
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers: buildProxyHeaders(req),
        body: buildProxyBody(req),
      });
      await forwardProxyResponse(upstream, res, req as RemoteAccessRequest);
    } catch (error) {
      next(error);
    }
  });

  return {
    staticRouter,
    apiRouter,
  };
}
