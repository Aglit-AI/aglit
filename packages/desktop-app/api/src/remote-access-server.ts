/**
 * Remote Access Server
 *
 * Dedicated Express server for published agents (MCP + Chat).
 * This server is tunneled to the internet via Cloudflare.
 *
 * ONLY exposes:
 * - /remote-access/public - Published chat pages
 * - /remote-access/user - Authenticated chat pages
 * - / - MCP protocol endpoints (via subdomain routing)
 * - /.well-known/… - OAuth discovery
 * - OAuth callbacks - Per-agent OAuth flows
 * - Static assets at /assets/… and /remote-access/{scope}/assets
 * - /health - Health check
 *
 * Does NOT expose any internal routes like /agents, /tasks, /system, etc.
 */

import cookieParser from 'cookie-parser';
import express, { Application, NextFunction, Response, RequestHandler } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { container } from 'tsyringe';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from './config/app-scheme.js';
import { createSubdomainResolver } from './middleware/subdomain-resolver-middleware.js';
import type { RemoteAccessRequest } from './middleware/remote-api-access-security-middleware.js';
import { userChatSecurity } from './middleware/remote-api-access-security-middleware.js';
import { createRemoteAccessPublicChatRouters } from './routers/remote-access-public-chat-router.js';
import { createRemoteAccessWorkspaceChatRouters } from './routers/remote-access-workspace-chat-router.js';
import { createChatsRouter } from './routers/chats-router.js';
import {
  createRemoteAccessUserChatRouters,
  requireTwoFactorSession,
} from './routers/remote-access-user-chat-router.js';
import { RemoteAccessChatPageService } from './routers/remote-access-chat-page-service.js';
import { createRemoteAccessMcpRouter } from './routers/remote-access-mcp-router.js';
import { createRemoteAccessWebhookRouter } from './routers/remote-access-webhook-router.js';
import type {
  ConversationSummary,
  RemoteClientSession,
  SessionConversation,
} from '@aglit-ai/types';
import {
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
  REMOTE_ACCESS_PREFIXES,
  buildRuntimeApiPath,
} from '@aglit-ai/types';
import { AgentManagementService } from './services/agent/agent-management-service.js';
import { ApiKeyService } from './services/auth/api-key-service.js';
import { ChatHistoryService } from './services/chat/chat-history-service.js';
import { ComputerMetricsService } from './services/core/computer-metrics-service.js';
import { FileStorageManager } from './services/core/file-storage-manager.js';
import {
  resolveAglitReferenceAccessByReferenceId,
  validateAgentOrAglitApiKey,
} from './services/package/aglit-reference-api-key-service.js';
import { resolveManagedWorkspacePrimaryAgentId } from './services/package/managed-aglit-pointer-service.js';
import {
  PUBLIC_CHAT_SESSION_COOKIE,
  RemoteAccessService,
} from './services/remote/remote-access-service.js';
import { RemoteSessionService } from './services/remote/remote-session-service.js';
import { PushNotificationService } from './services/remote/push-notification-service.js';
import { SystemSettingsService } from './services/system-settings-service.js';
import { PausedToolService } from './services/agent/paused-tool-service.js';
import { resolveDesktopDistDir } from './utils/dist-path-resolver.js';
import { verifyRemoteWorkerIdentity } from './utils/remote-worker-identity.js';
import { validateRuntimeApiRoutes } from './utils/runtime-api-route-validator.js';
import { WebSocketServer } from 'ws';
import { voiceWebSocketService } from './services/voice/voice-websocket-service.js';

const REMOTE_ACCESS_WORKSPACE_API_PREFIX =
  (REMOTE_ACCESS_PREFIXES as Record<string, string>).workspace ?? '/remote-access/workspaces/api';
const PUBLIC_CHAT_SESSION_HEADER = 'x-aglit-public-chat-session';
const LOOPBACK_SESSION_ASSETS_PROXY_PREFIX = '/session-assets-proxy';
const LOOPBACK_HOST_WEBRTC_PROXY_PREFIX = '/remote-desktop-host';

const getFirstTrimmedString = (...values: unknown[]): string | null => {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
      continue;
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
  }
  return null;
};

const extractPublicChatSessionId = (req: any): string | null =>
  getFirstTrimmedString(
    req.headers[PUBLIC_CHAT_SESSION_HEADER],
    (req.query as Record<string, unknown> | undefined)?.publicChatSessionId,
    (req.query as Record<string, unknown> | undefined)?.public_chat_session_id,
    (req as any).cookies?.[PUBLIC_CHAT_SESSION_COOKIE]
  );

type LoopbackHostRemoteContext = {
  workspaceId: string;
  deviceId: string | null;
  apiKey: string | null;
  remoteOrigin: string;
  updatedAt: number;
};

type LiveStreamStateFrame = {
  path?: string;
  timestamp?: number;
};

type LiveStreamStateSnapshot = {
  streamId?: string;
  frames?: LiveStreamStateFrame[];
  updatedAt?: number;
  status?: string;
};

let cachedChatHistoryService: ChatHistoryService | null = null;
let sessionsServiceResolutionLogged = false;

function setChatHistoryServiceInstance(instance: ChatHistoryService | null): void {
  cachedChatHistoryService = instance;
  sessionsServiceResolutionLogged = false;
}

function getChatHistoryServiceInstance(): ChatHistoryService | null {
  if (cachedChatHistoryService) {
    return cachedChatHistoryService;
  }
  try {
    cachedChatHistoryService = container.resolve(ChatHistoryService);
    sessionsServiceResolutionLogged = false;
    return cachedChatHistoryService;
  } catch (error) {
    if (!sessionsServiceResolutionLogged) {
      console.warn('⚠️ [RemoteAccess] ChatHistoryService unavailable:', error);
      sessionsServiceResolutionLogged = true;
    }
    cachedChatHistoryService = null;
    return null;
  }
}

const extractSessionIdFromSegments = (segments: string[]): string | null => {
  if (segments.length >= 4 && segments[0] === 'agents' && segments[2] === 'sessions') {
    return segments[3];
  }
  if (segments.length >= 3 && segments[0] === 'session-assets') {
    return segments[2];
  }
  if (segments.length >= 2 && segments[0] === 'sessions') {
    return segments[1];
  }
  const sessionsIndex = segments.indexOf('sessions');
  if (sessionsIndex >= 0 && sessionsIndex + 1 < segments.length) {
    return segments[sessionsIndex + 1];
  }
  return null;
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

const buildLocalSessionAssetsTargetUrl = (
  req: any,
  normalizedPath: string,
  queryParams: URLSearchParams
): string => {
  const mainServerBaseUrl = getLoopbackChatsServerBaseUrl();
  return `${mainServerBaseUrl}/session-assets${normalizedPath}${
    queryParams.size > 0 ? `?${queryParams.toString()}` : ''
  }`;
};

const getLoopbackChatsServerBaseUrl = (): string => {
  const workspaceChatsServerUrl = (process.env.AGLIT_WORKSPACE_CHATS_SERVER_URL || '').trim();
  return workspaceChatsServerUrl.length > 0
    ? workspaceChatsServerUrl.replace(/\/$/, '')
    : `http://127.0.0.1:${Number.parseInt(process.env.SERVER_PORT ?? process.env.PORT ?? '', 10) || 49117}`;
};

const buildLoopbackChatsTargetUrl = (req: any): string => {
  const mainServerBaseUrl = getLoopbackChatsServerBaseUrl();
  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : req.url;
  const suffix = originalUrl.replace(/^\/chats(?=\/|$)/, '') || '/';
  return `${mainServerBaseUrl}/chats${suffix}`;
};

const copyRequestHeadersForLoopbackProxy = (req: any): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(req.headers ?? {})) {
    const key = String(rawKey);
    if (key.toLowerCase() === 'host' || key.toLowerCase() === 'content-length') {
      continue;
    }
    if (Array.isArray(rawValue)) {
      headers[key] = rawValue.join(', ');
      continue;
    }
    if (typeof rawValue === 'string') {
      headers[key] = rawValue;
    }
  }
  return headers;
};

const buildProxyRequestBody = (req: any): BodyInit | undefined => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return undefined;
  }

  if (req.rawBody instanceof Buffer && req.rawBody.length > 0) {
    return new Uint8Array(req.rawBody);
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

const proxyLoopbackChatsRoute = async (req: any, res: any): Promise<void> => {
  try {
    const targetUrl = buildLoopbackChatsTargetUrl(req);
    const headers = copyRequestHeadersForLoopbackProxy(req);
    if (typeof req.headers['content-type'] === 'string') {
      headers['Content-Type'] = req.headers['content-type'];
    }

    const response = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: buildProxyRequestBody(req),
    });

    res.status(response.status);
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() === 'transfer-encoding') {
        return;
      }
      res.setHeader(key, value);
    });

    if (response.status === 204 || req.method === 'HEAD') {
      res.end();
      return;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const body = response.body;
      if (!body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(body as any);
      nodeStream.pipe(res);
      return;
    }
    if (contentType.includes('application/json')) {
      res.json(await response.json());
      return;
    }
    if (contentType.startsWith('text/')) {
      res.send(await response.text());
      return;
    }

    const buffer = await response.arrayBuffer();
    res.end(Buffer.from(buffer));
  } catch (error) {
    console.error('❌ [RemoteAccess] Failed to proxy loopback chats route:', error);
    res.status(502).json({
      error: 'proxy_error',
      message: error instanceof Error ? error.message : 'Failed to proxy request',
    });
  }
};

const extractSsePayload = (segment: string): any => {
  const lines = segment.split('\n');
  const dataLines = lines
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart());
  const joined = dataLines.join('\n').trim();
  if (!joined) {
    return { raw: segment };
  }
  try {
    return JSON.parse(joined);
  } catch {
    return { raw: joined };
  }
};

const logSsePayloadPreview = (_context: string, _payload: unknown): void => {
  // Logging disabled - SSE payloads are very frequent
};

const isExpectedSseTermination = (error: unknown): boolean => {
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes('terminated') ||
    message.includes('aborted') ||
    message.includes('premature close') ||
    message.includes('socket hang up') ||
    message.includes('econnreset')
  );
};

const pipeEncryptedSseStream = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  res: Response,
  encryptionKey: Buffer,
  contextLabel = 'sse'
): Promise<void> => {
  const remoteSessionService = container.resolve(RemoteSessionService);
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (buffer.trim().length > 0) {
          const payload = extractSsePayload(buffer);
          logSsePayloadPreview(contextLabel, payload);
          const envelope = remoteSessionService.encryptPayloadWithKey(encryptionKey, payload);
          res.write(`data: ${JSON.stringify(envelope)}\n\n`);
        }
        res.end();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const segments = buffer.split('\n\n');
      buffer = segments.pop() || '';

      for (const segment of segments) {
        if (!segment.trim()) {
          continue;
        }
        const payload = extractSsePayload(segment);
        logSsePayloadPreview(contextLabel, payload);
        const envelope = remoteSessionService.encryptPayloadWithKey(encryptionKey, payload);
        res.write(`data: ${JSON.stringify(envelope)}\n\n`);
      }
    }
  } catch (error) {
    if (isExpectedSseTermination(error)) {
      console.warn('[RemoteAccess] Encrypted SSE stream closed by client/network');
    } else {
      console.error('[RemoteAccess] Encrypted SSE stream failure:', error);
    }
    if (!res.writableEnded) {
      res.end();
    }
  }
};

const extractSessionIdFromCandidate = (candidate: unknown): string | null => {
  if (typeof candidate !== 'string') {
    return null;
  }

  const trimmed = candidate.trim();
  if (!trimmed) {
    return null;
  }

  // Normalize function strips session asset scheme and other prefixes
  const normalize = (value: string) => {
    let working = value;
    // Handle session asset URI scheme (both aglit-ai:// and aglit-ai-dev://)
    if (isAnySessionAssetUri(working)) {
      const stripped = stripAnySessionAssetScheme(working);
      if (stripped !== undefined) {
        working = stripped;
      }
    }
    return working.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?~\/\.aglit-ai\/?/i, '');
  };

  const tryExtract = (value: string): string | null => {
    const segments = value.split(/[\\/]/).filter(Boolean);
    if (segments.length === 0) {
      return null;
    }
    const sessionId = extractSessionIdFromSegments(segments);
    return sessionId ? sessionId.trim() : null;
  };

  if (trimmed.includes('/session-assets/')) {
    const match = trimmed.match(/\/session-assets\/([^/]+)\/([^/]+)/i);
    if (match && match[2]) {
      try {
        return decodeURIComponent(match[2]);
      } catch {
        return match[2];
      }
    }
  }

  const normalized = normalize(trimmed);
  const candidates = [
    trimmed.startsWith('/') ? trimmed.slice(1) : trimmed,
    normalized.startsWith('/') ? normalized.slice(1) : normalized,
    normalized,
  ];

  for (const value of candidates) {
    const sessionId = tryExtract(value);
    if (sessionId) {
      return sessionId;
    }
  }

  return null;
};

export interface RemoteAccessServerConfig {
  port?: number;
  host?: string;
}

/**
 * Create and configure the remote access Express server
 */
