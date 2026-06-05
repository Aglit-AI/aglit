import type { Server } from 'http';
import cookieParser from 'cookie-parser';
import express, { Application, NextFunction, Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE } from '@aglit-ai/types';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  remoteAccessSecurity,
} from './middleware/remote-api-access-security-middleware';
import { createSubdomainResolver } from './middleware/subdomain-resolver-middleware';
import { createRemoteAccessRouter } from './routers/remote-access-router';
import { AgentManagementService } from './services/agent/agent-management-service';
import { FileStorageManager } from './services/core/file-storage-manager';
import { resolveDesktopDistDir } from './utils/dist-path-resolver';
import { runWithSessionId } from './utils/logging-context';

/**
 * Ensure core DI dependencies are registered before creating routers.
 * This is needed when the remote chat server starts before the main Electron
 * app has fully initialized all DI registrations.
 */
function ensureCoreDependencies(): void {
  // Register StorageManager if not already registered
  if (!container.isRegistered('StorageManager')) {
    const storageManager = new FileStorageManager();
    container.registerInstance('StorageManager', storageManager);
    container.registerInstance('StorageInterface', storageManager);
    container.registerInstance('FileStorageManager', storageManager);
  }
}

export interface RemoteChatServerConfig {
  port?: number;
  host?: string;
}

export interface RemoteChatServerHandle {
  server: Server;
  port: number;
  host: string;
  app: Application;
  setApp: (app: Application) => void;
  close: () => Promise<void>;
}

type RemoteChatServerState = {
  handle: RemoteChatServerHandle | null;
  promise: Promise<RemoteChatServerHandle> | null;
};

const REMOTE_CHAT_SERVER_STATE_KEY = '__AGLIT_REMOTE_CHAT_SERVER_STATE__';

const getRemoteChatServerState = (): RemoteChatServerState => {
  const globalWithState = globalThis as typeof globalThis & {
    __AGLIT_REMOTE_CHAT_SERVER_STATE__?: RemoteChatServerState;
  };
  if (!globalWithState.__AGLIT_REMOTE_CHAT_SERVER_STATE__) {
    globalWithState.__AGLIT_REMOTE_CHAT_SERVER_STATE__ = { handle: null, promise: null };
  }
  return globalWithState.__AGLIT_REMOTE_CHAT_SERVER_STATE__;
};

const resolveRemoteChatPort = (config: RemoteChatServerConfig): number =>
  config.port || parseInt(process.env.REMOTE_CHAT_PORT || '49119', 10);

const resolveRemoteChatHost = (config: RemoteChatServerConfig): string =>
  config.host || process.env.SERVER_HOST || '127.0.0.1';

const attachRemoteChatApp = (server: Server, app: Application): void => {
  server.removeAllListeners('request');
  server.on('request', app);
};

const sanitizeAgentForRemote = (agent: any, fallbackId: string) => {
  const base = agent ?? {};
  const resolveText = (input: unknown): string | null => {
    if (typeof input !== 'string') {
      return null;
    }
    const trimmed = input.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const exampleSource = Array.isArray(base.examplePhrases)
    ? base.examplePhrases
    : Array.isArray(base.example_phrases)
      ? base.example_phrases
      : [];

  const examplePhrases = exampleSource
    .map((entry: any) => {
      if (!entry) {
        return null;
      }
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        return trimmed ? { phrase: trimmed } : null;
      }
      if (typeof entry === 'object' && typeof entry.phrase === 'string') {
        const trimmed = entry.phrase.trim();
        if (!trimmed) {
          return null;
        }

        const rawTags = entry.tags;
        if (Array.isArray(rawTags)) {
          const sanitizedTags = rawTags
            .map(tag => (typeof tag === 'string' ? tag.trim() : ''))
            .filter(Boolean);
          return { phrase: trimmed, tags: sanitizedTags };
        }

        return { phrase: trimmed };
      }
      return null;
    })
    .filter(Boolean);

  const allowDownloads = Boolean(base.allowDownloads ?? base.allow_downloads);

  return {
    id: base.id || fallbackId,
    name: resolveText(base.name) ?? fallbackId,
    description: resolveText(base.description),
    avatarPath: resolveText(base.avatarPath ?? base.avatar_path) ?? null,
    examplePhrases,
    allowDownloads,
  };
};

