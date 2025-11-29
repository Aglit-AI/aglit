import { ConversationSummary, SessionHistoryQuery } from '@aglit-ai/types';
import { Request, Response } from 'express';
import * as fs from 'fs';
import multer from 'multer';
import * as os from 'os';
import * as path from 'path';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import { ConversationSearchService } from '../services/chat/conversation-search-service';
import { isWhisperAvailable, transcribeAudio } from '../services/whisper-bridge';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface SessionHistoryRouterDependencies {
  sessionHistoryService: ChatHistoryService;
  conversationSearchService: ConversationSearchService;
}

/**
 * Router for session history endpoints
 * Provides access to conversation history reconstructed from filesystem sessions
 */
// Configure multer for file uploads (audio files)
const upload = multer({
  storage: multer.diskStorage({
    destination: (
      _req: Request,
      _file: Express.Multer.File,
      cb: (error: Error | null, destination: string) => void
    ) => {
      const tempDir = path.join(os.tmpdir(), 'aglit-audio-uploads');
      fs.mkdirSync(tempDir, { recursive: true });
      cb(null, tempDir);
    },
    filename: (
      _req: Request,
      file: Express.Multer.File,
      cb: (error: Error | null, filename: string) => void
    ) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
      cb(null, `audio-${uniqueSuffix}${path.extname(file.originalname)}`);
    },
  }),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB limit
  },
  fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    // Only accept webm audio files
    const allowedMimes = ['audio/webm', 'audio/wav', 'audio/mp3', 'audio/mpeg'];
    if (allowedMimes.includes(file.mimetype) || file.originalname.endsWith('.webm')) {
      cb(null, true);
    } else {
      cb(new Error('Only webm, wav, and mp3 audio files are supported'));
    }
  },
});

