import { Request, Response, Router } from 'express';
import { container } from 'tsyringe';
import { clearAgentConfigCache } from '../middleware/remote-api-access-security-middleware';
import { FileStorageManager } from '../services/core/file-storage-manager';
import type {
  ChatStreamPreferences,
  PersistedStreamSnapshot,
  StreamSnapshotUpdates,
} from '../services/remote/remote-access-service';
import {
  RateLimitError,
  RegistrationError,
  RemoteAccessService,
  TunnelError,
} from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { RemoteAccessAssetsServer } from './remote-access-assets-server';
import {
  compactRemoteSnapshot,
  isRemoteSnapshotFresh,
} from '../services/remote/remote-snapshot-cache';

export interface RemoteAccessManagementRouterConfig extends BaseRouterConfig {}

export function createRemoteAccessManagementRouter(
  config?: RemoteAccessManagementRouterConfig
): Router {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'remote-access',
  });

  const router = Router();

  const registerRoute = (path: string, method: 'GET' | 'POST' | 'PUT', handler: any) => {
    baseRouter.registerRoute({ path, method, handler });
  };
  const getStorageManager = (): FileStorageManager => {
    try {
      return container.resolve<FileStorageManager>('FileStorageManager');
    } catch {
      return container.resolve<FileStorageManager>('StorageManager');
    }
  };
  const normalizeSnapshotSegment = (value: unknown, fallback: string): string => {
    const raw = typeof value === 'string' ? value.trim() : '';
    return (raw || fallback).replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 160);
  };
  const snapshotStorageKey = (req: Request): string => {
    const deviceId = normalizeSnapshotSegment(req.params.deviceId, 'device');
    const workspaceId = normalizeSnapshotSegment(req.params.workspaceId, 'workspace');
    const kind = normalizeSnapshotSegment(req.params.kind, 'snapshot');
    return `${deviceId}__${workspaceId}__${kind}`;
  };
  const isAllowedSnapshotKind = (kind: unknown): boolean => kind === 'taskboard' || kind === 'chat';

  const configureRemoteAccess = async (req: Request, res: Response) => {
    try {
      const { employeeId, accessToken, type } = req.body as {
        employeeId: string;
        accessToken?: string;
        type?: 'mcp' | 'chat' | 'public-chat';
      };

      console.log(
        `\n🚀 [RemoteAccess] Configure request received - employeeId: ${employeeId}, type: ${type}`
      );

      if (!employeeId) {
        return res.status(400).json({
          success: false,
          error: 'employeeId is required',
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : (type ?? 'public-chat');
      if (!['mcp', 'public-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type is required and must be "mcp" or "public-chat"',
        });
      }

      console.log(`🔧 [RemoteAccess] Enabling ${normalizedType} for agent ${employeeId}...`);
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      let mapping;
      if (normalizedType === 'mcp') {
        mapping = await remoteAccessService.enableRemoteMCP(employeeId, accessToken);
      } else {
        mapping = await remoteAccessService.enableRemotePublicChat(employeeId, accessToken);
      }
      console.log(
        `✅ [RemoteAccess] Successfully enabled ${normalizedType} - subdomain: ${mapping.subdomainHash}`
      );

      clearAgentConfigCache(employeeId);

      const appPublicKey = await remoteAccessService.getAppPublicKey();
      res.json({
        success: true,
        subdomain: mapping.subdomainHash,
        publicKey: appPublicKey,
        domain: mapping.domain,
        message: `Agent ${normalizedType} published successfully.`,
      });
    } catch (error) {
      console.error('\n❌ [RemoteAccess] Configure remote failed:', error);
      console.error('Error stack:', error instanceof Error ? error.stack : 'No stack trace');

      if (error instanceof RateLimitError) {
        return res.status(429).json({
          success: false,
          error: 'rate_limit',
          message: error.message,
          retryAfter: error.retryAfter,
          userMessage: 'Too many requests. Please wait before trying again.',
        });
      }

      if (error instanceof RegistrationError) {
        return res.status(error.isTemporary ? 503 : 400).json({
          success: false,
          error: 'registration_failed',
          message: error.message,
          isTemporary: error.isTemporary,
          userMessage: error.isTemporary
            ? 'Service temporarily unavailable. Please try again later.'
            : 'Registration failed. Please check your configuration.',
        });
      }

      if (error instanceof TunnelError) {
        return res.status(500).json({
          success: false,
          error: 'tunnel_failed',
          message: error.message,
          employeeId: error.employeeId,
          userMessage:
            'Tunnel setup failed. The agent may still be published but not accessible externally.',
        });
      }

      const message = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        success: false,
        error: 'unknown',
        message,
        userMessage: `An unexpected error occurred: ${message}`,
      });
    }
  };

  registerRoute('/configure', 'POST', configureRemoteAccess);

  const getChatConfig = async (req: Request, res: Response) => {
    try {
      const { employeeId } = req.params;
      if (!employeeId) {
        return res.status(400).json({
          success: false,
          error: 'employeeId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const config = await remoteAccessService.getChatConfig(employeeId);

      res.json({
        success: true,
        config: RemoteAccessAssetsServer.sanitizeChatConfigForClient(config),
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to fetch chat config:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/agent/:employeeId/chat-config', 'GET', getChatConfig);

  const updateChatConfig = async (req: Request, res: Response) => {
    try {
      const { employeeId } = req.params;
      if (!employeeId) {
        return res.status(400).json({
          success: false,
          error: 'employeeId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      const preferenceUpdates: Partial<ChatStreamPreferences> = {};
      let hasPreferences = false;

      if (typeof req.body?.showBrowserStream === 'boolean') {
        preferenceUpdates.showBrowserStream = req.body.showBrowserStream;
        hasPreferences = true;
      }
      if (typeof req.body?.showDesktopStream === 'boolean') {
        preferenceUpdates.showBrowserStream = req.body.showDesktopStream;
        hasPreferences = true;
      }
      if (typeof req.body?.showTerminalStream === 'boolean') {
        preferenceUpdates.showTerminalStream = req.body.showTerminalStream;
        hasPreferences = true;
      }
      if (typeof req.body?.hideToolUse === 'boolean') {
        preferenceUpdates.hideToolUse = req.body.hideToolUse;
        hasPreferences = true;
      }

      const requireApiKeyUpdate =
        typeof req.body?.requireApiKey === 'boolean' ? req.body.requireApiKey : undefined;
      const authModeUpdate =
        req.body?.authMode === 'api_key' || req.body?.authMode === 'email'
          ? req.body.authMode
          : undefined;
      const allowedEmailPatternsUpdate = Array.isArray(req.body?.allowedEmailPatterns)
        ? req.body.allowedEmailPatterns
        : undefined;
      const initialMessageUpdate =
        typeof req.body?.initialMessage === 'string' ? req.body.initialMessage : undefined;
      const customThemeCssUpdate =
        typeof req.body?.customThemeCss === 'string' ? req.body.customThemeCss : undefined;

      const config = await remoteAccessService.updateChatSettings(employeeId, {
        preferences: hasPreferences ? preferenceUpdates : undefined,
        requireApiKey: requireApiKeyUpdate,
        authMode: authModeUpdate,
        allowedEmailPatterns: allowedEmailPatternsUpdate,
        initialMessage: initialMessageUpdate,
        customThemeCss: customThemeCssUpdate,
      });

      if (!config) {
        return res.status(404).json({
          success: false,
          error: 'not_found',
          message: 'Remote access is not configured for this agent',
        });
      }

      res.json({ success: true, config });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to update chat config:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/agent/:employeeId/chat-config', 'PUT', updateChatConfig);

  const updateSnapshots = async (req: Request, res: Response) => {
    try {
      const { employeeId } = req.params;
      if (!employeeId) {
        return res.status(400).json({
          success: false,
          error: 'employeeId is required',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const rawBrowserSnapshots =
        typeof req.body?.browserSnapshots === 'object' && req.body.browserSnapshots
          ? (req.body.browserSnapshots as Record<
              string,
              PersistedStreamSnapshot | null | undefined
            >)
          : undefined;
      const rawTerminalSnapshots =
        typeof req.body?.terminalSnapshots === 'object' && req.body.terminalSnapshots
          ? (req.body.terminalSnapshots as Record<
              string,
              PersistedStreamSnapshot | null | undefined
            >)
          : undefined;

      const sessionId =
        typeof req.body?.sessionId === 'string' && req.body.sessionId.trim().length > 0
          ? req.body.sessionId.trim()
          : undefined;

      const updates: StreamSnapshotUpdates = {};
      if (sessionId) {
        updates.sessionId = sessionId;
      }
      if (rawBrowserSnapshots) {
        updates.browserSnapshots = rawBrowserSnapshots;
      }

      if (rawTerminalSnapshots) {
        updates.terminalSnapshots = rawTerminalSnapshots;
      }

      const config = await remoteAccessService.updateStreamSnapshots(employeeId, updates);
      res.json({ success: true, config });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to update chat snapshots:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/agent/:employeeId/snapshots', 'POST', updateSnapshots);

  const getRemoteSnapshot = async (req: Request, res: Response) => {
    try {
      if (!isAllowedSnapshotKind(req.params.kind)) {
        return res.status(400).json({
          success: false,
          error: 'invalid_snapshot_kind',
          message: 'Snapshot kind must be taskboard or chat.',
        });
      }
      const storageManager = getStorageManager();
      const storageKey = snapshotStorageKey(req);
      const record = await storageManager.get<{
        snapshot?: Record<string, unknown>;
        savedAt?: number;
      }>('remote-access/snapshots', storageKey);
      const fresh = isRemoteSnapshotFresh(record?.savedAt);
      if (record && !fresh) void storageManager.delete('remote-access/snapshots', storageKey);
      res.json({
        success: true,
        snapshot: fresh ? (record?.snapshot ?? null) : null,
        savedAt: fresh ? record?.savedAt : null,
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to load remote snapshot:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  const putRemoteSnapshot = async (req: Request, res: Response) => {
    try {
      if (!isAllowedSnapshotKind(req.params.kind)) {
        return res.status(400).json({
          success: false,
          error: 'invalid_snapshot_kind',
          message: 'Snapshot kind must be taskboard or chat.',
        });
      }
      const snapshot = req.body?.snapshot;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        return res.status(400).json({
          success: false,
          error: 'invalid_snapshot',
          message: 'Snapshot payload must be an object.',
        });
      }
      const savedAt =
        typeof (snapshot as { savedAt?: unknown }).savedAt === 'number'
          ? ((snapshot as { savedAt: number }).savedAt as number)
          : Date.now();
      const storageManager = getStorageManager();
      await storageManager.put('remote-access/snapshots', snapshotStorageKey(req), {
        snapshot: compactRemoteSnapshot(req.params.kind, snapshot, savedAt),
        savedAt,
      });
      res.json({ success: true, savedAt });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to persist remote snapshot:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  registerRoute('/api/snapshots/:deviceId/:workspaceId/:kind', 'GET', getRemoteSnapshot);
  registerRoute('/api/snapshots/:deviceId/:workspaceId/:kind', 'PUT', putRemoteSnapshot);

  const unpublishRemoteAccess = async (req: Request, res: Response) => {
    console.log('Unpublish');
    try {
      const { employeeId, accessToken, type } = req.body as {
        employeeId: string;
        accessToken?: string;
        type?: 'mcp' | 'public-chat' | 'chat';
      };

      if (!employeeId) {
        return res.status(400).json({
          success: false,
          error: 'employeeId is required',
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : (type ?? 'public-chat');
      if (!['mcp', 'public-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type must be "mcp" or "public-chat"',
        });
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      console.log('Normlaized type: ' + normalizedType);
      if (normalizedType === 'public-chat') {
        await remoteAccessService.disableRemotePublicChat(employeeId);
        clearAgentConfigCache(employeeId);
        return res.json({
          success: true,
          employeeId,
          message: 'Remote remote chat disabled successfully.',
        });
      }
      const mapping = await remoteAccessService.getRemoteAccessMapping(employeeId);
      const subdomainHash = mapping?.subdomainHash;

      await remoteAccessService.disableRemoteAccess(employeeId, false, accessToken);
      console.log('Destroying?!?!?');
      clearAgentConfigCache(employeeId);

      if (subdomainHash) {
        try {
          const managementServiceUrl = process.env.AGLIT_DOMAIN_URL;
          const revokeUrl = `${managementServiceUrl}/api/subdomains/revoke-chat`;

          const response = await fetch(revokeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subdomainHash }),
          });

          if (!response.ok) {
            console.error(
              `❌ [RemoteAccess] Subdomain revocation failed: ${response.status} ${response.statusText}`
            );
          }
        } catch (error) {
          console.error('❌ [RemoteAccess] Subdomain revocation error:', error);
        }
      }

      res.json({
        success: true,
        employeeId,
        message: 'Remote MCP access disabled successfully.',
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Unpublish remote access failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to unpublish agent',
      });
    }
  };

  registerRoute('/unpublish', 'POST', unpublishRemoteAccess);

  const lastCloudflareRequest = new Map<string, number>();
  const CLOUDFLARE_REQUEST_COOLDOWN = 2000;

  const getTempUrl = async (req: Request, res: Response) => {
    try {
      const { employeeId } = req.params;
      if (!employeeId) {
        return res.status(400).json({
          success: false,
          error: 'employeeId is required',
        });
      }

      const now = Date.now();
      const lastRequest = lastCloudflareRequest.get(employeeId) || 0;
      if (now - lastRequest < CLOUDFLARE_REQUEST_COOLDOWN) {
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const mapping = await remoteAccessService.getRemoteAccessMapping(employeeId);
        return res.json({
          success: true,
          mapping: mapping || null,
          status: 'cached',
        });
      }

      lastCloudflareRequest.set(employeeId, now);
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const mapping = await remoteAccessService.getRemoteAccessMapping(employeeId);
      if (!mapping) {
        return res.status(404).json({
          success: false,
          error: 'Agent not found or not published',
        });
      }

      res.json({
        success: true,
        employeeId,
        tunnelUrl: mapping.tunnelUrl || null,
        isActive: mapping.isActive || false,
        tunnelStatus: mapping.tunnelStatus || null,
        message: mapping.tunnelUrl ? 'Temporary URL available' : 'Temporary URL not ready yet',
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get temporary Cloudflare URL:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get temporary Cloudflare URL',
      });
    }
  };

  registerRoute('/agent/:employeeId/temp-url', 'GET', getTempUrl);

  router.use(baseRouter.getRawRouter());
  return router;
}