const buildWorkspaceScopedAgentMetadata = (
  aglitAccess: any,
  requestedAgentId: string
): Record<string, unknown> | null => {
  if (!aglitAccess || typeof aglitAccess !== 'object') {
    return null;
  }

  const trimmedRequestedAgentId = requestedAgentId.trim();
  if (!trimmedRequestedAgentId) {
    return null;
  }

  const primaryAssistantAgentId =
    typeof aglitAccess.primaryAssistantAgentId === 'string'
      ? aglitAccess.primaryAssistantAgentId.trim()
      : '';
  if (
    trimmedRequestedAgentId !== 'root-agent' &&
    (!primaryAssistantAgentId || primaryAssistantAgentId !== trimmedRequestedAgentId)
  ) {
    return null;
  }

  const primaryAssistantName =
    typeof aglitAccess.primaryAssistantName === 'string'
      ? aglitAccess.primaryAssistantName.trim()
      : '';
  const primaryAssistantShortDescription =
    typeof aglitAccess.primaryAssistantShortDescription === 'string'
      ? aglitAccess.primaryAssistantShortDescription.trim()
      : '';
  const primaryAssistantExamplePhrases = Array.isArray(aglitAccess.primaryAssistantExamplePhrases)
    ? aglitAccess.primaryAssistantExamplePhrases
        .map((entry: unknown) => (typeof entry === 'string' ? entry.trim() : ''))
        .filter(Boolean)
        .map((phrase: string) => ({ phrase }))
    : [];

  return {
    ...(primaryAssistantName ? { name: primaryAssistantName } : {}),
    ...(primaryAssistantShortDescription ? { description: primaryAssistantShortDescription } : {}),
    ...(primaryAssistantExamplePhrases.length > 0
      ? { examplePhrases: primaryAssistantExamplePhrases }
      : {}),
  };
};

// Resolve main server URL at request-time because SERVER_PORT can be assigned
// dynamically during dev bootstrap after this module is imported.
const getMainServerPort = (): number =>
  parseInt(process.env.SERVER_PORT || process.env.PORT || '49117', 10);
const getMainServerUrl = (): string => `http://127.0.0.1:${getMainServerPort()}`;
const getRemoteAccessServerPort = (): number =>
  parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
const getRemoteAccessServerUrl = (): string => `http://127.0.0.1:${getRemoteAccessServerPort()}`;
const REMOTE_ACCESS_SHELL_PREFIX = '/remote-access';
const REMOTE_ACCESS_API_PREFIX = '/remote-access/api';

async function fetchAgentFromMainServer(agentId: string): Promise<any | null> {
  try {
    const url = `${getMainServerUrl()}/api/agents/${encodeURIComponent(agentId)}`;
    const response = await fetch(url);
    if (!response.ok) {
      console.warn(
        `⚠️ [RemoteChat] Fallback agent fetch failed for ${agentId}: ${response.status}`
      );
      return null;
    }
    const payload = await response.json();
    return (payload as any)?.agent ?? payload ?? null;
  } catch (error) {
    console.error(`❌ [RemoteChat] Error fetching agent ${agentId} from main API:`, error);
    return null;
  }
}

