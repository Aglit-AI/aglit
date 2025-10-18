/**
 * Public API Router
 *
 * Provides public endpoints for authenticated users with paid plans to:
 * - List their agents
 * - List their conversation history
 *
 * All endpoints require:
 * 1. OAuth authentication (Bearer token)
 * 2. Paid plan (Pro/Business/Enterprise)
 * 3. Full remote access enabled
 */

import { Request, Response } from 'express';
import { SessionHistoryQuery } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { SessionsService } from '../services/sessions-service';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { oauthAuth, AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { strictPlanGate } from '../middleware/plan-gate-middleware';
import { standardRateLimit } from '../middleware/rate-limit-middleware';

/**
 * Dependencies for public API router
 */
export interface PublicApiRouterDependencies {
  agentManagementService: AgentManagementService;
  sessionsService: SessionsService;
  userService: UserInformationService;
  storageManager: FileStorageManager;
  remoteAccessService?: RemoteAccessService;
}

/**
 * Create public API router with secured endpoints
 */
export function createPublicApiRouter(
  deps: PublicApiRouterDependencies,
  config?: BaseRouterConfig
) {
  const {
    agentManagementService,
    sessionsService,
    userService,
    storageManager,
    remoteAccessService
  } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'public',
    enableCSRF: false // Disable automatic CSRF, we'll handle middleware manually
  });

  // Get the Express router to add routes with custom middleware
  const router = baseRouter.getRouter();

  // Create middleware chain: rate limit → auth → plan gate → CSRF
  const authMiddleware = oauthAuth(storageManager, false);
  const planGateMiddleware = strictPlanGate(userService);
  const rateLimitMiddleware = standardRateLimit;

  /**
   * GET /public/agents
   * List all agents for the authenticated user
   *
   * Returns all user agents with metadata and remote access status
   */
  const getPublicAgentsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      console.log(`📋 [PublicAPI] Getting agents for OAuth user: ${req.userEmail}`);

      // Validate OAuth email matches logged-in user
      const currentUser = await userService.getUserByEmail(req.userEmail!);
      if (!currentUser) {
        console.error(`❌ [Security] OAuth email ${req.userEmail} not found in desktop app`);
        return res.status(403).json({
          success: false,
          error: 'OAuth email does not match any user in desktop app'
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${req.userEmail}`);

      // Get all agents
      const agents = await agentManagementService.getAllAgents();

      // Enhance agents with remote access status if service is available
      let enhancedAgents = agents;
      if (remoteAccessService) {
        enhancedAgents = await Promise.all(
          agents.map(async agent => {
            const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agent.id);
            return {
              ...agent,
              remoteAccessEnabled: remoteMapping?.enabled || false,
              remoteAccessDomain: remoteMapping?.domain || undefined,
            };
          })
        );
      }

      // Filter out sensitive data for public API
      const publicAgents = enhancedAgents.map(agent => ({
        id: agent.id,
        name: agent.name,
        shortDescription: agent.shortDescription,
        description: agent.description,
        picture: agent.picture,
        tags: agent.tags,
        examplePhrases: agent.examplePhrases,
        version: agent.version,
        remoteAccessEnabled: (agent as any).remoteAccessEnabled,
        remoteAccessDomain: (agent as any).remoteAccessDomain,
        // Exclude sensitive fields like systemPrompt, toolIds, etc.
      }));

      res.json({
        success: true,
        agents: publicAgents,
        totalCount: publicAgents.length,
        userEmail: req.userEmail
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to get agents:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve agents'
      });
    }
  };

  /**
   * GET /public/chats
   * List all conversation summaries for the authenticated user
   *
   * Query parameters:
   * - limit: number of conversations to return (default: 20)
   * - agentId: filter by specific agent
   * - sortBy: 'lastActivity' | 'startTime' | 'title'
   * - sortOrder: 'asc' | 'desc'
   */
  const getPublicChatsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      console.log(`💬 [PublicAPI] Getting chats for OAuth user: ${req.userEmail}`);

      // Validate OAuth email matches logged-in user
      const currentUser = await userService.getUserByEmail(req.userEmail!);
      if (!currentUser) {
        console.error(`❌ [Security] OAuth email ${req.userEmail} not found in desktop app`);
        return res.status(403).json({
          success: false,
          error: 'OAuth email does not match any user in desktop app'
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${req.userEmail}`);

      const query: SessionHistoryQuery = {
        agentId: req.query.agentId as string | undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 20,
        sortBy: (req.query.sortBy as any) || 'lastActivity',
        sortOrder: (req.query.sortOrder as any) || 'desc',
        includeMessages: false, // Don't include full messages in list view
        includeToolExecutions: false // Don't include tool executions in list view
      };

      const result = await sessionsService.getRecentConversations(query);

      res.json({
        success: true,
        conversations: result.conversations,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime,
        userEmail: req.userEmail
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to get chats:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve conversations'
      });
    }
  };

  /**
   * GET /public/chats/:sessionId?agentId=xxx
   * Get full conversation details by session ID
   *
   * Returns complete conversation with messages and tool executions
   * Requires agentId as query parameter
   */
  const getPublicChatDetailsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { sessionId } = req.params;
      const { agentId } = req.query;

      if (!agentId || typeof agentId !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'agentId query parameter is required'
        });
      }

      console.log(`💬 [PublicAPI] Getting chat details for session: ${sessionId}, agent: ${agentId}, OAuth user: ${req.userEmail}`);

      // Validate OAuth email matches logged-in user
      const currentUser = await userService.getUserByEmail(req.userEmail!);
      if (!currentUser) {
        console.error(`❌ [Security] OAuth email ${req.userEmail} not found in desktop app`);
        return res.status(403).json({
          success: false,
          error: 'OAuth email does not match any user in desktop app'
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${req.userEmail}`);

      const conversation = await sessionsService.getConversationById(sessionId, agentId);

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: 'Conversation not found'
        });
      }

      res.json({
        success: true,
        conversation,
        userEmail: req.userEmail
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to get chat details:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve conversation details'
      });
    }
  };

  /**
   * GET /public/health
   * Health check endpoint (no authentication required)
   */
  const healthCheckHandler = async (_req: Request, res: Response) => {
    res.json({
      success: true,
      service: 'public-api',
      status: 'healthy',
      timestamp: new Date().toISOString()
    });
  };

  // Register routes with rate limiting, authentication, and plan-gate middleware
  router.get(
    '/agents',
    rateLimitMiddleware,
    authMiddleware,
    planGateMiddleware,
    getPublicAgentsHandler as any
  );

  router.get(
    '/chats',
    rateLimitMiddleware,
    authMiddleware,
    planGateMiddleware,
    getPublicChatsHandler as any
  );

  router.get(
    '/chats/:sessionId',
    rateLimitMiddleware,
    authMiddleware,
    planGateMiddleware,
    getPublicChatDetailsHandler as any
  );

  // Health check (no auth required, but rate limited)
  router.get('/health', rateLimitMiddleware, healthCheckHandler as any);

  return router;
}
