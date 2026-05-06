import { NextFunction, Request, Response, Router } from 'express';
import { container } from 'tsyringe';
import {
  RemoteAccessRequest,
  remoteAccessSecurity,
} from '../middleware/remote-api-access-security-middleware.js';
import { createChatsRouter } from './chats-router.js';
import { createDesktopSessionRouter } from './desktop-session-router.js';
import { createTerminalSessionsRouter } from './terminal-sessions-router.js';
import { createSessionAssetsRouter } from './session-assets-router.js';
import { createSessionLiveStreamRouter } from './session-live-stream-router.js';
import { createPackageResourcesRouter } from './package-resources-router.js';
import { addRemoteCameraRoutes } from './remote-camera-subrouter.js';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter.js';
import { addVoiceRoutes } from './voice-subrouter.js';
import { addMimicRoutes } from './mimic-subrouter.js';
import { DesktopService } from '../services/core/desktop-automation-service.js';
import { WindowRecordingService } from '../services/core/window/window-recording-service.js';
import { TerminalService } from '../services/core/terminal/terminal-automation-service.js';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { FileStorageManager } from '../services/core/file-storage-manager.js';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store.js';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository.js';
import {
  handleCreatePublicRouteAuthSession,
  handleGetPublicRouteAuthState,
} from './remote-access-public-auth.js';
import { RemoteAccessChatPageService } from './remote-access-chat-page-service.js';
import { requireTwoFactorSession } from './remote-access-two-factor-middleware.js';

export type RemoteAccessRouters = {
  staticRouter: Router;
  apiRouter: Router;
};

const REMOTE_PAGE_FALLBACK_AGENT_ID =
  (process.env.REMOTE_DEMO_AGENT_ID || 'root-agent').trim() || 'root-agent';

const getMainServerHost = (): string => {
  const configuredHost = (process.env.SERVER_HOST || '').trim();
  if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
    return configuredHost;
  }
  return '127.0.0.1';
};

const getMainServerUrl = (): string =>
  `http://${getMainServerHost()}:${process.env.SERVER_PORT || process.env.PORT || '49117'}`;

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
  return headers;
};

const buildProxyBody = (req: Request): BodyInit | undefined => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return undefined;
  }

  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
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
  res: Response
): Promise<void> => {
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

  const buffer = Buffer.from(await upstream.arrayBuffer());
  res.send(buffer);
};

const tryResolve = <T>(token: string | symbol | (new (...args: never[]) => T)): T | null => {
  try {
    return container.resolve<T>(token as never);
  } catch {
    return null;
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

  router.post('/chats/auth', async (req, res) => {
    await handleCreatePublicRouteAuthSession(req as RemoteAccessRequest, res);
  });
  router.get('/chats/auth', async (req, res) => {
    await handleGetPublicRouteAuthState(req as RemoteAccessRequest, res);
  });
  router.use(remoteAccessSecurity);
  router.use(requireTwoFactorSession);
  router.post('/agents/:agentId/tools/execute', async (req, res) => {
    return container.resolve(AgentManagementService).executeAgentTool(req, res);
  });
  router.use(
    '/system/package-resources',
    lazyMount(() => {
      const storageManager =
        tryResolve<FileStorageManager>('FileStorageManager') ??
        container.resolve<FileStorageManager>('StorageManager');
      return createPackageResourcesRouter(
        {
          storageManager,
        },
        { prefix: 'system/package-resources' }
      );
    })
  );
  // Remote WebRTC routes must be registered before the legacy chats router mount so
  // device-scoped remote requests do not get captured by the duplicate chat-router
  // handlers that bypass the canonical remote-access path.
  addRemoteDesktopWebRtcRoutes(router, {
    securityMiddleware: remoteAccessSecurity,
    logPrefix: 'RemoteAccess',
  });
  router.use(
    '/chats',
    lazyMount(() => createChatsRouter())
  );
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
  router.use(
    '/session-assets',
    lazyMount(() => {
      const storageManager =
        tryResolve<FileStorageManager>('FileStorageManager') ??
        container.resolve<FileStorageManager>('StorageManager');
      return createSessionAssetsRouter(
        {
          storageManager,
          liveStreamStateService: container.resolve(StreamStateRepository),
        },
        { prefix: 'session-assets' }
      );
    })
  );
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
    securityMiddleware: remoteAccessSecurity,
    logPrefix: 'RemoteAccess',
    getAgentId: req => req.agentId,
  });
  addVoiceRoutes(router, {
    securityMiddleware: remoteAccessSecurity,
    logPrefix: 'RemoteAccess',
    getAgentId: req => req.agentId,
  });
  addMimicRoutes(router, {
    securityMiddleware: remoteAccessSecurity,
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
          error: 'agent_required',
          message: 'Agent ID could not be determined for this remote page.',
        });
      }

      const { chatConfig, fullAgentConfig } =
        await RemoteAccessChatPageService.loadChatResources(agentId);
      const resolvedChatConfig = { ...(chatConfig ?? {}), requireApiKey: false };

      const preferBundledIndexHtml =
        (typeof req.query.client === 'string' && req.query.client.trim() === 'mobile') ||
        (typeof req.query.embedded === 'string' && req.query.embedded.trim() === 'mobile');
      await RemoteAccessChatPageService.renderChatPage({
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
      await RemoteAccessChatPageService.render2FAPage({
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
  staticRouter.get(['/', '/:workspaceId'], remoteAccessSecurity, renderRemotePage);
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
      await forwardProxyResponse(upstream, res);
    } catch (error) {
      next(error);
    }
  });

  return {
    staticRouter,
    apiRouter,
  };
}