export function createRemoteChatServer(_config: RemoteChatServerConfig = {}): Application {
  // Ensure core DI dependencies are available before creating routers
  ensureCoreDependencies();

  const app = express();
  const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer): void => {
    if (buf.length > 0) {
      (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    }
  };

  app.use(express.json({ limit: '50mb', verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use(cookieParser());

  app.use((req, res, next) => {
    const sessionId =
      req.params?.sessionId ||
      req.query?.sessionId ||
      req.body?.sessionId ||
      req.headers['mcp-session-id'];

    if (sessionId && typeof sessionId === 'string') {
      runWithSessionId(sessionId, () => {
        next();
      });
    } else {
      next();
    }
  });

  app.use((req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version, X-Aglit-Encrypted',
      'Access-Control-Allow-Credentials': 'false',
    });
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  const subdomainResolver = createSubdomainResolver({ allowLocalhost: true });
  app.use(subdomainResolver);

  const screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
  app.use(
    '/screenshots',
    express.static(screenshotDir, {
      maxAge: '1h',
      setHeaders: res => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET');
        res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
      },
    })
  );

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

      const shouldProxyToVite = (pathToCheck: string): boolean => {
        if (pathToCheck.startsWith('/remote-access/')) return false;
        if (pathToCheck.startsWith('/chats')) return false;
        if (pathToCheck.startsWith('/devices')) return false;
        if (pathToCheck.startsWith('/agents/')) return false;
        return (
          pathToCheck.startsWith('/@vite') ||
          pathToCheck.startsWith('/@vite-plugin-checker-runtime') ||
          pathToCheck.startsWith('/@id') ||
          pathToCheck.startsWith('/@fs') ||
          pathToCheck.startsWith('/@react-refresh') ||
          pathToCheck.startsWith('/src/') ||
          pathToCheck.startsWith('/node_modules/') ||
          pathToCheck.startsWith('/assets/') ||
          pathToCheck === '/__vite_ping' ||
          pathToCheck === '/favicon.ico'
        );
      };

      const remoteChatProxy = createProxyMiddleware({
        ...proxyOptions,
        pathFilter: (pathname: string) => shouldProxyToVite(pathname),
      });

      const viteRuntimeAssetPrefixes = [
        '/@vite',
        '/@vite-plugin-checker-runtime',
        '/@id',
        '/@fs',
        '/@react-refresh',
        '/src',
        '/node_modules',
        '/assets',
      ] as const;

      app.use((req, res, next) => {
        const shouldProxyRuntimeAsset = viteRuntimeAssetPrefixes.some(prefix => {
          return req.path === prefix || req.path.startsWith(`${prefix}/`);
        });
        if (shouldProxyRuntimeAsset) {
          return remoteChatProxy(req, res, next);
        }
        return next();
      });
      app.get('/__vite_ping', remoteChatProxy);
      app.get('/favicon.ico', remoteChatProxy);

      console.log(`🧭 [RemoteChat] Dev proxy enabled for Vite on :${VITE_DEV_PORT}`);

      app.use((req, res, next) => {
        if (shouldProxyToVite(req.path)) {
          return remoteChatProxy(req, res, next);
        }
        return next();
      });
    } catch (error: any) {
      console.warn(
        '⚠️ [RemoteChat] http-proxy-middleware not available; dev proxy disabled.',
        error?.message || error
      );
    }
  }

  const distDir = resolveDesktopDistDir();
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

    ['/chats/assets', '/remote-access/assets', '/devices/assets'].forEach(mountPoint => {
      app.use(mountPoint, express.static(assetsDir, assetStaticOptions));
    });

    const scopedAssetPathPattern = /^\/(?:devices|workspaces|chats)\/.+\/assets\/(.+)$/;
    app.use((req, res, next) => {
      try {
        const requestPath = (req.originalUrl || req.url || req.path || '/').split('?')[0] || '/';
        const match = scopedAssetPathPattern.exec(requestPath);
        if (!match?.[1]) {
          next();
          return;
        }

        const relativePath = decodeURIComponent(match[1]).replace(/^\/+/, '');
        const resolvedAssetsDir = path.resolve(assetsDir);
        const assetPath = path.resolve(resolvedAssetsDir, relativePath);
        if (!assetPath.startsWith(`${resolvedAssetsDir}${path.sep}`) || !fs.existsSync(assetPath)) {
          next();
          return;
        }

        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET');
        res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.set('Pragma', 'no-cache');
        res.sendFile(assetPath, error => {
          if (error) {
            next(error);
          }
        });
      } catch (error) {
        console.error('❌ [RemoteChat] Failed to serve scoped asset:', error);
        next(error);
      }
    });
  }

  const { staticRouter: workspaceChatStaticRouter, apiRouter: workspaceRuntimeApiRouter } =
    createRemoteAccessRouter();
  const serveRemoteChatPage = (req: any, res: any, next: NextFunction) => {
    const originalUrl = req.url;
    const originalBaseUrl = req.baseUrl;
    const queryIndex = originalUrl.indexOf('?');
    const querySuffix = queryIndex >= 0 ? originalUrl.slice(queryIndex) : '';
    req.baseUrl = REMOTE_ACCESS_SHELL_PREFIX;
    req.url = `/${querySuffix}`;
    (workspaceChatStaticRouter as any).handle(req, res, (err?: unknown) => {
      req.url = originalUrl;
      req.baseUrl = originalBaseUrl;
      if (err) {
        next(err as any);
      }
    });
  };

  app.use(REMOTE_ACCESS_API_PREFIX, workspaceRuntimeApiRouter);
  app.use(REMOTE_ACCESS_SHELL_PREFIX, workspaceChatStaticRouter);
  app.use('/devices', workspaceChatStaticRouter);
  app.get('/chats', remoteAccessSecurity, serveRemoteChatPage);
  app.get('/chats/:sessionId', remoteAccessSecurity, serveRemoteChatPage);

  const proxyApprovalRoute = (mountPath: string) => {
    app.post(`${mountPath}/tools/approval/:toolExecutionId/approve`, async (req, res) => {
      try {
        const targetUrl = `${getRemoteAccessServerUrl()}${req.originalUrl}`;
        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...(typeof req.headers.authorization === 'string'
              ? { Authorization: req.headers.authorization }
              : {}),
            ...(typeof req.headers['x-aglit-authorization'] === 'string'
              ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] }
              : {}),
            ...(typeof req.headers['x-api-key'] === 'string'
              ? { 'x-api-key': req.headers['x-api-key'] }
              : {}),
            ...(typeof req.headers.cookie === 'string' ? { cookie: req.headers.cookie } : {}),
          },
          body: JSON.stringify(req.body ?? {}),
        });
        res.status(response.status);
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          res.json(await response.json().catch(() => ({})));
        } else {
          res.send(await response.text().catch(() => ''));
        }
      } catch (error) {
        console.error('❌ [RemoteChat] Failed to proxy tool approval:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to proxy tool approval request',
        });
      }
    });

    app.post(`${mountPath}/tools/approval/:toolExecutionId/reject`, async (req, res) => {
      try {
        const targetUrl = `${getRemoteAccessServerUrl()}${req.originalUrl}`;
        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...(typeof req.headers.authorization === 'string'
              ? { Authorization: req.headers.authorization }
              : {}),
            ...(typeof req.headers['x-aglit-authorization'] === 'string'
              ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] }
              : {}),
            ...(typeof req.headers['x-api-key'] === 'string'
              ? { 'x-api-key': req.headers['x-api-key'] }
              : {}),
            ...(typeof req.headers.cookie === 'string' ? { cookie: req.headers.cookie } : {}),
          },
          body: JSON.stringify(req.body ?? {}),
        });
        res.status(response.status);
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          res.json(await response.json().catch(() => ({})));
        } else {
          res.send(await response.text().catch(() => ''));
        }
      } catch (error) {
        console.error('❌ [RemoteChat] Failed to proxy tool rejection:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to proxy tool rejection request',
        });
      }
    });

    app.post(`${mountPath}/tools/approval/approve-all`, async (req, res) => {
      try {
        const targetUrl = `${getRemoteAccessServerUrl()}${req.originalUrl}`;
        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...(typeof req.headers.authorization === 'string'
              ? { Authorization: req.headers.authorization }
              : {}),
            ...(typeof req.headers['x-aglit-authorization'] === 'string'
              ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] }
              : {}),
            ...(typeof req.headers['x-api-key'] === 'string'
              ? { 'x-api-key': req.headers['x-api-key'] }
              : {}),
            ...(typeof req.headers.cookie === 'string' ? { cookie: req.headers.cookie } : {}),
          },
          body: JSON.stringify(req.body ?? {}),
        });
        res.status(response.status);
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          res.json(await response.json().catch(() => ({})));
        } else {
          res.send(await response.text().catch(() => ''));
        }
      } catch (error) {
        console.error('❌ [RemoteChat] Failed to proxy approve-all request:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to proxy approve-all request',
        });
      }
    });
  };

  // Local vanity-host remote pages on *.localhost use root-relative runtime API paths that
  // intentionally omit the remote-access prefix. Keep the root approval proxy mounted so those
  // routes resolve the same way as the prefixed remote-access variants.
  proxyApprovalRoute('');
  proxyApprovalRoute(REMOTE_ACCESS_API_PREFIX);

  const attachAgentContextFromParams = (req: any, _res: any, next: NextFunction) => {
    const { agentId, sessionId } = req.params ?? {};
    if (agentId && typeof req.query.agentId !== 'string') {
      req.query.agentId = String(agentId);
    }
    if (sessionId && typeof req.query.sessionId !== 'string') {
      req.query.sessionId = String(sessionId);
    }
    next();
  };

  app.get(
    '/agents/:agentId/chats/:sessionId',
    attachAgentContextFromParams,
    (req: RemoteAccessRequest, res: any, next: NextFunction) => {
      if (req.params?.sessionId && typeof req.query.sessionId !== 'string') {
        req.query.sessionId = String(req.params.sessionId);
      }
      serveRemoteChatPage(req, res, next);
    }
  );

  app.get('/agents/:agentId/chats', attachAgentContextFromParams, serveRemoteChatPage);

  const getAgentManagementService = () =>
    container.resolve<AgentManagementService>('AgentManagementService');

  const registerAgentMetadataRoute = (
    path: string,
    securityMiddleware: (req: any, res: any, next: NextFunction) => void
  ) => {
    app.get(path, attachAgentContextFromParams, securityMiddleware, async (req, res) => {
      try {
        const { agentId } = req.params;
        let agentRecord: any = await getAgentManagementService()
          .getAgent(agentId)
          .catch(() => null);
        if (!agentRecord) {
          agentRecord = await fetchAgentFromMainServer(agentId);
        }
        const workspaceScopedMetadata = buildWorkspaceScopedAgentMetadata(
          (req as any).aglitAccess,
          agentId
        );
        if (workspaceScopedMetadata) {
          agentRecord = {
            ...(agentRecord ?? { id: agentId }),
            ...workspaceScopedMetadata,
          };
        }
        if (!agentRecord) {
          console.warn(`⚠️ [RemoteChat] Agent metadata not found for ${agentId}`);
          return res.status(404).json({
            success: false,
            error: 'Agent not found',
          });
        }

        res.json({
          success: true,
          agent: sanitizeAgentForRemote(agentRecord, agentId),
        });
      } catch (error) {
        console.error('❌ [RemoteChat] Failed to load agent metadata:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'failed_to_load_agent_metadata',
        });
      }
    });
  };

  registerAgentMetadataRoute(`${REMOTE_ACCESS_API_PREFIX}/agents/:agentId`, remoteAccessSecurity);

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', server: 'remote-chat', timestamp: new Date().toISOString() });
  });

  app.get('/', (req: RemoteAccessRequest, res, next) => {
    const rawReferenceId = req.query?.workspaceId;
    const workspaceId =
      typeof rawReferenceId === 'string'
        ? rawReferenceId.trim()
        : Array.isArray(rawReferenceId) && typeof rawReferenceId[0] === 'string'
          ? rawReferenceId[0].trim()
          : '';
    if (req.resolvedAgent?.agentId || workspaceId) {
      return serveRemoteChatPage(req, res, next);
    }

    return res.json({
      success: true,
      server: 'remote-chat',
      endpoints: {
        remoteAccess: '/remote-access?workspaceId=<workspaceId>',
        remoteChat: REMOTE_ACCESS_SHELL_PREFIX,
      },
    });
  });

  app.get('/robots.txt', (req, res) => {
    const host = req.get('Host') || '';
    const hostWithoutPort = host.split(':')[0];
    if (!hostWithoutPort.endsWith('.aglit.ai') && hostWithoutPort !== 'aglit.ai') {
      res.type('text/plain').send('User-agent: *\nDisallow: /');
      return;
    }
    res.type('text/plain').send('User-agent: *\nAllow: /');
  });

  // Proxy /public/* endpoints to the main server (used by mobile app and other clients)
  // The main server has routes like /agents, /chats, etc. - we strip the /public prefix
  app.use('/public', async (req: any, res: any) => {
    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    try {
      // Use req.path (not req.originalUrl) to strip the /public prefix
      // e.g., /public/agents -> /agents
      const targetPath = req.path || '/';
      const queryString = req.originalUrl.includes('?')
        ? req.originalUrl.substring(req.originalUrl.indexOf('?'))
        : '';
      const targetUrl = `${getMainServerUrl()}${targetPath}${queryString}`;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
      };
      if (req.headers.authorization) {
        headers.Authorization = req.headers.authorization;
      }
      const cloudflareEmailHeader =
        (req.headers['x-cloudflare-oauth-email'] as string | undefined) ||
        (req.headers['cf-access-authenticated-user-email'] as string | undefined);
      if (cloudflareEmailHeader) {
        headers['x-cloudflare-oauth-email'] = cloudflareEmailHeader;
      }

      console.log(
        `🔀 [RemoteChat] Proxying /public request: ${req.method} ${req.originalUrl} -> ${targetUrl}`
      );

      const response = await fetch(targetUrl, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
          ? undefined
          : JSON.stringify(req.body),
      });

      res.status(response.status);
      response.headers.forEach((value: string, key: string) => {
        if (!['content-encoding', 'transfer-encoding'].includes(key.toLowerCase())) {
          res.setHeader(key, value);
        }
      });

      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const data = await response.json();
        res.json(data);
      } else {
        const buffer = await response.arrayBuffer();
        res.end(Buffer.from(buffer));
      }
    } catch (error) {
      console.error('❌ [RemoteChat] Failed to proxy /public request to main server:', error);
      res.status(502).json({
        error: 'proxy_error',
        message: error instanceof Error ? error.message : 'Failed to proxy request',
      });
    }
  });

  app.use((req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: 'This endpoint is not available on the remote chat server',
      path: req.path,
    });
  });

  return app;
}

