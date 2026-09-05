/**
 * Remote User Access Router
 *
 * Provides OAuth-authenticated user-level remote access to:
 * - List all user agents
 * - List all conversation history
 * - Get conversation details
 *
 * This router is mounted on the main API server (port 49117) and exposed via
 * user-level Cloudflare tunnels for full remote access.
 *
 * All endpoints require:
 * 1. OAuth authentication (Bearer token OR Cloudflare Worker header)
 * 2. Email verification (OAuth email must match desktop app owner)
 */

import { Request, Response, NextFunction, RequestHandler } from 'express';
import { SessionHistoryQuery } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { normalizePreviewFramePathForRemote } from './remote-preview-frame-path';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import { getRemoteInfraConfig } from '../config/remote-config';
import { verifyRemoteWorkerEmailIdentity } from '../utils/remote-worker-identity';
import { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from './remote-access-public-auth';

const USER_CHAT_ENABLED = getRemoteInfraConfig().features.userChatEnabled;

/**
 * Dependencies for remote user access router
 */
export interface RemoteUserAccessRouterDependencies {
  agentManagementService: AgentManagementService;
  sessionsService: ChatHistoryService;
  userService: UserInformationService;
  storageManager: FileStorageManager;
  remoteAccessService?: RemoteAccessService;
}

/**
 * Create remote user access router with OAuth-secured endpoints
 */
export function createRemoteUserAccessRouter(
  deps: RemoteUserAccessRouterDependencies,
  config?: BaseRouterConfig
) {
  const { agentManagementService, sessionsService, userService, storageManager } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'remote-user-access',
    enableCSRF: false, // Disable CSRF for external OAuth access
  });

  if (!USER_CHAT_ENABLED) {
    const disabledRouter = baseRouter.getRawRouter();
    disabledRouter.use((_req, res) =>
      res.status(503).json({
        error: 'user_chat_disabled',
        message: 'Remote user chat is disabled by configuration',
      })
    );
    return disabledRouter;
  }

  // Get the raw Express router
  const router = baseRouter.getRawRouter();

  // Create middleware chain: rate limit → auth
  const rateLimitMiddleware: RequestHandler = standardRateLimit;
  const parseNonNegativeIntQuery = (value: Request['query'][string], fallback: number): number => {
    const rawValue = Array.isArray(value) ? value[0] : value;
    if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
      return fallback;
    }
    const parsed = Number.parseInt(rawValue.trim(), 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  const parseOptionalNonNegativeIntQuery = (
    value: Request['query'][string]
  ): number | undefined => {
    const rawValue = Array.isArray(value) ? value[0] : value;
    if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
      return undefined;
    }
    const parsed = Number.parseInt(rawValue.trim(), 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };
  const parseBooleanQuery = (value: Request['query'][string], fallback: boolean): boolean => {
    const rawValue = Array.isArray(value) ? value[0] : value;
    if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
      return fallback;
    }
    const normalized = rawValue.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
    return fallback;
  };

  const requireCloudflareIdentity: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const headerValue =
      (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string | undefined) ??
      (req.headers['cf-access-authenticated-user-email'] as string | undefined) ??
      (req.headers['x-cloudflare-oauth-email'] as string | undefined);

    const email = headerValue?.trim();

    if (!email) {
      console.warn('🚫 [RemoteUserAccess] Missing Cloudflare authenticated user email header');
      res.status(401).json({
        success: false,
        error: 'Unauthorized: missing Cloudflare authentication headers',
      });
      return;
    }

    const workerIdentityVerification = verifyRemoteWorkerEmailIdentity(req, email.toLowerCase());
    if (!workerIdentityVerification.ok) {
      const status =
        workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
          ? 503
          : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
              workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
            ? 401
            : 403;
      res.status(status).json({
        success: false,
        error: workerIdentityVerification.message,
        code: workerIdentityVerification.code,
      });
      return;
    }

    (req as CloudflareAuthenticatedRequest).userEmail = email;
    next();
  };

  // Helper function to get current authenticated user email from Google OAuth
  const getCurrentUserEmail = async (): Promise<string | null> => {
    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage || !unifiedStorage.userSessions) {
        return null;
      }

      // Get the first active session (single-user app)
      const sessions = Object.values(unifiedStorage.userSessions) as UserOAuthSession[];
      const activeSession = sessions.find(s => s.session.isActive);

      return activeSession?.user.email || null;
    } catch (error) {
      console.error('❌ [RemoteUserAccess] Failed to get current user email:', error);
      return null;
    }
  };

  const ensureAnywhereAccessEnabled = async (
    targetEmail: string | undefined,
    res: Response
  ): Promise<boolean> => {
    if (!targetEmail) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized: missing authenticated email',
      });
      return false;
    }

    try {
      const lookup = await userService.getUserByEmailWithAnywhereAccess(targetEmail);
      const user = lookup?.user ?? null;
      const hasAnywhereAccess = lookup?.hasAnywhereAccess === true;

      if (!user) {
        console.error(
          `❌ [RemoteUserAccess] No matching user record for authenticated email ${targetEmail}`
        );
        res.status(403).json({
          success: false,
          error: 'Forbidden: authenticated user not recognized by desktop app',
        });
        return false;
      }

      if (!hasAnywhereAccess) {
        console.warn(
          `🚫 [RemoteUserAccess] Anywhere Access disabled for ${targetEmail}; blocking request`
        );
        res.status(403).json({
          success: false,
          error: 'Anywhere Access is disabled for this account. Enable it from the desktop app.',
        });
        return false;
      }

      return true;
    } catch (error: any) {
      console.error(
        `❌ [RemoteUserAccess] Failed to verify anywhere access for ${targetEmail}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to verify Anywhere Access setting',
      });
      return false;
    }
  };

  /**
   * GET /remote-user-access/agents
   * List all agents for the authenticated user
   *
   * Returns all user agents with metadata and remote access status
   */
  const getRemoteAgentsHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      console.log(
        `📋 [RemoteUserAccess] Getting agents for OAuth user: ${cloudflareReq.userEmail}`
      );

      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = await getCurrentUserEmail();
      if (currentUserEmail && currentUserEmail !== cloudflareReq.userEmail) {
        console.error(
          `❌ [Security] OAuth email ${cloudflareReq.userEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: authenticated email does not match desktop app owner',
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${cloudflareReq.userEmail}`);
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) {
        return;
      }

      // Get all agents - with user-level anywhere access, all agents are available
      const agents = await agentManagementService.getAllAgents();

      // Return all agents with basic info (user has anywhere access enabled if they reached this endpoint)
      const publicAgents = agents.map(agent => ({
        id: agent.id,
        name: agent.name,
        shortDescription: agent.shortDescription,
        description: agent.description,
        picture: agent.picture,
        tags: agent.tags,
        examplePhrases: agent.examplePhrases,
        version: agent.version,
      }));

      res.json({
        success: true,
        agents: publicAgents,
        totalCount: publicAgents.length,
        userEmail: cloudflareReq.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [RemoteUserAccess] Failed to get agents:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve agents',
      });
    }
  };

  /**
   * GET /remote-user-access/chats
   * List all conversation summaries for the authenticated user
   *
   * Query parameters:
   * - limit: number of conversations to return (default: 20)
   * - offset: number of newest matching conversations to skip (default: 0)
   * - agentId: filter by specific agent
   * - sortBy: 'lastActivity' | 'startTime' | 'title'
   * - sortOrder: 'asc' | 'desc'
   */
  const getRemoteChatsHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      console.log(`💬 [RemoteUserAccess] Getting chats for OAuth user: ${cloudflareReq.userEmail}`);

      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = await getCurrentUserEmail();
      if (currentUserEmail && currentUserEmail !== cloudflareReq.userEmail) {
        console.error(
          `❌ [Security] OAuth email ${cloudflareReq.userEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: authenticated email does not match desktop app owner',
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${cloudflareReq.userEmail}`);
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) {
        return;
      }

      const query: SessionHistoryQuery = {
        agentId: req.query.agentId as string | undefined,
        limit: parseNonNegativeIntQuery(req.query.limit, 20),
        offset: parseNonNegativeIntQuery(req.query.offset, 0),
        sortBy: (req.query.sortBy as any) || 'lastActivity',
        sortOrder: (req.query.sortOrder as any) || 'desc',
        includeMessages: false, // Don't include full messages in list view
        includeToolExecutions: false, // Don't include tool executions in list view
        remoteAuthUserEmail:
          typeof req.query.remoteAuthUserEmail === 'string' &&
          req.query.remoteAuthUserEmail.trim().length > 0
            ? req.query.remoteAuthUserEmail.trim()
            : undefined,
      };

      const result = await sessionsService.getRecentConversations(query);
      const allAgents = await agentManagementService.getAllAgents();
      const chatEnabledAgents = new Set<string>();

      // With user-level anywhere access, all agents are available
      for (const agent of allAgents) {
        chatEnabledAgents.add(agent.id);
      }

      const filteredConversations = (result.conversations || []).map(conversation => {
        const sessionContext =
          typeof conversation.sessionContext === 'object' && conversation.sessionContext !== null
            ? ({ ...(conversation.sessionContext as Record<string, unknown>) } as Record<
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
            String(conversation.agentId ?? ''),
            String(conversation.id ?? '')
          );
        }
        return sessionContext ? { ...conversation, sessionContext } : conversation;
      });

      res.json({
        success: true,
        conversations: filteredConversations,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime,
        hasMore: result.hasMore,
        userEmail: cloudflareReq.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [RemoteUserAccess] Failed to get chats:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve conversations',
      });
    }
  };

  /**
   * GET /remote-user-access/chats/:sessionId?agentId=xxx
   * Get full conversation details by session ID.
   *
   * agentId is accepted only as an optional hint; sessions/{sessionId}/session-config.json
   * is the canonical owner for restore.
   */
  const getRemoteChatDetailsHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      const { sessionId } = req.params;
      const agentId = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : null;

      console.log(
        `💬 [RemoteUserAccess] Getting chat details for session: ${sessionId}, agent hint: ${agentId ?? 'none'}, OAuth user: ${cloudflareReq.userEmail}`
      );

      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = await getCurrentUserEmail();
      if (currentUserEmail && currentUserEmail !== cloudflareReq.userEmail) {
        console.error(
          `❌ [Security] OAuth email ${cloudflareReq.userEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: authenticated email does not match desktop app owner',
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${cloudflareReq.userEmail}`);
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) {
        return;
      }

      const conversation = await sessionsService.getConversationById(sessionId, agentId, {
        includeMessages: parseBooleanQuery(req.query.includeMessages, true),
        includeToolExecutions: parseBooleanQuery(req.query.includeToolExecutions, true),
        includeFullToolData: parseBooleanQuery(req.query.includeFullToolData, false),
        messageLimit: parseOptionalNonNegativeIntQuery(req.query.messageLimit) ?? 100,
        messageOffset: parseOptionalNonNegativeIntQuery(req.query.messageOffset),
        toolExecutionLimit: parseOptionalNonNegativeIntQuery(req.query.toolExecutionLimit) ?? 100,
        toolExecutionOffset: parseOptionalNonNegativeIntQuery(req.query.toolExecutionOffset),
      });

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: 'Conversation not found',
        });
      }

      res.json({
        success: true,
        conversation,
        userEmail: cloudflareReq.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [RemoteUserAccess] Failed to get chat details:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve conversation details',
      });
    }
  };

  /**
   * GET /remote-user-access/health
   * Health check endpoint (no authentication required)
   */
  const healthCheckHandler: RequestHandler = (_req, res) => {
    res.json({
      success: true,
      service: 'remote-user-access',
      status: 'healthy',
      timestamp: new Date().toISOString(),
    });
  };

  // Register routes with rate limiting and authentication
  router.get('/agents', rateLimitMiddleware, requireCloudflareIdentity, getRemoteAgentsHandler);

  router.get('/chats', rateLimitMiddleware, requireCloudflareIdentity, getRemoteChatsHandler);

  router.get(
    '/chats/:sessionId',
    rateLimitMiddleware,
    requireCloudflareIdentity,
    getRemoteChatDetailsHandler
  );

  // Health check (no auth required, but rate limited)
  router.get('/health', rateLimitMiddleware, healthCheckHandler);

  // Add 404 handler after all routes are registered
  baseRouter.add404Handler();

  return router;
}
interface CloudflareAuthenticatedRequest extends Request {
  userEmail?: string;
}
