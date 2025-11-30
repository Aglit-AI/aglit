import { ConversationSummary, SessionHistoryQuery } from '@aglit-ai/types';
import { Request, Response } from 'express';
import * as fs from 'fs';
import multer from 'multer';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';

import { AgentManagementService } from '../services/agent/agent-management-service';
import { ToolApprovalService } from '../services/agent/tool-approval-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import {
  ChatOrchestratorService,
  addSubscriber,
  emitEventToSession,
  getActiveProviderInvocations,
  killProcessBySessionId,
  killProviderInvocation,
  removePersistedInvocationsForSession,
  removeSubscriber,
  setActiveSessionsChangeCallback,
  waitForSessionCompletion,
  type ActiveSessionsChangeReason,
} from '../services/chat/chat-orchestrator-service';
import { ChatQueueService } from '../services/chat/chat-queue-service';
import { ConversationSearchService } from '../services/chat/conversation-search-service';
import { BrowserService } from '../services/core/browser-service';
import { DesktopCapturerService } from '../services/core/desktop-capturer-service';
import { DesktopService } from '../services/core/desktop-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal-service';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import { createProviderRequestHandler } from '../services/provider/provider-request-handler';
import { SystemSettingsService } from '../services/system-settings-service';
import { isWhisperAvailable, transcribeAudio } from '../services/whisper-bridge';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

export interface ChatsRouterDependencies {
  // Chat history dependencies
  sessionHistoryService: ChatHistoryService;
  conversationSearchService: ConversationSearchService;
  // Provider invocation dependencies (optional - resolved from container if not provided)
  agentManagementService?: AgentManagementService;
  sessionOrchestratorService?: ChatOrchestratorService;
  liveStreamStateService?: StreamStateRepository;
  liveStreamControllerService?: LiveStreamControllerService;
  storageManager?: FileStorageManager;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  toolsProviderService?: any;
  toolApprovalService?: ToolApprovalService;
}