const startRemoteChatServerWithApp = async (
  app: Application,
  config: RemoteChatServerConfig = {}
): Promise<RemoteChatServerHandle> => {
  const port = resolveRemoteChatPort(config);
  const host = resolveRemoteChatHost(config);

  return new Promise<RemoteChatServerHandle>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const address = server.address();
      const actualPort =
        address && typeof address === 'object' && typeof address.port === 'number'
          ? address.port
          : port;
      console.log(`💬 Remote Chat Server running on http://${host}:${port}`);
      const handle: RemoteChatServerHandle = {
        server,
        port: actualPort,
        host,
        app,
        setApp: (nextApp: Application) => {
          handle.app = nextApp;
          attachRemoteChatApp(server, nextApp);
        },
        close: () =>
          new Promise<void>((resolveClose, rejectClose) => {
            server.close(error => {
              if (error) {
                rejectClose(error);
                return;
              }
              resolveClose();
            });
          }),
      };
      resolve(handle);
    });

    server.once('error', error => {
      if (isAddressInUseError(error) && port !== 0) {
        console.warn(
          `[RemoteChat] Port ${port} is already in use while starting server; attempting recovery.`
        );
      } else {
        console.error('❌ Remote Chat Server failed to start:', error);
      }
      reject(error);
    });
  });
};