export function createRemoteAccessServer(_config: RemoteAccessServerConfig = {}): Application {
  const app = express();
  const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer): void => {
    if (buf.length > 0) {
      (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    }
  };

  // Basic middleware
  app.use(express.json({ limit: '50mb', verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use(cookieParser());

  // CORS for all remote access endpoints
  // When credentials: 'include' is used by clients, we must:
  // 1. Echo back the Origin header (not use '*')
  // 2. Set Access-Control-Allow-Credentials: true
  app.use((req, res, next) => {
    const origin = req.headers.origin || '*';
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version, X-Aglit-Encrypted',
      'Access-Control-Allow-Credentials': 'true',
    });
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  const applyBrowserCorsHeaders = (req: any, res: any) => {
    const originHeader = req?.headers?.origin;
    if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else {
      // Non-browser clients (no Origin header)
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Credentials', 'false');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      `Cache-Control, ${REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE}`
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Mcp-Session-Id, mcp-protocol-version, X-Aglit-Encrypted'
    );
  };

  // Handle HEAD / health check probes from Cloudflare tunnel BEFORE any other middleware
  // This prevents the tunnel from restarting due to failed agent resolution on health checks
  app.head('/', (_req, res) => {
    res.status(200).end();
  });

  // Mount subdomain resolver middleware at app level BEFORE all routes
  const subdomainResolver = createSubdomainResolver({
    allowLocalhost: true,
  });
  app.use(subdomainResolver);

  app.use(createRemoteAccessWebhookRouter());

  // Get services from DI container
  const getRemoteAccessService = (): RemoteAccessService =>
    container.resolve<RemoteAccessService>('RemoteAccessService');
  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
  const agentManagementSvc = container.resolve<AgentManagementService>('AgentManagementService');
  const getStorageManager = (): FileStorageManager => {
    try {
      return container.resolve<FileStorageManager>('FileStorageManager');
    } catch {
      return container.resolve<FileStorageManager>('StorageManager');
    }
  };
  const extractExpectedAglitReferenceId = (req: any): string | undefined => {
    const readValue = (raw: unknown): string | undefined => {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== 'string') {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const readPathnameValue = (pathname: string): string | undefined => {
      const match = pathname.match(/^\/remote-access\/workspaces\/([^/?#]+)/);
      if (!match) {
        return undefined;
      }
      try {
        return readValue(decodeURIComponent(match[1]));
      } catch {
        return readValue(match[1]);
      }
    };

    const fromParams = readValue(req?.params?.workspaceId);
    if (fromParams) {
      return fromParams;
    }

    const fromQuery = readValue(req?.query?.workspaceId);
    if (fromQuery) {
      return fromQuery;
    }

    const body = req?.body;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const fromBody = readValue((body as { workspaceId?: unknown }).workspaceId);
      if (fromBody) {
        return fromBody;
      }
    }

    const refererRaw = req?.headers?.referer;
    const refererValue =
      typeof refererRaw === 'string'
        ? refererRaw
        : Array.isArray(refererRaw) && typeof refererRaw[0] === 'string'
          ? refererRaw[0]
          : null;
    if (refererValue) {
      try {
        const parsed = new URL(refererValue);
        const fromReferer = readValue(parsed.searchParams.get('workspaceId'));
        if (fromReferer) {
          return fromReferer;
        }
        const fromRefererPath = readPathnameValue(parsed.pathname);
        if (fromRefererPath) {
          return fromRefererPath;
        }
      } catch {
        // Ignore malformed referer.
      }
    }

    const originalUrl =
      typeof req?.originalUrl === 'string'
        ? req.originalUrl
        : typeof req?.url === 'string'
          ? req.url
          : '';
    if (originalUrl) {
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

  let latestLoopbackHostRemoteContext: LoopbackHostRemoteContext | null = null;

  const extractRequestedDeviceId = (req: any): string | null => {
    const readValue = (raw: unknown): string | null => {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };

    return (
      readValue(req?.query?.deviceId) ||
      readValue(req?.params?.deviceId) ||
      (req?.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? readValue((req.body as { deviceId?: unknown }).deviceId)
        : null) ||
      (() => {
        const refererRaw = req?.headers?.referer;
        const refererValue =
          typeof refererRaw === 'string'
            ? refererRaw
            : Array.isArray(refererRaw) && typeof refererRaw[0] === 'string'
              ? refererRaw[0]
              : null;
        if (!refererValue) {
          return null;
        }
        try {
          return readValue(new URL(refererValue).searchParams.get('deviceId'));
        } catch {
          return null;
        }
      })() ||
      null
    );
  };

  const extractLoopbackApiKey = (req: any): string | null => {
    const readValue = (raw: unknown): string | null => {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };

    return (
      readValue(req?.query?.apiKey) ||
      readValue(req?.headers?.['x-api-key']) ||
      readValue(req?.headers?.authorization)
        ?.replace(/^Bearer\s+/i, '')
        .trim() ||
      (() => {
        const refererRaw = req?.headers?.referer;
        const refererValue =
          typeof refererRaw === 'string'
            ? refererRaw
            : Array.isArray(refererRaw) && typeof refererRaw[0] === 'string'
              ? refererRaw[0]
              : null;
        if (!refererValue) {
          return null;
        }
        try {
          return readValue(new URL(refererValue).searchParams.get('apiKey'));
        } catch {
          return null;
        }
      })() ||
      null
    );
  };

  const isNonLoopbackOrigin = (raw: string | null | undefined): raw is string => {
    if (!raw) {
      return false;
    }
    try {
      const parsed = new URL(raw);
      const hostname = parsed.hostname.trim().toLowerCase();
      return !(
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname.endsWith('.localhost')
      );
    } catch {
      return false;
    }
  };

  const extractRemoteWorkspaceOrigin = (req: any): string | null => {
    const queryOrigin =
      typeof req?.query?.remoteOrigin === 'string'
        ? req.query.remoteOrigin.trim()
        : Array.isArray(req?.query?.remoteOrigin) && typeof req.query.remoteOrigin[0] === 'string'
          ? req.query.remoteOrigin[0].trim()
          : '';
    if (queryOrigin) {
      try {
        return new URL(queryOrigin).origin;
      } catch {
        return null;
      }
    }

    const originHeader =
      typeof req?.headers?.origin === 'string'
        ? req.headers.origin.trim()
        : Array.isArray(req?.headers?.origin) && typeof req.headers.origin[0] === 'string'
          ? req.headers.origin[0].trim()
          : '';
    if (isNonLoopbackOrigin(originHeader)) {
      return new URL(originHeader).origin;
    }

    const refererHeader =
      typeof req?.headers?.referer === 'string'
        ? req.headers.referer.trim()
        : Array.isArray(req?.headers?.referer) && typeof req.headers.referer[0] === 'string'
          ? req.headers.referer[0].trim()
          : '';
    if (isNonLoopbackOrigin(refererHeader)) {
      return new URL(refererHeader).origin;
    }

    const forwardedHostCandidates = [
      req?.headers?.['x-aglit-original-host'],
      req?.headers?.['x-forwarded-host'],
      req?.headers?.host,
    ];
    for (const candidate of forwardedHostCandidates) {
      const raw =
        typeof candidate === 'string'
          ? candidate
          : Array.isArray(candidate) && typeof candidate[0] === 'string'
            ? candidate[0]
            : null;
      if (!raw) {
        continue;
      }
      const host = raw
        .split(',')
        .map((entry: string) => entry.trim())
        .find(Boolean);
      if (!host) {
        continue;
      }
      const hostname = host.split(':')[0]?.trim().toLowerCase() || '';
      if (
        !hostname ||
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname.endsWith('.localhost')
      ) {
        continue;
      }
      return `https://${host}`;
    }

    const loopbackHost =
      typeof req?.headers?.host === 'string'
        ? req.headers.host.trim()
        : Array.isArray(req?.headers?.host) && typeof req.headers.host[0] === 'string'
          ? req.headers.host[0].trim()
          : '';
    if (loopbackHost) {
      const protocol =
        typeof req?.protocol === 'string' && req.protocol.trim().length > 0 ? req.protocol : 'http';
      return `${protocol}://${loopbackHost}`;
    }

    return null;
  };

  const rememberLoopbackHostRemoteContext = (req: any, apiKey: string | null | undefined): void => {
    const workspaceId = extractExpectedAglitReferenceId(req)?.trim();
    const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const remoteOrigin = extractRemoteWorkspaceOrigin(req);
    if (!workspaceId || !remoteOrigin) {
      return;
    }

    latestLoopbackHostRemoteContext = {
      workspaceId,
      deviceId: extractRequestedDeviceId(req),
      apiKey: trimmedApiKey || null,
      remoteOrigin,
      updatedAt: Date.now(),
    };
  };

  const getLoopbackHostRemoteContext = (): LoopbackHostRemoteContext | null => {
    if (!latestLoopbackHostRemoteContext) {
      return null;
    }
    if (Date.now() - latestLoopbackHostRemoteContext.updatedAt > 30 * 60 * 1000) {
      latestLoopbackHostRemoteContext = null;
      return null;
    }
    return latestLoopbackHostRemoteContext;
  };

  const resolveLoopbackHostRemoteContext = (req: any): LoopbackHostRemoteContext | null => {
    const rememberedContext = getLoopbackHostRemoteContext();
    if (rememberedContext) {
      return rememberedContext;
    }

    const workspaceId = extractExpectedAglitReferenceId(req)?.trim();
    const apiKey = extractLoopbackApiKey(req)?.trim();
    const remoteOrigin = extractRemoteWorkspaceOrigin(req);
    if (!workspaceId || !remoteOrigin) {
      return null;
    }

    return {
      workspaceId,
      deviceId: extractRequestedDeviceId(req),
      apiKey: apiKey || null,
      remoteOrigin,
      updatedAt: Date.now(),
    };
  };

  const buildLoopbackWorkspaceProxyUrl = (
    context: LoopbackHostRemoteContext,
    pathname: string,
    extraQuery?: Record<string, string | null | undefined>
  ): URL => {
    const url = new URL(pathname, context.remoteOrigin);
    url.searchParams.set('workspaceId', context.workspaceId);
    if (context.deviceId) {
      url.searchParams.set('deviceId', context.deviceId);
    }
    for (const [key, value] of Object.entries(extraQuery ?? {})) {
      if (typeof value === 'string' && value.trim().length > 0) {
        url.searchParams.set(key, value.trim());
      }
    }
    return url;
  };

  const resolveWorkspaceReferenceAgentId = async (workspaceId: string): Promise<string | null> => {
    const trimmedWorkspaceId = workspaceId.trim();
    if (!trimmedWorkspaceId) {
      return null;
    }

    try {
      const storageManager = getStorageManager();
      return await resolveManagedWorkspacePrimaryAgentId(storageManager, trimmedWorkspaceId);
    } catch (error) {
      console.warn(
        `⚠️ [RemoteAccess] Failed to resolve primary assistant for workspace ${trimmedWorkspaceId}:`,
        error
      );
    }

    return null;
  };

  const doesSessionExistForAgent = (agentId: string, sessionId: string): boolean => {
    const normalizedAgentId = agentId.trim();
    const normalizedSessionId = sessionId.trim();
    if (!normalizedAgentId || !normalizedSessionId) {
      return false;
    }
    try {
      const storageManager = getStorageManager();
      const sessionPath = path.join(
        storageManager.userDataPath,
        'agents',
        normalizedAgentId,
        'sessions',
        normalizedSessionId
      );
      return fs.existsSync(sessionPath) && fs.statSync(sessionPath).isDirectory();
    } catch {
      return false;
    }
  };

  const doesSessionExistInAgentsRoot = (
    agentsRoot: string,
    agentId: string,
    sessionId: string
  ): boolean => {
    const normalizedAgentId = agentId.trim();
    const normalizedSessionId = sessionId.trim();
    if (!normalizedAgentId || !normalizedSessionId) {
      return false;
    }
    try {
      const sessionPath = path.join(agentsRoot, normalizedAgentId, 'sessions', normalizedSessionId);
      return fs.existsSync(sessionPath) && fs.statSync(sessionPath).isDirectory();
    } catch {
      return false;
    }
  };

  const resolvePersistedSessionAgentCandidates = (
    sessionId: string,
    explicitAgentId?: string | null
  ): string[] => {
    const normalizedSessionId = sessionId.trim();
    const normalizedExplicitAgentId = explicitAgentId?.trim() || '';
    if (!normalizedSessionId) {
      return [];
    }

    if (
      normalizedExplicitAgentId &&
      doesSessionExistForAgent(normalizedExplicitAgentId, normalizedSessionId)
    ) {
      return [normalizedExplicitAgentId];
    }

    try {
      const storageManager = getStorageManager();
      const candidateRoots = new Set<string>([path.join(storageManager.userDataPath, 'agents')]);
      const configParentDir = path.dirname(storageManager.userDataPath);
      if (fs.existsSync(configParentDir)) {
        for (const siblingName of fs.readdirSync(configParentDir)) {
          if (!siblingName || siblingName.startsWith('.')) {
            continue;
          }
          candidateRoots.add(path.join(configParentDir, siblingName, 'agents'));
        }
      }

      const candidates = Array.from(candidateRoots)
        .filter(agentsRoot => fs.existsSync(agentsRoot))
        .flatMap(agentsRoot =>
          fs
            .readdirSync(agentsRoot)
            .filter(entry => entry && !entry.startsWith('.'))
            .filter(agentId =>
              doesSessionExistInAgentsRoot(agentsRoot, agentId, normalizedSessionId)
            )
        );

      if (candidates.length === 0) {
        return [];
      }

      candidates.sort((left, right) => {
        const leftIsExplicit = normalizedExplicitAgentId
          ? left === normalizedExplicitAgentId
          : false;
        const rightIsExplicit = normalizedExplicitAgentId
          ? right === normalizedExplicitAgentId
          : false;
        if (leftIsExplicit !== rightIsExplicit) {
          return leftIsExplicit ? -1 : 1;
        }

        const leftIsRoot = left === 'root-agent';
        const rightIsRoot = right === 'root-agent';
        if (leftIsRoot !== rightIsRoot) {
          return leftIsRoot ? 1 : -1;
        }

        return left.localeCompare(right);
      });

      return candidates;
    } catch {
      return [];
    }
  };

  const resolvePersistedSessionAgentId = (
    sessionId: string,
    explicitAgentId?: string | null
  ): string | null => resolvePersistedSessionAgentCandidates(sessionId, explicitAgentId)[0] ?? null;
  const isReferenceScopedRemoteAccess = (req: any): boolean =>
    req?.apiKeyValidationSource === 'aglit_reference' || Boolean(req?.aglitAccess?.workspaceId);
  const rejectReferenceScopedAccess = (res: any, resourceLabel: string) =>
    res.status(403).json({
      error: 'Forbidden',
      code: 'AGLIT_REFERENCE_SCOPE_ONLY',
      message: `API key is scoped to a package reference and cannot access ${resourceLabel}.`,
    });
  const DEFAULT_DEMO_DOMAIN_ROOT =
    process.env.NODE_ENV === 'production' ? 'demo.aglit.ai' : 'localhost';
  const DEMO_DOMAIN_ROOT =
    (process.env.REMOTE_DEMO_DOMAIN_ROOT || DEFAULT_DEMO_DOMAIN_ROOT).trim().toLowerCase() ||
    DEFAULT_DEMO_DOMAIN_ROOT;
  const isDemoFallbackHost = (req: any): boolean => {
    const candidates = [
      req?.headers?.['x-aglit-original-host'],
      req?.headers?.['x-forwarded-host'],
      req?.headers?.host,
    ];
    for (const candidate of candidates) {
      const raw =
        typeof candidate === 'string'
          ? candidate
          : Array.isArray(candidate) && typeof candidate[0] === 'string'
            ? candidate[0]
            : null;
      if (!raw) {
        continue;
      }
      const tokens = raw
        .split(',')
        .map((entry: string) => entry.trim())
        .filter(Boolean);
      for (const token of tokens) {
        const hostname = token.split(':')[0]?.trim().toLowerCase() || '';
        if (!hostname) {
          continue;
        }
        if (hostname === DEMO_DOMAIN_ROOT || hostname.endsWith(`.${DEMO_DOMAIN_ROOT}`)) {
          return true;
        }
        if (
          hostname === 'localhost' ||
          hostname === '127.0.0.1' ||
          hostname === '::1' ||
          hostname.endsWith('.localhost')
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const isLoopbackHost = (req: any): boolean => {
    const candidates = [req?.headers?.host, req?.headers?.['x-forwarded-host']];
    for (const candidate of candidates) {
      const raw =
        typeof candidate === 'string'
          ? candidate
          : Array.isArray(candidate) && typeof candidate[0] === 'string'
            ? candidate[0]
            : null;
      if (!raw) {
        continue;
      }
      const tokens = raw
        .split(',')
        .map((entry: string) => entry.trim())
        .filter(Boolean);
      for (const token of tokens) {
        const hostname = token.split(':')[0]?.trim().toLowerCase() || '';
        if (
          hostname === 'localhost' ||
          hostname === '127.0.0.1' ||
          hostname === '::1' ||
          hostname.endsWith('.localhost')
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const requireLoopbackHost: RequestHandler = (req, res, next) => {
    if (isLoopbackHost(req)) {
      next();
      return;
    }
    res.status(403).json({
      error: 'Forbidden',
      message: 'This endpoint is only available on loopback hosts',
    });
  };

  const getRemoteUserEmail = (req: any): string | null => {
    const headers = req.headers || {};
    const candidates = [
      headers['cf-access-authenticated-user-email'],
      headers['x-cloudflare-oauth-email'],
      headers['x-aglit-user-email'],
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim().toLowerCase();
      }
      if (Array.isArray(candidate) && candidate.length > 0) {
        const value = candidate[0];
        if (typeof value === 'string' && value.trim()) {
          return value.trim().toLowerCase();
        }
      }
    }

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const spoofTargetEmail =
      typeof cookies?.aglit_spoof_target_email === 'string'
        ? cookies.aglit_spoof_target_email.trim().toLowerCase()
        : '';
    if (spoofTargetEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(spoofTargetEmail)) {
      return spoofTargetEmail;
    }

    return null;
  };

  const hasRemoteOwnerContext = (req: any): boolean => {
    const apiKeyHeader = req.headers?.['x-api-key'];
    if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
      return false;
    }
    if (Array.isArray(apiKeyHeader)) {
      const hasValue = apiKeyHeader.some(
        value => typeof value === 'string' && value.trim().length > 0
      );
      if (hasValue) {
        return false;
      }
    }

    const email = getRemoteUserEmail(req);
    if (!email) {
      return false;
    }
    const modeHeaderRaw =
      typeof req.headers?.['x-aglit-auth-mode'] === 'string'
        ? req.headers['x-aglit-auth-mode']
        : Array.isArray(req.headers?.['x-aglit-auth-mode'])
          ? req.headers['x-aglit-auth-mode'][0]
          : null;
    const modeHeader = typeof modeHeaderRaw === 'string' ? modeHeaderRaw.toLowerCase() : null;
    const hasBearerToken =
      typeof req.headers?.authorization === 'string' &&
      req.headers.authorization.toLowerCase().startsWith('bearer ');
    const hasUserTokenHeader =
      typeof req.headers?.['x-aglit-user-token'] === 'string' &&
      req.headers['x-aglit-user-token'].trim().length > 0;

    if (hasBearerToken || hasUserTokenHeader) {
      return true;
    }

    if (!modeHeader) {
      return false;
    }

    return modeHeader === 'oauth' || modeHeader === 'oauth-token' || modeHeader === 'session';
  };

  const ensureAnywhereAccessEnabled: RequestHandler = async (req, res, next) => {
    const cloudflareEmail =
      (req.headers['x-cloudflare-oauth-email'] as string | undefined) ||
      (req.headers['cf-access-authenticated-user-email'] as string | undefined);
    const authMode = req.headers['x-aglit-auth-mode'] as string | undefined;

    if (!cloudflareEmail || (authMode !== 'oauth' && authMode !== 'oauth-token')) {
      return res.status(401).json({
        error: 'remote_worker_identity_required',
        message: 'Signed Aglit AI worker identity is required for remote settings access.',
      });
    }

    const workerIdentityVerification = verifyRemoteWorkerIdentity(req, {
      email: cloudflareEmail,
      userId: (req.headers['x-aglit-user-id'] as string | undefined)?.trim() || null,
      authMode,
    });
    if (!workerIdentityVerification.ok) {
      const status =
        workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
          ? 503
          : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
              workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
            ? 401
            : 403;
      return res.status(status).json({
        error:
          status === 503 ? 'remote_worker_identity_unavailable' : 'remote_worker_identity_invalid',
        code: workerIdentityVerification.code,
        message: workerIdentityVerification.message,
      });
    }

    try {
      await getRemoteAccessService().getUserRemoteAccessInfo();
      next();
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to verify anywhere access state:', error);
      return res.status(500).json({
        error: 'anywhere_access_check_failed',
        message: 'Unable to verify Anywhere Access status. Please retry shortly.',
      });
    }
  };

  // API Key authentication middleware for published agents
  const requireApiKey = async (req: any, res: Response, next: NextFunction) => {
    const isPublicChatAuthRoute =
      typeof req.baseUrl === 'string' &&
      (req.baseUrl.startsWith('/remote-access/public/api') ||
        req.baseUrl.startsWith('/remote-access/workspaces/api')) &&
      typeof req.path === 'string' &&
      req.path.startsWith('/chats/auth');

    if (isPublicChatAuthRoute) {
      return next();
    }

    const expectedReferenceId = extractExpectedAglitReferenceId(req);
    const isWorkspaceReferenceIconRequest =
      req.method === 'GET' &&
      typeof expectedReferenceId === 'string' &&
      expectedReferenceId.trim().length > 0 &&
      typeof req.path === 'string' &&
      req.path ===
        `/system/package-resources/references/${encodeURIComponent(expectedReferenceId.trim())}/icon`;
    const requestedReferenceIdFromPath =
      typeof req.path === 'string'
        ? (req.path.match(/\/system\/package-resources\/references\/([^/]+)\/icon$/)?.[1] ?? '')
        : '';
    const requestedReferenceId =
      (typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '') ||
      (requestedReferenceIdFromPath ? decodeURIComponent(requestedReferenceIdFromPath) : '');
    const isPublicWorkspaceIconRoute =
      typeof req.baseUrl === 'string' &&
      req.baseUrl.startsWith('/remote-access/public/api') &&
      req.method === 'GET' &&
      typeof req.path === 'string' &&
      /\/system\/package-resources\/references\/[^/]+\/icon$/.test(req.path);
    const isWorkspaceScopeRequest =
      typeof req.baseUrl === 'string' &&
      (req.baseUrl.startsWith('/remote-access/workspaces/api') ||
        req.baseUrl.startsWith('/remote-access/workspace/api'));

    if (
      isPublicWorkspaceIconRoute &&
      expectedReferenceId &&
      requestedReferenceId &&
      expectedReferenceId === requestedReferenceId
    ) {
      return next();
    }

    const requestHost = (req.get?.('host') || req.hostname || '').trim().toLowerCase();
    const hostWithoutPort = requestHost.split(':')[0] || requestHost;
    const isLoopbackHost =
      hostWithoutPort === 'localhost' ||
      hostWithoutPort === '127.0.0.1' ||
      hostWithoutPort === '::1' ||
      hostWithoutPort.endsWith('.localhost');

    let agentId =
      typeof req.resolvedAgent?.agentId === 'string' && req.resolvedAgent.agentId.trim().length > 0
        ? req.resolvedAgent.agentId.trim()
        : null;

    if (!agentId && isLoopbackHost) {
      const queryAgentId =
        typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
          ? req.query.agentId.trim()
          : null;
      if (queryAgentId) {
        agentId = queryAgentId;
        req.resolvedAgent = {
          ...(req.resolvedAgent ?? {}),
          agentId: queryAgentId,
          subdomainHash: `loopback-${queryAgentId}`,
          isVerified: false,
        };
      }
    }

    if (expectedReferenceId) {
      const workspaceAgentId = await resolveWorkspaceReferenceAgentId(expectedReferenceId);
      if (workspaceAgentId) {
        agentId = workspaceAgentId;
        req.resolvedAgent = {
          ...(req.resolvedAgent ?? {}),
          agentId: workspaceAgentId,
          subdomainHash: workspaceAgentId,
          isVerified: true,
        };
      }
    }

    if (!agentId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Agent ID could not be determined from subdomain',
      });
    }

    const isEmailMatch = (email: string, pattern: string): boolean => {
      const normalizedEmail = email.trim().toLowerCase();
      const normalizedPattern = pattern.trim().toLowerCase();
      if (!normalizedEmail || !normalizedPattern) {
        return false;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return false;
      }
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedPattern)) {
        return normalizedEmail === normalizedPattern;
      }
      if (/^\*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(normalizedPattern)) {
        const domain = normalizedPattern.slice(2);
        return normalizedEmail.endsWith(`@${domain}`);
      }
      return false;
    };
    const isValidAllowedEmailPattern = (pattern: string): boolean => {
      const normalizedPattern = pattern.trim().toLowerCase();
      if (!normalizedPattern) {
        return false;
      }
      return (
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedPattern) ||
        /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(normalizedPattern)
      );
    };
    const normalizeAuthMode = (mapping: any): 'api_key' | 'email' => {
      if (mapping?.publicChatAuthMode !== 'email') {
        return 'api_key';
      }
      const patterns = Array.isArray(mapping?.publicAllowedEmailPatterns)
        ? (mapping.publicAllowedEmailPatterns as unknown[])
            .filter((value): value is string => typeof value === 'string')
            .map(value => value.trim().toLowerCase())
            .filter(Boolean)
        : [];
      return patterns.some(isValidAllowedEmailPattern) ? 'email' : 'api_key';
    };
    const isAllowedEmail = (email: string, patterns: string[]): boolean => {
      const normalized = email.trim().toLowerCase();
      if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
        return false;
      }
      if (!Array.isArray(patterns) || patterns.length === 0) {
        return false;
      }
      return patterns.some(
        pattern => typeof pattern === 'string' && isEmailMatch(normalized, pattern)
      );
    };

    let mapping: any = null;
    if (agentId) {
      try {
        mapping = await getRemoteAccessService().getRemoteAccessMapping(agentId);
      } catch {
        mapping = null;
      }
    }
    const referenceAccess = expectedReferenceId
      ? await resolveAglitReferenceAccessByReferenceId(expectedReferenceId, getStorageManager())
      : null;
    const referenceAllowedPatterns = Array.isArray(
      referenceAccess?.remoteAccessAllowedEmailPatterns
    )
      ? referenceAccess.remoteAccessAllowedEmailPatterns
      : [];
    const mappingAllowedPatterns = Array.isArray(mapping?.publicAllowedEmailPatterns)
      ? (mapping.publicAllowedEmailPatterns as unknown[])
          .filter((value): value is string => typeof value === 'string')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      : [];
    const requestedApiKey =
      (typeof req.headers['x-api-key'] === 'string' && req.headers['x-api-key'].trim()) ||
      (typeof req.query?.apiKey === 'string' && req.query.apiKey.trim()) ||
      (typeof req.query?.api_key === 'string' && req.query.api_key.trim()) ||
      (Array.isArray(req.query?.apiKey) && typeof req.query.apiKey[0] === 'string'
        ? req.query.apiKey[0].trim()
        : '') ||
      (Array.isArray(req.query?.api_key) && typeof req.query.api_key[0] === 'string'
        ? req.query.api_key[0].trim()
        : '');
    const authMode =
      requestedApiKey && requestedApiKey.length > 0
        ? 'api_key'
        : isWorkspaceScopeRequest
          ? 'email'
          : referenceAllowedPatterns.length > 0
            ? 'email'
            : normalizeAuthMode(mapping);
    const allowedPatterns =
      authMode === 'email'
        ? referenceAllowedPatterns.length > 0
          ? referenceAllowedPatterns
          : mappingAllowedPatterns
        : [];

    const queryApiKeyRaw =
      typeof req.query?.apiKey === 'string'
        ? req.query.apiKey
        : typeof req.query?.api_key === 'string'
          ? req.query.api_key
          : Array.isArray(req.query?.apiKey) && typeof req.query.apiKey[0] === 'string'
            ? req.query.apiKey[0]
            : Array.isArray(req.query?.api_key) && typeof req.query.api_key[0] === 'string'
              ? req.query.api_key[0]
              : undefined;
    let apiKey =
      typeof req.headers['x-api-key'] === 'string' && req.headers['x-api-key'].trim().length > 0
        ? (req.headers['x-api-key'] as string)
        : typeof queryApiKeyRaw === 'string' && queryApiKeyRaw.trim().length > 0
          ? queryApiKeyRaw.trim()
          : undefined;
    let sessionIdFromCookie: string | null = null;
    let sessionEmailFromCookie: string | null = null;
    let sessionAuthMode: 'api_key' | 'email' | null = null;
    let sessionAglitAccess: any = null;

    const headerSessionId = getFirstTrimmedString(req.headers[PUBLIC_CHAT_SESSION_HEADER]);
    const querySessionId = getFirstTrimmedString(
      (req.query as Record<string, unknown> | undefined)?.publicChatSessionId,
      (req.query as Record<string, unknown> | undefined)?.public_chat_session_id
    );
    const cookieSessionId = getFirstTrimmedString(req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE]);
    const providedSessionId = extractPublicChatSessionId(req);
    if (providedSessionId) {
      let session = agentId
        ? getRemoteAccessService().validatePublicChatSession(agentId, providedSessionId)
        : null;
      if (!session && expectedReferenceId) {
        const workspaceSession = getRemoteAccessService().validatePublicChatSessionByWorkspaceId(
          expectedReferenceId,
          providedSessionId
        );
        if (workspaceSession) {
          session = workspaceSession;
          agentId = workspaceSession.agentId;
          req.resolvedAgent = {
            ...(req.resolvedAgent ?? {}),
            agentId: workspaceSession.agentId,
            subdomainHash: workspaceSession.agentId,
            isVerified: true,
          };
        }
      }
      if (!session) {
        const remoteAccessService = getRemoteAccessService();
        console.warn('[RemoteAccess] Public workspace session lookup failed', {
          instanceId: remoteAccessService.getDebugInstanceId(),
          path: req.originalUrl || req.url,
          agentId,
          expectedReferenceId,
          hasHeaderSessionId: Boolean(headerSessionId),
          hasQuerySessionId: Boolean(querySessionId),
          hasCookieSessionId: Boolean(cookieSessionId),
          providedSessionIdPreview: providedSessionId.slice(0, 12),
        });
      }
      if (session) {
        sessionAuthMode = session.authMode;
        apiKey = typeof session.apiKey === 'string' ? session.apiKey : apiKey;
        sessionEmailFromCookie =
          typeof session.authenticatedEmail === 'string' ? session.authenticatedEmail : null;
        sessionAglitAccess = session.aglitAccess ?? null;
        sessionIdFromCookie = providedSessionId;
        if (apiKey) {
          req.headers['x-api-key'] = apiKey;
        }
        rememberLoopbackHostRemoteContext(req, apiKey);
      } else {
        res.clearCookie(
          PUBLIC_CHAT_SESSION_COOKIE,
          RemoteAccessChatPageService.buildPublicChatCookieOptions(req.get('Host') ?? undefined)
        );
      }
    }

    if (authMode === 'email') {
      if (isWorkspaceReferenceIconRequest) {
        req.aglitAccess = referenceAccess ?? sessionAglitAccess ?? null;
        return next();
      }

      if (hasRemoteOwnerContext(req)) {
        return next();
      }

      if (apiKey) {
        try {
          const validation = await validateAgentOrAglitApiKey({
            agentId,
            apiKey,
            apiKeyService,
            storageManager: getStorageManager(),
            expectedReferenceId,
          });

          if (validation.valid) {
            req.apiKeyValidationSource = validation.source;
            req.aglitAccess =
              validation.aglitAccess ?? referenceAccess ?? sessionAglitAccess ?? null;
            rememberLoopbackHostRemoteContext(req, apiKey);
            return next();
          }
        } catch (error) {
          console.error(
            '❌ [RemoteAccess] API key validation error during email-mode fallback:',
            error
          );
          return res.status(500).json({
            error: 'Internal Server Error',
            message: 'Failed to validate API key',
          });
        }
      }

      const trustedEmail = getRemoteUserEmail(req);
      if (trustedEmail && isAllowedEmail(trustedEmail, allowedPatterns)) {
        req.headers['x-aglit-user-email'] = trustedEmail;
        req.aglitAccess = referenceAccess ?? sessionAglitAccess ?? null;
        rememberLoopbackHostRemoteContext(req, apiKey);
        return next();
      }
      const sessionMatchesRequestedWorkspace =
        !expectedReferenceId || sessionAglitAccess?.workspaceId === expectedReferenceId;
      if (
        sessionAuthMode === 'email' &&
        sessionIdFromCookie &&
        sessionEmailFromCookie &&
        sessionMatchesRequestedWorkspace
      ) {
        req.headers['x-aglit-user-email'] = sessionEmailFromCookie;
        req.aglitAccess = referenceAccess ?? sessionAglitAccess ?? null;
        return next();
      }

      if (isWorkspaceScopeRequest && trustedEmail) {
        req.headers['x-aglit-user-email'] = trustedEmail;
        req.aglitAccess = referenceAccess ?? sessionAglitAccess ?? null;
        rememberLoopbackHostRemoteContext(req, apiKey);
        return next();
      }

      if (sessionIdFromCookie) {
        console.warn('[RemoteAccess] Email session rejected in requireApiKey', {
          instanceId: getRemoteAccessService().getDebugInstanceId(),
          path: req.originalUrl || req.url,
          agentId,
          expectedReferenceId,
          sessionAuthMode,
          sessionEmailFromCookie,
          allowedPatterns,
          sessionMatchesRequestedWorkspace,
          trustedEmail: getRemoteUserEmail(req),
          sessionWorkspaceId: sessionAglitAccess?.workspaceId ?? null,
        });
        getRemoteAccessService().revokePublicChatSession(agentId, sessionIdFromCookie);
        res.clearCookie(
          PUBLIC_CHAT_SESSION_COOKIE,
          RemoteAccessChatPageService.buildPublicChatCookieOptions(req.get('Host') ?? undefined)
        );
      }

      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Email authentication is required. Please authenticate via the remote chat login.',
        requiresEmail: true,
      });
    }

    if (isWorkspaceReferenceIconRequest) {
      req.aglitAccess = referenceAccess ?? sessionAglitAccess ?? null;
      return next();
    }

    if (!apiKey) {
      if (hasRemoteOwnerContext(req)) {
        // With user-level anywhere access, authenticated users can access without API key
        return next();
      }

      return res.status(401).json({
        error: 'Unauthorized',
        message: 'API key is required. Please authenticate via the remote chat login.',
      });
    }

    // Validate API key
    try {
      const validation = await validateAgentOrAglitApiKey({
        agentId,
        apiKey,
        apiKeyService,
        storageManager: getStorageManager(),
        expectedReferenceId,
      });

      if (!validation.valid) {
        if (sessionIdFromCookie) {
          getRemoteAccessService().revokePublicChatSession(agentId, sessionIdFromCookie);
          res.clearCookie(
            PUBLIC_CHAT_SESSION_COOKIE,
            RemoteAccessChatPageService.buildPublicChatCookieOptions(req.get('Host') ?? undefined)
          );
        }

        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Invalid API key',
        });
      }

      req.apiKeyValidationSource = validation.source;
      req.aglitAccess = validation.aglitAccess ?? null;
      rememberLoopbackHostRemoteContext(req, apiKey);
      next();
    } catch (error) {
      console.error('❌ [RemoteAccess] API key validation error:', error);
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to validate API key',
      });
    }
  };

  const { staticRouter: publicChatStaticRouter, apiRouter: publicRuntimeApiRouter } =
    createRemoteAccessPublicChatRouters();
  const { staticRouter: workspaceChatStaticRouter, apiRouter: workspaceRuntimeApiRouter } =
    createRemoteAccessWorkspaceChatRouters();
  const { staticRouter: userChatStaticRouter, apiRouter: userRuntimeApiRouter } =
    createRemoteAccessUserChatRouters();
  const loopbackChatsRouter = createChatsRouter();
  // Expose the real chats router to the loopback-only host page first so WebRTC
  // host polling/answering uses the same session store as the viewer routes.
  app.use('/chats', requireLoopbackHost, loopbackChatsRouter);
  app.use('/chats', requireLoopbackHost, proxyLoopbackChatsRoute);

  const proxyLoopbackWorkspaceWebRtcRequest = async (
    req: any,
    res: any,
    options?: {
      method?: string;
      body?: unknown;
      extraQuery?: Record<string, string | null | undefined>;
    }
  ): Promise<void> => {
    const context = resolveLoopbackHostRemoteContext(req);
    if (!context) {
      res.status(503).json({
        error: 'remote_context_unavailable',
        message:
          'No authenticated workspace/device context is available for the local host page yet.',
      });
      return;
    }

    try {
      const targetUrl = buildLoopbackWorkspaceProxyUrl(
        context,
        req.path.startsWith(LOOPBACK_HOST_WEBRTC_PROXY_PREFIX)
          ? req.path.replace(LOOPBACK_HOST_WEBRTC_PROXY_PREFIX, REMOTE_ACCESS_WORKSPACE_API_PREFIX)
          : req.path,
        options?.extraQuery
      );
      const response = await fetch(targetUrl, {
        method: options?.method ?? req.method,
        headers: {
          Accept: 'application/json',
          ...(context.apiKey ? { 'x-api-key': context.apiKey } : {}),
          ...(typeof req.headers?.cookie === 'string' && req.headers.cookie.trim().length > 0
            ? { cookie: req.headers.cookie }
            : {}),
          ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options?.body ? JSON.stringify(options.body) : undefined,
      });

      res.status(response.status);
      response.headers.forEach((value, key) => {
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
      const text = await response.text();
      res.send(text);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy loopback WebRTC host request:', error);
      res.status(502).json({
        error: 'workspace_proxy_failed',
        message: error instanceof Error ? error.message : 'Workspace proxy request failed',
      });
    }
  };

  app.get(
    `${LOOPBACK_HOST_WEBRTC_PROXY_PREFIX}/chats/remote-desktop/webrtc/sessions`,
    requireLoopbackHost,
    async (req, res) => {
      await proxyLoopbackWorkspaceWebRtcRequest(req, res, {
        extraQuery: {
          since:
            typeof req.query?.since === 'string'
              ? req.query.since
              : Array.isArray(req.query?.since) && typeof req.query.since[0] === 'string'
                ? req.query.since[0]
                : '0',
        },
      });
    }
  );

  app.get(
    `${LOOPBACK_HOST_WEBRTC_PROXY_PREFIX}/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/events`,
    requireLoopbackHost,
    async (req, res) => {
      await proxyLoopbackWorkspaceWebRtcRequest(req, res, {
        extraQuery: {
          role:
            typeof req.query?.role === 'string'
              ? req.query.role
              : Array.isArray(req.query?.role) && typeof req.query.role[0] === 'string'
                ? req.query.role[0]
                : 'host',
          since:
            typeof req.query?.since === 'string'
              ? req.query.since
              : Array.isArray(req.query?.since) && typeof req.query.since[0] === 'string'
                ? req.query.since[0]
                : '0',
        },
      });
    }
  );

  app.post(
    `${LOOPBACK_HOST_WEBRTC_PROXY_PREFIX}/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/answer`,
    requireLoopbackHost,
    async (req, res) => {
      const sdp =
        typeof req.body?.sdp === 'string'
          ? req.body.sdp.trim()
          : typeof req.body === 'string'
            ? req.body.trim()
            : '';
      if (!sdp) {
        res.status(400).json({ error: 'Missing SDP answer' });
        return;
      }
      await proxyLoopbackWorkspaceWebRtcRequest(req, res, {
        method: 'POST',
        body: { sdp },
      });
    }
  );

  app.post(
    `${LOOPBACK_HOST_WEBRTC_PROXY_PREFIX}/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/ice`,
    requireLoopbackHost,
    async (req, res) => {
      const candidate = req.body?.candidate ?? null;
      if (!candidate || typeof candidate !== 'object') {
        res.status(400).json({ error: 'Missing ICE candidate' });
        return;
      }
      await proxyLoopbackWorkspaceWebRtcRequest(req, res, {
        method: 'POST',
        body: {
          from: 'host',
          candidate,
        },
      });
    }
  );

  const proxyAgentRoutesToMainServer = async (req: any, res: any) => {
    try {
      if (isReferenceScopedRemoteAccess(req)) {
        return rejectReferenceScopedAccess(res, 'agent resources');
      }
      const agentId = req.params.agentId;
      if (!agentId) {
        return res.status(400).json({ error: 'agentId is required' });
      }

      const isChatConfig = req.originalUrl.endsWith('/chat-config');
      // Use type-safe path builder from generated OpenAPI types
      const isPublicRoute = req.originalUrl.includes('/remote-access/public/');
      const context = isPublicRoute ? 'public' : 'user';
      const targetPath = isChatConfig
        ? buildRuntimeApiPath('getAgentChatConfig', { agentId }, context)
        : buildRuntimeApiPath('getAgent', { agentId }, context);

      const originalQueryIndex = req.originalUrl.indexOf('?');
      const querySuffix =
        originalQueryIndex !== -1 ? req.originalUrl.slice(originalQueryIndex) : '';
      const targetUrl = `${getMainServerUrl()}${targetPath}${querySuffix}`;

      const headers: Record<string, string> = {
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        ...(req.headers['x-aglit-authorization']
          ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] as string }
          : {}),
        ...(req.headers['x-aglit-user-token']
          ? { 'x-aglit-user-token': req.headers['x-aglit-user-token'] as string }
          : {}),
        ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
      };
      const cloudflareEmailHeader =
        (req.headers['x-cloudflare-oauth-email'] as string | undefined) ||
        (req.headers['cf-access-authenticated-user-email'] as string | undefined);
      if (cloudflareEmailHeader) {
        headers['x-cloudflare-oauth-email'] = cloudflareEmailHeader;
      }
      if (typeof req.headers['x-aglit-user-email'] === 'string') {
        headers['x-aglit-user-email'] = req.headers['x-aglit-user-email'] as string;
      }
      if (typeof req.headers['content-type'] === 'string') {
        headers['Content-Type'] = req.headers['content-type'] as string;
      }

      const bodyAllowed = !['GET', 'HEAD'].includes(req.method);
      const body = bodyAllowed
        ? typeof req.body === 'string' || req.body instanceof Buffer
          ? req.body
          : req.body && Object.keys(req.body).length > 0
            ? JSON.stringify(req.body)
            : undefined
        : undefined;

      const response = await fetch(targetUrl, {
        method: req.method,
        headers,
        body,
      });

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (response.status === 204 || req.method === 'HEAD') {
        res.end();
        return;
      }

      const contentType = response.headers.get('content-type');
      if (contentType?.includes('application/json')) {
        const payload = await response.json();
        res.json(payload);
      } else if (contentType?.startsWith('text/')) {
        const text = await response.text();
        res.send(text);
      } else {
        const buffer = await response.arrayBuffer();
        res.end(Buffer.from(buffer));
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy agent route to main server:', error);
      res.status(502).json({
        error: 'proxy_error',
        message: error instanceof Error ? error.message : 'Failed to proxy request',
      });
    }
  };

  // NOTE: /remote-access/public/api/agents/:agentId and /agents/:agentId/chat-config
  // are now handled by remote-access-public-chat-router.ts

  // Provider settings endpoints for remote access
  const getSystemSettingsService = (): SystemSettingsService | null => {
    try {
      return container.resolve(SystemSettingsService);
    } catch (error) {
      console.warn('⚠️ [RemoteAccess] SystemSettingsService unavailable:', error);
      return null;
    }
  };

  app.get('/api/users/me/provider-settings', ensureAnywhereAccessEnabled, async (_req, res) => {
    try {
      const systemSettingsService = getSystemSettingsService();
      if (!systemSettingsService) {
        return res.status(503).json({
          success: false,
          error: 'settings_unavailable',
          message: 'Settings service is not available.',
        });
      }

      const settings = await systemSettingsService.getSettings();
      res.json({
        success: true,
        providerSettings: settings.providerSettings || {},
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get provider settings:', error);
      res.status(500).json({
        success: false,
        error: 'failed_to_get_settings',
        message: error instanceof Error ? error.message : 'Failed to get provider settings',
      });
    }
  });

  app.put('/api/users/me/provider-settings', ensureAnywhereAccessEnabled, async (req, res) => {
    try {
      const systemSettingsService = getSystemSettingsService();
      if (!systemSettingsService) {
        return res.status(503).json({
          success: false,
          error: 'settings_unavailable',
          message: 'Settings service is not available.',
        });
      }

      const { providerSettings } = req.body || {};

      if (providerSettings && typeof providerSettings === 'object') {
        const validProviders = ['aglit', 'claude', 'codex', 'gemini', 'qwen', 'copilot', 'ollama'];
        const { chatProvider, visionProvider } = providerSettings as Record<string, any>;
        if (
          (chatProvider !== undefined &&
            chatProvider !== null &&
            !validProviders.includes(chatProvider)) ||
          (visionProvider !== undefined &&
            visionProvider !== null &&
            !validProviders.includes(visionProvider))
        ) {
          return res.status(400).json({
            success: false,
            error: 'invalid_provider',
            message: `Invalid provider. Must be one of: ${validProviders.join(', ')}`,
          });
        }
      }

      const updatedSettings = await systemSettingsService.updateSettings({
        providerSettings: providerSettings || {},
      });
      res.json({
        success: true,
        providerSettings: updatedSettings.providerSettings || {},
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to update provider settings:', error);
      res.status(500).json({
        success: false,
        error: 'failed_to_update_settings',
        message: error instanceof Error ? error.message : 'Failed to update provider settings',
      });
    }
  });

  // Import at top of file or inline - using dynamic import for simplicity
  app.get('/api/users/me/provider-models', ensureAnywhereAccessEnabled, async (_req, res) => {
    try {
      const { PROVIDER_MODELS } = await import('@aglit-ai/types');
      res.json({
        success: true,
        models: PROVIDER_MODELS,
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get provider models:', error);
      res.status(500).json({
        success: false,
        error: 'failed_to_get_models',
        message: error instanceof Error ? error.message : 'Failed to get provider models',
      });
    }
  });

  app.get('/api/users/me/computer-metrics', ensureAnywhereAccessEnabled, async (_req, res) => {
    try {
      const computerMetricsService = container.resolve(ComputerMetricsService);
      res.json({
        success: true,
        ...computerMetricsService.getMetrics(),
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get computer metrics:', error);
      res.status(500).json({
        success: false,
        error: 'failed_to_get_computer_metrics',
        message: error instanceof Error ? error.message : 'Failed to get computer metrics',
      });
    }
  });

  const distDir = resolveDesktopDistDir();

  // Serve built assets ahead of auth-protected routers so hashed bundles bypass authentication middleware
  try {
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      const assetStaticOptions = {
        index: false,
        maxAge: 0,
        setHeaders: (res: Response) => {
          res.set('Access-Control-Allow-Origin', '*');
          res.set('Access-Control-Allow-Methods', 'GET');
          res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
          res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.set('Pragma', 'no-cache');
        },
      } satisfies Parameters<typeof express.static>[1];

      [
        '/assets',
        '/chats/assets',
        '/workspaces/assets',
        '/remote-access/assets',
        '/remote-access/user/assets',
      ].forEach(mountPoint => {
        app.use(mountPoint, express.static(assetsDir, assetStaticOptions));
      });
    } else {
      console.warn(`⚠️ [RemoteAccess] Assets directory not found at ${assetsDir}`);
    }
  } catch (error) {
    console.error('❌ [RemoteAccess] Failed to configure static asset serving:', error);
  }

  // Serve logo.png for remote chat (development + bundled)
  const logoPath = path.join(distDir, 'logo.png');
  if (fs.existsSync(logoPath)) {
    ['/logo.png', '/remote-access/logo.png'].forEach(route => {
      app.get(route, (_req, res) => res.sendFile(logoPath));
    });
  } else {
    console.warn(`⚠️ [RemoteAccess] logo.png not found at ${logoPath}`);
  }

  const buildForwardHeaders = (req: any): Record<string, string> => {
    const headers: Record<string, string> = {
      ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
      ...(req.headers['x-aglit-authorization']
        ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] as string }
        : {}),
      ...(req.headers['x-aglit-user-token']
        ? { 'x-aglit-user-token': req.headers['x-aglit-user-token'] as string }
        : {}),
      ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
    };
    const cloudflareEmailHeader =
      (req.headers['x-cloudflare-oauth-email'] as string | undefined) ||
      (req.headers['cf-access-authenticated-user-email'] as string | undefined);
    if (cloudflareEmailHeader) {
      headers['x-cloudflare-oauth-email'] = cloudflareEmailHeader;
    }
    if (typeof req.headers['x-aglit-user-email'] === 'string') {
      headers['x-aglit-user-email'] = req.headers['x-aglit-user-email'] as string;
    }
    if (typeof req.headers['content-type'] === 'string') {
      headers['Content-Type'] = req.headers['content-type'] as string;
    }
    return headers;
  };

  const workspaceRoutePrefixes = ['/system/package-resources', '/system/package-resources/'];

  // Public Runtime API
  app.use('/remote-access/public/api', requireApiKey, publicRuntimeApiRouter);

  // Workspace Runtime API - dedicated workspace context and path
  app.use('/remote-access/workspaces/api', requireApiKey, workspaceRuntimeApiRouter);
  app.use('/remote-access/workspace/api', requireApiKey, workspaceRuntimeApiRouter);
  // Static workspace chat pages should render before auth so the login UI can be shown.
  app.use('/workspaces', workspaceChatStaticRouter);

  app.use(createRemoteAccessWebhookRouter());

  // /chats route for public chat pages (used by local tunnel provider and cloudflare)
  const servePublicChatPage = (req: any, res: any, next: NextFunction) => {
    const originalUrl = req.url;
    const queryIndex = originalUrl.indexOf('?');
    const querySuffix = queryIndex >= 0 ? originalUrl.slice(queryIndex) : '';
    req.url = `/${querySuffix}`;
    (publicChatStaticRouter as any).handle(req, res, (err?: unknown) => {
      req.url = originalUrl;
      if (err) {
        next(err as any);
      }
    });
  };
  // Static chat pages must render even before an API key is provided so the user can submit one.
  app.get('/chats', servePublicChatPage);
  app.get('/chats/:sessionId', servePublicChatPage);
  app.get('/', (req: any, res: any, next: NextFunction) => {
    const expectedReferenceId = extractExpectedAglitReferenceId(req);
    const resolvedAgentId =
      typeof req.resolvedAgent?.agentId === 'string' ? req.resolvedAgent.agentId.trim() : '';
    if (expectedReferenceId || resolvedAgentId) {
      return servePublicChatPage(req, res, next);
    }
    return res.redirect(302, '/public-agents');
  });

  // NOTE: /remote-access/user/api/agents/:agentId and /agents/:agentId/chat-config
  // are now handled by remote-access-user-chat-router.ts

  // Prefer local router, but never fail hard on history/queue so the remote UI doesn't wipe state
  // Note: /chats/:sessionId is the new unified endpoint (migrated from /sessions/:sessionId/history)
  app.get(
    '/remote-access/user/api/chats/:sessionId',
    ensureAnywhereAccessEnabled,
    async (req, res) => {
      try {
        const originalUrl = req.url;
        const strippedUrl = originalUrl.replace(/^\/remote-access\/user\/api/, '') || '/';
        req.url = strippedUrl;

        // Use Promise.race to handle both: router calling next() OR router sending a response
        const routerHandled = await new Promise<boolean>(resolve => {
          // Listen for response finish to detect if router sent a response
          const onFinish = () => resolve(true);
          res.once('finish', onFinish);

          userRuntimeApiRouter(req, res, () => {
            // Router called next() - it didn't handle the request
            res.removeListener('finish', onFinish);
            resolve(false);
          });
        });

        req.url = originalUrl;
        if (routerHandled && res.statusCode < 500) {
          return;
        }
      } catch {
        /* fall through to proxy */
      }

      // If router didn't handle it (or errored), fall back to proxy or stub
      if (res.headersSent) {
        return;
      }

      const { sessionId } = req.params;
      const query = new URLSearchParams(req.query as any);
      const targetUrl = `${getMainServerUrl()}/api/chats/${encodeURIComponent(sessionId as string)}?${query.toString()}`;
      try {
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: buildForwardHeaders(req),
        });
        res.status(response.status);
        response.headers.forEach((value, key) => res.setHeader(key, value));
        const bodyText = await response.text();
        res.send(bodyText);
      } catch (error) {
        console.warn(
          '⚠️ [RemoteAccess] Chat history proxy failed, returning empty conversation:',
          error
        );
        let pausedAction = null;
        try {
          const pausedToolService = container.resolve(PausedToolService);
          pausedAction = pausedToolService.getSessionPausedAction(String(sessionId)) ?? null;
        } catch {
          /* ignore paused-action fallback failure */
        }
        res.status(200).json({
          success: true,
          conversation: {
            id: sessionId,
            agentId: req.query?.agentId ?? null,
            messages: [],
            toolExecutions: [],
            metadata: {},
            pausedAction,
            sessionContext: {
              hasPendingApproval: Boolean(pausedAction),
            },
            title: `Session ${sessionId}`,
          },
        });
      }
    }
  );

  app.get(
    '/remote-access/user/api/chats/:sessionId/queue',
    ensureAnywhereAccessEnabled,
    async (req, res) => {
      try {
        const originalUrl = req.url;
        const strippedUrl = originalUrl.replace(/^\/remote-access\/user\/api/, '') || '/';
        req.url = strippedUrl;

        // Use Promise.race to handle both: router calling next() OR router sending a response
        const routerHandled = await new Promise<boolean>(resolve => {
          // Listen for response finish to detect if router sent a response
          const onFinish = () => resolve(true);
          res.once('finish', onFinish);

          userRuntimeApiRouter(req, res, () => {
            // Router called next() - it didn't handle the request
            res.removeListener('finish', onFinish);
            resolve(false);
          });
        });

        req.url = originalUrl;
        if (routerHandled && res.statusCode < 500) {
          return;
        }
      } catch {
        /* fall through */
      }

      // If router didn't handle it (or errored), return empty queue
      if (res.headersSent) {
        return;
      }

      res.status(200).json({
        success: true,
        queued: [],
        pendingCount: 0,
      });
    }
  );

  // Emergency kill switch for authenticated Anywhere Access users.
  // This route intentionally sits outside the documented chat API surface.
  app.post(
    '/remote-access/user/api/system/emergency-kill-switch',
    ensureAnywhereAccessEnabled,
    userChatSecurity,
    requireTwoFactorSession,
    async (req, res) => {
      try {
        const targetUrls = [
          `${getMainServerUrl()}/system/emergency-kill-switch`,
          `${getMainServerUrl()}/api/system/emergency-kill-switch`,
        ];

        let response: globalThis.Response | null = null;
        for (const targetUrl of targetUrls) {
          const candidate = await fetch(targetUrl, {
            method: 'POST',
            headers: buildForwardHeaders(req),
          });
          if (candidate.status !== 404) {
            response = candidate;
            break;
          }
        }

        if (!response) {
          res.status(404).json({
            success: false,
            error: 'emergency_kill_route_not_found',
          });
          return;
        }

        res.status(response.status);
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          res.json(await response.json());
          return;
        }

        res.send(await response.text());
      } catch (error) {
        console.error('❌ [RemoteAccess] Emergency kill switch proxy failed:', error);
        res.status(502).json({
          success: false,
          error: 'emergency_kill_proxy_failed',
          message: error instanceof Error ? error.message : 'Emergency kill proxy failed',
        });
      }
    }
  );

  // User Runtime API
  app.use('/remote-access/user/api', ensureAnywhereAccessEnabled, userRuntimeApiRouter);
  app.use('/remote-access/user', ensureAnywhereAccessEnabled, userChatStaticRouter);

  // Route agent-scoped chat pages to the appropriate scope
  const handleChatRoutes = (req: any, res: any) => {
    const agentId = req.params.agentId || req.query.agentId;
    const sessionId = req.params.sessionId || req.query.sessionId;

    const query = new URLSearchParams(req.query);
    if (agentId && !query.has('agentId')) {
      query.set('agentId', agentId);
    }
    if (sessionId && !query.has('sessionId')) {
      query.set('sessionId', sessionId);
    }

    // /agents/:agentId/chats is Anywhere Access (user scope)
    if (agentId) {
      res.redirect(301, `/remote-access/user?${query.toString()}`);
      return;
    }
    res.redirect(301, `/chats${query.toString() ? `?${query.toString()}` : ''}`);
  };

  app.use('/agents/:agentId/chats', handleChatRoutes);
  app.use('/agents/:agentId/sessions/:sessionId/chat', handleChatRoutes);

  // Serve static assets BEFORE mounting application routers so hashed bundles never hit API routes
  const screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
  app.use(
    '/screenshots',
    express.static(screenshotDir, {
      maxAge: '1h',
      setHeaders: (res: any) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET');
        res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
      },
    })
  );

  // Packaged runtimes should never proxy public remote-access pages to Vite,
  // even if NODE_ENV is unset in the launch context.
  const isDev = process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';
  const VITE_DEV_PORT = process.env.VITE_DESKTOP_APP_PORT || '5174';

  // Proxy remote chat pages to Vite dev server in development for rapid iteration
  if (isDev) {
    try {
      // Defer require so production bundle doesn’t need this dependency
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { createProxyMiddleware } = require('http-proxy-middleware');
      const proxyOptions = {
        target: `http://localhost:${VITE_DEV_PORT}`,
        changeOrigin: true,
        ws: true,
        logLevel: 'warn',
      };

      const shouldProxyToVite = (path: string): boolean => {
        const isViteRuntimeAssetPath =
          path.startsWith('/@vite') ||
          path.startsWith('/@vite-plugin-checker-runtime') ||
          path.startsWith('/@id') ||
          path.startsWith('/@fs') ||
          path.startsWith('/@react-refresh') ||
          path.startsWith('/src/') ||
          path.startsWith('/node_modules/') ||
          path.startsWith('/assets/') ||
          path === '/__vite_ping' ||
          path === '/vite.svg' ||
          path === '/favicon.ico';
        if (isViteRuntimeAssetPath) {
          return true;
        }

        if (
          !path.startsWith('/remote-access/') &&
          !path.startsWith('/workspaces') &&
          !path.startsWith('/chats')
        )
          return false;
        // Don't proxy API routes (handled by Express routers)
        if (path.startsWith(REMOTE_ACCESS_PREFIXES.user)) return false;
        if (path.startsWith(REMOTE_ACCESS_PREFIXES.public)) return false;
        if (path.startsWith(REMOTE_ACCESS_WORKSPACE_API_PREFIX)) return false;
        // Don't proxy static assets - they're served by express.static from dist/assets
        if (path.startsWith('/chats/assets/')) return false;
        if (path.startsWith('/workspaces/assets/')) return false;
        if (path.startsWith('/remote-access/user/assets/')) return false;
        return path.startsWith('/remote-access/user') || path.startsWith('/chats');
      };

      const remoteChatProxy = createProxyMiddleware({
        ...proxyOptions,
        pathFilter: (pathname: string) => shouldProxyToVite(pathname),
      });

      app.use((req, res, next) => {
        const acceptHeader = typeof req.headers?.accept === 'string' ? req.headers.accept : '';
        const contentTypeHeader =
          typeof req.headers?.['content-type'] === 'string' ? req.headers['content-type'] : '';
        const isChatApiIntent =
          req.path === '/chats/stream' ||
          req.path === '/chats/init' ||
          req.path === '/chats/auth' ||
          req.path === '/chats/active' ||
          req.path.startsWith('/chats/') ||
          req.method !== 'GET' ||
          acceptHeader.includes('application/json') ||
          acceptHeader.includes('text/event-stream') ||
          contentTypeHeader.includes('application/json');
        if (shouldProxyToVite(req.path) && !isChatApiIntent) {
          return remoteChatProxy(req, res, next);
        }
        return next();
      });
    } catch (error: any) {
      console.warn(
        '⚠️ [RemoteAccess] http-proxy-middleware not available; dev proxy for remote chat disabled.',
        error?.message || error
      );
    }
  }

  // Proxy agent session and provider invocation endpoints to main server for published chat agents
  // These endpoints are required before the unified router so API routes short-circuit correctly
  // NOTE: Use getter functions to read port at runtime, not at module load time.
  // SERVER_PORT is set dynamically in dev mode after modules are imported.
  const getMainServerPort = () => process.env.SERVER_PORT || process.env.PORT || '49117';
  const getMainServerHost = () => {
    const configuredHost = (process.env.SERVER_HOST || '').trim();
    if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
      return configuredHost;
    }
    return '127.0.0.1';
  };
  const getMainServerUrl = () => `http://${getMainServerHost()}:${getMainServerPort()}`;

  const RUNTIME_API_PREFIXES = [
    REMOTE_ACCESS_PREFIXES.public,
    REMOTE_ACCESS_WORKSPACE_API_PREFIX,
    REMOTE_ACCESS_PREFIXES.user,
  ];
  const withRuntimeApiPrefixes = (register: (prefix: string) => void) => {
    RUNTIME_API_PREFIXES.forEach(register);
  };

  /**
   * Helper to register routes for workspace/public and user chat with correct middleware.
   *
   * This ensures:
   * - Public/workspace chat uses requireApiKey (API key or public access checks)
   * - User chat uses userChatSecurity (OAuth/remote session validation)
   *
   * Use this instead of withRuntimeApiPrefixes when adding new endpoints that need
   * to work for workspace/public and user chat.
   *
   * @param method - HTTP method ('get', 'post', 'put', 'delete')
   * @param path - Route path (without prefix, e.g., '/agents/:agentId/tools/execute')
   * @param handler - Request handler function
   */
  type HttpMethod = 'get' | 'post' | 'put' | 'delete' | 'patch';
  const registerChatRoute = (
    method: HttpMethod,
    routePath: string,
    handler: (req: any, res: any) => Promise<void> | void
  ) => {
    // Public chat - API key or public access
    app[method](`${REMOTE_ACCESS_PREFIXES.public}${routePath}`, requireApiKey, handler);
    // Workspace chat - API key scoped workspace access
    app[method](`${REMOTE_ACCESS_WORKSPACE_API_PREFIX}${routePath}`, requireApiKey, handler);
    // User chat - OAuth/remote session validation + 2FA
    app[method](
      `${REMOTE_ACCESS_PREFIXES.user}${routePath}`,
      userChatSecurity,
      requireTwoFactorSession,
      handler
    );
  };

  const proxyRequestToMainServer = async (req: any, res: any) => {
    try {
      if (
        isReferenceScopedRemoteAccess(req) &&
        !String(req.path || '').startsWith('/system/package-resources/')
      ) {
        return rejectReferenceScopedAccess(res, 'non-package API routes');
      }
      const targetUrl = `${getMainServerUrl()}${req.originalUrl}`;
      const headers: Record<string, string> = {
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        ...(req.headers['x-aglit-authorization']
          ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] as string }
          : {}),
        ...(req.headers['x-aglit-user-token']
          ? { 'x-aglit-user-token': req.headers['x-aglit-user-token'] as string }
          : {}),
        ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
      };
      const cloudflareEmailHeader =
        (req.headers['x-cloudflare-oauth-email'] as string | undefined) ||
        (req.headers['cf-access-authenticated-user-email'] as string | undefined);
      if (cloudflareEmailHeader) {
        headers['x-cloudflare-oauth-email'] = cloudflareEmailHeader;
      }
      if (typeof req.headers['x-aglit-user-email'] === 'string') {
        headers['x-aglit-user-email'] = req.headers['x-aglit-user-email'] as string;
      }
      if (typeof req.headers['content-type'] === 'string') {
        headers['Content-Type'] = req.headers['content-type'] as string;
      }

      const bodyAllowed = !['GET', 'HEAD'].includes(req.method);
      const body = bodyAllowed
        ? typeof req.body === 'string' || req.body instanceof Buffer
          ? req.body
          : req.body && Object.keys(req.body).length > 0
            ? JSON.stringify(req.body)
            : undefined
        : undefined;

      const response = await fetch(targetUrl, {
        method: req.method,
        headers,
        body,
      });

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (response.status === 204 || req.method === 'HEAD') {
        res.end();
        return;
      }

      const contentType = response.headers.get('content-type');
      if (contentType?.includes('application/json')) {
        const payload = await response.json();
        res.json(payload);
      } else if (contentType?.startsWith('text/')) {
        const text = await response.text();
        res.send(text);
      } else {
        const buffer = await response.arrayBuffer();
        res.end(Buffer.from(buffer));
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy request to main server:', error);
      res.status(502).json({
        error: 'proxy_error',
        message: error instanceof Error ? error.message : 'Failed to proxy request',
      });
    }
  };

  const getFirstHeaderValue = (value: unknown): string | null => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string' && entry.trim().length > 0) {
          return entry.trim();
        }
      }
    }
    return null;
  };

  const hasSignedAssetUrlQuery = (query: Record<string, unknown>): boolean => {
    const sig = query._sig;
    const nonce = query._nonce;
    const timestamp = query._ts;
    return (
      typeof sig === 'string' &&
      sig.trim().length > 0 &&
      typeof nonce === 'string' &&
      nonce.trim().length > 0 &&
      typeof timestamp === 'string' &&
      timestamp.trim().length > 0
    );
  };

  const buildSessionAssetProxyHeaders = (req: any): Record<string, string> => {
    const headers: Record<string, string> = {};
    const setIfPresent = (sourceName: string, targetName?: string) => {
      const value = getFirstHeaderValue(req.headers?.[sourceName]);
      if (value) {
        headers[targetName ?? sourceName] = value;
      }
    };

    // Preserve range semantics for streamed movie playback.
    setIfPresent('range', 'Range');
    setIfPresent('if-range', 'If-Range');
    setIfPresent('if-none-match', 'If-None-Match');
    setIfPresent('if-modified-since', 'If-Modified-Since');
    setIfPresent('accept', 'Accept');
    setIfPresent('accept-language', 'Accept-Language');
    setIfPresent('accept-encoding', 'Accept-Encoding');

    return headers;
  };

  const streamRawUpstreamResponse = async (
    req: any,
    res: any,
    upstreamResponse: globalThis.Response
  ): Promise<void> => {
    res.status(upstreamResponse.status);
    upstreamResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    if (
      upstreamResponse.status === 204 ||
      upstreamResponse.status === 304 ||
      req.method === 'HEAD'
    ) {
      res.end();
      return;
    }

    if (!upstreamResponse.body) {
      const fallbackBuffer = Buffer.from(await upstreamResponse.arrayBuffer());
      res.end(fallbackBuffer);
      return;
    }

    const reader = upstreamResponse.body.getReader();
    const cancelReader = () => {
      void reader.cancel().catch(() => undefined);
    };
    req.on('close', cancelReader);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value || value.byteLength === 0) {
          continue;
        }
        if (res.writableEnded || res.destroyed) {
          break;
        }
        res.write(Buffer.from(value));
      }
    } finally {
      req.off('close', cancelReader);
      if (!res.writableEnded) {
        res.end();
      }
    }
  };

  // Expose local chat routes so workspace-scoped remote handlers can self-proxy
  // without depending on a separate main desktop API process.
  app.use('/chats', createChatsRouter());

  // Proxy API requests needed by remote chat UI back to the main desktop API
  app.use('/api', async (req: any, res: any) => {
    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    await proxyRequestToMainServer(req, res);
  });

  // Encrypted notification image blobs fetched by mobile notification extensions.
  // These blobs are already E2E encrypted per device and are unlocked client-side only.
  app.get('/notification-assets/:assetId', async (req: any, res: any) => {
    try {
      const assetIdRaw = typeof req.params?.assetId === 'string' ? req.params.assetId : '';
      const tokenRaw = req.query?.token;
      const token =
        typeof tokenRaw === 'string'
          ? tokenRaw
          : Array.isArray(tokenRaw)
            ? tokenRaw.find(value => typeof value === 'string')
            : null;

      const assetId = assetIdRaw.trim();
      const tokenValue = (token ?? '').trim();
      if (!assetId || !tokenValue) {
        return res.status(400).json({
          error: 'bad_request',
          message: 'assetId and token are required',
        });
      }

      const pushNotificationService = container.resolve(PushNotificationService);
      const encryptedAsset = pushNotificationService.getEncryptedNotificationAsset(
        assetId,
        tokenValue
      );
      if (!encryptedAsset) {
        return res.status(404).json({
          error: 'not_found',
          message: 'Encrypted notification asset not found',
        });
      }

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Aglit-Encrypted-Blob', '1');
      return res.status(200).json(encryptedAsset);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to serve encrypted notification asset:', error);
      return res.status(500).json({
        error: 'server_error',
        message:
          error instanceof Error ? error.message : 'Failed to serve encrypted notification asset',
      });
    }
  });

  // Proxy root-level /session-assets requests (requires API key)
  app.use('/session-assets', requireApiKey, async (req: any, res: any) => {
    try {
      if (isReferenceScopedRemoteAccess(req)) {
        return rejectReferenceScopedAccess(res, 'session assets');
      }
      const agentId = req.resolvedAgent?.agentId;
      const rawPath = req.path || '/';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

      // Security: Block path traversal attempts
      if (normalizedPath.includes('..')) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Path traversal is not allowed',
        });
      }

      const segments = normalizedPath.split('/').filter(Boolean);
      if (!agentId || segments.length < 2 || segments[0] !== agentId) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session asset request',
        });
      }

      let requestedSessionId: string | null = null;
      try {
        requestedSessionId = decodeURIComponent(segments[1] ?? '').trim() || null;
      } catch {
        requestedSessionId = (segments[1] ?? '').trim() || null;
      }

      if (!requestedSessionId) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Session ID is required for session asset requests',
        });
      }

      const mapping = await getRemoteAccessService().getRemoteAccessMapping(agentId);
      const allowedSessionIds = new Set<string>();

      const addAllowedSessionId = (value: string | null) => {
        if (typeof value === 'string' && value.trim().length > 0) {
          allowedSessionIds.add(value.trim());
        }
      };

      const collectSnapshotSessionIds = (snapshot: any) => {
        if (!snapshot) {
          return;
        }

        addAllowedSessionId(extractSessionIdFromCandidate(snapshot.sessionId));
        addAllowedSessionId(extractSessionIdFromCandidate(snapshot.src));

        const metadata = snapshot.metadata;
        if (metadata && typeof metadata === 'object') {
          addAllowedSessionId(
            extractSessionIdFromCandidate(
              metadata.sessionId ?? metadata.session_id ?? metadata['session-id']
            )
          );

          const metadataCandidates: Array<unknown> = [
            metadata.sessionAssetUri,
            metadata.sessionAssetURL,
            metadata.screenshotPath,
            metadata.hostScreenshotPath,
            metadata.fileUri,
            metadata.capturePath,
          ];

          metadataCandidates.forEach(candidate => {
            const sessionId = extractSessionIdFromCandidate(candidate);
            if (sessionId) {
              addAllowedSessionId(sessionId);
            }
          });
        }
      };

      const collectFromCollection = (collection: unknown) => {
        if (!collection) {
          return;
        }
        if (Array.isArray(collection)) {
          collection.forEach(collectSnapshotSessionIds);
          return;
        }
        if (typeof collection === 'object') {
          Object.values(collection as Record<string, unknown>).forEach(entry => {
            collectFromCollection(entry);
          });
        }
      };

      collectFromCollection(mapping?.browserSnapshotsBySession);
      collectFromCollection(mapping?.terminalSnapshotsBySession);

      if (allowedSessionIds.size > 0 && !allowedSessionIds.has(requestedSessionId)) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Requested session asset is not available for this remote chat session',
        });
      }

      const queryParams = new URLSearchParams();
      for (const [key, value] of Object.entries(req.query || {})) {
        if (Array.isArray(value)) {
          value.forEach(entry => queryParams.append(key, String(entry)));
        } else if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      }

      const targetUrl = buildLocalSessionAssetsTargetUrl(req, normalizedPath, queryParams);
      const query = (req.query ?? {}) as Record<string, unknown>;
      const hasUrlSignature = hasSignedAssetUrlQuery(query);
      const response = await fetch(targetUrl, {
        method: req.method,
        headers: buildSessionAssetProxyHeaders(req),
      });

      if (!response.ok && response.status !== 304) {
        const errorBody = await response.text();
        return res.status(response.status).json({
          error: 'asset_proxy_error',
          message: errorBody || `Upstream error ${response.status}`,
        });
      }

      const remoteReq = req as RemoteAccessRequest;
      const shouldReturnRawAsset = hasUrlSignature;

      if (shouldReturnRawAsset) {
        await streamRawUpstreamResponse(req, res, response);
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (remoteReq.encryptionKey && !shouldReturnRawAsset) {
        const remoteSessionService = container.resolve(RemoteSessionService);
        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        const cacheControl = response.headers.get('cache-control') || 'private, max-age=60';
        const filename = segments.length > 0 ? segments[segments.length - 1] : 'asset.bin';
        const envelope = remoteSessionService.encryptBinaryPayload(
          remoteReq.encryptionKey,
          buffer,
          {
            contentType,
            cacheControl,
            filename,
          }
        );
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('X-Aglit-Encrypted', '1');
        ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
        return res.status(response.status).json(envelope);
      }

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      res.end(buffer);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy session asset request:', error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy session asset request',
      });
    }
  });

  // Proxy /session-assets requests to the main server
  // Public chat uses API key, user chat uses OAuth/session validation
  const SESSION_OWNER_HEADER = 'x-aglit-session-owner';
  const SESSION_OWNER_QUERY_PARAM = 'sessionOwnerToken';
  const getSessionOwnerTokenFromRequest = (req: any): string | null => {
    const headerValue = req.headers?.[SESSION_OWNER_HEADER];
    if (typeof headerValue === 'string' && headerValue.trim().length > 0) {
      return headerValue.trim();
    }
    if (Array.isArray(headerValue)) {
      const first = headerValue.find(value => typeof value === 'string' && value.trim().length > 0);
      if (first) {
        return first.trim();
      }
    }

    const queryValue = req.query?.[SESSION_OWNER_QUERY_PARAM];
    if (typeof queryValue === 'string' && queryValue.trim().length > 0) {
      return queryValue.trim();
    }
    if (Array.isArray(queryValue)) {
      const first = queryValue.find(value => typeof value === 'string' && value.trim().length > 0);
      if (first) {
        return first.trim();
      }
    }

    return null;
  };

  const sessionAssetsHandler = async (req: any, res: any, next: NextFunction) => {
    try {
      const resolvedAgentId =
        typeof req.resolvedAgent?.agentId === 'string' ? req.resolvedAgent.agentId.trim() : '';
      const rawPath = req.path || '/';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const isLoopbackSessionAssetsScope =
        typeof req.baseUrl === 'string' &&
        req.baseUrl.startsWith(LOOPBACK_SESSION_ASSETS_PROXY_PREFIX);
      const shouldBypassToScopedLiveStreamRoute =
        (!isLoopbackSessionAssetsScope &&
          /^\/[^/]+\/live-streams\/state\.json(?:$|[/?#])/i.test(normalizedPath)) ||
        (!isLoopbackSessionAssetsScope &&
          /^\/[^/]+\/live-streams\/frame\/[^/]+(?:$|[/?#])/i.test(normalizedPath));
      if (shouldBypassToScopedLiveStreamRoute) {
        return next();
      }

      // Security: Block path traversal attempts
      if (normalizedPath.includes('..')) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Path traversal is not allowed',
        });
      }

      if (isLoopbackSessionAssetsScope) {
        const context = resolveLoopbackHostRemoteContext(req);
        if (!context) {
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Loopback host remote context is unavailable',
          });
        }

        const targetUrl = buildLoopbackWorkspaceProxyUrl(
          context,
          `${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/session-assets${normalizedPath}`
        );
        const response = await fetch(targetUrl, {
          method: req.method,
          headers: {
            Accept: String(req.headers?.accept || '*/*'),
            ...(context.apiKey ? { 'X-Api-Key': context.apiKey } : {}),
            ...(typeof req.headers?.cookie === 'string' && req.headers.cookie.trim().length > 0
              ? { cookie: req.headers.cookie }
              : {}),
          },
        });

        if (!response.ok && response.status !== 304) {
          const errorBody = await response.text();
          return res.status(response.status).send(errorBody);
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        res.status(response.status);
        response.headers.forEach((value, key) => {
          if (
            key.toLowerCase() === 'transfer-encoding' ||
            key.toLowerCase() === 'content-encoding' ||
            key.toLowerCase() === 'content-length'
          ) {
            return;
          }
          res.setHeader(key, value);
        });
        res.end(buffer);
        return;
      }

      const isPublicScope =
        typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_PREFIXES.public);
      const isWorkspaceScope =
        typeof req.baseUrl === 'string' &&
        req.baseUrl.startsWith(REMOTE_ACCESS_WORKSPACE_API_PREFIX);

      const segments = normalizedPath.split('/').filter(Boolean);
      const expectsScopedSessionAssetPath =
        isPublicScope || isWorkspaceScope || isLoopbackSessionAssetsScope;
      if (segments.length < (expectsScopedSessionAssetPath ? 1 : 2)) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session asset request',
        });
      }

      let requestedAgentId = '';
      let requestedSessionId: string | null = null;
      let requestedAssetSuffix = '';

      if (expectsScopedSessionAssetPath) {
        try {
          requestedSessionId = decodeURIComponent(segments[0] ?? '').trim() || null;
        } catch {
          requestedSessionId = (segments[0] ?? '').trim() || null;
        }
        requestedAssetSuffix = segments.slice(1).join('/');
        const persistedAgentCandidates = resolvePersistedSessionAgentCandidates(
          requestedSessionId ?? '',
          resolvedAgentId
        );
        requestedAgentId = persistedAgentCandidates[0] ?? '';
        if (!requestedAgentId && isLoopbackSessionAssetsScope && resolvedAgentId) {
          requestedAgentId = resolvedAgentId;
        }
      } else {
        try {
          requestedAgentId = decodeURIComponent(segments[0] ?? '').trim();
        } catch {
          requestedAgentId = (segments[0] ?? '').trim();
        }
        try {
          requestedSessionId = decodeURIComponent(segments[1] ?? '').trim() || null;
        } catch {
          requestedSessionId = (segments[1] ?? '').trim() || null;
        }
        requestedAssetSuffix = segments.slice(2).join('/');
      }

      if (!requestedAgentId) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session asset request',
        });
      }

      if (!requestedSessionId) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Session ID is required for session asset requests',
        });
      }

      // In public reference-scoped mode, stream frames can be generated for the concrete workspace
      // agent while the resolved auth scope is reference-scoped. In that case, authorize against the
      // requested asset agent and enforce ownership via sessionOwnerToken below.
      const effectiveAgentId =
        resolvedAgentId && requestedAgentId === resolvedAgentId
          ? resolvedAgentId
          : isPublicScope
            ? requestedAgentId
            : isWorkspaceScope || isLoopbackSessionAssetsScope
              ? requestedAgentId
              : '';
      if (!effectiveAgentId) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session asset request',
        });
      }

      if (isPublicScope) {
        const ownerToken = getSessionOwnerTokenFromRequest(req);
        if (!ownerToken) {
          return res.status(403).json({
            error: 'session_owner_required',
            message: 'Session owner token is required for this request',
          });
        }
        const isValid = getRemoteAccessService().validatePublicChatSessionOwner(
          effectiveAgentId,
          requestedSessionId,
          ownerToken
        );
        if (!isValid) {
          return res.status(403).json({
            error: 'session_owner_invalid',
            message: 'Session owner token is invalid or expired',
          });
        }
      }

      const mapping = await getRemoteAccessService().getRemoteAccessMapping(effectiveAgentId);
      const allowedSessionIds = new Set<string>();

      const addAllowedSessionId = (value: string | null) => {
        if (typeof value === 'string' && value.trim().length > 0) {
          allowedSessionIds.add(value.trim());
        }
      };

      const collectSnapshotSessionIds = (snapshot: any) => {
        if (!snapshot) {
          return;
        }

        addAllowedSessionId(extractSessionIdFromCandidate(snapshot.sessionId));
        addAllowedSessionId(extractSessionIdFromCandidate(snapshot.src));

        const metadata = snapshot.metadata;
        if (metadata && typeof metadata === 'object') {
          addAllowedSessionId(
            extractSessionIdFromCandidate(
              metadata.sessionId ?? metadata.session_id ?? metadata['session-id']
            )
          );

          const metadataCandidates: Array<unknown> = [
            metadata.sessionAssetUri,
            metadata.sessionAssetURL,
            metadata.screenshotPath,
            metadata.hostScreenshotPath,
            metadata.fileUri,
            metadata.capturePath,
          ];

          metadataCandidates.forEach(candidate => {
            const sessionId = extractSessionIdFromCandidate(candidate);
            if (sessionId) {
              addAllowedSessionId(sessionId);
            }
          });
        }
      };

      const collectFromCollection = (collection: unknown) => {
        if (!collection) {
          return;
        }
        if (Array.isArray(collection)) {
          collection.forEach(collectSnapshotSessionIds);
          return;
        }
        if (typeof collection === 'object') {
          Object.values(collection as Record<string, unknown>).forEach(entry => {
            collectFromCollection(entry);
          });
        }
      };

      collectFromCollection(mapping?.browserSnapshotsBySession);
      collectFromCollection(mapping?.terminalSnapshotsBySession);

      if (
        !isPublicScope &&
        !isLoopbackSessionAssetsScope &&
        allowedSessionIds.size > 0 &&
        !allowedSessionIds.has(requestedSessionId)
      ) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Requested session asset is not available for this remote chat session',
        });
      }

      const proxyPath = expectsScopedSessionAssetPath
        ? `/${encodeURIComponent(effectiveAgentId)}/${encodeURIComponent(requestedSessionId)}${
            requestedAssetSuffix ? `/${requestedAssetSuffix}` : ''
          }`
        : effectiveAgentId && requestedAgentId !== effectiveAgentId
          ? normalizedPath.replace(/^\/[^/]+/, `/${encodeURIComponent(effectiveAgentId)}`)
          : normalizedPath;

      const queryParams = new URLSearchParams();
      for (const [key, value] of Object.entries(req.query || {})) {
        if (Array.isArray(value)) {
          value.forEach(entry => queryParams.append(key, String(entry)));
        } else if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      }

      const query = (req.query ?? {}) as Record<string, unknown>;
      const hasUrlSignature = hasSignedAssetUrlQuery(query);

      const requestSessionAssetFromMain = async (
        targetAgentId: string,
        targetSessionId: string,
        targetAssetSuffix: string
      ): Promise<globalThis.Response> => {
        const fallbackProxyPath = expectsScopedSessionAssetPath
          ? `/${encodeURIComponent(targetAgentId)}/${encodeURIComponent(targetSessionId)}${
              targetAssetSuffix ? `/${targetAssetSuffix}` : ''
            }`
          : `/${encodeURIComponent(targetAgentId)}/${encodeURIComponent(targetSessionId)}${
              targetAssetSuffix ? `/${targetAssetSuffix}` : ''
            }`;

        const localTargetUrl = buildLocalSessionAssetsTargetUrl(
          req,
          fallbackProxyPath,
          queryParams
        );
        return fetch(localTargetUrl, {
          method: req.method,
          headers: buildSessionAssetProxyHeaders(req),
        });
      };

      let response = await requestSessionAssetFromMain(
        effectiveAgentId,
        requestedSessionId,
        requestedAssetSuffix
      );

      if (
        response.status === 404 &&
        !isLoopbackSessionAssetsScope &&
        expectsScopedSessionAssetPath
      ) {
        const assetScopedCandidates = resolvePersistedSessionAgentCandidates(
          requestedSessionId,
          resolvedAgentId
        );
        if (assetScopedCandidates.length > 1) {
          for (const candidate of assetScopedCandidates) {
            if (candidate === effectiveAgentId) {
              continue;
            }
            const retryResponse = await requestSessionAssetFromMain(
              candidate,
              requestedSessionId,
              requestedAssetSuffix
            );
            if (retryResponse.status !== 404) {
              response = retryResponse;
              requestedAgentId = candidate;
              break;
            }
          }
        }
      }

      if (!response.ok && response.status !== 304) {
        const errorBody = await response.text();
        return res.status(response.status).send(errorBody);
      }

      const remoteReq = req as RemoteAccessRequest;
      const encryptionKey = remoteReq.encryptionKey ?? null;
      const shouldReturnRawAsset = hasUrlSignature;

      if (shouldReturnRawAsset) {
        await streamRawUpstreamResponse(req, res, response);
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (encryptionKey && !shouldReturnRawAsset) {
        const remoteSessionService = container.resolve(RemoteSessionService);
        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        const cacheControl = response.headers.get('cache-control') || 'private, max-age=60';
        const filename = segments.length > 0 ? segments[segments.length - 1] : 'asset.bin';
        const envelope = remoteSessionService.encryptBinaryPayload(encryptionKey, buffer, {
          contentType,
          cacheControl,
          filename,
        });
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('X-Aglit-Encrypted', '1');
        ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
        return res.status(response.status).json(envelope);
      }

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      res.end(buffer);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy session asset request:', error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy session asset request',
      });
    }
  };
  // Register session-assets routes with proper middleware for each scope
  app.use(`${REMOTE_ACCESS_PREFIXES.public}/session-assets`, requireApiKey, sessionAssetsHandler);
  app.use(
    `${REMOTE_ACCESS_PREFIXES.public}/api/session-assets`,
    requireApiKey,
    sessionAssetsHandler
  );
  app.use(
    `${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/session-assets`,
    requireApiKey,
    sessionAssetsHandler
  );
  app.use(
    `${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/api/session-assets`,
    requireApiKey,
    sessionAssetsHandler
  );
  app.use(
    `${REMOTE_ACCESS_PREFIXES.user}/session-assets`,
    userChatSecurity,
    requireTwoFactorSession,
    sessionAssetsHandler
  );
  app.use(
    `${REMOTE_ACCESS_PREFIXES.user}/api/session-assets`,
    userChatSecurity,
    requireTwoFactorSession,
    sessionAssetsHandler
  );
  app.use(LOOPBACK_SESSION_ASSETS_PROXY_PREFIX, requireLoopbackHost, sessionAssetsHandler);

  // Proxy session live stream requests to the main server
  // Handler for proxying session-live-streams
  const sessionLiveStreamsHandler = async (req: any, res: any) => {
    try {
      const resolvedAgentId =
        typeof req.resolvedAgent?.agentId === 'string' ? req.resolvedAgent.agentId.trim() : '';
      if (!resolvedAgentId) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Agent ID could not be determined from subdomain',
        });
      }

      const rawPath = req.path || '';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const segments = normalizedPath.split('/').filter(Boolean);
      if (segments.length < 2) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session live stream request',
        });
      }

      let requestedAgentId = '';
      try {
        requestedAgentId = decodeURIComponent(segments[0] ?? '').trim();
      } catch {
        requestedAgentId = (segments[0] ?? '').trim();
      }
      let requestedSessionId = '';
      try {
        requestedSessionId = decodeURIComponent(segments[1] ?? '').trim();
      } catch {
        requestedSessionId = (segments[1] ?? '').trim();
      }
      if (!requestedAgentId || !requestedSessionId) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Agent ID and session ID are required for session live stream requests',
        });
      }

      const isPublicScope =
        typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_PREFIXES.public);
      const isWorkspaceScope =
        typeof req.baseUrl === 'string' &&
        req.baseUrl.startsWith(REMOTE_ACCESS_WORKSPACE_API_PREFIX);
      const requestedAgentSessionExists = doesSessionExistForAgent(
        requestedAgentId,
        requestedSessionId
      );
      // Published workspace sessions can store live-stream state under the concrete workspace
      // agent even when auth resolved through a reference-scoped package key.
      const effectiveAgentId =
        resolvedAgentId && requestedAgentId === resolvedAgentId
          ? resolvedAgentId
          : isPublicScope
            ? requestedAgentId
            : isWorkspaceScope
              ? requestedAgentSessionExists
                ? requestedAgentId
                : (resolvedAgentId ?? requestedAgentId)
              : '';
      if (!effectiveAgentId) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session live stream request',
        });
      }

      const proxyPath =
        effectiveAgentId && requestedAgentId !== effectiveAgentId
          ? normalizedPath.replace(/^\/[^/]+/, `/${encodeURIComponent(effectiveAgentId)}`)
          : normalizedPath;

      const queryParams = new URLSearchParams();
      Object.entries(req.query || {}).forEach(([key, value]) => {
        if (Array.isArray(value)) {
          value.forEach(entry => queryParams.append(key, String(entry)));
        } else if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      });

      const targetPath = `/session-live-streams${proxyPath}`;
      const targetUrl = `${getMainServerUrl()}${targetPath}${
        queryParams.size > 0 ? `?${queryParams.toString()}` : ''
      }`;

      const headers: Record<string, string> = {};
      const acceptHeader = req.headers['accept'];
      if (typeof acceptHeader === 'string') {
        headers.Accept = acceptHeader;
      }

      const response = await fetch(targetUrl, {
        method: req.method,
        headers,
      });

      const contentType = response.headers.get('content-type');
      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (response.status === 204 || req.method === 'HEAD') {
        res.end();
        return;
      }

      if (!response.body) {
        const buffer = await response.arrayBuffer();
        res.end(Buffer.from(buffer));
        return;
      }

      const reader = response.body.getReader();
      const remoteReq = req as RemoteAccessRequest;
      const encryptionKey = remoteReq.encryptionKey ?? null;

      if (contentType?.includes('text/event-stream')) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        if (encryptionKey) {
          res.setHeader('X-Aglit-Encrypted', '1');
          ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
        }

        if (encryptionKey) {
          await pipeEncryptedSseStream(reader, res, encryptionKey, 'session-live-streams');
        } else {
          const decoder = new TextDecoder();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(decoder.decode(value));
            }
          } catch (streamError) {
            console.error('Stream relay error (session-live-streams):', streamError);
          } finally {
            res.end();
          }
        }
        return;
      }

      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(decoder.decode(value));
        }
      } catch (streamError) {
        console.error('Stream relay error:', streamError);
      } finally {
        res.end();
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy session live stream request:', error);
      res.status(500).json({
        error: 'Proxy Error',
        message:
          error instanceof Error ? error.message : 'Failed to proxy session live stream request',
      });
    }
  };
  // Register session-live-streams routes with proper middleware for each scope
  // Explicit OPTIONS handler to ensure browser preflights succeed even if upstream/proxy behavior changes.
  // Some clients attach custom headers (signing / remote auth) which triggers preflight.
  // Note: Using {*splat} syntax for path-to-regexp v8+ compatibility (/* is no longer valid)
  app.options(
    `${REMOTE_ACCESS_PREFIXES.public}/session-live-streams{/*splat}`,
    (req: any, res: any) => {
      applyBrowserCorsHeaders(req, res);
      res.sendStatus(200);
    }
  );
  app.options(
    `${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/session-live-streams{/*splat}`,
    (req: any, res: any) => {
      applyBrowserCorsHeaders(req, res);
      res.sendStatus(200);
    }
  );
  app.options(
    `${REMOTE_ACCESS_PREFIXES.user}/session-live-streams{/*splat}`,
    (req: any, res: any) => {
      applyBrowserCorsHeaders(req, res);
      res.sendStatus(200);
    }
  );
  app.use(
    `${REMOTE_ACCESS_PREFIXES.public}/session-live-streams`,
    requireApiKey,
    sessionLiveStreamsHandler
  );
  app.use(
    `${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/session-live-streams`,
    requireApiKey,
    sessionLiveStreamsHandler
  );
  app.use(
    `${REMOTE_ACCESS_PREFIXES.user}/session-live-streams`,
    userChatSecurity,
    requireTwoFactorSession,
    sessionLiveStreamsHandler
  );

  // session-layout routes removed (no longer exposed)
  // live-stream-interactions routes now go through /chats/live-streams/* via the main chats proxy

  // Proxy /terminal/* endpoints for terminal SSE streams and interactions
  const terminalProxyHandler = async (req: any, res: any) => {
    try {
      const rawPath = req.path || '';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

      const isPublicScope =
        typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_PREFIXES.public);

      if (isPublicScope) {
        const requestedSessionId =
          typeof req.query?.sessionId === 'string' && req.query.sessionId.trim().length > 0
            ? req.query.sessionId.trim()
            : null;
        if (requestedSessionId) {
          const ownerToken = getSessionOwnerTokenFromRequest(req);
          if (!ownerToken) {
            return res.status(403).json({
              success: false,
              error: 'session_owner_required',
              message: 'Session owner token is required for this request',
            });
          }

          const requestedAgentId =
            typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
              ? req.query.agentId.trim()
              : typeof req.resolvedAgent?.agentId === 'string' &&
                  req.resolvedAgent.agentId.trim().length > 0
                ? req.resolvedAgent.agentId.trim()
                : '';

          if (!requestedAgentId) {
            return res.status(400).json({
              success: false,
              error: 'agent_required',
              message: 'Agent ID is required for public terminal session requests',
            });
          }

          const isValid = getRemoteAccessService().validatePublicChatSessionOwner(
            requestedAgentId,
            requestedSessionId,
            ownerToken
          );
          if (!isValid) {
            return res.status(403).json({
              success: false,
              error: 'session_owner_invalid',
              message: 'Session owner token is invalid or expired',
            });
          }
        }
      }

      const queryParams = new URLSearchParams();
      Object.entries(req.query || {}).forEach(([key, value]) => {
        if (Array.isArray(value)) {
          value.forEach(entry => queryParams.append(key, String(entry)));
        } else if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      });

      const targetPath = `/terminal${normalizedPath}`;
      const targetUrl = `${getMainServerUrl()}${targetPath}${
        queryParams.size > 0 ? `?${queryParams.toString()}` : ''
      }`;

      const headers: Record<string, string> = {};
      const acceptHeader = req.headers['accept'];
      if (typeof acceptHeader === 'string') {
        headers.Accept = acceptHeader;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        headers['Content-Type'] = 'application/json';
      }

      let body: string | undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        body = JSON.stringify(req.body ?? {});
      }

      const response = await fetch(targetUrl, {
        method: req.method,
        headers,
        body,
      });

      const contentType = response.headers.get('content-type');
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      res.status(response.status);

      // Handle SSE streams for terminal output
      if (contentType?.includes('text/event-stream')) {
        const remoteReq = req as RemoteAccessRequest;
        const encryptionKey = remoteReq.encryptionKey ?? null;
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        if (encryptionKey) {
          res.setHeader('X-Aglit-Encrypted', '1');
          ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
        }

        const reader = response.body?.getReader();
        if (!reader) {
          res.end();
          return;
        }

        if (encryptionKey) {
          await pipeEncryptedSseStream(reader, res, encryptionKey, 'terminal-stream');
        } else {
          const decoder = new TextDecoder();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(decoder.decode(value));
            }
          } catch (streamError) {
            console.error('Stream relay error (terminal):', streamError);
          } finally {
            res.end();
          }
        }
        return;
      }

      if (response.status === 204 || req.method === 'HEAD') {
        res.end();
        return;
      }

      if (contentType?.includes('application/json')) {
        const data = await response.json();
        res.json(data);
      } else {
        const text = await response.text();
        res.send(text);
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy terminal request:', error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy terminal request',
      });
    }
  };
  // Register terminal routes with proper middleware for each scope
  app.use(`${REMOTE_ACCESS_PREFIXES.public}/terminal`, requireApiKey, terminalProxyHandler);
  app.use(`${REMOTE_ACCESS_PREFIXES.public}/api/terminal`, requireApiKey, terminalProxyHandler);
  app.use(`${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/terminal`, requireApiKey, terminalProxyHandler);
  app.use(
    `${REMOTE_ACCESS_WORKSPACE_API_PREFIX}/api/terminal`,
    requireApiKey,
    terminalProxyHandler
  );
  app.use(
    `${REMOTE_ACCESS_PREFIXES.user}/terminal`,
    userChatSecurity,
    requireTwoFactorSession,
    terminalProxyHandler
  );
  app.use(
    `${REMOTE_ACCESS_PREFIXES.user}/api/terminal`,
    userChatSecurity,
    requireTwoFactorSession,
    terminalProxyHandler
  );

  // Proxy /chats/* provider stream endpoints (agent ID derived from subdomain)
  // Requires API key authentication
  withRuntimeApiPrefixes(prefix => {
    if (prefix === REMOTE_ACCESS_WORKSPACE_API_PREFIX) {
      // Workspace mode uses the dedicated workspace API router; do not mount
      // legacy invocation proxies under /remote-access/workspaces/api.
      return;
    }

    const handleProviderInvocationProxy = async (req: any, res: any) => {
      if (isReferenceScopedRemoteAccess(req)) {
        return rejectReferenceScopedAccess(res, 'provider invocation routes');
      }
      const agentId = req.resolvedAgent?.agentId;

      if (!agentId) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Agent ID could not be determined from subdomain',
        });
      }

      const path = req.path || '/';
      let normalizedPath = path.startsWith('/') ? path : `/${path}`;

      // Canonical main-server route shape: /chats/stream?agentId=...
      let streamAgentId = agentId;
      const legacyAgentRouteMatch = normalizedPath.match(/^\/([^/]+)\/stream$/);
      if (normalizedPath === '/stream' || normalizedPath === '/current/stream') {
        normalizedPath = '/stream';
      } else if (legacyAgentRouteMatch) {
        const legacyAgentId = decodeURIComponent(legacyAgentRouteMatch[1] || '').trim();
        if (legacyAgentId) {
          streamAgentId = legacyAgentId;
        }
        normalizedPath = '/stream';
      }

      const fullPath = `/chats${normalizedPath}`;

      try {
        const url = `${getMainServerUrl()}${fullPath}`;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
          ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
        };

        const acceptHeader = req.headers['accept'];
        if (typeof acceptHeader === 'string' && acceptHeader.trim()) {
          headers.Accept = acceptHeader;
        }

        const queryParams = new URLSearchParams();
        for (const [key, value] of Object.entries(req.query || {})) {
          if (Array.isArray(value)) {
            value.forEach(entry => queryParams.append(key, String(entry)));
          } else if (value !== undefined && value !== null) {
            queryParams.append(key, String(value));
          }
        }
        if (!queryParams.has('agentId') && streamAgentId) {
          queryParams.set('agentId', streamAgentId);
        }

        const fetchStream = async () => {
          try {
            const response = await fetch(
              `${url}${queryParams.size > 0 ? `?${queryParams.toString()}` : ''}`,
              {
                method: req.method,
                headers,
                body:
                  req.method !== 'GET' && req.method !== 'HEAD'
                    ? JSON.stringify(req.body)
                    : undefined,
              }
            );

            const contentType = response.headers.get('content-type');
            response.headers.forEach((value, key) => {
              res.setHeader(key, value);
            });

            res.status(response.status);

            if (contentType?.includes('text/event-stream')) {
              const remoteReq = req as RemoteAccessRequest;
              const encryptionKey = remoteReq.encryptionKey ?? null;
              res.setHeader('Content-Type', 'text/event-stream');
              res.setHeader('Cache-Control', 'no-cache');
              res.setHeader('Connection', 'keep-alive');
              if (encryptionKey) {
                res.setHeader('X-Aglit-Encrypted', '1');
                ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
              }

              const reader = response.body?.getReader();
              if (!reader) {
                res.end();
                return;
              }

              if (encryptionKey) {
                await pipeEncryptedSseStream(reader, res, encryptionKey, 'chat-events');
              } else {
                const decoder = new TextDecoder();
                try {
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) {
                      break;
                    }
                    if (value) {
                      res.write(decoder.decode(value));
                    }
                  }
                } catch (streamError) {
                  console.error('Stream error (chats):', streamError);
                  throw streamError;
                } finally {
                  res.end();
                }
              }
              return;
            }

            if (contentType?.includes('application/json')) {
              const data = await response.json();
              res.json(data);
              return;
            }

            if (contentType?.startsWith('text/')) {
              const text = await response.text();
              res.send(text);
              return;
            }

            const buffer = await response.arrayBuffer();
            res.end(Buffer.from(buffer));
          } catch (error) {
            if (!res.writableEnded) {
              console.error(`Stream error (chats):`, error);
              res.status(502).json({ error: 'Proxy Error', message: 'Stream terminated' });
            }
          }
        };

        await fetchStream();
      } catch (error) {
        console.error(`❌ [RemoteAccess] Proxy error for ${fullPath}:`, error);
        res.status(500).json({
          error: 'Proxy Error',
          message: error instanceof Error ? error.message : 'Failed to proxy request',
        });
      }
    };

    // Public chat uses requireApiKey, user chat uses userChatSecurity + 2FA
    const isPublicPrefix = prefix === REMOTE_ACCESS_PREFIXES.public;
    const middlewares: any[] = isPublicPrefix
      ? [requireApiKey]
      : [userChatSecurity, requireTwoFactorSession];
    app.use(`${prefix}/chats`, ...middlewares, handleProviderInvocationProxy);
  });

  const shouldBypassSessionProxy = (path: string): boolean =>
    path === '/auth' || path.startsWith('/auth/') || path.endsWith('/history');

  const proxySessionRequest = async (req: any, res: any) => {
    if (isReferenceScopedRemoteAccess(req)) {
      return rejectReferenceScopedAccess(res, 'chat sessions');
    }
    const agentId =
      req.resolvedAgent?.agentId ||
      (typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
        ? req.query.agentId.trim()
        : null);

    if (!agentId) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Agent ID could not be determined from subdomain',
      });
      return;
    }

    const rawPath = req.path || '/';
    const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

    // POST /chats/init (or legacy /init) is scoped under the agent router.
    // All other chat endpoints live under the chats router and expect an agentId query.
    let targetPath: string;
    if (req.method === 'POST' && (normalizedPath === '/init' || normalizedPath === '/chats/init')) {
      targetPath = `/agents/${agentId}/sessions/init`;
    } else {
      targetPath = `/chats${normalizedPath}`;
    }

    const queryParams = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query || {})) {
      if (Array.isArray(value)) {
        value.forEach(v => queryParams.append(key, String(v)));
      } else if (value !== undefined && value !== null) {
        queryParams.append(key, String(value));
      }
    }

    if (!queryParams.has('agentId') && targetPath.startsWith('/chats')) {
      queryParams.append('agentId', agentId);
    }

    const queryString = queryParams.toString();
    const fullPath = `${targetPath}${queryString ? `?${queryString}` : ''}`;

    const contentTypeHeader = req.headers['content-type'];
    const contentTypeValue = Array.isArray(contentTypeHeader)
      ? contentTypeHeader[0]
      : typeof contentTypeHeader === 'string'
        ? contentTypeHeader
        : 'application/json';

    const isMultipart =
      typeof contentTypeValue === 'string' &&
      contentTypeValue.toLowerCase().includes('multipart/form-data');
    const isBinaryStream =
      isMultipart ||
      (typeof contentTypeValue === 'string' &&
        (contentTypeValue.toLowerCase().includes('application/octet-stream') ||
          contentTypeValue.toLowerCase().includes('audio/') ||
          contentTypeValue.toLowerCase().includes('video/')));

    const url = `${getMainServerUrl()}${fullPath}`;
    const forwardHeaders: Record<string, string> = {
      ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
      ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
    };
    if (typeof contentTypeValue === 'string' && contentTypeValue.trim()) {
      forwardHeaders['Content-Type'] = contentTypeValue;
    }
    const contentLengthHeader = req.headers['content-length'];
    if (
      contentLengthHeader &&
      !isBinaryStream &&
      typeof contentLengthHeader === 'string' &&
      contentLengthHeader.trim()
    ) {
      forwardHeaders['Content-Length'] = contentLengthHeader;
    }

    let requestBody: any = undefined;
    let requiresDuplex = false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (isBinaryStream) {
        requestBody = req;
        requiresDuplex = true;
      } else if (
        typeof contentTypeValue === 'string' &&
        contentTypeValue.toLowerCase().includes('application/x-www-form-urlencoded')
      ) {
        if (typeof req.body === 'string') {
          requestBody = req.body;
        } else if (req.body && typeof req.body === 'object') {
          const params = new URLSearchParams();
          Object.entries(req.body).forEach(([key, value]) => {
            if (Array.isArray(value)) {
              value.forEach(entry => params.append(key, String(entry)));
            } else if (value !== undefined && value !== null) {
              params.append(key, String(value));
            }
          });
          requestBody = params.toString();
        } else {
          requestBody = '';
        }
      } else if (
        typeof contentTypeValue === 'string' &&
        contentTypeValue.toLowerCase().includes('application/json')
      ) {
        requestBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
      } else {
        requestBody = req;
        requiresDuplex = true;
      }
    }

    const fetchOptions: RequestInit & { duplex?: 'half' } = {
      method: req.method,
      headers: forwardHeaders,
    };

    if (requestBody !== undefined) {
      fetchOptions.body = requestBody;
      if (requiresDuplex) {
        fetchOptions.duplex = 'half';
      }
    }

    const response = await fetch(url, fetchOptions);

    const contentType = response.headers.get('content-type');
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    res.status(response.status);

    if (contentType?.includes('text/event-stream')) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      const remoteReq = req as RemoteAccessRequest;
      const encryptionKey = remoteReq.encryptionKey ?? null;
      if (encryptionKey) {
        res.setHeader('X-Aglit-Encrypted', '1');
        ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
      }

      const reader = response.body?.getReader();
      if (!reader) {
        res.end();
        return;
      }

      if (encryptionKey) {
        await pipeEncryptedSseStream(reader, res, encryptionKey, 'provider-stream');
      } else {
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            if (value) {
              res.write(decoder.decode(value));
            }
          }
        } catch (streamError) {
          console.error('Stream aborted:', streamError);
        } finally {
          res.end();
        }
      }
      return;
    }

    if (contentType?.includes('application/json')) {
      const data = await response.json();
      res.json(data);
      return;
    }

    if (contentType?.startsWith('text/')) {
      const text = await response.text();
      res.send(text);
      return;
    }

    const buffer = await response.arrayBuffer();
    res.end(Buffer.from(buffer));
  };

  // Proxy /chats/* endpoints (agent ID derived from subdomain)
  // Public chat uses requireApiKey, user chat uses userChatSecurity + 2FA
  withRuntimeApiPrefixes(prefix => {
    if (prefix === REMOTE_ACCESS_WORKSPACE_API_PREFIX) {
      // Workspace mode uses the dedicated workspace API router; do not mount
      // legacy session proxy routes under /remote-access/workspaces/api.
      return;
    }

    const isPublicPrefix = prefix === REMOTE_ACCESS_PREFIXES.public;
    app.use(`${prefix}/chats`, (req: any, res: any, next: NextFunction) => {
      const rawPath = req.path || '/';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

      if (shouldBypassSessionProxy(normalizedPath)) {
        return next();
      }

      // Apply middleware chain: public uses API key, user uses OAuth + 2FA
      const runProxy = () => {
        proxySessionRequest(req, res).catch(error => {
          console.error(
            `❌ [RemoteAccess] Proxy error for session request (${req.method} ${req.originalUrl}):`,
            error
          );
          if (!res.headersSent) {
            res.status(500).json({
              error: 'Proxy Error',
              message: error instanceof Error ? error.message : 'Failed to proxy request',
            });
          }
        });
      };

      if (isPublicPrefix) {
        requireApiKey(req, res, runProxy);
      } else {
        userChatSecurity(req, res, () => {
          requireTwoFactorSession(req, res, runProxy);
        });
      }
    });
  });

  const handleToolApproval = async (
    req: any,
    res: any,
    action: 'approve' | 'reject' | 'approve_all'
  ) => {
    const { toolExecutionId } = req.params;
    if (action !== 'approve_all' && !toolExecutionId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Tool execution ID is required',
      });
    }

    const targetSessionId =
      typeof req.body?.targetSessionId === 'string' && req.body.targetSessionId.trim().length > 0
        ? req.body.targetSessionId.trim()
        : typeof req.body?.sessionId === 'string' && req.body.sessionId.trim().length > 0
          ? req.body.sessionId.trim()
          : undefined;

    try {
      const pausedToolService = container.resolve(PausedToolService);
      const agentManagementService = container.resolve(AgentManagementService);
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
        const MAX_APPROVE_ALL_PASSES = 6;

        for (let pass = 0; pass < MAX_APPROVE_ALL_PASSES; pass += 1) {
          const pendingBatch = pausedToolService
            .listPendingApprovalsForSession(targetSessionId)
            .filter(entry => entry.status === 'pending' && !attemptedApprovalIds.has(entry.id));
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

        const remainingPendingCount =
          pausedToolService.listPendingApprovalsForSession(targetSessionId).length;
        return res.status(200).json({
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

      let pendingEntry = pausedToolService.getPendingApproval(String(toolExecutionId)) ?? null;
      if (!pendingEntry) {
        pendingEntry =
          (await pausedToolService.rehydratePendingApproval(String(toolExecutionId), {
            ...(targetSessionId ? { sessionId: targetSessionId } : {}),
          })) ?? null;
      }

      if (!pendingEntry) {
        return res.status(200).json({
          success: true,
          result: {
            action,
            success: true,
            alreadyResolved: true,
            toolExecutionId: String(toolExecutionId),
            message: `Tool execution ID "${toolExecutionId}" is already resolved; no pending approval remains.`,
          },
        });
      }

      if (action === 'approve') {
        await agentManagementService.approvePendingTool(
          pendingEntry.agentId,
          pendingEntry.id,
          buildFallbackToolInfo(pendingEntry),
          typeof req.body?.manualActionId === 'string' && req.body.manualActionId.trim().length > 0
            ? req.body.manualActionId.trim()
            : undefined
        );
        return res.status(200).json({
          success: true,
          result: {
            action: 'approve',
            success: true,
            toolExecutionId: pendingEntry.id,
            toolName: pendingEntry.presentation.displayName || pendingEntry.toolName,
            message: `Approved tool: ${pendingEntry.presentation.displayName || pendingEntry.toolName}`,
          },
        });
      }

      await agentManagementService.rejectPendingTool(
        pendingEntry.agentId,
        pendingEntry.id,
        typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        {
          fallbackToolInfo: buildFallbackToolInfo(pendingEntry),
        }
      );
      return res.status(200).json({
        success: true,
        result: {
          action: 'reject',
          success: true,
          toolExecutionId: pendingEntry.id,
          toolName: pendingEntry.presentation.displayName || pendingEntry.toolName,
          ...(typeof req.body?.reason === 'string' ? { reason: req.body.reason } : {}),
        },
      });
    } catch (error) {
      console.error(`❌ [RemoteAccess] Tool ${action} error:`, error);
      res.status(500).json({
        error: 'Tool Execution Error',
        message: error instanceof Error ? error.message : `Failed to ${action} tool`,
      });
    }
  };

  // Tool approval routes - public chat uses requireApiKey, user chat uses userChatSecurity + 2FA
  withRuntimeApiPrefixes(prefix => {
    const isPublicPrefix =
      prefix === REMOTE_ACCESS_PREFIXES.public || prefix === REMOTE_ACCESS_WORKSPACE_API_PREFIX;
    const middlewares: any[] = isPublicPrefix
      ? [requireApiKey]
      : [userChatSecurity, requireTwoFactorSession];
    app.post(
      `${prefix}/tools/approval/:toolExecutionId/approve`,
      ...middlewares,
      async (req: any, res: any) => {
        await handleToolApproval(req, res, 'approve');
      }
    );
  });

  withRuntimeApiPrefixes(prefix => {
    const isPublicPrefix =
      prefix === REMOTE_ACCESS_PREFIXES.public || prefix === REMOTE_ACCESS_WORKSPACE_API_PREFIX;
    const middlewares: any[] = isPublicPrefix
      ? [requireApiKey]
      : [userChatSecurity, requireTwoFactorSession];
    app.post(
      `${prefix}/tools/approval/:toolExecutionId/reject`,
      ...middlewares,
      async (req: any, res: any) => {
        await handleToolApproval(req, res, 'reject');
      }
    );
  });

  withRuntimeApiPrefixes(prefix => {
    const isPublicPrefix =
      prefix === REMOTE_ACCESS_PREFIXES.public || prefix === REMOTE_ACCESS_WORKSPACE_API_PREFIX;
    const middlewares: any[] = isPublicPrefix
      ? [requireApiKey]
      : [userChatSecurity, requireTwoFactorSession];
    app.post(`${prefix}/tools/approval/approve-all`, ...middlewares, async (req: any, res: any) => {
      await handleToolApproval(req, res, 'approve_all');
    });
  });

  // Proxy tool execution for live stream interact mode (file editing, terminal typing, etc.)
  //
  // Auth differs by access type:
  // - Public chat: requireApiKey middleware (API key or public access)
  // - User chat: userChatSecurity middleware (OAuth/remote session token)
  //
  // Route pattern:
  // - /agents/:agentId/tools/execute - explicit agent ID (validated against subdomain)

  // NOTE: /agents/:agentId/tools/execute is now handled by the dedicated routers:
  // - User: remote-access-user-chat-router.ts (POST /agents/:agentId/tools/execute)
  // - Public: remote-access-public-chat-router.ts (POST /tools/execute - no agentId)

  // Proxy agent-mode (auto-approve) toggle to main server
  registerChatRoute('patch', '/chats/:sessionId/agent-mode', async (req: any, res: any) => {
    const { sessionId } = req.params;
    const agentId = req.query?.agentId || req.body?.agentId;

    if (!sessionId || !agentId) {
      return res.status(400).json({
        success: false,
        error: 'sessionId and agentId are required',
      });
    }

    const targetPath = `/chats/${encodeURIComponent(sessionId as string)}/agent-mode?agentId=${encodeURIComponent(agentId as string)}`;

    try {
      const url = `${getMainServerUrl()}${targetPath}`;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
      };

      const response = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(req.body ?? {}),
      });

      const data = await response.json();
      res.status(response.status).json(data);
    } catch (error) {
      console.error('❌ [RemoteAccess] Agent-mode proxy error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update autopilot',
      });
    }
  });

  // Proxy session hydration endpoint with agent context
  // Public chat uses requireApiKey, user chat uses userChatSecurity + 2FA
  withRuntimeApiPrefixes(prefix => {
    const isPublicPrefix =
      prefix === REMOTE_ACCESS_PREFIXES.public || prefix === REMOTE_ACCESS_WORKSPACE_API_PREFIX;
    const middlewares: any[] = isPublicPrefix
      ? [requireApiKey]
      : [userChatSecurity, requireTwoFactorSession];
    app.get(`${prefix}/remote-session/:sessionId`, ...middlewares, async (req: any, res: any) => {
      const agentId = req.resolvedAgent?.agentId;
      const { sessionId } = req.params;

      if (!agentId || !sessionId) {
        return res.status(400).json({
          success: false,
          error: 'agentId and sessionId are required',
        });
      }

      const targetPath = `/chats/${encodeURIComponent(sessionId as string)}?agentId=${encodeURIComponent(
        agentId
      )}`;

      try {
        const url = `${getMainServerUrl()}${targetPath}`;
        const headers: Record<string, string> = {
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
          ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
          Accept: 'application/json',
        };

        const response = await fetch(url, {
          method: 'GET',
          headers,
        });

        const contentType = response.headers.get('content-type');
        response.headers.forEach((value, key) => {
          res.setHeader(key, value);
        });

        res.status(response.status);

        if (contentType?.includes('application/json')) {
          const data = await response.json();
          res.json(data);
        } else {
          const text = await response.text();
          res.send(text);
        }
      } catch (error) {
        console.error('❌ [RemoteAccess] Session hydration proxy error:', error);
        res.status(500).json({
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to proxy session hydration request',
        });
      }
    });
  });

  // Mount the MCP router at the root
  const mcpRouter = createRemoteAccessMcpRouter();
  app.use('/', mcpRouter);

  // Add robots.txt endpoint for subdomain privacy
  app.get('/robots.txt', (req: any, res: any) => {
    const host = req.get('Host') || '';
    const hostWithoutPort = host.split(':')[0];

    // Only allow indexing on aglit.ai domain, block all others (including tunnels)
    if (!hostWithoutPort.endsWith('.aglit.ai') && hostWithoutPort !== 'aglit.ai') {
      res.type('text/plain');
      res.send('User-agent: *\nDisallow: /');
    } else {
      res.type('text/plain');
      res.send('User-agent: *\nAllow: /');
    }
  });

  // Health check endpoint
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      server: 'remote-access',
      timestamp: new Date().toISOString(),
    });
  });

  // Public pages - proxy to Vite dev server in dev mode, serve static in production
  if (isDev) {
    // In development, proxy to Vite dev server for HMR
    app.get('/public-agents', async (_req, res) => {
      try {
        const viteUrl = `http://localhost:${VITE_DEV_PORT}/public-agents`;
        const response = await fetch(viteUrl);
        const html = await response.text();
        res.setHeader('Content-Type', 'text/html');
        res.send(html);
      } catch (error) {
        console.error('❌ [RemoteAccess] Failed to proxy to Vite dev server:', error);
        res
          .status(500)
          .send(
            'Failed to load page from dev server. Is Vite running on port ' + VITE_DEV_PORT + '?'
          );
      }
    });

    app.get('/public-chats', async (_req, res) => {
      try {
        const viteUrl = `http://localhost:${VITE_DEV_PORT}/public-chats`;
        const response = await fetch(viteUrl);
        const html = await response.text();
        res.setHeader('Content-Type', 'text/html');
        res.send(html);
      } catch (error) {
        console.error('❌ [RemoteAccess] Failed to proxy to Vite dev server:', error);
        res
          .status(500)
          .send(
            'Failed to load page from dev server. Is Vite running on port ' + VITE_DEV_PORT + '?'
          );
      }
    });
  } else {
    // In production, serve from dist
    app.get('/public-agents', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Application bundle not found');
      }
    });

    app.get('/public-chats', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Application bundle not found');
      }
    });
  }

  app.use(
    '/',
    express.static(distDir, {
      maxAge: '1h',
      setHeaders: (res: any) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET');
        res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
      },
      index: false,
    })
  );

  const sendDesktopAppIndex = (res: any, options?: { injectApiBaseUrl?: string | null }): void => {
    const indexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      res.status(404).send('Application bundle not found');
      return;
    }
    if (!options?.injectApiBaseUrl) {
      res.sendFile(indexPath);
      return;
    }

    let html = fs.readFileSync(indexPath, 'utf8');
    const injectedScript = `<script>window.__API_BASE_URL__=${JSON.stringify(options.injectApiBaseUrl)};</script>`;
    if (html.includes('</head>')) {
      html = html.replace('</head>', `${injectedScript}</head>`);
    } else {
      html = `${injectedScript}${html}`;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  };

  app.get(['/host-remote-desktop', '/e2e/webrtc-live-stream'], (req, res) => {
    const queryApiKey =
      typeof req?.query?.apiKey === 'string'
        ? req.query.apiKey.trim()
        : Array.isArray(req?.query?.apiKey) && typeof req.query.apiKey[0] === 'string'
          ? req.query.apiKey[0].trim()
          : '';
    if (queryApiKey) {
      rememberLoopbackHostRemoteContext(req, queryApiKey);
    }
    const fallbackHost = `127.0.0.1:${parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10)}`;
    const origin = `${req.protocol}://${req.get('host') ?? fallbackHost}`;
    sendDesktopAppIndex(res, { injectApiBaseUrl: origin });
  });

  // Validate that all registered routes are documented in the OpenAPI schema
  // This fails at startup if there are undocumented routes
  try {
    validateRuntimeApiRoutes(userRuntimeApiRouter, 'user');
    validateRuntimeApiRoutes(publicRuntimeApiRouter, 'public');
    validateRuntimeApiRoutes(workspaceRuntimeApiRouter, 'workspace', {
      onlyPathPrefixes: workspaceRoutePrefixes,
    });
    validateRuntimeApiRoutes(workspaceRuntimeApiRouter, 'public', {
      skipPathPrefixes: workspaceRoutePrefixes,
    });
  } catch (error) {
    // In production, fail hard. In development, log a warning.
    const isDev = process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';
    if (isDev) {
      console.warn('⚠️ [RemoteAccess] Route validation warning (dev mode):');
      console.warn(error instanceof Error ? error.message : error);
    } else {
      throw error;
    }
  }

  // 404 handler for unknown routes
  app.use((req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: 'This endpoint is not available on the remote access server',
      path: req.path,
    });
  });

  return app;
}

