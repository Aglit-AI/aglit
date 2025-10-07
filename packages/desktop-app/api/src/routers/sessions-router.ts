import { SessionHistoryQuery } from '@aglit-ai/types';
import { Request, Response } from 'express';
import { SessionsService } from '../services/sessions-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface SessionHistoryRouterDependencies {
  sessionHistoryService: SessionsService;
}

/**
 * Router for session history endpoints
 * Provides access to conversation history reconstructed from filesystem sessions
 */
export function createSessionHistoryRouter(
  deps: SessionHistoryRouterDependencies,
  config?: BaseRouterConfig
) {
  const { sessionHistoryService } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'sessions'
  });

  /**
   * GET /sessions/recent
   * Get recent conversations across all agents
   */
  const getRecentConversationsHandler = async (req: Request, res: Response) => {
    try {
      const query: SessionHistoryQuery = {
        agentId: req.query.agentId as string | undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 20,
        sortBy: (req.query.sortBy as any) || 'lastActivity',
        sortOrder: (req.query.sortOrder as any) || 'desc',
        includeMessages: req.query.includeMessages === 'true',
        includeToolExecutions: req.query.includeToolExecutions === 'true'
      };

      const result = await sessionHistoryService.getRecentConversations(query);

      res.json({
        success: true,
        ...result
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to get recent conversations:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get recent conversations'
      });
    }
  };

  /**
   * GET /sessions/agent/:agentId
   * Get conversations for a specific agent
   */
  const getAgentConversationsHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;

      const query: SessionHistoryQuery = {
        agentId,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 20,
        sortBy: (req.query.sortBy as any) || 'lastActivity',
        sortOrder: (req.query.sortOrder as any) || 'desc',
        includeMessages: req.query.includeMessages === 'true',
        includeToolExecutions: req.query.includeToolExecutions === 'true'
      };

      const result = await sessionHistoryService.getRecentConversations(query);

      res.json({
        success: true,
        ...result
      });
    } catch (error: any) {
      console.error(`❌ [SessionHistoryRouter] Failed to get conversations for agent ${req.params.agentId}:`, error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get agent conversations'
      });
    }
  };

  /**
   * GET /sessions/:sessionId
   * Get full conversation details for a specific session
   */
  const getSessionConversationHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;
      const agentId = req.query.agentId as string;

      if (!agentId) {
        res.status(400).json({
          success: false,
          error: 'agentId query parameter is required'
        });
        return;
      }

      const conversation = await sessionHistoryService.getConversationById(sessionId, agentId);

      if (!conversation) {
        res.status(404).json({
          success: false,
          error: `Session not found: ${sessionId} for agent: ${agentId}`
        });
        return;
      }

      res.json({
        success: true,
        conversation
      });
    } catch (error: any) {
      console.error(`❌ [SessionHistoryRouter] Failed to get session ${req.params.sessionId}:`, error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get session conversation'
      });
    }
  };

  /**
   * POST /sessions/refresh
   * Force refresh of session history cache
   */
  const refreshSessionHistoryHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, sessionId } = req.body;

      if (agentId && sessionId) {
        // Refresh specific session
        await sessionHistoryService.refreshSession(agentId, sessionId);
        res.json({
          success: true,
          message: `Refreshed session: ${sessionId} for agent: ${agentId}`
        });
      } else {
        // Clear entire cache
        sessionHistoryService.clearCache();
        res.json({
          success: true,
          message: 'Session history cache cleared'
        });
      }
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to refresh session history:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to refresh session history'
      });
    }
  };

  /**
   * DELETE /sessions/all
   * Delete all agent session data from filesystem
   */
  const deleteAllSessionsHandler = async (req: Request, res: Response) => {
    try {
      const deletedCount = await sessionHistoryService.deleteAllSessions();

      res.json({
        success: true,
        deletedCount,
        message: `Deleted ${deletedCount} session(s)`
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to delete all sessions:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to delete all sessions'
      });
    }
  };

  /**
   * GET /sessions/:sessionId/errors
   * Get errored tool executions for a specific session
   */
  const getSessionErrorsHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;
      const agentId = req.query.agentId as string;

      if (!agentId) {
        res.status(400).json({
          success: false,
          error: 'agentId query parameter is required'
        });
        return;
      }

      const conversation = await sessionHistoryService.getConversationById(sessionId, agentId);

      if (!conversation) {
        res.status(404).json({
          success: false,
          error: `Session not found: ${sessionId} for agent: ${agentId}`
        });
        return;
      }

      // Filter for only errored tool executions
      const erroredTools = conversation.toolExecutions.filter(tool => tool.isError);

      res.json({
        success: true,
        sessionId,
        agentId,
        errorCount: erroredTools.length,
        errors: erroredTools.map(tool => ({
          toolName: tool.toolName,
          timestamp: tool.timestamp,
          arguments: tool.arguments,
          result: tool.result,
          metadata: tool.metadata
        }))
      });
    } catch (error: any) {
      console.error(`❌ [SessionHistoryRouter] Failed to get session errors for ${req.params.sessionId}:`, error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get session errors'
      });
    }
  };

  /**
   * GET /sessions/summaries
   * Get conversation summaries (lightweight version for sidebar)
   */
  const getConversationSummariesHandler = async (req: Request, res: Response) => {
    try {
      const query: SessionHistoryQuery = {
        agentId: req.query.agentId as string | undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
        sortBy: 'lastActivity',
        sortOrder: 'desc',
        includeMessages: false,      // Don't include full messages for summaries
        includeToolExecutions: false  // Don't include tool executions for summaries
      };

      const result = await sessionHistoryService.getRecentConversations(query);

      // Transform to summaries (lighter weight)
      const summaries = result.conversations.map(conv => {
        const fullConv = conv as any;
        const hasPendingApproval = Boolean((fullConv?.metadata && fullConv.metadata.hasPendingApproval) || false);
        const pausedAction = fullConv?.pausedAction ?? null;
        return {
          id: conv.id,
          agentId: conv.agentId,
          agentName: conv.agentName,
          title: conv.title,
          lastActivity: conv.lastActivity,
          messageCount: 0, // Not included in summary mode
          toolExecutionCount: 0, // Not included in summary mode
          hasErrors: false, // Not included in summary mode
          hasPendingApproval,
          pausedAction,
          preview: undefined // Not included in summary mode
        };
      });

      res.json({
        success: true,
        summaries,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to get conversation summaries:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get conversation summaries'
      });
    }
  };

  // Register routes
  baseRouter.registerRoutes([
    {
      path: '/recent',
      method: 'GET',
      handler: getRecentConversationsHandler
    },
    {
      path: '/summaries',
      method: 'GET',
      handler: getConversationSummariesHandler
    },
    {
      path: '/agent/:agentId',
      method: 'GET',
      handler: getAgentConversationsHandler
    },
    {
      path: '/:sessionId',
      method: 'GET',
      handler: getSessionConversationHandler
    },
    {
      path: '/:sessionId/errors',
      method: 'GET',
      handler: getSessionErrorsHandler
    },
    {
      path: '/refresh',
      method: 'POST',
      handler: refreshSessionHistoryHandler
    },
    {
      path: '/all',
      method: 'DELETE',
      handler: deleteAllSessionsHandler
    }
  ]);

  console.log('✅ [SessionHistoryRouter] Registered session history routes');

  return baseRouter.getRouter();
}
