import { container } from 'tsyringe';

import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { initializeAgentSession } from '../services/chat/session-init-service';
import { readAuthenticatedInitRemoteAuth, readVerifiedSquadCreationScope } from './session-init-auth';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { DesktopService } from '../services/core/desktop-automation-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../utils/chat-session-focus';

export interface SessionsRouterDependencies {
  employeeManagementService?: EmployeeManagementService;
}

export function createSessionsRouter(deps: SessionsRouterDependencies, config: BaseRouterConfig) {
  const router = new BaseRouter({ ...config, mode: 'both' });
  const employeeManagementService =
    deps.employeeManagementService || container.resolve(EmployeeManagementService);
  const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
  const systemSettingsService = container.resolve(SystemSettingsService);
  const pendingUserMessageService = container.resolve(PendingUserMessageService);
  let desktopService: DesktopService | undefined;
  try {
    desktopService = container.resolve(DesktopService);
  } catch {
    desktopService = undefined;
  }

  const initializeSessionHandler = createTypedHandler<'/sessions/init', 'post'>(
    async (req, res) => {
      const requestBody = (req.body ?? {}) as Record<string, unknown>;
      const employeeId =
        typeof requestBody.employeeId === 'string' && requestBody.employeeId.trim().length > 0
          ? requestBody.employeeId.trim()
          : '';
      if (!employeeId) {
        res.status(400).json({ success: false, error: 'employeeId is required' } as any);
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
      const focusRequested = parseSessionFocusFlag(focus);
      const authenticatedRemoteAuth = readAuthenticatedInitRemoteAuth(req);
      const squadCreationScope = readVerifiedSquadCreationScope(req);
      if (squadCreationScope === null) {
        res.status(403).json({ success: false, error: 'Squad creation scope was not verified.' } as any);
        return;
      }
      const result = await initializeAgentSession(
        {
          employeeId,
          provider,
          model,
          context,
          userInitiated,
          remotelyInitiated,
          autoApproveTools,
          workingDirectory: requestBody.workingDirectory as string | undefined,
          remoteAuth: authenticatedRemoteAuth,
          squadCreationScope,
        },
        {
          employeeManagementService,
          systemSettingsService,
          storageManager,

          pendingUserMessageService,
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
                employeeId,
                sessionId: result.body.sessionId.trim(),
                focusRequested,
              });
        if (focusRequested && !focusResult.opened) {
          console.warn('⚠️ [SessionsRouter] Requested session focus but deep link open failed:', {
            employeeId,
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
