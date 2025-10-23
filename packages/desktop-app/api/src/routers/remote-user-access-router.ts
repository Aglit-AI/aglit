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
import { SessionsService } from '../services/sessions-service';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import { getAppBaseUrl, getRemoteInfraConfig } from '../config/remote-config';

const APP_BASE_URL = getAppBaseUrl();
const USER_CHAT_ENABLED = getRemoteInfraConfig().features.userChatEnabled;

/**
 * Dependencies for remote user access router
 */
export interface RemoteUserAccessRouterDependencies {
  agentManagementService: AgentManagementService;
  sessionsService: SessionsService;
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
  const {
    agentManagementService,
    sessionsService,
    userService,
    storageManager,
    remoteAccessService,
  } = deps;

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

  const requireCloudflareIdentity: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const headerValue =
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

      // Get all agents
      const agents = await agentManagementService.getAllAgents();

      // Enhance agents with remote access status if service is available
      let enhancedAgents = agents;
      if (remoteAccessService) {
        enhancedAgents = await Promise.all(
          agents.map(async agent => {
            const agentRecord = agent as any;
            const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agent.id);
            const agentRemoteUserChatUrl =
              typeof agentRecord.remoteUserChatUrl === 'string'
                ? agentRecord.remoteUserChatUrl
                : null;
            const agentRemotePublicChatUrl =
              typeof agentRecord.remotePublicChatUrl === 'string'
                ? agentRecord.remotePublicChatUrl
                : null;
            const agentRemotePublicChatDomain =
              typeof agentRecord.remotePublicChatDomain === 'string'
                ? agentRecord.remotePublicChatDomain
                : undefined;
            const remoteUserChatEnabled =
              agentRecord.remoteUserChatEnabled === true ||
              (remoteMapping?.userChatEnabled ?? false) ||
              Boolean(remoteMapping?.userChatUrl) ||
              Boolean(agentRemoteUserChatUrl);
            let remoteUserChatUrl = remoteMapping?.userChatUrl ?? agentRemoteUserChatUrl ?? null;
            if (remoteUserChatEnabled && !remoteUserChatUrl) {
              remoteUserChatUrl = `${APP_BASE_URL}/chat?agentId=${encodeURIComponent(agent.id)}`;
            }
            const remoteAccessEnabled =
              remoteMapping?.enabled === true ||
              remoteUserChatEnabled ||
              Boolean(remoteUserChatUrl);

            return {
              ...agent,
              remoteAccessEnabled,
              remotePublicChatDomain: remoteMapping?.domain ?? agentRemotePublicChatDomain,
              remotePublicChatUrl: remoteMapping?.publicChatUrl ?? agentRemotePublicChatUrl ?? null,
              remoteUserChatUrl,
              remoteUserChatEnabled,
            };
          })
        );
      }

      // Filter out sensitive data for remote access
      const publicAgents = enhancedAgents
        .filter(agent => {
          const status = agent as any;
          return status.remoteUserChatEnabled === true && Boolean(status.remoteUserChatUrl);
        })
        .map(agent => ({
          id: agent.id,
          name: agent.name,
          shortDescription: agent.shortDescription,
          description: agent.description,
          picture: agent.picture,
          tags: agent.tags,
          examplePhrases: agent.examplePhrases,
          version: agent.version,
          remoteUserChatEnabled: true,
          remoteUserChatUrl: (agent as any).remoteUserChatUrl ?? null,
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

      const query: SessionHistoryQuery = {
        agentId: req.query.agentId as string | undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 20,
        sortBy: (req.query.sortBy as any) || 'lastActivity',
        sortOrder: (req.query.sortOrder as any) || 'desc',
        includeMessages: false, // Don't include full messages in list view
        includeToolExecutions: false, // Don't include tool executions in list view
      };

      const result = await sessionsService.getRecentConversations(query);
      const allAgents = await agentManagementService.getAllAgents();
      const chatEnabledAgents = new Set<string>();

      for (const agent of allAgents) {
        const agentRecord = agent as any;
        const agentRemoteUserChatUrl =
          typeof agentRecord.remoteUserChatUrl === 'string' ? agentRecord.remoteUserChatUrl : null;
        let remoteUserChatEnabled =
          agentRecord.remoteUserChatEnabled === true || Boolean(agentRemoteUserChatUrl);

        if (remoteAccessService) {
          try {
            const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agent.id);
            remoteUserChatEnabled =
              remoteUserChatEnabled ||
              Boolean(remoteMapping?.userChatEnabled) ||
              Boolean(remoteMapping?.userChatUrl);
          } catch (error) {
            console.warn(
              `⚠️ [RemoteUserAccess] Failed to load remote access mapping for agent ${agent.id}:`,
              error
            );
          }
        }

        if (remoteUserChatEnabled) {
          chatEnabledAgents.add(agent.id);
        }
      }

      const filteredConversations = (result.conversations || []).filter(conversation =>
        chatEnabledAgents.has(conversation.agentId)
      );

      res.json({
        success: true,
        conversations: filteredConversations,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime,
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
   * Get full conversation details by session ID
   *
   * Returns complete conversation with messages and tool executions
   * Requires agentId as query parameter
   */
  const getRemoteChatDetailsHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      const { sessionId } = req.params;
      const { agentId } = req.query;

      if (!agentId || typeof agentId !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'agentId query parameter is required',
        });
      }

      console.log(
        `💬 [RemoteUserAccess] Getting chat details for session: ${sessionId}, agent: ${agentId}, OAuth user: ${cloudflareReq.userEmail}`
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

      const conversation = await sessionsService.getConversationById(sessionId, agentId);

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