const isAddressInUseError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as NodeJS.ErrnoException;
  return err.code === 'EADDRINUSE';
};
export async function startRemoteChatServer(config: RemoteChatServerConfig = {}) {
  const app = createRemoteChatServer(config);
  const handle = await startRemoteChatServerWithApp(app, config);
  return handle.server;
}

export async function ensureRemoteChatServerSingleton(
  config: RemoteChatServerConfig = {}
): Promise<RemoteChatServerHandle> {
  const state = getRemoteChatServerState();
  const port = resolveRemoteChatPort(config);
  const host = resolveRemoteChatHost(config);

  if (state.handle && state.handle.port === port && state.handle.host === host) {
    if (state.handle.server.listening) {
      return state.handle;
    }
  }

  if (state.promise) {
    return state.promise;
  }

  state.promise = (async () => {
    if (state.handle && state.handle.server.listening) {
      try {
        await state.handle.close();
      } catch (error) {
        console.warn(
          '[RemoteChat] Failed to close existing server before restart:',
          error instanceof Error ? error.message : error
        );
      }
    }

    const app = createRemoteChatServer(config);
    let handle: RemoteChatServerHandle;
    try {
      handle = await startRemoteChatServerWithApp(app, { port, host });
    } catch (error) {
      if (!isAddressInUseError(error) || port === 0) {
        throw error;
      }

      console.warn(`[RemoteChat] Port ${port} is already in use, retrying with an ephemeral port.`);
      const fallbackApp = createRemoteChatServer(config);
      handle = await startRemoteChatServerWithApp(fallbackApp, { port: 0, host });
    }
    state.handle = handle;
    return handle;
  })().finally(() => {
    state.promise = null;
  });

  return state.promise;
}

