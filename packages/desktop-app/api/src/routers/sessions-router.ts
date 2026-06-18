import { container } from 'tsyringe';

import { AgentManagementService } from '../services/agent/agent-management-service';
import { AgentLearningService } from '../services/agent/agent-learning-service';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { initializeAgentSession } from '../services/chat/session-init-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { DesktopService } from '../services/core/desktop-automation-service';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import { SystemSettingsService } from '../services/system-settings-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../utils/chat-session-focus';

export interface SessionsRouterDependencies {
  agentManagementService?: AgentManagementService;
}

export function createSessionsRouter(deps: SessionsRouterDependencies, config: BaseRouterConfig) {
  const router = new BaseRouter({ ...config, mode: 'both' });
  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
  const warmSessionManager = container.resolve(WarmSessionManager);
  const systemSettingsService = container.resolve(SystemSettingsService);
  const pendingUserMessageService = container.resolve(PendingUserMessageService);
  const agentLearningService = container.resolve(AgentLearningService);
  let desktopService: DesktopService | undefined;
  try {
    desktopService = container.resolve(DesktopService);
  } catch {
    desktopService = undefined;
  }

  const readRequesterRemoteAuth = (req: { headers?: Record<string, unknown> }) => {
    const headers = req.headers ?? {};
    const candidates = [
      headers['x-aglit-user-email'],
      headers['x-cloudflare-oauth-email'],
      headers['cf-access-authenticated-user-email'],
    ];
    for (const candidate of candidates) {
      const value = Array.isArray(candidate) ? candidate[0] : candidate;
      if (typeof value === 'string' && value.trim().length > 0) {
        return { authMode: 'email' as const, userEmail: value.trim().toLowerCase() };
      }
    }
    return undefined;
  };

  const initializeSessionHandler = createTypedHandler<'/sessions/init', 'post'>(
    async (req, res) => {
      const requestBody = (req.body ?? {}) as Record<string, unknown>;
      const agentId =
        typeof requestBody.agentId === 'string' && requestBody.agentId.trim().length > 0
          ? requestBody.agentId.trim()
          : '';
      if (!agentId) {
        res.status(400).json({ success: false, error: 'agentId is required' } as any);
        return;
      }

      const provider = typeof requestBody.provider === 'string' ? requestBody.provider : undefined;
      const model = typeof requestBody.model === 'string' ? requestBody.model : undefined;
      const context =
        typeof requestBody.context === 'string' || requestBody.context === null
          ? (requestBody.context as string | null)
          : undefined;
      const userInitiated =
        typeof requestBody.userInitiated === 'boolean' ? requestBody.userInitiated : undefined;
      const remotelyInitiated =
        typeof requestBody.remotelyInitiated === 'boolean'
          ? requestBody.remotelyInitiated
          : undefined;
      const autoApproveTools =
        typeof requestBody.autoApproveTools === 'boolean'
          ? requestBody.autoApproveTools
          : undefined;
      const focus = typeof requestBody.focus === 'boolean' ? requestBody.focus : undefined;
      const workspaceId =
        typeof requestBody.workspaceId === 'string' && requestBody.workspaceId.trim().length > 0
          ? requestBody.workspaceId.trim()
          : typeof req.query?.workspaceId === 'string' && req.query.workspaceId.trim().length > 0
            ? req.query.workspaceId.trim()
            : undefined;
      const focusRequested = parseSessionFocusFlag(focus);
      const headerRemoteAuth = readRequesterRemoteAuth(req);
      const result = await initializeAgentSession(
        {
          agentId,
          provider,
          model,
          context,
          workspaceId,
          userInitiated,
          remotelyInitiated,
          autoApproveTools,
          remoteAuth:
            requestBody.remoteAuth && typeof requestBody.remoteAuth === 'object'
              ? requestBody.remoteAuth
              : headerRemoteAuth,
        },
        {
          agentManagementService,
          systemSettingsService,
          storageManager,
          warmSessionManager,
          pendingUserMessageService,
          agentLearningService,
        }
      );

      if (
        result.status >= 200 &&
        result.status < 300 &&
        result.body &&
        typeof result.body.sessionId === 'string' &&
        result.body.sessionId.trim().length > 0
      ) {
        const isRemoteAccessRequest =
          typeof req.originalUrl === 'string' && req.originalUrl.includes('/remote-access/');
        const focusResult =
          remotelyInitiated === true || isRemoteAccessRequest
            ? { requested: false, deepLinkUrl: null, opened: false }
            : await openChatSessionDeepLink({
                desktopService,
                agentId,
                sessionId: result.body.sessionId.trim(),
                focusRequested,
              });
        if (focusRequested && !focusResult.opened) {
          console.warn('⚠️ [SessionsRouter] Requested session focus but deep link open failed:', {
            agentId,
            sessionId: result.body.sessionId.trim(),
            deepLinkUrl: focusResult.deepLinkUrl,
            error: focusResult.error ?? 'unknown',
          });
        }
      }

      res.status(result.status).json(result.body as any);
    }
  );

  router.registerRoutes([{ path: '/init', method: 'POST', handler: initializeSessionHandler }]);

  return router.getRouter();
}