/**
 * Router for chat endpoints
 * Combines chat history and provider invocation (active sessions, streaming, cancellation) functionality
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

export function createChatsRouter(deps: ChatsRouterDependencies, config?: BaseRouterConfig) {
  const { sessionHistoryService, conversationSearchService } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'chats',
  });

  // ===========================================
  // Resolve provider invocation dependencies
  // ===========================================
  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const sessionOrchestratorService =
    deps.sessionOrchestratorService || container.resolve(ChatOrchestratorService);
  const liveStreamStateService =
    deps.liveStreamStateService || container.resolve(StreamStateRepository);
  const liveStreamControllerService =
    deps.liveStreamControllerService || container.resolve(LiveStreamControllerService);
  const storageManager =
    deps.storageManager || container.resolve<FileStorageManager>('StorageManager');
  const toolApprovalService = deps.toolApprovalService || container.resolve(ToolApprovalService);
  const toolsProviderService =
    deps.toolsProviderService ||
    (() => {
      try {
        return container.resolve('ToolsProviderService');
      } catch {
        return null;
      }
    })();

  let browserService = deps.browserService;
  if (!browserService) {
    try {
      browserService = container.resolve<BrowserService>('BrowserService');
    } catch (error) {
      try {
        browserService = container.resolve(BrowserService);
      } catch {
        browserService = undefined;
        console.warn(
          '⚠️ [ChatsRouter] BrowserService not available; screencast streaming disabled.'
        );
      }
    }
  }

  let terminalService = deps.terminalService;
  if (!terminalService) {
    try {
      terminalService = container.resolve<TerminalService>('TerminalService');
    } catch (error) {
      try {
        terminalService = container.resolve(TerminalService);
      } catch {
        terminalService = undefined;
        console.warn(
          '⚠️ [ChatsRouter] TerminalService not available; terminal stream finalization limited.'
        );
      }
    }
  }

  let desktopCapturerService: DesktopCapturerService | undefined;
  try {
    desktopCapturerService = container.resolve<DesktopCapturerService>('DesktopCapturerService');
  } catch (error) {
    try {
      desktopCapturerService = container.resolve(DesktopCapturerService);
    } catch {
      desktopCapturerService = undefined;
      console.warn(
        '⚠️ [ChatsRouter] DesktopCapturerService not available; desktop window streaming disabled.'
      );
    }
  }

  let desktopService = deps.desktopService;
  if (!desktopService) {
    try {
      desktopService = container.resolve<DesktopService>('DesktopService');
    } catch (error) {
      try {
        desktopService = container.resolve(DesktopService);
      } catch {
        try {
          desktopService = new DesktopService(
            storageManager,
            liveStreamControllerService,
            desktopCapturerService
          );
          container.registerInstance(DesktopService, desktopService);
          if (!container.isRegistered('DesktopService')) {
            container.registerInstance('DesktopService', desktopService);
          }
        } catch (serviceError) {
          desktopService = undefined;
          console.warn(
            '⚠️ [ChatsRouter] DesktopService not available; app recording finalization limited.',
            serviceError
          );
        }
      }
    }
  }

  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
  const liveStreamEventStore = container.resolve(LiveStreamEventStore);
  const sessionQueueService = container.resolve(ChatQueueService);
  const systemSettingsService = container.resolve(SystemSettingsService);

  const { handler: executeInvocationHandler, processQueuedMessages } = createProviderRequestHandler(
    {
      agentManagementService,
      sessionOrchestratorService,
      storageManager,
      toolApprovalService,
      toolsProviderService,
      browserService,
      desktopService,
      terminalService,
      desktopCapturerService,
      apiKeyService,
      liveStreamStateService,
      liveStreamEventStore,
      sessionQueueService,
      systemSettingsService,
    }
  );

  // Active sessions stream subscribers
  const activeSessionsStreamSubscribers = new Set<
    (sessions: any[], reason: ActiveSessionsChangeReason) => void
  >();

  const resolveAgentIdForSession = (
    sessionId: string,
    explicitAgentId: string | undefined,
    storageMgr: FileStorageManager | undefined
  ): string | null => {
    if (explicitAgentId && explicitAgentId.trim().length > 0) {
      return explicitAgentId.trim();
    }

    const active = getActiveProviderInvocations().find(
      snapshot => snapshot.sessionId === sessionId && typeof snapshot.agentId === 'string'
    );

    if (active?.agentId) {
      return active.agentId;
    }

    if (!storageMgr) {
      return null;
    }

    try {
      const agentsRoot = storageMgr.getFullFilePath(['agents'], { ensureParent: false });
      if (!fs.existsSync(agentsRoot)) {
        return null;
      }

      const candidateAgents = fs
        .readdirSync(agentsRoot)
        .filter(entry => entry && !entry.startsWith('.'));

      for (const candidate of candidateAgents) {
        const sessionDir = path.join(agentsRoot, candidate, 'sessions', sessionId);
        if (fs.existsSync(sessionDir)) {
          return candidate;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [ChatsRouter] Failed to infer agent for session ${sessionId}:`, error);
    }

    return null;
  };

  // Helper to broadcast active sessions to all subscribers
  const broadcastActiveSessions = (reason: ActiveSessionsChangeReason = 'session-refresh') => {
    const sessions = getActiveProviderInvocations();
    verboseLog(
      `📡 [ActiveSessionsStream] Broadcasting to ${activeSessionsStreamSubscribers.size} subscribers, ${sessions.length} sessions`
    );
    for (const subscriber of activeSessionsStreamSubscribers) {
      try {
        subscriber(sessions, reason);
      } catch (error) {
        console.warn('⚠️ [ActiveSessionsStream] Failed to send to subscriber:', error);
      }
    }
  };

  // Set up callback to broadcast when active sessions change
  setActiveSessionsChangeCallback(broadcastActiveSessions);

  // ===========================================
  // Chat History Handlers
  // ===========================================

  /**
   * GET /chats/recent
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

      console.log('[ChatsRouter] getRecentConversations query:', {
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
      console.error('❌ [ChatsRouter] Failed to get recent conversations:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get recent conversations',
      });
    }
  };

  /**
   * GET /chats/agent/:agentId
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
        `❌ [ChatsRouter] Failed to get conversations for agent ${req.params.agentId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get agent conversations',
      });
    }
  };

  /**
   * GET /chats/:sessionId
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
      console.error(`❌ [ChatsRouter] Failed to get session ${req.params.sessionId}:`, error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get session conversation',
      });
    }
  };

  /**
   * POST /chats/refresh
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
      console.error('❌ [ChatsRouter] Failed to refresh session history:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to refresh session history',
      });
    }
  };

  /**
   * PATCH /chats/:sessionId/title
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
      console.error(`❌ [ChatsRouter] Failed to update title for session ${sessionId}:`, error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update session title',
      });
    }
  };

  /**
   * DELETE /chats/:sessionId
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
        `❌ [ChatsRouter] Failed to delete session ${sessionId} for agent ${agentId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to delete session',
      });
    }
  };

  /**
   * DELETE /chats/all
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
      console.error('❌ [ChatsRouter] Failed to delete all sessions:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to delete all sessions',
      });
    }
  };

  /**
   * GET /chats/:sessionId/errors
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
        `❌ [ChatsRouter] Failed to get session errors for ${req.params.sessionId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get session errors',
      });
    }
  };

  /**
   * GET /chats/summaries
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
      console.error('❌ [ChatsRouter] Failed to get conversation summaries:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get conversation summaries',
      });
    }
  };

  /**
   * POST /chats/speech-to-text
   * Transcribe audio to text using Whisper
   */
  const speechToTextHandler = async (req: Request, res: Response) => {
    let audioFile: Express.Multer.File | undefined;
    let tempFilePath: string | undefined;

    try {
      // Check if file is already on req (from IPC with buffer)
      if ((req as any).file && (req as any).file.buffer) {
        audioFile = (req as any).file;
        console.log('🎤 [ChatsRouter] Received audio file from IPC (buffer)');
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
        console.log('🎤 [ChatsRouter] Received audio file from HTTP multipart');
      }

      if (!audioFile) {
        res.status(400).json({
          success: false,
          error: 'No audio file provided',
        });
        return;
      }

      console.log('🎤 [ChatsRouter] Audio file details:', {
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
        console.log('🎤 [ChatsRouter] Wrote buffer to temp file:', tempFilePath);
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
      console.error('❌ [ChatsRouter] Speech-to-text failed:', error);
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
          console.warn('⚠️  [ChatsRouter] Failed to clean up audio file:', cleanupError);
        }
      }
      // Clean up temp file from IPC upload
      if (tempFilePath && fs.existsSync(tempFilePath)) {
        try {
          fs.unlinkSync(tempFilePath);
        } catch (cleanupError) {
          console.warn('⚠️  [ChatsRouter] Failed to clean up temp audio file:', cleanupError);
        }
      }
    }
  };

  /**
   * GET /chats/speech-to-text/status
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
      console.error('❌ [ChatsRouter] Failed to check speech-to-text status:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to check speech-to-text status',
      });
    }
  };

  /**
   * POST /chats/:sessionId/user-action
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
      console.error('❌ [ChatsRouter] Failed to log user action:', error);
      res.status(500).json({ error: 'Failed to log user action' });
    }
  };

  /**
   * POST /chats/:sessionId/user-message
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
      console.error('❌ [ChatsRouter] Failed to log user message:', error);
      res.status(500).json({ error: 'Failed to log user message' });
    }
  };

  /**
   * GET /chats/search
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
      console.error('❌ [ChatsRouter] Search failed:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Search failed',
      });
    }
  };

  /**
   * POST /chats/search/index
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
      console.error('❌ [ChatsRouter] Reindex failed:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Reindex failed',
      });
    }
  };

  /**
   * GET /chats/search/stats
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
      console.error('❌ [ChatsRouter] Failed to get search stats:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to get search stats',
      });
    }
  };

  // ===========================================
  // Provider Invocation Handlers (Active Sessions, Streaming, Cancellation)
  // ===========================================

  /**
   * GET /chats/:sessionId/queue
   * Get queued messages for a session
   */
  const getQueueHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params ?? {};
    const agentIdParam = typeof req.query?.agentId === 'string' ? req.query.agentId : undefined;
    const agentId = agentIdParam?.trim();

    if (!sessionId || !agentId) {
      res.status(400).json({ success: false, error: 'sessionId and agentId are required' });
      return;
    }

    try {
      const items = await sessionQueueService.list(agentId, sessionId);
      const pendingCount = items.filter(item => item.status === 'pending').length;
      res.json({ success: true, queued: items, pendingCount });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to retrieve queued messages:', error);
      res
        .status(500)
        .json({ success: false, error: error?.message || 'Failed to load queued messages' });
    }
  };

  /**
   * POST /chats/:sessionId/queue
   * Enqueue a message for a session
   */
  const postQueueHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params ?? {};
    const { agentId: rawAgentId, message, metadata } = req.body ?? {};
    const agentId = typeof rawAgentId === 'string' ? rawAgentId.trim() : '';

    if (!sessionId || !agentId) {
      res.status(400).json({ success: false, error: 'sessionId and agentId are required' });
      return;
    }

    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ success: false, error: 'Message must be a non-empty string' });
      return;
    }

    try {
      const { item, items } = await sessionQueueService.enqueue(
        agentId,
        sessionId,
        message,
        metadata
      );
      const pendingCount = items.filter(entry => entry.status === 'pending').length;

      emitEventToSession(sessionId, {
        type: 'queued_messages_updated',
        data: {
          pendingCount,
          items,
        },
      });

      res.json({ success: true, queued: item, pendingCount });

      void processQueuedMessages(agentId, sessionId, 'enqueue');
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to enqueue message:', error);
      res
        .status(500)
        .json({ success: false, error: error?.message || 'Failed to enqueue message' });
    }
  };

  /**
   * GET /chats/active/stream
   * SSE stream for active session updates
   */
  const activeSessionsStreamHandler = async (req: Request, res: Response) => {
    // BaseRouter already applies and flushes SSE headers, so simply start streaming payloads.
    verboseLog('✅ [ActiveSessionsStream] Client connected');

    // Get agent ID from header for remote chat mode filtering
    const filterAgentId = req.headers['x-aglit-agent-id'] as string | undefined;
    if (filterAgentId) {
      verboseLog(`🔍 [ActiveSessionsStream] Filtering sessions for agent: ${filterAgentId}`);
    }

    // Helper to safely write to the response with error handling and backpressure support
    const safeWrite = (data: string): boolean => {
      if (res.writableEnded) {
        return false;
      }
      try {
        const ok = res.write(data);
        if (!ok && req.socket) {
          req.socket.once('drain', () =>
            verboseLog('💧 [ActiveSessionsStream] Backpressure drained for client')
          );
        }
        return true;
      } catch (error) {
        console.error('❌ [ActiveSessionsStream] Write failed:', error);
        return false;
      }
    };

    // Send initial list of active sessions (filtered by agent if provided)
    let initialSessions = getActiveProviderInvocations();
    if (filterAgentId) {
      initialSessions = initialSessions.filter(s => s.agentId === filterAgentId);
    }
    safeWrite(`data: ${JSON.stringify({ type: 'sessions', sessions: initialSessions })}\n\n`);

    // Create subscriber for updates (also filtered)
    const subscriber = (sessions: any[], changeReason: ActiveSessionsChangeReason) => {
      if (res.writableEnded) {
        return;
      }
      const filteredSessions = filterAgentId
        ? sessions.filter(s => s.agentId === filterAgentId)
        : sessions;
      safeWrite(`data: ${JSON.stringify({ type: 'sessions', sessions: filteredSessions })}\n\n`);
      if (changeReason !== 'session-refresh') {
        safeWrite(
          `data: ${JSON.stringify({
            type: 'history_refresh',
            reason: changeReason,
          })}\n\n`
        );
      }
    };

    activeSessionsStreamSubscribers.add(subscriber);

    // Keep-alive mechanism to prevent Cloudflare 100-second timeout
    // Send SSE comment every 30 seconds to keep connection alive
    const keepAliveInterval = setInterval(() => {
      if (!res.writableEnded) {
        if (!safeWrite(': keep-alive\n\n')) {
          console.error('❌ [ActiveSessionsStream] Keep-alive write failed, disconnecting');
          clearInterval(keepAliveInterval);
          activeSessionsStreamSubscribers.delete(subscriber);
        } else {
          verboseLog('💓 [ActiveSessionsStream] Sent keep-alive');
        }
      } else {
        clearInterval(keepAliveInterval);
        activeSessionsStreamSubscribers.delete(subscriber);
      }
    }, 30000); // 30 seconds

    // Handle client disconnect
    req.on('close', () => {
      verboseLog('🔌 [ActiveSessionsStream] Client disconnected');
      clearInterval(keepAliveInterval);
      activeSessionsStreamSubscribers.delete(subscriber);
    });
  };

  /**
   * GET /chats/:sessionId/events/stream
   * SSE stream for session-specific events
   */
  const sessionEventsStreamHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;

    // Helper to safely write to the response with error handling and backpressure support
    const safeWrite = (data: string): boolean => {
      if (res.writableEnded) {
        return false;
      }
      try {
        const ok = res.write(data);
        if (!ok && req.socket) {
          req.socket.once('drain', () =>
            verboseLog(`💧 [SessionEventsStream] Backpressure drained for ${sessionId}`)
          );
        }
        return true;
      } catch (error) {
        console.error(`❌ [SessionEventsStream] Write failed for session ${sessionId}:`, error);
        return false;
      }
    };

    if (!sessionId) {
      // SSE headers are already set by BaseRouter, so use SSE format for errors
      safeWrite(`data: ${JSON.stringify({ type: 'error', error: 'Session ID is required' })}\n\n`);
      res.end();
      return;
    }

    // Find the active session
    const activeSessions = getActiveProviderInvocations();
    const session = activeSessions.find(s => s.sessionId === sessionId);

    if (!session) {
      // SSE headers are already set by BaseRouter, so use SSE format for errors
      safeWrite(
        `data: ${JSON.stringify({ type: 'error', error: `No active session found with ID: ${sessionId}` })}\n\n`
      );
      res.end();
      return;
    }

    // Note: BaseRouter already sets SSE headers for streaming: true endpoints
    const targetStreamId = session.streamId;

    console.log(
      `✅ [SessionEventsStream] Client connected to session: ${sessionId}, streamId: ${targetStreamId}`
    );
    verboseLog(`✅ [SessionEventsStream] Client connected to session: ${sessionId}`);

    // Track consecutive write failures
    let consecutiveWriteFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 3;

    const sessionEventSubscriber = (event: Record<string, unknown>) => {
      if (res.writableEnded) {
        return;
      }
      try {
        const payload = `data: ${JSON.stringify(event)}\n\n`;
        const ok = res.write(payload);
        if (!ok && req.socket) {
          req.socket.once('drain', () =>
            verboseLog(`💧 [SessionEventsStream] Backpressure drained for ${sessionId}`)
          );
        }
        consecutiveWriteFailures = 0;
      } catch (error) {
        consecutiveWriteFailures++;
        console.error(
          `❌ [SessionEventsStream] Write failed (${consecutiveWriteFailures}/${MAX_CONSECUTIVE_FAILURES}) for session ${sessionId}:`,
          error
        );
        if (consecutiveWriteFailures >= MAX_CONSECUTIVE_FAILURES) {
          console.error(
            `❌ [SessionEventsStream] Too many write failures, disconnecting session ${sessionId}`
          );
          handleDisconnect();
        }
      }
    };

    // Subscribe to the session's stream
    const subscribed = addSubscriber(targetStreamId, sessionEventSubscriber);
    if (!subscribed) {
      verboseLog(`⚠️ [SessionEventsStream] Failed to subscribe to stream: ${targetStreamId}`);
      safeWrite(
        `data: ${JSON.stringify({ type: 'error', error: 'Failed to subscribe to session events' })}\n\n`
      );
      res.end();
      return;
    }

    console.log(
      `✅ [SessionEventsStream] Subscribed to stream: ${targetStreamId} for session: ${sessionId}`
    );
    verboseLog(
      `✅ [SessionEventsStream] Subscribed to stream: ${targetStreamId} for session: ${sessionId}`
    );

    // Send acknowledgment
    sessionEventSubscriber({ type: 'connected', sessionId, streamId: targetStreamId });

    // Handle client disconnect
    let clientDisconnected = false;
    function handleDisconnect() {
      if (clientDisconnected) return;
      clientDisconnected = true;
      verboseLog(`🔌 [SessionEventsStream] Client disconnected from session: ${sessionId}`);
      removeSubscriber(targetStreamId, sessionEventSubscriber);
    }

    req.on('close', handleDisconnect);
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);
  };

  /**
   * POST /chats/streams/:streamId/cancel
   * Cancel a specific stream by ID
   */
  const cancelStreamHandler = async (req: Request, res: Response) => {
    const { streamId } = req.params ?? {};
    if (!streamId) {
      res.status(400).json({ success: false, error: 'Stream ID is required' });
      return;
    }

    const killed = killProviderInvocation(streamId, 'SIGTERM');
    res.json({ success: killed });
  };

  /**
   * POST /chats/:sessionId/cancel
   * Cancel a session
   */
  const cancelSessionHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params ?? {};
    if (!sessionId) {
      res.status(400).json({ success: false, error: 'Session ID is required' });
      return;
    }

    const agentIdParam =
      typeof req.query?.agentId === 'string' ? (req.query.agentId as string).trim() : undefined;

    const resolvedAgentId = resolveAgentIdForSession(sessionId, agentIdParam, storageManager);

    // Finalize BEFORE killing to ensure backlog/frames are captured while sessions are still active
    try {
      await liveStreamControllerService.finalizeSessionBeforeCancel({
        sessionId,
        agentId: resolvedAgentId ?? undefined,
        browserService,
        desktopService,
        desktopCapturerService,
        terminalService,
        storageManager,
      });
    } catch (error) {
      console.warn(
        `⚠️ [ChatsRouter] Failed to finalize session ${sessionId} before cancel:`,
        error
      );
    }

    const killed = killProcessBySessionId(sessionId, 'SIGTERM');
    const cancelledTools = agentManagementService.cancelActiveToolExecutions(
      sessionId,
      'Tool execution cancelled due to session stop'
    );
    if (cancelledTools > 0) {
      console.log(
        `🛑 [ChatsRouter] Cancelled ${cancelledTools} active tool execution(s) for session ${sessionId}`
      );
    }

    const waitForExitPromise = (async () => {
      try {
        const finished = await waitForSessionCompletion(sessionId, 10000);
        if (!finished) {
          console.warn(
            `⚠️ [ChatsRouter] Session ${sessionId} still active after SIGTERM; forcing SIGKILL`
          );
          killProcessBySessionId(sessionId, 'SIGKILL');
          await waitForSessionCompletion(sessionId, 2000);
        }
      } catch (waitError) {
        console.warn(
          `⚠️ [ChatsRouter] Failed while waiting for session ${sessionId} to exit:`,
          waitError
        );
      }
    })();

    res.json({ success: true, wasRunning: killed, agentId: resolvedAgentId ?? null });

    setImmediate(async () => {
      await waitForExitPromise;
      const stopTimestamp = Date.now();
      const resolvedStopAgentId = resolvedAgentId ?? agentIdParam ?? undefined;

      emitEventToSession(sessionId, {
        type: 'session_stop',
        status: killed ? 'stopped' : 'not_running',
        reason: killed ? 'cancelled' : 'not_running',
        timestamp: new Date(stopTimestamp).toISOString(),
        agentId: resolvedStopAgentId ?? null,
        sessionId,
      });

      try {
        removePersistedInvocationsForSession(sessionId);
        console.log(`✅ [ChatsRouter] Session ${sessionId} stopped and finalized for replay`);
      } catch (cleanupError) {
        console.warn(
          `⚠️ [ChatsRouter] Failed to remove invocation state for ${sessionId}:`,
          cleanupError
        );
      }
    });
  };

  // ===========================================
  // Register all routes
  // ===========================================
  // IMPORTANT: Order matters! More specific routes must come before generic /:param routes

  baseRouter.registerRoutes([
    // Search routes (must be before /:sessionId)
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
    // Active sessions stream (must be before /:sessionId)
    {
      path: '/active/stream',
      method: 'GET',
      handler: activeSessionsStreamHandler,
      streaming: true,
    },
    // Stream cancellation (must be before /:sessionId)
    {
      path: '/streams/:streamId/cancel',
      method: 'POST',
      handler: cancelStreamHandler,
    },
    // Other specific routes (must be before /:sessionId)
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
    // List chats - root path for chat listing
    {
      path: '/',
      method: 'GET',
      handler: getConversationSummariesHandler,
    },
    // Provider invocation stream (POST /:agentId/stream for starting sessions)
    {
      path: '/:agentId/stream',
      method: 'POST',
      handler: executeInvocationHandler,
      streaming: true,
    },
    // Session-specific routes (these have :sessionId param)
    {
      path: '/:sessionId/queue',
      method: 'GET',
      handler: getQueueHandler,
    },
    {
      path: '/:sessionId/queue',
      method: 'POST',
      handler: postQueueHandler,
    },
    {
      path: '/:sessionId/events/stream',
      method: 'GET',
      handler: sessionEventsStreamHandler,
      streaming: true,
    },
    {
      path: '/:sessionId/cancel',
      method: 'POST',
      handler: cancelSessionHandler,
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
      method: 'GET',
      handler: getSessionConversationHandler,
    },
    {
      path: '/:sessionId',
      method: 'DELETE',
      handler: deleteSessionHandler,
    },
  ]);

  console.log('✅ [ChatsRouter] Registered all chat routes');

  return baseRouter.getRouter();
}

// Export with old name for backward compatibility during migration
export { createChatsRouter as createSessionHistoryRouter };
