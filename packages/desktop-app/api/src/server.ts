import path from 'node:path';
import { createLocalModelConnectionsRouter } from './routers/local-model-connections-router';
import { createFolderSyncCatalogRouter } from './routers/folder-sync-catalog-router';
import { createCustomerGuestConsoleRouter } from './routers/customer-guest-console-router';
/**
 * server.ts
 *
 * Standalone Express server entry point for the API.
 * This can run independently of Electron with Vite HMR support.
 *
 * Usage:
 *   Development (with HMR): vite-node --watch src/server.ts
 *   Production: node dist/server.js
 */

// Filter console logs based on AGLIT_LOG_LEVEL (must be first import)
import './utils/console-log-filter';

import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { WebSocketServer } from 'ws';
import http from 'http';
import { getAllowedLocalAppOrigins } from '@aglit-ai/types';

import { bootstrapServices, type BootstrapResult } from './bootstrap';
import { setupCSRFMiddleware } from './middleware/csrf-middleware';
import { runtimeApiAuthorization } from './middleware/local-sdk-http-authorization';
import { admitLocalSdkVoiceUpgrade } from './middleware/local-sdk-voice-authorization';
import { BaseRouter } from './utils/base-router';
import { RouteRegistry } from './utils/route-registry';

// Router imports
import { createAgentRouter } from './routers/agent-router';
import { createUserToolsRouter as createUserRouter } from './routers/user-tools-router';
import { createUserOAuthRouter, UserOAuthRouter } from './routers/user-oauth-router';
import { createSubscriptionRouter } from './routers/subscription-router';
import { createUserSettingsRouter } from './routers/user-settings-router';
import { createPublicApiRouter } from './routers/public-api-router';
import { createRemoteUserAccessRouter } from './routers/remote-user-access-router';
import { createPushNotificationRouter } from './routers/push-notification-router';
import { createSystemRouter } from './routers/system-router';
import { createRemoteAccessManagementRouter } from './routers/remote-access-management-router';
import { createSetupRouter } from './routers/setup-router';
import { createDesktopSessionRouter } from './routers/desktop-session-router';
import { createChatsRouter } from './routers/chats-router';
import { createSessionsRouter } from './routers/sessions-router';
import { createSessionAssetsRouter } from './routers/session-assets-router';
import { createSessionLiveStreamRouter } from './routers/session-live-stream-router';
import { createTerminalSessionsRouter } from './routers/terminal-sessions-router';
import { shutdownNativeIoBackend } from './services/provider/codex-native-io-service';
import { closeDevicePipelineRuntime } from './services/core/device-pipeline-runtime';
import { createPerformanceMetricsRouter } from './routers/performance-metrics-router';
// MCP SSE router removed - unguarded HTTP endpoint is a security vulnerability
// Use stdio-based MCP server instead (mcp-stdio-server.ts)

import { voiceWebSocketService } from './services/voice/voice-websocket-service';
import { startDevLogJanitor } from './services/dev/dev-log-janitor';
import { getDesktopBuildInfoSummary } from './build-info';
import { container } from 'tsyringe';
import { LiveStreamEventStore } from './runtime/desktop-streams';
import { StreamStateRepository } from './runtime/desktop-streams';
import { getTelemetryProxyService } from './services/core/telemetry-proxy-service';
import {
  startLocalSdkServer,
  stopLocalSdkServer,
  type LocalSdkServerHandle,
} from './services/sdk/local-sdk-server';

const DEFAULT_SERVER_PORT = 49117;
let processErrorTelemetryInstalled = false;

export interface ServerOptions {
  port?: number;
  host?: string;
  skipWarmup?: boolean;
  electronBridgeUrl?: string;
}

export interface ServerInstance {
  app: Express;
  httpServer: http.Server;
  services: BootstrapResult;
  close: () => Promise<void>;
}

export interface RouterHotSwap {
  wrapRouter: (path: string, router: any, name: string) => any;
  registerFactory?: (entry: RouterFactoryEntry) => void;
}

export interface RouterFactoryEntry {
  sourceFile: string;
  path: string;
  name: string;
  aliases?: string[];
  build: () => any;
}

