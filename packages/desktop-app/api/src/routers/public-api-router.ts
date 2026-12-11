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

import { withLatestTurnFailures } from '../services/task/task-session-lifecycle';
import { Request, Response } from 'express';
import { SessionHistoryQuery } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { getActiveProviderInvocations } from '../services/chat/chat-orchestrator-service';
import { DurableTaskRuntimeStore } from '../runtime/desktop-task-runtime';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import {
  buildActiveSessionStateMap,
  serializeRecentConversationSummaries,
} from '@aglit-ai/runtime-api/node/conversations/recent-conversation-summary';
import { ConversationSearchService } from '../services/chat/conversation-search-service';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { oauthAuth, AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';

/**
 * Dependencies for public API router
 */
export interface PublicApiRouterDependencies {
  employeeManagementService: EmployeeManagementService;
  sessionsService: ChatHistoryService;
  conversationSearchService?: ConversationSearchService;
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
    employeeManagementService,
    sessionsService,
    conversationSearchService,
    storageManager,
    remoteAccessService,
  } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'public',
    enableCSRF: false, // Disable automatic CSRF, we'll handle middleware manually
  });

  // Get the raw Express router to add routes with custom middleware
  // Don't add 404 handler yet - we'll do that after all routes are registered
  const router = baseRouter.getRawRouter();

  // Create middleware chain: rate limit → auth → plan gate → CSRF
  const authMiddleware = oauthAuth(storageManager, false);
  const rateLimitMiddleware = standardRateLimit;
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
      console.error('❌ [PublicAPI] Failed to get current user email:', error);
      return null;
    }
  };

  /**
   * GET /public/agents
   * List all agents for the authenticated user
   *
   * Returns all user agents with metadata and remote access status
   */
  const getPublicAgentsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = (await getCurrentUserEmail())?.trim().toLowerCase() || '';
      const requestUserEmail = req.userEmail?.trim().toLowerCase() || '';
      if (currentUserEmail && currentUserEmail !== requestUserEmail) {
        console.error(
          `❌ [Security] OAuth email ${requestUserEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: OAuth email does not match desktop app owner',
        });
      }

      // Get all agents
      const agents = await employeeManagementService.getAllAgents(true);

      // Enhance agents with remote access status if service is available
      let enhancedAgents = agents;
      if (remoteAccessService) {
        // OPTIMIZATION: Read all remote access mappings once instead of per-agent
        // This avoids redundant disk I/O (was reading all mappings 15 times for 15 agents)
        const allMappings = await remoteAccessService.getAllRemoteAccessMappings();
        const mappingsByEmployeeId = new Map(allMappings.map(m => [m.employeeId, m]));

        enhancedAgents = agents.map(agent => {
          const agentRecord = agent as any;
          const remoteMapping = mappingsByEmployeeId.get(agent.id);
          const agentRemotePublicChatUrl =
            typeof agentRecord.remotePublicChatUrl === 'string'
              ? agentRecord.remotePublicChatUrl
              : null;
          const agentRemotePublicChatDomain =
            typeof agentRecord.remotePublicChatDomain === 'string'
              ? agentRecord.remotePublicChatDomain
              : undefined;
          const remotePublicChatEnabled =
            agentRecord.remotePublicChatEnabled === true ||
            (remoteMapping?.publicChatEnabled ?? false) ||
            Boolean(remoteMapping?.publicChatUrl) ||
            Boolean(agentRemotePublicChatUrl);
          const remotePublicChatUrl =
            remoteMapping?.publicChatUrl ?? agentRemotePublicChatUrl ?? null;
          const remoteAccessEnabled =
            remoteMapping?.enabled === true ||
            remotePublicChatEnabled ||
            Boolean(remoteMapping?.domain);

          return {
            ...agent,
            remoteAccessEnabled,
            remotePublicChatDomain: remoteMapping?.domain ?? agentRemotePublicChatDomain,
            remotePublicChatUrl,
            remotePublicChatEnabled,
          };
        });
      }

      // Filter out sensitive data for public API
      // When user has anywhere access enabled, return ALL agents (not filtered by remotePublicChatEnabled)
      // remotePublicChatEnabled is only for publicly shareable chat URLs (different feature)
      const publicAgents = enhancedAgents.map(agent => ({
        id: agent.id,
        name: agent.name,
        shortDescription: agent.shortDescription,
        description: agent.description,
        picture: agent.picture,
        tags: agent.tags,
        examplePhrases: agent.examplePhrases,
        version: agent.version,
        remotePublicChatEnabled: Boolean((agent as any).remotePublicChatEnabled),
        remotePublicChatDomain: (agent as any).remotePublicChatDomain ?? null,
        remotePublicChatUrl: (agent as any).remotePublicChatUrl ?? null,
      }));

      res.json({
        success: true,
        agents: publicAgents,
        totalCount: publicAgents.length,
        userEmail: req.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to get agents:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve agents',
      });
    }
  };

  /**
   * GET /public/chats
   * List all conversation summaries for the authenticated user
   *
   * Query parameters:
   * - limit: number of conversations to return (default: 20)
   * - offset: number of newest matching conversations to skip (default: 0)
   * - employeeId: filter by specific agent
   * - sortBy: 'lastActivity' | 'startTime' | 'title'
   * - sortOrder: 'asc' | 'desc'
   */
  const getPublicChatsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      console.log(`💬 [PublicAPI] Getting chats for OAuth user: ${req.userEmail}`);

      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = (await getCurrentUserEmail())?.trim().toLowerCase() || '';
      const requestUserEmail = req.userEmail?.trim().toLowerCase() || '';
      if (currentUserEmail && currentUserEmail !== requestUserEmail) {
        console.error(
          `❌ [Security] OAuth email ${requestUserEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: OAuth email does not match desktop app owner',
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${requestUserEmail}`);

      const query: SessionHistoryQuery = {
        employeeId: req.query.employeeId as string | undefined,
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

      // Get active sessions (SSOT for status and hasPendingApproval)
      const durableRuns = await container.resolve(DurableTaskRuntimeStore).list(500);
      const activeSessionMap = buildActiveSessionStateMap(
        getActiveProviderInvocations(),
        durableRuns
      );

      // Transform conversations to include status field
      const conversations = result.conversations || [];
      const conversationsWithStatus = serializeRecentConversationSummaries(
        await withLatestTurnFailures(conversations),
        activeSessionMap
      );

      res.json({
        success: true,
        conversations: conversationsWithStatus,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime,
        hasMore: result.hasMore,
        userEmail: req.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to get chats:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve conversations',
      });
    }
  };

  /**
   * GET /public/chats/:sessionId?employeeId=xxx
   * Get full conversation details by session ID.
   *
   * employeeId is accepted only as an optional hint; sessions/{sessionId}/session-config.json
   * is the canonical owner for restore.
   */
  const getPublicChatDetailsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { sessionId } = req.params;
      const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : null;

      console.log(
        `💬 [PublicAPI] Getting chat details for session: ${sessionId}, agent hint: ${employeeId ?? 'none'}, OAuth user: ${req.userEmail}`
      );

      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = (await getCurrentUserEmail())?.trim().toLowerCase() || '';
      const requestUserEmail = req.userEmail?.trim().toLowerCase() || '';
      if (currentUserEmail && currentUserEmail !== requestUserEmail) {
        console.error(
          `❌ [Security] OAuth email ${requestUserEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: OAuth email does not match desktop app owner',
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${requestUserEmail}`);

      const conversation = await sessionsService.getConversationById(sessionId, employeeId, {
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
        userEmail: req.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to get chat details:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to retrieve conversation details',
      });
    }
  };

  /**
   * GET /public/chats/search
   * Search conversations using full-text search
   *
   * Query parameters:
   * - q: search query (required)
   * - limit: number of results to return (default: 20)
   */
  const searchChatsHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const query = req.query.q as string;
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;

      console.log(
        `🔍 [PublicAPI] Searching chats for OAuth user: ${req.userEmail}, query: ${query}`
      );

      if (!query || query.trim().length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Search query (q) is required',
        });
      }

      // Verify OAuth email matches the desktop app owner
      const currentUserEmail = (await getCurrentUserEmail())?.trim().toLowerCase() || '';
      const requestUserEmail = req.userEmail?.trim().toLowerCase() || '';
      if (currentUserEmail && currentUserEmail !== requestUserEmail) {
        console.error(
          `❌ [Security] OAuth email ${requestUserEmail} does not match desktop app owner ${currentUserEmail}`
        );
        return res.status(403).json({
          success: false,
          error: 'Forbidden: OAuth email does not match desktop app owner',
        });
      }

      console.log(`✅ [Security] OAuth email validated: ${requestUserEmail}`);

      if (!conversationSearchService) {
        return res.status(503).json({
          success: false,
          error: 'Search service is not available',
        });
      }

      const results = await conversationSearchService.search(query, limit);

      res.json({
        success: true,
        results,
        query,
        count: results.length,
        userEmail: req.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [PublicAPI] Failed to search chats:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to search conversations',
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
      timestamp: new Date().toISOString(),
    });
  };

  // Register routes with rate limiting and authentication
  // Note: Plan gate is not needed - Cloudflare Worker already validated remote access is enabled
  router.get('/agents', rateLimitMiddleware, authMiddleware, getPublicAgentsHandler as any);

  router.get('/chats', rateLimitMiddleware, authMiddleware, getPublicChatsHandler as any);

  // Search must be registered before :sessionId to avoid route conflicts
  router.get('/chats/search', rateLimitMiddleware, authMiddleware, searchChatsHandler as any);

  router.get(
    '/chats/:sessionId',
    rateLimitMiddleware,
    authMiddleware,
    getPublicChatDetailsHandler as any
  );

  // Health check (no auth required, but rate limited)
  router.get('/health', rateLimitMiddleware, healthCheckHandler as any);

  // Add 404 handler after all routes are registered
  baseRouter.add404Handler();

  return router;
}