export function createSessionHistoryRouter(
  deps: SessionHistoryRouterDependencies,
  config?: BaseRouterConfig
) {
  const { sessionHistoryService, conversationSearchService } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'sessions',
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
        // Default to true to ensure tool executions are always loaded
        includeToolExecutions: req.query.includeToolExecutions !== 'false',
      };

      console.log('[SessionsRouter] getRecentConversations query:', {
        includeToolExecutions: query.includeToolExecutions,
        includeToolExecutionsRaw: req.query.includeToolExecutions,
        agentId: query.agentId,
        limit: query.limit,
      });

      const result = await sessionHistoryService.getRecentConversations(query);

      res.json({
        success: true,
        ...result,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to get recent conversations:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get recent conversations',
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
        includeToolExecutions: req.query.includeToolExecutions === 'true',
      };

      const result = await sessionHistoryService.getRecentConversations(query);

      res.json({
        success: true,
        ...result,
      });
    } catch (error: any) {
      console.error(
        `❌ [SessionHistoryRouter] Failed to get conversations for agent ${req.params.agentId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get agent conversations',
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
          error: 'agentId query parameter is required',
        });
        return;
      }

      const conversation = await sessionHistoryService.getConversationById(sessionId, agentId);

      if (!conversation) {
        res.status(404).json({
          success: false,
          error: `Session not found: ${sessionId} for agent: ${agentId}`,
        });
        return;
      }

      res.json({
        success: true,
        conversation,
      });
    } catch (error: any) {
      console.error(
        `❌ [SessionHistoryRouter] Failed to get session ${req.params.sessionId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get session conversation',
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
          message: `Refreshed session: ${sessionId} for agent: ${agentId}`,
        });
      } else {
        // Clear entire cache
        sessionHistoryService.clearCache();
        res.json({
          success: true,
          message: 'Session history cache cleared',
        });
      }
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to refresh session history:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to refresh session history',
      });
    }
  };

  /**
   * PATCH /sessions/:sessionId/title
   * Update the display title for a specific session
   */
  const updateSessionTitleHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const agentId = (req.query.agentId as string) || (req.body?.agentId as string);
    const title = req.body?.title as string;

    if (!agentId) {
      res.status(400).json({
        success: false,
        error: 'agentId parameter is required',
      });
      return;
    }

    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    if (!trimmedTitle) {
      res.status(400).json({
        success: false,
        error: 'title is required',
      });
      return;
    }

    try {
      const updatedTitle = await sessionHistoryService.updateSessionTitle(
        agentId,
        sessionId,
        trimmedTitle
      );
      res.json({
        success: true,
        title: updatedTitle,
      });
    } catch (error: any) {
      console.error(
        `❌ [SessionHistoryRouter] Failed to update title for session ${sessionId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update session title',
      });
    }
  };

  /**
   * DELETE /sessions/:sessionId
   * Delete a specific session and its resources from disk
   */
  const deleteSessionHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const agentId = (req.query.agentId as string) || (req.body?.agentId as string);

    if (!agentId) {
      res.status(400).json({
        success: false,
        error: 'agentId parameter is required',
      });
      return;
    }

    try {
      const { deleted } = await sessionHistoryService.deleteSession(agentId, sessionId);
      if (!deleted) {
        res.status(404).json({
          success: false,
          error: `Session not found: ${sessionId} for agent: ${agentId}`,
        });
        return;
      }

      res.json({
        success: true,
        deleted: true,
      });
    } catch (error: any) {
      console.error(
        `❌ [SessionHistoryRouter] Failed to delete session ${sessionId} for agent ${agentId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to delete session',
      });
    }
  };

  /**
   * DELETE /sessions/all
   * Delete all agent session data from filesystem
   */
  const deleteAllSessionsHandler = async (_req: Request, res: Response) => {
    try {
      const deletedCount = await sessionHistoryService.deleteAllSessions();

      res.json({
        success: true,
        deletedCount,
        message: `Deleted ${deletedCount} session(s)`,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to delete all sessions:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to delete all sessions',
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
          error: 'agentId query parameter is required',
        });
        return;
      }

      const conversation = await sessionHistoryService.getConversationById(sessionId, agentId);

      if (!conversation) {
        res.status(404).json({
          success: false,
          error: `Session not found: ${sessionId} for agent: ${agentId}`,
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
          metadata: tool.metadata,
        })),
      });
    } catch (error: any) {
      console.error(
        `❌ [SessionHistoryRouter] Failed to get session errors for ${req.params.sessionId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get session errors',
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
        includeMessages: false, // Don't include full messages for summaries
        includeToolExecutions: false, // Don't include tool executions for summaries
      };

      const result = await sessionHistoryService.getRecentConversations(query);

      // Transform to summaries (lighter weight)
      const summaries = result.conversations.map(conv => {
        const fullConv = conv as any;
        const hasPendingApproval = Boolean(
          (fullConv?.sessionContext && fullConv.sessionContext.hasPendingApproval) || false
        );
        const pausedAction = fullConv?.pausedAction ?? null;
        const sessionContext = fullConv?.sessionContext ?? undefined;
        const summary = {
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
          preview: undefined, // Not included in summary mode
        } as ConversationSummary & { sessionContext?: Record<string, any> };

        if (sessionContext && typeof sessionContext === 'object') {
          (summary as any).sessionContext = sessionContext;
        }
        return summary;
      });

      res.json({
        success: true,
        summaries,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to get conversation summaries:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get conversation summaries',
      });
    }
  };

  /**
   * POST /sessions/speech-to-text
   * Transcribe audio to text using Whisper
   */
  const speechToTextHandler = async (req: Request, res: Response) => {
    let audioFile: Express.Multer.File | undefined;
    let tempFilePath: string | undefined;

    try {
      // Check if file is already on req (from IPC with buffer)
      if ((req as any).file && (req as any).file.buffer) {
        audioFile = (req as any).file;
        console.log('🎤 [SessionHistoryRouter] Received audio file from IPC (buffer)');
      } else {
        // Handle file upload from HTTP multipart
        await new Promise<void>((resolve, reject) => {
          upload.single('audio')(req, res, (err: any) => {
            if (err) {
              reject(err);
            } else {
              audioFile = (req as any).file as Express.Multer.File | undefined;
              resolve();
            }
          });
        });
        console.log('🎤 [SessionHistoryRouter] Received audio file from HTTP multipart');
      }

      if (!audioFile) {
        res.status(400).json({
          success: false,
          error: 'No audio file provided',
        });
        return;
      }

      console.log('🎤 [SessionHistoryRouter] Audio file details:', {
        filename: audioFile.originalname,
        size: audioFile.size,
        mimetype: audioFile.mimetype,
        hasBuffer: !!audioFile.buffer,
        hasPath: !!audioFile.path,
      });

      // Get optional parameters
      const model = (req.body.model as any) || 'base';
      const language = req.body.language as string | undefined;

      // Write buffer to temp file if needed (for IPC uploads)
      let audioPath = audioFile.path;
      if (audioFile.buffer && !audioFile.path) {
        const tempDir = path.join(os.tmpdir(), 'aglit-audio-uploads');
        fs.mkdirSync(tempDir, { recursive: true });
        tempFilePath = path.join(tempDir, `ipc-${Date.now()}-${audioFile.originalname}`);
        fs.writeFileSync(tempFilePath, audioFile.buffer);
        audioPath = tempFilePath;
        console.log('🎤 [SessionHistoryRouter] Wrote buffer to temp file:', tempFilePath);
      }

      // Transcribe using Whisper
      const result = await transcribeAudio(audioPath, { model, language });

      if (result.error) {
        res.status(500).json({
          success: false,
          error: result.error,
        });
        return;
      }

      res.json({
        success: true,
        transcription: result.data,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Speech-to-text failed:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Speech-to-text transcription failed',
      });
    } finally {
      // Clean up uploaded file from HTTP multipart
      if (audioFile && audioFile.path && fs.existsSync(audioFile.path)) {
        try {
          fs.unlinkSync(audioFile.path);
        } catch (cleanupError) {
          console.warn('⚠️  [SessionHistoryRouter] Failed to clean up audio file:', cleanupError);
        }
      }
      // Clean up temp file from IPC upload
      if (tempFilePath && fs.existsSync(tempFilePath)) {
        try {
          fs.unlinkSync(tempFilePath);
        } catch (cleanupError) {
          console.warn(
            '⚠️  [SessionHistoryRouter] Failed to clean up temp audio file:',
            cleanupError
          );
        }
      }
    }
  };

  /**
   * GET /sessions/speech-to-text/status
   * Check if speech-to-text is available
   */
  const speechToTextStatusHandler = async (_req: Request, res: Response) => {
    try {
      const available = await isWhisperAvailable();
      res.json({
        success: true,
        available,
        supportedFormats: ['webm', 'wav', 'mp3'],
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to check speech-to-text status:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to check speech-to-text status',
      });
    }
  };

  /**
   * POST /sessions/:sessionId/user-action
   * Log a user interaction (click, type, scroll) to the session timeline
   */
  const logUserActionHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId, agentId, action, arguments: args, description } = req.body;

      if (!sessionId || !agentId || !action) {
        res.status(400).json({ error: 'Missing required fields: sessionId, agentId, action' });
        return;
      }

      // ✅ Ensure the session folder + conversation.jsonl exist
      await sessionHistoryService.ensureSessionExists(agentId, sessionId);

      await sessionHistoryService.logUserAction(sessionId, agentId, {
        action,
        arguments: args ?? {},
        description: description ?? null,
        timestamp: new Date(),
      });

      res.json({ success: true });
    } catch (error) {
      console.error('❌ [SessionHistoryRouter] Failed to log user action:', error);
      res.status(500).json({ error: 'Failed to log user action' });
    }
  };

  /**
   * POST /sessions/:sessionId/user-message
   * Log a user interaction as a user message (right-aligned, no LLM response)
   */
  const logUserMessageHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId, agentId, content, metadata } = req.body;

      if (!sessionId || !agentId || !content) {
        res.status(400).json({ error: 'Missing required fields: sessionId, agentId, content' });
        return;
      }

      // ✅ Ensure the session folder + conversation.jsonl exist
      await sessionHistoryService.ensureSessionExists(agentId, sessionId);

      await sessionHistoryService.logUserMessage(sessionId, agentId, {
        content,
        timestamp: new Date(),
        metadata: metadata ?? {},
      });

      res.json({ success: true });
    } catch (error) {
      console.error('❌ [SessionHistoryRouter] Failed to log user message:', error);
      res.status(500).json({ error: 'Failed to log user message' });
    }
  };

  /**
   * GET /sessions/search
   * Search conversations using full-text search
   */
  const searchConversationsHandler = async (req: Request, res: Response) => {
    try {
      const query = req.query.q as string;
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;

      if (!query || query.trim().length === 0) {
        res.status(400).json({
          success: false,
          error: 'Search query (q) is required',
        });
        return;
      }

      const results = await conversationSearchService.search(query, limit);

      res.json({
        success: true,
        results,
        query,
        count: results.length,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Search failed:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Search failed',
      });
    }
  };

  /**
   * POST /sessions/search/index
   * Trigger reindexing of all conversations
   */
  const reindexConversationsHandler = async (_req: Request, res: Response) => {
    try {
      const stats = await conversationSearchService.indexAllConversations();

      res.json({
        success: true,
        ...stats,
        message: `Indexed ${stats.indexed} conversations, skipped ${stats.skipped}, errors ${stats.errors}`,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Reindex failed:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Reindex failed',
      });
    }
  };

  /**
   * GET /sessions/search/stats
   * Get search index statistics
   */
  const searchStatsHandler = async (_req: Request, res: Response) => {
    try {
      const stats = conversationSearchService.getStats();

      res.json({
        success: true,
        ...stats,
      });
    } catch (error: any) {
      console.error('❌ [SessionHistoryRouter] Failed to get search stats:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get search stats',
      });
    }
  };

  // Register routes
  // Note: Search routes must be registered before /:sessionId to avoid conflicts
  baseRouter.registerRoutes([
    {
      path: '/search',
      method: 'GET',
      handler: searchConversationsHandler,
    },
    {
      path: '/search/index',
      method: 'POST',
      handler: reindexConversationsHandler,
    },
    {
      path: '/search/stats',
      method: 'GET',
      handler: searchStatsHandler,
    },
    {
      path: '/recent',
      method: 'GET',
      handler: getRecentConversationsHandler,
    },
    {
      path: '/summaries',
      method: 'GET',
      handler: getConversationSummariesHandler,
    },
    {
      path: '/agent/:agentId',
      method: 'GET',
      handler: getAgentConversationsHandler,
    },
    {
      path: '/:sessionId',
      method: 'GET',
      handler: getSessionConversationHandler,
    },
    {
      path: '/:sessionId/errors',
      method: 'GET',
      handler: getSessionErrorsHandler,
    },
    {
      path: '/:sessionId/user-action',
      method: 'POST',
      handler: logUserActionHandler,
    },
    {
      path: '/:sessionId/user-message',
      method: 'POST',
      handler: logUserMessageHandler,
    },
    {
      path: '/:sessionId/title',
      method: 'PATCH',
      handler: updateSessionTitleHandler,
    },
    {
      path: '/:sessionId',
      method: 'DELETE',
      handler: deleteSessionHandler,
    },
    {
      path: '/refresh',
      method: 'POST',
      handler: refreshSessionHistoryHandler,
    },
    {
      path: '/all',
      method: 'DELETE',
      handler: deleteAllSessionsHandler,
    },
    {
      path: '/speech-to-text',
      method: 'POST',
      handler: speechToTextHandler,
    },
    {
      path: '/speech-to-text/status',
      method: 'GET',
      handler: speechToTextStatusHandler,
    },
  ]);

  console.log('✅ [SessionHistoryRouter] Registered session history routes');

  return baseRouter.getRouter();
}