/**
 * Start the remote access server
 * The Cloudflare tunnel points directly to this server.
 */
export async function startRemoteAccessServer(config: RemoteAccessServerConfig = {}): Promise<any> {
  const port = config.port || parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  // Keep startup permissions minimal by defaulting to loopback.
  // Override with REMOTE_ACCESS_HOST=0.0.0.0 only when LAN binding is explicitly required.
  const host = config.host || process.env.REMOTE_ACCESS_HOST || '127.0.0.1';

  let remoteAccessSvc: RemoteAccessService | null = null;
  let sessionsService: ChatHistoryService | null = null;
  try {
    remoteAccessSvc = container.resolve<RemoteAccessService>('RemoteAccessService');
  } catch {
    remoteAccessSvc = null;
  }
  try {
    sessionsService = container.resolve(ChatHistoryService);
  } catch {
    sessionsService = null;
  }
  setChatHistoryServiceInstance(sessionsService);

  remoteAccessSvc?.markRemoteGatewayReady('initializing');

  const app = createRemoteAccessServer(config);

  return new Promise<any>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      // Disable timeouts for SSE connections
      // Node.js default headersTimeout is 60 seconds, which kills SSE streams
      server.timeout = 0; // Disable request timeout
      server.headersTimeout = 0; // Disable headers timeout
      server.keepAliveTimeout = 0; // Disable keep-alive timeout

      // Set up WebSocket server for voice streaming
      const wss = new WebSocketServer({ noServer: true });
      voiceWebSocketService.initialize(wss);

      // Handle WebSocket upgrade requests
      server.on('upgrade', async (request, socket, head) => {
        const url = new URL(request.url || '', `http://${request.headers.host}`);
        const pathname = url.pathname;

        // Voice WebSocket endpoint
        if (
          pathname === '/voice/ws' ||
          pathname.startsWith('/remote-access/user/api/voice/ws') ||
          pathname.startsWith('/remote-access/public/api/voice/ws') ||
          pathname.startsWith('/remote-access/workspaces/api/voice/ws')
        ) {
          // For remote access paths, validate the remote session token
          const isRemotePath = pathname.startsWith('/remote-access/');
          if (isRemotePath) {
            // Check header first (from worker proxy), then query params (direct connection in local dev)
            const remoteSessionToken =
              (request.headers['x-aglit-remote-session'] as string | undefined)?.trim() ||
              url.searchParams.get('remoteSession')?.trim() ||
              '';
            const signature = url.searchParams.get('_sig')?.trim();
            const nonce = url.searchParams.get('_nonce')?.trim();
            const timestamp = url.searchParams.get('_ts')?.trim();
            const hasSignature = Boolean(signature && nonce && timestamp);
            const e2eEnabled = url.searchParams.get('e2e') === '1';

            // Validate the session token (or fall back to device fingerprint + URL signature)
            try {
              const remoteSessionService = container.resolve(RemoteSessionService);
              // Get user email from headers (forwarded by worker) or query param (local dev WebSocket)
              const userEmail =
                (request.headers['x-aglit-user-email'] as string | undefined)?.trim() ||
                url.searchParams.get('userEmail')?.trim() ||
                'websocket-session@local.invalid';
              const clientInstanceId =
                (request.headers['x-aglit-client-instance'] as string | undefined)?.trim() ||
                url.searchParams.get('clientInstanceId')?.trim() ||
                undefined;
              const userAgent = (request.headers['user-agent'] as string | undefined)?.trim();

              let session: RemoteClientSession | null = null;
              let tokenReason: string | undefined;

              if (remoteSessionToken) {
                const tokenResult = await remoteSessionService.validateSessionToken({
                  sessionToken: remoteSessionToken,
                  userEmail,
                });
                session = tokenResult.session;
                tokenReason = tokenResult.reason;
              }

              if (!session) {
                if (hasSignature && signature && nonce && timestamp) {
                  const deviceResult = await remoteSessionService.findActiveSessionForDevice({
                    userEmail,
                    userAgent,
                    clientInstanceId,
                    ipAddress: request.socket?.remoteAddress,
                  });

                  if (deviceResult.session) {
                    const verification = await remoteSessionService.verifyUrlSignature(
                      deviceResult.session.sessionId,
                      pathname,
                      nonce,
                      timestamp,
                      signature
                    );
                    if (verification.valid) {
                      session = deviceResult.session;
                    } else {
                      console.warn(
                        `🚫 [VoiceWS] Invalid device signature for ${pathname} (${verification.reason})`
                      );
                    }
                  }
                }
              }

              if (!session) {
                const reason = tokenReason ?? 'missing_session';
                console.warn(
                  `🚫 [VoiceWS] Rejecting WebSocket: invalid remote session (${reason}) for ${pathname}`
                );
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
              }

              console.log(`🎤 [VoiceWS] Remote session auth`, {
                userEmail,
                hasToken: Boolean(remoteSessionToken),
                hasSignature,
                clientInstanceId: clientInstanceId ? clientInstanceId.slice(0, 8) : null,
                sessionId: session.sessionId.slice(0, 8),
                e2eEnabled,
              });

              // Check if E2E encryption is requested
              if (e2eEnabled && session.sessionId) {
                try {
                  const { key } = await remoteSessionService.getEncryptionContext(
                    session.sessionId
                  );
                  // Attach the encryption key to the request for the voice service to use
                  (request as any).__e2eEncryptionKey = key;
                  console.log(
                    `🔐 [VoiceWS] Attached encryption key for session ${session.sessionId.slice(0, 8)}`
                  );
                } catch {
                  // Continue without E2E - the voice service will handle missing key
                  console.warn(
                    `⚠️ [VoiceWS] Failed to derive encryption key for session ${session.sessionId.slice(0, 8)}`
                  );
                }
              }
            } catch (error) {
              console.error(`❌ [VoiceWS] Session validation error:`, error);
              socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
              socket.destroy();
              return;
            }
          }

          wss.handleUpgrade(request, socket, head, ws => {
            wss.emit('connection', ws, request);
          });
        } else {
          // Not a recognized WebSocket endpoint
          socket.destroy();
        }
      });

      remoteAccessSvc?.markRemoteGatewayReady('ready');
      resolve(server);
    });

    server.on('error', error => {
      console.error(`❌ Remote Access Server failed to start:`, error);
      reject(error);
    });
  });
}