export type RouterServices = Pick<BootstrapResult,
  'employeeManagementService' | 'toolsProviderService' | 'toolMetricsService' | 'oauthManager' |
  'storageManager' | 'remoteAccessService' | 'chatHistoryService' | 'conversationSearchService' |
  'userInformationService' | 'pushNotificationService' | 'desktopService' |
  'desktopCapturerService' | 'terminalService'>;

export function buildRouterFactories(services: RouterServices): RouterFactoryEntry[] {
  const {
    employeeManagementService,
    toolsProviderService,
    toolMetricsService,
    oauthManager,
    storageManager,
    remoteAccessService,
    chatHistoryService,
    conversationSearchService,
    userInformationService,
    pushNotificationService,
    desktopService,
    desktopCapturerService,
    terminalService,
  } = services;

  // Resolve additional services from container
  const liveStreamEventStore = container.resolve<LiveStreamEventStore>(LiveStreamEventStore);
  const liveStreamStateService = container.resolve<StreamStateRepository>('StreamStateRepository');

  const buildAgentRouter = () =>
    createAgentRouter({ employeeManagementService }, { prefix: 'agents' });
  const buildSessionsRouter = () =>
    createSessionsRouter({ employeeManagementService }, { prefix: 'sessions' });
  const buildUserRouter = () =>
    createUserRouter(
      { oauthManager, toolsProviderService, toolMetricsService },
      { prefix: 'user' }
    );
  const buildOauthRouter = () => createUserOAuthRouter({ storageManager });
  const buildSubscriptionRouter = () => createSubscriptionRouter({ storageManager });
  const buildUserSettingsRouter = () =>
    createUserSettingsRouter({ userService: userInformationService, storageManager });
  const buildPublicApiRouter = () =>
    createPublicApiRouter({
      employeeManagementService,
      sessionsService: chatHistoryService,
      conversationSearchService,
      userService: userInformationService,
      storageManager,
      remoteAccessService,
    });
  const buildRemoteUserAccessRouter = () =>
    createRemoteUserAccessRouter({
      employeeManagementService,
      sessionsService: chatHistoryService,
      userService: userInformationService,
      storageManager,
      remoteAccessService,
    });
  const buildPushNotificationRouter = () =>
    createPushNotificationRouter({
      userService: userInformationService,
      storageManager,
      pushNotificationService,
    });
  const buildSystemRouter = () => createSystemRouter({ storageManager });
  const buildRemoteAccessRouter = () => createRemoteAccessManagementRouter();
  const buildSetupRouter = () => createSetupRouter({ enableSetupAPI: true });
  const buildDesktopSessionRouter = () =>
    createDesktopSessionRouter({
      desktopService,
      desktopCapturerService,
    });
  const buildChatsRouter = () => createChatsRouter();
  const buildSessionAssetsRouter = (prefix = 'session-assets') =>
    createSessionAssetsRouter(
      {
        storageManager,
        liveStreamStateService,
        captureLatestDeviceFrame: async () => {
          const displayIndex = desktopCapturerService.getPrimaryDisplayIndex();
          return desktopCapturerService.captureDisplayScreenshotBuffer(displayIndex, {
            format: 'png',
            width: 360,
            height: 225,
            allowRetry: false,
            sessionId: 'device-latest-frame',
          });
        },
      },
      { prefix }
    );
  const buildSessionLiveStreamRouter = () =>
    createSessionLiveStreamRouter(
      { liveStreamEventStore, liveStreamStateService, terminalService, storageManager },
      { prefix: 'session-live-streams' }
    );
  const buildTerminalSessionsRouter = () => createTerminalSessionsRouter({ terminalService });
  const buildPerformanceMetricsRouter = () => createPerformanceMetricsRouter();

  return [
    { sourceFile: path.join(__dirname, 'routers/local-model-connections-router.ts'), path: '/models', name: 'Local Model Settings', build: () => createLocalModelConnectionsRouter(storageManager) },
    { sourceFile: path.join(__dirname, 'routers/folder-sync-catalog-router.ts'), path: '/folder-sync', name: 'Account Folder Catalog', build: () => createFolderSyncCatalogRouter(storageManager) },
    { sourceFile: path.join(__dirname, 'routers/sessions-router.ts'), path: '/sessions', name: 'Sessions', aliases: ['/api/sessions'], build: buildSessionsRouter },
    { sourceFile: path.join(__dirname, 'routers/agent-router.ts'), path: '/agents', name: 'Agents', aliases: ['/api/agents'], build: buildAgentRouter },
    { sourceFile: path.join(__dirname, 'routers/user-settings-router.ts'), path: '/user/settings', name: 'User Settings', build: buildUserSettingsRouter },
    { sourceFile: path.join(__dirname, 'routers/user-tools-router.ts'), path: '/user', name: 'User', build: buildUserRouter },
    { sourceFile: path.join(__dirname, 'routers/user-oauth-router.ts'), path: '/oauth', name: 'OAuth', build: buildOauthRouter },
    { sourceFile: path.join(__dirname, 'routers/subscription-router.ts'), path: '/subscriptions', name: 'Subscription', build: buildSubscriptionRouter },
    { sourceFile: path.join(__dirname, 'routers/public-api-router.ts'), path: '/public', name: 'Public API', build: buildPublicApiRouter },
    { sourceFile: path.join(__dirname, 'routers/remote-user-access-router.ts'), path: '/remote-user-access', name: 'Remote User Access', build: buildRemoteUserAccessRouter },
    { sourceFile: path.join(__dirname, 'routers/push-notification-router.ts'), path: '/me/push', name: 'Push Notifications', build: buildPushNotificationRouter },
    { sourceFile: path.join(__dirname, 'routers/setup-router.ts'), path: '/system/setup', name: 'Setup', aliases: ['/setup'], build: buildSetupRouter },
    { sourceFile: path.join(__dirname, 'routers/system-router.ts'), path: '/system', name: 'System', build: buildSystemRouter },
    { sourceFile: path.join(__dirname, 'routers/remote-access-management-router.ts'), path: '/remote-access', name: 'Remote Access', build: buildRemoteAccessRouter },
    { sourceFile: path.join(__dirname, 'routers/desktop-session-router.ts'), path: '/desktop-sessions', name: 'Desktop Session', build: buildDesktopSessionRouter },
    { sourceFile: path.join(__dirname, 'routers/chats-router.ts'), path: '/chats', name: 'Chats', build: buildChatsRouter },
    { sourceFile: path.join(__dirname, 'routers/chats-router.ts'), path: '/api/chats', name: 'Chats (API compatibility)', build: buildChatsRouter },
    { sourceFile: path.join(__dirname, 'routers/session-assets-router.ts'), path: '/assets', name: 'Private Assets', build: () => buildSessionAssetsRouter('assets') },
    { sourceFile: path.join(__dirname, 'routers/session-assets-router.ts'), path: '/session-assets', name: 'Session Assets', build: buildSessionAssetsRouter },
    {
      sourceFile: path.join(__dirname, 'routers/session-live-stream-router.ts'), path: '/session-live-streams',
      name: 'Session Live Streams',
      build: buildSessionLiveStreamRouter,
    },
    { sourceFile: path.join(__dirname, 'routers/terminal-sessions-router.ts'), path: '/terminal/sessions', name: 'Terminal Sessions', build: buildTerminalSessionsRouter },
    { sourceFile: path.join(__dirname, 'routers/performance-metrics-router.ts'), path: '/performance', name: 'Performance Metrics', build: buildPerformanceMetricsRouter },
  ];
}