export async function reloadRemoteChatServerSingleton(
  config: RemoteChatServerConfig = {}
): Promise<RemoteChatServerHandle | null> {
  const state = getRemoteChatServerState();
  if (!state.handle || !state.handle.server.listening) {
    return null;
  }

  const port = resolveRemoteChatPort(config);
  const host = resolveRemoteChatHost(config);

  if (state.handle.port !== port || state.handle.host !== host) {
    await shutdownRemoteChatServerSingleton();
    return ensureRemoteChatServerSingleton({ port, host });
  }

  const app = createRemoteChatServer(config);
  state.handle.setApp(app);
  return state.handle;
}

export async function shutdownRemoteChatServerSingleton(): Promise<void> {
  const state = getRemoteChatServerState();
  if (!state.handle) {
    return;
  }

  try {
    await state.handle.close();
  } catch (error) {
    console.warn(
      '[RemoteChat] Failed to stop remote chat server:',
      error instanceof Error ? error.message : error
    );
  }

  state.handle = null;
}

export function getRemoteChatServerSingleton(): RemoteChatServerHandle | null {
  return getRemoteChatServerState().handle;
}

if (require.main === module) {
  startRemoteChatServer().catch(error => {
    console.error('❌ Failed to start Remote Chat Server:', error);
    process.exit(1);
  });
}