export function createCanonicalUserApiRouter(
  storageManager: BootstrapResult['storageManager']
): express.Router {
  const userOAuthRouter = new UserOAuthRouter(storageManager);
  const router = express.Router();
  const routeRegistry = RouteRegistry.getInstance();

  const handleLocalRefreshToken = async (req: Request, res: Response) => {
    const refreshToken =
      typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    const provider = typeof req.body?.provider === 'string' ? req.body.provider.trim() : '';

    if (!refreshToken) {
      return res.status(400).json({ error: 'refreshToken is required' });
    }

    if (provider !== 'google') {
      return res.status(501).json({
        error: 'Local desktop-only token refresh currently supports Google sessions only',
      });
    }

    try {
      const refreshed = await (UserOAuthRouter as any).refreshGoogleAccessTokenLocally(
        refreshToken
      );
      if (!refreshed?.accessToken) {
        return res.status(401).json({ error: 'Unable to refresh access token locally' });
      }
      return res.json({
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? refreshToken,
        expiresIn: refreshed.expiresIn ?? 3600,
        scopes: Array.isArray(refreshed.scopes) ? refreshed.scopes : [],
      });
    } catch (error) {
      return res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to refresh access token locally',
      });
    }
  };

  router.post('/users/refresh-token', handleLocalRefreshToken);
  router.get('/companies/me/roles', async (req: Request, res: Response) =>
    userOAuthRouter['getCompanyRoles'](req, res)
  );
  router.get('/company/roles', async (req: Request, res: Response) =>
    userOAuthRouter['getCompanyRoles'](req, res)
  );

  router.get('/users/me/devices', async (req: Request, res: Response) =>
    userOAuthRouter['getRemoteDevices'](req, res)
  );
  router.post('/users/me/devices', async (req: Request, res: Response) =>
    userOAuthRouter['registerRemoteDevice'](req, res)
  );

  routeRegistry.register('POST', '/users/refresh-token', {
    path: '/users/refresh-token',
    method: 'POST',
    handler: handleLocalRefreshToken,
  });
  routeRegistry.register('GET', '/companies/me/roles', {
    path: '/companies/me/roles',
    method: 'GET',
    handler: async (req: Request, res: Response) => userOAuthRouter['getCompanyRoles'](req, res),
  });
  routeRegistry.register('GET', '/company/roles', {
    path: '/company/roles',
    method: 'GET',
    handler: async (req: Request, res: Response) => userOAuthRouter['getCompanyRoles'](req, res),
  });
  routeRegistry.register('GET', '/users/me/devices', {
    path: '/users/me/devices',
    method: 'GET',
    handler: async (req: Request, res: Response) => userOAuthRouter['getRemoteDevices'](req, res),
  });
  routeRegistry.register('POST', '/users/me/devices', {
    path: '/users/me/devices',
    method: 'POST',
    handler: async (req: Request, res: Response) =>
      userOAuthRouter['registerRemoteDevice'](req, res),
  });

  return router;
}

/**
 * Create and configure the Express application.
 */
export async function createApp(
  services: BootstrapResult,
  options: { hotSwap?: RouterHotSwap } = {}
): Promise<Express> {
  const app = express();
  const telemetryProxy = getTelemetryProxyService();

  if (!processErrorTelemetryInstalled) {
    processErrorTelemetryInstalled = true;

    process.on('uncaughtException', error => {
      void telemetryProxy.send({
        source: 'desktop-api',
        logs: [
          {
            message: `[desktop-api] uncaughtException: ${error.message}`,
            level: 'error',
            tags: ['source:desktop-api', 'event:uncaughtException'],
            attributes: {
              stack: error.stack,
            },
          },
        ],
      });
    });

    process.on('unhandledRejection', reason => {
      const message =
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : String(reason);
      const stack = reason instanceof Error ? reason.stack : undefined;
      void telemetryProxy.send({
        source: 'desktop-api',
        logs: [
          {
            message: `[desktop-api] unhandledRejection: ${message}`,
            level: 'error',
            tags: ['source:desktop-api', 'event:unhandledRejection'],
            attributes: {
              stack,
            },
          },
        ],
      });
    });
  }

  const DEBUG_LOGS = process.env.DEBUG_LOGS === 'true';

  // Request logging middleware
  if (DEBUG_LOGS) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      const startTime = Date.now();
      res.on('finish', () => {
        const duration = Date.now() - startTime;
        console.log(`[API] ${req.method} ${req.path} ${res.statusCode} ${duration}ms`);
      });
      next();
    });
  }

  const sanitizePathSegment = (segment: string): string => {
    if (!segment) return segment;
    if (segment.startsWith(':')) return segment;
    if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(segment)) return ':email';
    if (/^\d+$/.test(segment)) return ':id';
    if (/^[a-f0-9-]{8,}$/i.test(segment)) return ':id';
    if (segment.length > 32) return ':id';
    if (/[\\/]/.test(segment) || /\.[a-z0-9]{1,6}$/i.test(segment)) return ':path';
    return segment;
  };

  const sanitizeRoute = (path: string): string => {
    const trimmed = path.split('?')[0] ?? path;
    const parts = trimmed.split('/').filter(Boolean);
    const sanitized = parts.map(sanitizePathSegment);
    return `/${sanitized.join('/')}`;
  };

  const getStatusClass = (status: number): string => `${Math.floor(status / 100)}xx`;
  const shouldTrackRequest = (method: string): boolean => method.toUpperCase() !== 'OPTIONS';
  const isCreateChatRoute = (route: string): boolean =>
    route === '/chats/init' || route.endsWith('/chats/init');

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!shouldTrackRequest(req.method)) {
      next();
      return;
    }

    const startTime = Date.now();
    let capturedErrorMessage: string | null = null;

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (body && typeof body === 'object') {
        const payload = body as Record<string, unknown>;
        const candidate =
          (typeof payload.message === 'string' && payload.message) ||
          (typeof payload.error === 'string' && payload.error);
        if (candidate) {
          capturedErrorMessage = candidate;
        }
      }
      return originalJson(body as any);
    }) as Response['json'];

    res.on('finish', () => {
      const status = res.statusCode || 200;
      const route = sanitizeRoute(req.path || req.originalUrl || '/');
      const durationMs = Date.now() - startTime;
      const tags = [
        `method:${req.method}`,
        `route:${route}`,
        `status:${status}`,
        `status_class:${getStatusClass(status)}`,
        'source:desktop-api',
      ];

      const metrics = [
        {
          metric: 'aglit.desktop_api.request.count',
          type: 'count' as const,
          value: 1,
          tags,
        },
        {
          metric: 'aglit.desktop_api.request.latency_ms',
          type: 'distribution' as const,
          value: durationMs,
          tags,
        },
      ];
      if (isCreateChatRoute(route)) {
        metrics.push({
          metric: 'aglit.desktop_api.chat.create',
          type: 'count' as const,
          value: 1,
          tags,
        });
      }
      const isErrorStatus = status >= 400;
      if (isErrorStatus) {
        metrics.push({
          metric: 'aglit.desktop_api.request.error',
          type: 'count' as const,
          value: 1,
          tags,
        });
        if (status >= 500) {
          metrics.push({
            metric: 'aglit.desktop_api.request.server_error',
            type: 'count' as const,
            value: 1,
            tags,
          });
        } else {
          metrics.push({
            metric: 'aglit.desktop_api.request.client_error',
            type: 'count' as const,
            value: 1,
            tags,
          });
        }
        if (isCreateChatRoute(route)) {
          metrics.push({
            metric: 'aglit.desktop_api.chat.create.error',
            type: 'count' as const,
            value: 1,
            tags,
          });
        }
      }

      void telemetryProxy.send({
        source: 'desktop-api',
        metrics,
        logs: isErrorStatus
          ? [
              {
                message: `[desktop-api] ${req.method} ${route} ${status} ${durationMs}ms`,
                level: 'error',
                tags,
                attributes: {
                  status,
                  duration_ms: durationMs,
                  error_message: capturedErrorMessage ?? undefined,
                },
              },
            ]
          : [],
      });
    });

    res.on('error', error => {
      capturedErrorMessage = error instanceof Error ? error.message : String(error);
    });

    next();
  });

  // Security middleware
  const desktopAppPort = process.env.VITE_DESKTOP_APP_PORT || '5174';
  const webAppPort = process.env.VITE_APP_PORT || '6173';

  app.use((req: Request, res: Response, next: NextFunction) => {
    // IMPORTANT: Keep in sync with index.html meta CSP and main.ts CSP
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' blob:",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://*.aglit.ai https://www.google.com",
      "media-src 'self' data: blob:",
      "connect-src 'self' blob: http://localhost:* ws://localhost:* https://*.aglit.ai wss://*.aglit.ai",
      "form-action 'self' https://*.aglit.ai https://*.trycloudflare.com",
    ].join('; ');
    res.setHeader('Content-Security-Policy', csp);
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use(
    cors({
      origin: Array.from(
        new Set([
          `http://localhost:${desktopAppPort}`,
          `http://127.0.0.1:${desktopAppPort}`,
          `http://localhost:${webAppPort}`,
          `http://127.0.0.1:${webAppPort}`,
          'http://localhost:5173',
          'http://127.0.0.1:5173',
          'http://localhost:5174',
          'http://127.0.0.1:5174',
          'http://localhost:3000',
          'http://127.0.0.1:3000',
          ...getAllowedLocalAppOrigins(),
          'https://playground.ai.cloudflare.com',
        ])
      ),
      credentials: true,
    })
  );

  // Keep the exact bytes the Worker signed, including an empty body. A JSON-typed DELETE
  // with no content parses to `{}`, and hashing that instead of the empty bytes rejected
  // every email-mode viewer teardown in worker-identity verification.
  const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer): void => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  };

  app.use(express.json({ limit: '50mb', verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // OpenAPI security declarations are enforced globally before any runtime router.
  app.use(runtimeApiAuthorization);
  app.use('/', createCustomerGuestConsoleRouter());

  // CSRF middleware
  setupCSRFMiddleware(app);

  // Health check endpoint
  app.get('/health', (req: Request, res: Response) => {
    res.json({
      status: 'ok',
      generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
      timestamp: new Date().toISOString(),
      mode: 'standalone',
      buildInfo: getDesktopBuildInfoSummary(),
      services: ['agents', 'chat', 'tools'],
    });
  });

  // Helper to mount routers with validation
  const mountRouter = (path: string, router: any, name: string) => {
    if (typeof router === 'function') {
      const handler =
        path === '/api' || name === 'OAuth API'
          ? router
          : (options.hotSwap?.wrapRouter(path, router, name) ?? router);
      app.use(path, handler);
      console.log(`[API] Mounted ${name} router at ${path}`);
    } else {
      console.error(`[API] Invalid ${name} router - not a function`);
      throw new Error(`${name} router is not a valid Express router function`);
    }
  };

  const canonicalUserApiRouter = createCanonicalUserApiRouter(services.storageManager);
  app.use('/', canonicalUserApiRouter);
  app.use('/api', canonicalUserApiRouter);
  console.log('[API] Mounted Canonical User API router at /');

  // Mount all routers
  const routerFactories = buildRouterFactories(services);
  routerFactories.forEach(entry => {
    options.hotSwap?.registerFactory?.(entry);
    const router = options.hotSwap
      ? RouteRegistry.getInstance().withRegistrationOwner(entry.sourceFile, entry.build)
      : entry.build();
    mountRouter(entry.path, router, entry.name);
    entry.aliases?.forEach(alias => {
      mountRouter(alias, router, `${entry.name} (alias)`);
    });
  });

  const oauthApiRouter = createUserOAuthRouter(
    { storageManager: services.storageManager },
    { prefix: '' }
  );
  app.use('/api', oauthApiRouter);
  console.log('[API] Mounted OAuth API router at /api');

  // Register global IPC handler (for compatibility with existing code)
  BaseRouter.registerGlobalIPCHandler();

  return app;
}

/**
 * Start the standalone API server.
 */
export async function startServer(options: ServerOptions = {}): Promise<ServerInstance> {
  const {
    port = Number.parseInt(process.env.SERVER_PORT || `${DEFAULT_SERVER_PORT}`, 10),
    host = process.env.SERVER_HOST || '127.0.0.1',
    skipWarmup = false,
    electronBridgeUrl,
  } = options;

  if (!process.env.SERVER_PORT) {
    process.env.SERVER_PORT = String(port);
  }

  console.log('[API Server] Starting standalone server...');

  // Bootstrap services
  const services = await bootstrapServices({
    skipWarmup,
    electronBridgeUrl,
  });

  // Create Express app
  const app = await createApp(services);

  // Create HTTP server
  const httpServer = http.createServer(app);

  // Set up WebSocket server for voice
  const wss = new WebSocketServer({ noServer: true });
  voiceWebSocketService.initialize(wss);

  httpServer.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '', `http://${request.headers.host}`);
    const pathname = url.pathname;

    if (pathname === '/voice/ws') {
      const admission = admitLocalSdkVoiceUpgrade(request);
      if (admission !== 101) {
        socket.end(`HTTP/1.1 ${admission} ${admission === 401 ? 'Unauthorized' : 'Bad Request'}\r\nConnection: close\r\n\r\n`);
        return;
      }
      wss.handleUpgrade(request, socket, head, ws => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Start listening
  await new Promise<void>((resolve, reject) => {
    httpServer.listen(port, host, () => {
      console.log(`[API Server] Running on http://${host}:${port}`);
      console.log(`[API Server] Health check: http://${host}:${port}/health`);
      resolve();
    });
    httpServer.on('error', reject);
  });

  // Bound runtime CLI diagnostics and, in dev, local helper logs.
  startDevLogJanitor();

  let localSdkServer: LocalSdkServerHandle['server'] | null = null;
  try {
    const sdkHandle = startLocalSdkServer();
    localSdkServer = sdkHandle?.server ?? null;
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to start local SDK IPC server:', error);
  }

  // Prewarm provider caches in background.
  if (!skipWarmup) {
    // Pre-warm tool cache to avoid cold start latency on first request
    services.toolsProviderService.getAllProviderTools().catch((err: any) => {
      console.warn('[API Server] Tool cache warmup failed:', err.message);
    });
    console.log('[API Server] Tool cache warmup started');

    // Load warmup modules in parallel, then kick off their async warmup functions.
    Promise.allSettled([
      import('./services/core/window/window-management-service'),
    ]).then(([windowResult]) => {
      // Window enumeration warmup
      if (windowResult.status === 'fulfilled') {
        const prewarmWindowEnumerationOnStartup =
          String(process.env.AGLIT_PREWARM_WINDOW_ENUMERATION_ON_STARTUP || '').trim() === '1';
        if (prewarmWindowEnumerationOnStartup) {
          windowResult.value.preloadWindowEnumeration?.().catch((err: any) => {
            console.warn('[API Server] Window enumeration prewarm failed:', err.message);
          });
          console.log('[API Server] Window enumeration warmup started');
        } else {
          console.log('[API Server] Window enumeration warmup skipped (lazy-on-demand mode)');
        }
      } else {
        console.warn(
          '[API Server] Failed to import window management service:',
          windowResult.reason
        );
      }
    });
  }

  const close = async () => {
    console.log('[API Server] Shutting down...');

    stopLocalSdkServer(localSdkServer);
    await closeDevicePipelineRuntime();
    await shutdownNativeIoBackend();
    await import('./services/provider/codex-memory-backend-server').then(({ closeCodexNativeMemoryBackend }) => closeCodexNativeMemoryBackend());
    await services.terminalService.shutdown();

    // Stop task scheduler
    services.taskScheduler.stop();
    services.taskSlackSocketModeService.stop();
    await services.conversationSearchService.close();
    try {
      await services.desktopCapturerService.shutdown();
    } catch (error) {
      console.warn('[API Server] Failed to shutdown WindowRecordingService:', error);
    }

    // Close HTTP server
    await new Promise<void>(resolve => {
      httpServer.close(() => resolve());
    });

    console.log('[API Server] Shutdown complete');
  };

  return {
    app,
    httpServer,
    services,
    close,
  };
}

// Support both ESM and CommonJS
export default startServer;

// Auto-start if run directly (not when required by dev-server.ts or other modules)
const isRunDirectly =
  require.main === module ||
  (process.argv[1]?.endsWith('server.ts') && !process.argv[1]?.includes('dev-server'));
const isPackaged = process.env.AGLIT_IS_PACKAGED === '1';
const disableAutostart = process.env.AGLIT_DISABLE_STANDALONE_SERVER_AUTOSTART === '1';
const isElectronRuntime = Boolean(process.versions?.electron);
const isProduction = process.env.NODE_ENV === 'production';
const execPath = process.execPath || '';
const argvPath = process.argv[1] || '';
const isAppBundle = execPath.includes('.app/Contents/') || argvPath.includes('.app/Contents/');
const isAsarPath = __dirname.includes('.asar') || argvPath.includes('.asar');
const enableAutostart = process.env.AGLIT_ENABLE_STANDALONE_SERVER_AUTOSTART === '1';
const shouldAutostart =
  isRunDirectly &&
  !isElectronRuntime &&
  !disableAutostart &&
  (enableAutostart || (!isPackaged && !isProduction && !isAppBundle && !isAsarPath));

if (shouldAutostart) {
  startServer()
    .then(server => {
      // Handle graceful shutdown
      process.on('SIGTERM', async () => {
        await server.close();
        process.exit(0);
      });
      process.on('SIGINT', async () => {
        await server.close();
        process.exit(0);
      });
    })
    .catch(err => {
      console.error('[API Server] Failed to start:', err);
      process.exit(1);
    });
}
